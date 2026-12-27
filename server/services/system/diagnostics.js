'use strict';

const fs = require('fs');
const os = require('os');
const { runProcess } = require('./firewall/process-runner');

const MAX_LOG_LINES = 200;
const MAX_DEVICES = 100;
const MAX_PORTS = 500;
const MAX_MOUNTS = 64;
const LOG_SOURCES = new Set(['kernel', 'boot', 'events']);
const SKIPPED_FILESYSTEMS = new Set([
  'autofs', 'binfmt_misc', 'cgroup', 'cgroup2', 'configfs', 'debugfs',
  'devpts', 'devtmpfs', 'efivarfs', 'fusectl', 'hugetlbfs', 'mqueue',
  'nsfs', 'proc', 'pstore', 'securityfs', 'sysfs', 'tracefs', 'tmpfs',
  'ramfs', 'nfs', 'nfs4', 'cifs', 'smb3', 'sshfs', '9p', 'ceph', 'afs'
]);

function parseMeminfo(text) {
  const values = new Map();
  for (const line of String(text || '').split(/\r?\n/)) {
    const match = line.match(/^([A-Za-z_]+):\s+(\d+)(?:\s+(kB))?/);
    if (match) values.set(match[1], Number(match[2]) * (match[3] ? 1024 : 1));
  }
  const total = values.get('MemTotal');
  if (!Number.isFinite(total) || total <= 0) return null;
  const available = values.get('MemAvailable') ?? values.get('MemFree') ?? null;
  const swapTotal = values.get('SwapTotal') ?? null;
  const swapFree = values.get('SwapFree') ?? null;
  return {
    totalBytes: total,
    availableBytes: Number.isFinite(available) ? Math.min(total, available) : null,
    swapTotalBytes: Number.isFinite(swapTotal) ? swapTotal : null,
    swapFreeBytes: Number.isFinite(swapFree) ? Math.min(swapTotal || 0, swapFree) : null
  };
}

function readCpuCounters(text) {
  const line = String(text || '').split(/\r?\n/).find(item => /^cpu\s/.test(item));
  if (!line) return null;
  const values = line.trim().split(/\s+/).slice(1, 9).map(Number);
  if (values.length < 4 || values.some(value => !Number.isFinite(value) || value < 0)) return null;
  return {
    total: values.reduce((sum, value) => sum + value, 0),
    idle: values[3] + (values[4] || 0)
  };
}

function decodeMountField(value) {
  return String(value || '').replace(/\\([0-7]{3})/g, (_, octal) => String.fromCharCode(parseInt(octal, 8)));
}

function parseMounts(text) {
  const mounts = [];
  const seen = new Set();
  for (const line of String(text || '').split(/\r?\n/)) {
    const fields = line.trim().split(/\s+/);
    if (fields.length < 3) continue;
    const mountPoint = decodeMountField(fields[1]);
    const fileSystem = fields[2];
    if (!mountPoint || !fileSystem || SKIPPED_FILESYSTEMS.has(fileSystem) ||
        fileSystem === 'fuse' || fileSystem.startsWith('fuse.')) continue;
    const key = mountPoint + '\0' + fileSystem;
    if (seen.has(key)) continue;
    seen.add(key);
    mounts.push({ mountPoint, fileSystem });
  }
  return mounts;
}

function parseDiskStats(text) {
  const devices = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const fields = line.trim().split(/\s+/);
    if (fields.length < 10 || !/^\d+$/.test(fields[0]) || !/^\d+$/.test(fields[1])) continue;
    const name = fields[2];
    const readSectors = Number(fields[5]);
    const writtenSectors = Number(fields[9]);
    const readsCompleted = Number(fields[3]);
    const writesCompleted = Number(fields[7]);
    if (!/^[A-Za-z0-9_.+-]{1,128}$/.test(name) ||
        ![readSectors, writtenSectors, readsCompleted, writesCompleted].every(Number.isFinite)) continue;
    devices.push({ name, readSectors, writtenSectors, readsCompleted, writesCompleted });
  }
  return devices;
}

function parseNetworkStats(text) {
  const interfaces = [];
  for (const line of String(text || '').split(/\r?\n/).slice(2)) {
    const separator = line.lastIndexOf(':');
    if (separator < 1) continue;
    const name = line.slice(0, separator).trim();
    const values = line.slice(separator + 1).trim().split(/\s+/).map(Number);
    if (!/^[A-Za-z0-9_.:-]{1,64}$/.test(name) || values.length < 16 ||
        values.some(value => !Number.isFinite(value) || value < 0)) continue;
    interfaces.push({
      name, rxBytes: values[0], rxPackets: values[1], rxErrors: values[2], rxDrops: values[3],
      txBytes: values[8], txPackets: values[9], txErrors: values[10], txDrops: values[11]
    });
  }
  return interfaces;
}

function decodeAddress(hex, family) {
  if (!/^[0-9a-f]+$/i.test(hex)) return null;
  if (family === 4 && hex.length === 8) {
    return hex.match(/../g).reverse().map(part => parseInt(part, 16)).join('.');
  }
  if (family !== 6 || hex.length !== 32) return null;
  const bytes = hex.match(/.{8}/g).flatMap(word => word.match(/../g).reverse().map(part => parseInt(part, 16)));
  const words = [];
  for (let i = 0; i < bytes.length; i += 2) words.push((bytes[i] * 256 + bytes[i + 1]).toString(16));
  let bestStart = -1, bestLength = 1;
  for (let i = 0; i < words.length;) {
    if (words[i] !== '0') { i++; continue; }
    let end = i;
    while (end < words.length && words[end] === '0') end++;
    if (end - i > bestLength) { bestStart = i; bestLength = end - i; }
    i = end;
  }
  if (bestStart < 0) return words.join(':');
  const left = words.slice(0, bestStart).join(':');
  const right = words.slice(bestStart + bestLength).join(':');
  return left + '::' + right;
}

function parseSocketTable(text, protocol, family) {
  const sockets = [];
  for (const line of String(text || '').split(/\r?\n/).slice(1)) {
    const fields = line.trim().split(/\s+/);
    if (fields.length < 4) continue;
    const local = fields[1].split(':');
    if (local.length !== 2 || !/^[0-9a-f]+$/i.test(local[1])) continue;
    const port = parseInt(local[1], 16);
    if (!port || port > 65535) continue;
    const state = fields[3].toUpperCase();
    if (protocol === 'tcp' && state !== '0A') continue;
    if (protocol === 'udp' && state !== '07') continue;
    const address = decodeAddress(local[0], family);
    if (address) sockets.push({ protocol, family: family === 4 ? 'IPv4' : 'IPv6', address, port });
  }
  return sockets;
}

function parseFailedServices(text) {
  const items = [];
  for (const sourceLine of String(text || '').split(/\r?\n/)) {
    const line = sourceLine.trim().replace(/^[●○]\s*/, '');
    const match = line.match(/^(\S+\.service)\s+(\S+)\s+(\S+)\s+(\S+)(?:\s+(.*))?$/);
    if (!match) continue;
    items.push({
      unit: match[1], loadState: match[2], activeState: match[3],
      subState: match[4], description: match[5] || match[1]
    });
  }
  return items;
}

function sanitizeLogMessage(value) {
  return String(value || '')
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
    .replace(/\b(authorization\s*:\s*(?:bearer|basic)\s+)[^\s,;]+/ig, '$1[REDACTED]')
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^/@\s:]+:[^/@\s]+@/ig, '$1[REDACTED]@')
    .replace(/\b(password|passwd|passphrase|(?:access|refresh)[_-]?token|token|(?:client|api|private)[_-]?key|(?:client|app)[_-]?secret|secret)\b(["']?\s*[:=]\s*["']?)[^"'\s,;}\]]+/ig, '$1$2[REDACTED]')
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{20,}|AKIA[0-9A-Z]{16})\b/g, '[REDACTED]')
    .slice(0, 4096);
}

function parseJournalOutput(text) {
  const items = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    let entry;
    try { entry = JSON.parse(line); }
    catch (error) { entry = { MESSAGE: line }; }
    const micros = Number(entry.__REALTIME_TIMESTAMP);
    const date = Number.isFinite(micros) && micros > 0 ? new Date(micros / 1000) : null;
    items.push({
      timestamp: date && Number.isFinite(date.getTime()) ? date.toISOString() : '',
      priority: /^\d$/.test(String(entry.PRIORITY || '')) ? Number(entry.PRIORITY) : null,
      unit: sanitizeLogMessage(entry._SYSTEMD_UNIT || entry.SYSLOG_IDENTIFIER || ''),
      message: sanitizeLogMessage(entry.MESSAGE || '')
    });
  }
  return items;
}

function unavailable(reason) {
  return { available: false, reason };
}

function fileUnavailableReason(error) {
  if (error && error.code === 'ENOENT') return 'proc_unavailable';
  if (error && (error.code === 'EACCES' || error.code === 'EPERM')) return 'permission_denied';
  return 'source_unavailable';
}

function commandUnavailable(error, stderr, missingReason, genericReason) {
  if (error && error.code === 'ENOENT') return missingReason;
  if (error && (error.code === 'EACCES' || error.code === 'EPERM')) return 'permission_denied';
  if (error && (error.code === 'TIMEOUT' || error.code === 'OUTPUT_LIMIT')) return 'source_unavailable';
  if (/permission denied|access denied|not authorized|authentication is required|operation not permitted/i.test(String(stderr || ''))) {
    return 'permission_denied';
  }
  return genericReason;
}

function createSystemDiagnostics({
  HttpError, run = runProcess, platform = process.platform, fsModule = fs,
  osModule = os, isDeveloperEnabled = async () => true, clock = Date.now
}) {
  let previousCpu = null;
  let previousDiskIo = null;
  let previousNetwork = null;

  const fail = (status, message, code) => { throw new HttpError(status, message, code); };

  async function guardEnabled() {
    if (!await isDeveloperEnabled()) fail(403, 'Opsi Pengembang belum diaktifkan', 'err.developer_disabled');
  }

  function readFile(file) {
    return fsModule.readFileSync(file, 'utf8');
  }

  function cpuSection(sampledAt) {
    try {
      const counters = readCpuCounters(readFile('/proc/stat'));
      if (!counters) return unavailable('source_unavailable');
      let usagePercent = null;
      if (previousCpu && counters.total > previousCpu.total && counters.idle >= previousCpu.idle) {
        const totalDelta = counters.total - previousCpu.total;
        const idleDelta = counters.idle - previousCpu.idle;
        usagePercent = Math.max(0, Math.min(100, (1 - idleDelta / totalDelta) * 100));
      }
      previousCpu = counters;
      return {
        available: true, usagePercent, cores: osModule.cpus().length,
        sampledAt, source: '/proc/stat'
      };
    } catch (error) {
      return unavailable(fileUnavailableReason(error));
    }
  }

  function memorySections() {
    try {
      const parsed = parseMeminfo(readFile('/proc/meminfo'));
      if (!parsed) return { memory: unavailable('source_unavailable'), swap: unavailable('source_unavailable') };
      const availableBytes = parsed.availableBytes;
      const memory = availableBytes == null
        ? unavailable('source_unavailable')
        : {
          available: true, totalBytes: parsed.totalBytes, availableBytes,
          usedBytes: Math.max(0, parsed.totalBytes - availableBytes),
          usedPercent: ((parsed.totalBytes - availableBytes) / parsed.totalBytes) * 100,
          source: '/proc/meminfo'
        };
      const swap = parsed.swapTotalBytes == null || parsed.swapFreeBytes == null
        ? unavailable('source_unavailable')
        : {
          available: true, totalBytes: parsed.swapTotalBytes,
          usedBytes: Math.max(0, parsed.swapTotalBytes - parsed.swapFreeBytes),
          freeBytes: parsed.swapFreeBytes,
          usedPercent: parsed.swapTotalBytes ? ((parsed.swapTotalBytes - parsed.swapFreeBytes) / parsed.swapTotalBytes) * 100 : 0,
          source: '/proc/meminfo'
        };
      return { memory, swap };
    } catch (error) {
      const reason = fileUnavailableReason(error);
      return { memory: unavailable(reason), swap: unavailable(reason) };
    }
  }

  function loadSection() {
    try {
      const values = osModule.loadavg();
      if (!Array.isArray(values) || values.length < 3 || values.some(value => !Number.isFinite(value))) {
        return unavailable('source_unavailable');
      }
      return { available: true, one: values[0], five: values[1], fifteen: values[2], source: 'os.loadavg()' };
    } catch (error) {
      return unavailable('source_unavailable');
    }
  }

  function storageSection() {
    try {
      const mounts = parseMounts(readFile('/proc/self/mounts'));
      const eligible = mounts.slice(0, MAX_MOUNTS);
      const filesystems = [];
      let unavailableMounts = 0;
      for (const mount of eligible) {
        try {
          const stats = fsModule.statfsSync(mount.mountPoint);
          const blockSize = Number(stats.bsize || stats.frsize || 0);
          const blocks = Number(stats.blocks || 0);
          const freeBlocks = Number(stats.bfree || 0);
          const availableBlocks = Number(stats.bavail ?? stats.bfree ?? 0);
          const totalBytes = blocks * blockSize;
          const usedBytes = Math.max(0, (blocks - freeBlocks) * blockSize);
          const availableBytes = Math.max(0, availableBlocks * blockSize);
          const inodeTotal = Number(stats.files || 0);
          const inodeFree = Number(stats.ffree || 0);
          if (!Number.isFinite(totalBytes) || totalBytes <= 0) continue;
          filesystems.push({
            mountPoint: mount.mountPoint, fileSystem: mount.fileSystem,
            totalBytes, usedBytes, availableBytes,
            usedPercent: (usedBytes / totalBytes) * 100,
            inodeTotal, inodeFree,
            inodeUsedPercent: inodeTotal ? ((inodeTotal - inodeFree) / inodeTotal) * 100 : null
          });
        } catch (error) { unavailableMounts++; }
      }
      if (!filesystems.length) return unavailable('source_unavailable');
      return {
        available: true, items: filesystems, truncated: mounts.length > MAX_MOUNTS, unavailableMounts,
        source: '/proc/self/mounts and statfs'
      };
    } catch (error) {
      return unavailable(fileUnavailableReason(error));
    }
  }

  function diskIoSection(sampledAt) {
    try {
      const devices = parseDiskStats(readFile('/proc/diskstats'));
      const elapsed = previousDiskIo ? (sampledAt - previousDiskIo.sampledAt) / 1000 : 0;
      const previous = previousDiskIo ? previousDiskIo.devices : new Map();
      const items = devices.slice(0, MAX_DEVICES).map(device => {
        const old = previous.get(device.name);
        const elapsedOk = elapsed > 0 && old &&
          device.readSectors >= old.readSectors && device.writtenSectors >= old.writtenSectors;
        return {
          device: device.name,
          readBytes: device.readSectors * 512,
          writtenBytes: device.writtenSectors * 512,
          readBytesPerSecond: elapsedOk ? ((device.readSectors - old.readSectors) * 512) / elapsed : null,
          writtenBytesPerSecond: elapsedOk ? ((device.writtenSectors - old.writtenSectors) * 512) / elapsed : null,
          readsCompleted: device.readsCompleted, writesCompleted: device.writesCompleted
        };
      });
      previousDiskIo = { sampledAt, devices: new Map(devices.map(item => [item.name, item])) };
      return { available: true, items, truncated: devices.length > MAX_DEVICES, source: '/proc/diskstats' };
    } catch (error) {
      return unavailable(fileUnavailableReason(error));
    }
  }

  function networkSection(sampledAt) {
    try {
      const interfaces = parseNetworkStats(readFile('/proc/net/dev'));
      const elapsed = previousNetwork ? (sampledAt - previousNetwork.sampledAt) / 1000 : 0;
      const previous = previousNetwork ? previousNetwork.interfaces : new Map();
      const items = interfaces.slice(0, MAX_DEVICES).map(current => {
        const old = previous.get(current.name);
        const elapsedOk = elapsed > 0 && old && current.rxBytes >= old.rxBytes && current.txBytes >= old.txBytes;
        return {
          ...current,
          rxBytesPerSecond: elapsedOk ? (current.rxBytes - old.rxBytes) / elapsed : null,
          txBytesPerSecond: elapsedOk ? (current.txBytes - old.txBytes) / elapsed : null
        };
      });
      previousNetwork = { sampledAt, interfaces: new Map(interfaces.map(item => [item.name, item])) };
      return { available: true, items, truncated: interfaces.length > MAX_DEVICES, source: '/proc/net/dev' };
    } catch (error) {
      return unavailable(fileUnavailableReason(error));
    }
  }

  function portsSection() {
    const tables = [
      ['/proc/net/tcp', 'tcp', 4], ['/proc/net/tcp6', 'tcp', 6],
      ['/proc/net/udp', 'udp', 4], ['/proc/net/udp6', 'udp', 6]
    ];
    let readable = 0, denied = false;
    const ports = [];
    for (const [file, protocol, family] of tables) {
      try {
        ports.push(...parseSocketTable(readFile(file), protocol, family));
        readable++;
      } catch (error) {
        if (error.code === 'EACCES' || error.code === 'EPERM') denied = true;
        else if (error.code !== 'ENOENT') throw error;
      }
    }
    if (!readable) return unavailable(denied ? 'permission_denied' : 'proc_unavailable');
    const sorted = ports.sort((a, b) => a.port - b.port || a.protocol.localeCompare(b.protocol) || a.family.localeCompare(b.family));
    return { available: true, items: sorted.slice(0, MAX_PORTS), truncated: sorted.length > MAX_PORTS, source: '/proc/net/{tcp,tcp6,udp,udp6}' };
  }

  async function failedServicesSection() {
    let result;
    try {
      result = await run('systemctl', [
        'list-units', '--failed', '--type=service', '--no-legend', '--plain',
        '--no-pager', '--no-ask-password'
      ], { timeoutMs: 5000, maxOutput: 256 * 1024 });
    } catch (error) {
      return unavailable(commandUnavailable(error, '', 'systemctl_missing', 'systemd_unavailable'));
    }
    if (result.code !== 0) {
      return unavailable(commandUnavailable(null, result.stderr, 'systemctl_missing', 'systemd_unavailable'));
    }
    return { available: true, items: parseFailedServices(result.stdout), source: 'systemctl' };
  }

  function healthSection(sections, failedServices) {
    const issues = [];
    const cpuUsage = sections.cpu.available ? sections.cpu.usagePercent : null;
    if (cpuUsage != null && cpuUsage >= 90) issues.push({ key: 'high_cpu', level: 'warning' });
    if (sections.memory.available && sections.memory.usedPercent >= 90) {
      issues.push({ key: 'high_memory', level: sections.memory.usedPercent >= 95 ? 'critical' : 'warning' });
    }
    if (sections.storage.available) {
      const root = sections.storage.items.find(item => item.mountPoint === '/');
      if (root && root.usedPercent >= 90) issues.push({ key: 'root_disk', level: root.usedPercent >= 95 ? 'critical' : 'warning' });
    }
    if (failedServices.available && failedServices.items.length) {
      issues.push({ key: 'failed_services', level: 'warning', count: failedServices.items.length });
    }
    const availableCoreSections = [
      sections.cpu.available, sections.memory.available, sections.storage.available,
      failedServices.available
    ].filter(Boolean).length;
    const state = issues.some(item => item.level === 'critical') ? 'critical'
      : issues.length ? 'warning'
        : availableCoreSections === 4 ? 'healthy'
          : availableCoreSections ? 'partial' : 'unknown';
    return { available: state !== 'unknown', state, issues, source: 'threshold_summary' };
  }

  async function status() {
    await guardEnabled();
    return platform === 'linux'
      ? { available: true, reason: null, refreshIntervalSeconds: 15 }
      : { available: false, reason: 'linux_required' };
  }

  async function overview() {
    await guardEnabled();
    if (platform !== 'linux') return { available: false, reason: 'linux_required' };
    const sampledAt = clock();
    const memory = memorySections();
    const sections = {
      cpu: cpuSection(sampledAt),
      memory: memory.memory,
      swap: memory.swap,
      loadAverage: loadSection(),
      storage: storageSection(),
      diskIo: diskIoSection(sampledAt),
      network: networkSection(sampledAt),
      listeningPorts: portsSection()
    };
    const failedServices = await failedServicesSection();
    return {
      available: true,
      sampledAt: new Date(sampledAt).toISOString(),
      mode: 'snapshot',
      refreshIntervalSeconds: 15,
      sections,
      failedServices,
      health: healthSection(sections, failedServices)
    };
  }

  async function logs(source, requestedLines = 100) {
    await guardEnabled();
    if (!LOG_SOURCES.has(source)) fail(400, 'sumber log tidak valid', 'err.diagnostics_log_source_invalid');
    const parsedLines = Number(requestedLines);
    const lines = Number.isInteger(parsedLines) ? Math.max(1, Math.min(MAX_LOG_LINES, parsedLines)) : 100;
    const since = source === 'events' ? '1 hour ago' : '7 days ago';
    const args = ['--no-pager', '--output=json', '--utc', '--lines=' + lines, '--since=' + since];
    if (source === 'kernel') args.push('-k');
    if (source === 'boot') args.push('-b');
    let result;
    try {
      result = await run('journalctl', args, { timeoutMs: 10_000, maxOutput: 512 * 1024 });
    } catch (error) {
      return {
        ...unavailable(commandUnavailable(error, '', 'journal_unavailable', 'journal_unavailable')),
        source, sampledAt: new Date(clock()).toISOString(), mode: 'snapshot', items: []
      };
    }
    if (result.code !== 0) {
      if (/no journal files were found|no entries/i.test(String(result.stderr || ''))) {
        return { available: true, source, sampledAt: new Date(clock()).toISOString(), mode: 'snapshot', range: source === 'events' ? '1h' : '7d', items: [] };
      }
      const reason = commandUnavailable(null, result.stderr, 'journal_unavailable', 'journal_unavailable');
      return {
        ...unavailable(reason), source,
        sampledAt: new Date(clock()).toISOString(), mode: 'snapshot', items: []
      };
    }
    return {
      available: true, source, sampledAt: new Date(clock()).toISOString(),
      mode: 'snapshot', range: source === 'events' ? '1h' : '7d',
      items: parseJournalOutput(result.stdout).slice(-lines)
    };
  }

  return { status, overview, logs };
}

module.exports = {
  MAX_LOG_LINES, createSystemDiagnostics, decodeAddress, parseDiskStats,
  parseFailedServices, parseJournalOutput, parseMeminfo, parseMounts,
  parseNetworkStats, parseSocketTable, readCpuCounters, sanitizeLogMessage
};
