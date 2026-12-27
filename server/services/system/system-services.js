'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { runProcess } = require('./firewall/process-runner');

const SERVICE_UNIT_RE = /^(?:[A-Za-z0-9_.@:-]|\\x[0-9a-fA-F]{2})+\.service$/;
const CUSTOM_NAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,47}[a-z0-9])?$/;
const USER_RE = /^[A-Za-z_][A-Za-z0-9_.-]{0,31}\$?$/;
const ACTIONS = new Set(['start', 'stop', 'restart', 'enable', 'disable']);
const DESTRUCTIVE_ACTIONS = new Set(['stop', 'restart', 'disable']);
const PROTECTED_UNITS = new Set([
  'dbus.service', 'firewalld.service', 'networking.service', 'networkmanager.service',
  'nftables.service', 'polkit.service', 'rhpanel.service', 'sshd.service',
  'ssh.service', 'systemd-logind.service', 'systemd-networkd.service',
  'systemd-resolved.service', 'ufw.service'
]);
const DETAIL_PROPERTIES = [
  'Id', 'Description', 'LoadState', 'ActiveState', 'SubState', 'UnitFileState',
  'FragmentPath', 'Type', 'MainPID', 'Requires', 'Wants', 'After', 'Before',
  'Conflicts', 'Requisite', 'PartOf'
];
const MAX_PREVIEWS = 100;
const PREVIEW_TTL_MS = 60_000;

function parseProperties(text) {
  const props = {};
  for (const line of String(text || '').split(/\r?\n/)) {
    const at = line.indexOf('=');
    if (at < 1) continue;
    props[line.slice(0, at)] = line.slice(at + 1);
  }
  return props;
}

function parseListUnits(text) {
  const units = new Map();
  for (const sourceLine of String(text || '').split(/\r?\n/)) {
    const line = sourceLine.trim().replace(/^[●○]\s*/, '');
    const match = line.match(/^(\S+)\s+(\S+)\s+(\S+)\s+(\S+)(?:\s+(.*))?$/);
    if (!match || !match[1].endsWith('.service') || !SERVICE_UNIT_RE.test(match[1])) continue;
    units.set(match[1], {
      unit: match[1], loadState: match[2], state: match[3],
      subState: match[4], description: match[5] || ''
    });
  }
  return units;
}

function parseUnitFiles(text) {
  const states = new Map();
  for (const sourceLine of String(text || '').split(/\r?\n/)) {
    const line = sourceLine.trim();
    const match = line.match(/^(\S+)\s+(\S+)/);
    if (match && match[1].endsWith('.service') && SERVICE_UNIT_RE.test(match[1])) {
      states.set(match[1], match[2]);
    }
  }
  return states;
}

function createSystemServices({
  HttpError, run = runProcess, platform = process.platform,
  getEuid = process.geteuid, isDeveloperEnabled = async () => true,
  readCgroup = () => fs.readFileSync('/proc/self/cgroup', 'utf8'),
  fsModule = fs, pathModule = path, unitDirectory = '/etc/systemd/system',
  readPasswd = () => fs.promises.readFile('/etc/passwd', 'utf8'),
  nodePath = process.execPath, clock = Date.now, randomBytes = crypto.randomBytes,
  audit = () => {}
}) {
  const previews = new Map();

  const fail = (status, message, code, params) => {
    throw new HttpError(status, message, code, params);
  };

  async function guardEnabled() {
    if (!await isDeveloperEnabled()) {
      fail(403, 'Opsi Pengembang belum diaktifkan', 'err.developer_disabled');
    }
  }

  function guardRoot() {
    if (typeof getEuid !== 'function' || getEuid() !== 0) {
      fail(403, 'akses root diperlukan untuk mengelola systemd', 'err.services_root_required');
    }
  }

  function commandError(result, operation, unit) {
    const stderr = String(result.stderr || '');
    const context = { operation, unit: unit || null };
    if (/not found|could not be found|not loaded|no such file/i.test(stderr)) {
      return new HttpError(404, 'service tidak ditemukan', 'err.services_unit_missing', context);
    }
    if (/permission denied|access denied|not authorized|authentication is required|interactive authentication/i.test(stderr)) {
      return new HttpError(403, 'izin untuk mengelola service ditolak', 'err.services_permission', context);
    }
    return new HttpError(500, 'operasi systemd gagal', 'err.services_operation_failed', context);
  }

  async function invoke(command, args, { timeoutMs = 10_000, maxOutput = 1024 * 1024, operation, unit } = {}) {
    let result;
    try {
      result = await run(command, args, { timeoutMs, maxOutput });
    } catch (error) {
      if (error.code === 'ENOENT') {
        fail(501, 'systemd atau journalctl tidak tersedia', 'err.services_unsupported');
      }
      if (error.code === 'TIMEOUT' || error.code === 'OUTPUT_LIMIT') {
        fail(503, 'perintah systemd melewati batas aman', 'err.services_operation_failed', { operation, unit });
      }
      throw error;
    }
    if (result.code !== 0) throw commandError(result, operation, unit);
    return result;
  }

  async function status() {
    await guardEnabled();
    if (platform !== 'linux') return { available: false, reason: 'linux_required' };
    let client;
    try {
      client = await run('systemctl', ['--version'], { timeoutMs: 5000, maxOutput: 16 * 1024 });
    } catch (error) {
      if (error.code === 'ENOENT') return { available: false, reason: 'systemctl_missing' };
      if (error.code === 'TIMEOUT' || error.code === 'OUTPUT_LIMIT') return { available: false, reason: 'systemd_unavailable' };
      throw error;
    }
    if (client.code !== 0) return { available: false, reason: 'systemctl_missing' };
    const clientVersion = String(client.stdout || '').match(/^systemd\s+(\d+)/m);
    if (!clientVersion) return { available: false, reason: 'systemctl_missing' };

    let manager;
    try {
      manager = await run('systemctl', ['show', '--property=Version', '--no-pager'], {
        timeoutMs: 5000, maxOutput: 16 * 1024
      });
    } catch (error) {
      if (error.code === 'ENOENT') return { available: false, reason: 'systemctl_missing' };
      if (error.code === 'TIMEOUT' || error.code === 'OUTPUT_LIMIT') return { available: false, reason: 'systemd_unavailable' };
      throw error;
    }
    const managerVersion = String(manager.stdout || '').trim().match(/^(?:Version=)?([0-9][0-9A-Za-z.+~_-]*)$/);
    if (manager.code !== 0 || !managerVersion) {
      return { available: false, reason: 'systemd_unavailable' };
    }
    return {
      available: true, reason: null,
      systemdVersion: managerVersion[1], clientVersion: Number(clientVersion[1]), nodePath
    };
  }

  async function ensureAvailable() {
    const result = await status();
    if (!result.available) {
      fail(501, 'systemd tidak tersedia pada sistem ini', 'err.services_unsupported', { reason: result.reason });
    }
    return result;
  }

  function validateUnit(unit) {
    if (typeof unit !== 'string' || !SERVICE_UNIT_RE.test(unit) || unit.length > 255) {
      fail(400, 'nama service tidak valid', 'err.services_unit_invalid');
    }
    return unit;
  }

  function currentUnit() {
    try {
      const lines = String(readCgroup()).split(/\r?\n/);
      for (const line of lines) {
        const match = line.match(/(?:^|\/)([^/]+\.service)(?:\/|$)/);
        if (match && SERVICE_UNIT_RE.test(match[1])) return match[1];
      }
    } catch (error) { /* cgroup may be unavailable outside systemd */ }
    return null;
  }

  function isProtected(unit) {
    return PROTECTED_UNITS.has(unit.toLowerCase()) || currentUnit() === unit;
  }

  function publicUnit(unit, loaded = {}, unitFileState = 'unknown') {
    const state = ['active', 'failed'].includes(loaded.state) ? loaded.state : 'inactive';
    return {
      unit, description: loaded.description || unit,
      state, subState: loaded.subState || 'dead',
      unitFileState,
      enabled: unitFileState === 'enabled' || unitFileState === 'enabled-runtime',
      protected: isProtected(unit)
    };
  }

  async function list(query = '') {
    await guardEnabled();
    await ensureAvailable();
    const [loadedResult, filesResult] = await Promise.all([
      invoke('systemctl', ['list-units', '--all', '--type=service', '--no-legend', '--plain', '--no-pager', '--no-ask-password'], { operation: 'list' }),
      invoke('systemctl', ['list-unit-files', '--type=service', '--no-legend', '--no-pager', '--no-ask-password'], { operation: 'list' })
    ]);
    const loaded = parseListUnits(loadedResult.stdout);
    const files = parseUnitFiles(filesResult.stdout);
    const names = new Set([...loaded.keys(), ...files.keys()]);
    const needle = typeof query === 'string' ? query.trim().slice(0, 100).toLowerCase() : '';
    const items = [...names].sort().map(unit => publicUnit(unit, loaded.get(unit), files.get(unit) || 'unknown'))
      .filter(item => !needle || (item.unit + ' ' + item.description).toLowerCase().includes(needle));
    return { items: items.slice(0, 500), total: items.length, truncated: items.length > 500 };
  }

  async function detail(unit) {
    await guardEnabled();
    unit = validateUnit(unit);
    await ensureAvailable();
    const result = await invoke('systemctl', [
      'show', '--no-pager', '--property=' + DETAIL_PROPERTIES.join(','), unit
    ], { operation: 'show', unit });
    const props = parseProperties(result.stdout);
    if (props.LoadState === 'not-found' || !props.Id) {
      fail(404, 'service tidak ditemukan', 'err.services_unit_missing', { unit });
    }
    const canonicalUnit = props.Id || unit;
    const runningUnit = currentUnit();
    return {
      unit: canonicalUnit,
      description: props.Description || canonicalUnit,
      loadState: props.LoadState || 'unknown',
      state: ['active', 'failed'].includes(props.ActiveState) ? props.ActiveState : 'inactive',
      subState: props.SubState || 'unknown',
      unitFileState: props.UnitFileState || 'unknown',
      enabled: props.UnitFileState === 'enabled' || props.UnitFileState === 'enabled-runtime',
      fragmentPath: props.FragmentPath || '',
      type: props.Type || '',
      mainPid: /^\d+$/.test(props.MainPID || '') ? Number(props.MainPID) : 0,
      dependencies: {
        requires: (props.Requires || '').split(/\s+/).filter(Boolean),
        wants: (props.Wants || '').split(/\s+/).filter(Boolean),
        after: (props.After || '').split(/\s+/).filter(Boolean),
        before: (props.Before || '').split(/\s+/).filter(Boolean),
        conflicts: (props.Conflicts || '').split(/\s+/).filter(Boolean),
        requisite: (props.Requisite || '').split(/\s+/).filter(Boolean),
        partOf: (props.PartOf || '').split(/\s+/).filter(Boolean)
      },
      protected: isProtected(unit) || isProtected(canonicalUnit),
      currentUnit: runningUnit === unit || runningUnit === canonicalUnit
    };
  }

  async function logs(unit, requestedLines = 100) {
    await guardEnabled();
    unit = validateUnit(unit);
    await ensureAvailable();
    const lines = Number.isInteger(Number(requestedLines)) ? Math.max(1, Math.min(200, Number(requestedLines))) : 100;
    let result;
    try {
      result = await run('journalctl', [
        '--no-pager', '--output=short-iso', '--lines=' + lines, '--unit=' + unit
      ], { timeoutMs: 10_000, maxOutput: 256 * 1024 });
    } catch (error) {
      if (error.code === 'ENOENT') {
        fail(501, 'journalctl tidak tersedia', 'err.services_journal_unavailable');
      }
      if (error.code === 'TIMEOUT' || error.code === 'OUTPUT_LIMIT') {
        fail(503, 'journalctl melewati batas aman', 'err.services_operation_failed', { operation: 'logs', unit });
      }
      throw error;
    }
    if (result.code !== 0) throw commandError(result, 'logs', unit);
    const output = String(result.stdout || '').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');
    return { unit, lines, output };
  }

  async function action(unit, operation, confirmation) {
    await guardEnabled();
    unit = validateUnit(unit);
    if (!ACTIONS.has(operation)) fail(400, 'aksi service tidak valid', 'err.services_action_invalid');
    await ensureAvailable();
    guardRoot();
    const current = await detail(unit);
    const protectedUnit = current.protected;
    if (protectedUnit && DESTRUCTIVE_ACTIONS.has(operation) && confirmation !== unit) {
      fail(409, 'konfirmasi kritis harus sama dengan nama service', 'err.services_critical_confirmation', { unit });
    }
    const args = ['--no-ask-password'];
    if (operation === 'disable' && current.unitFileState === 'enabled-runtime') args.push('--runtime');
    args.push(operation, unit);
    await invoke('systemctl', args, { operation, unit, timeoutMs: 120_000 });
    audit({ action: 'service.' + operation, unit, result: 'success', critical: protectedUnit });
    return { action: operation, service: await detail(unit) };
  }

  async function daemonReload() {
    await guardEnabled();
    await ensureAvailable();
    guardRoot();
    await invoke('systemctl', ['--no-ask-password', 'daemon-reload'], { operation: 'daemon-reload', timeoutMs: 30_000 });
    audit({ action: 'service.daemon-reload', result: 'success' });
    return { reloaded: true };
  }

  function escapeUnitValue(value) {
    return '"' + value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/%/g, '%%').replace(/\$/g, () => '$$') + '"';
  }

  function validAbsolutePath(value, field) {
    if (typeof value !== 'string' || value.length > 4096 || !pathModule.isAbsolute(value) ||
        /[\0\r\n]/.test(value)) {
      fail(400, 'path template service tidak valid', 'err.services_custom_invalid', { field });
    }
    return pathModule.resolve(value);
  }

  async function validateNodeTemplate(input) {
    if (!input || typeof input !== 'object' || input.template !== 'node') {
      fail(400, 'template service tidak didukung', 'err.services_custom_invalid', { field: 'template' });
    }
    if (typeof input.name !== 'string' || !CUSTOM_NAME_RE.test(input.name)) {
      fail(400, 'nama service custom tidak valid', 'err.services_custom_invalid', { field: 'name' });
    }
    if (typeof input.user !== 'string' || !USER_RE.test(input.user)) {
      fail(400, 'user service tidak valid', 'err.services_custom_invalid', { field: 'user' });
    }
    let passwd;
    try { passwd = await readPasswd(); }
    catch (error) {
      fail(503, 'daftar akun sistem tidak dapat dibaca', 'err.services_accounts_unavailable');
    }
    const account = String(passwd).split(/\r?\n/).map(line => line.split(':'))
      .find(parts => parts[0] === input.user && /^\d+$/.test(parts[2] || ''));
    if (!account || Number(account[2]) === 0) {
      fail(400, 'service harus memakai akun sistem non-root yang tersedia', 'err.services_custom_invalid', { field: 'user' });
    }
    const workDir = validAbsolutePath(input.workingDirectory, 'workingDirectory');
    const scriptPath = validAbsolutePath(input.scriptPath, 'scriptPath');
    const executable = validAbsolutePath(input.nodePath || nodePath, 'nodePath');
    if (!['.js', '.cjs', '.mjs'].includes(pathModule.extname(scriptPath).toLowerCase())) {
      fail(400, 'entrypoint harus berupa file JavaScript', 'err.services_custom_invalid', { field: 'scriptPath' });
    }
    try {
      const [workStat, scriptStat, nodeStat] = await Promise.all([
        fsModule.promises.stat(workDir), fsModule.promises.stat(scriptPath), fsModule.promises.stat(executable)
      ]);
      if (!workStat.isDirectory()) fail(400, 'working directory bukan folder', 'err.services_custom_invalid', { field: 'workingDirectory' });
      if (!scriptStat.isFile()) fail(400, 'entrypoint bukan file', 'err.services_custom_invalid', { field: 'scriptPath' });
      if (!nodeStat.isFile()) fail(400, 'runtime Node.js bukan file', 'err.services_custom_invalid', { field: 'nodePath' });
      await fsModule.promises.access(executable, fs.constants.X_OK);
    } catch (error) {
      if (error instanceof HttpError) throw error;
      if (error.code === 'ENOENT' || error.code === 'EACCES' || error.code === 'EPERM') {
        fail(400, 'path template service tidak ditemukan atau tidak dapat diakses', 'err.services_custom_invalid');
      }
      throw error;
    }
    const unit = 'rhpanel-custom-' + input.name + '.service';
    const content = [
      '[Unit]',
      'Description=RHpanel Node.js service ' + input.name,
      'After=network-online.target',
      'Wants=network-online.target',
      '',
      '[Service]',
      'Type=simple',
      'User=' + input.user,
      'WorkingDirectory=' + escapeUnitValue(workDir),
      'ExecStart=' + escapeUnitValue(executable) + ' ' + escapeUnitValue(scriptPath),
      'Restart=on-failure',
      'RestartSec=5s',
      'NoNewPrivileges=yes',
      'PrivateTmp=yes',
      'ProtectSystem=full',
      'UMask=0077',
      '',
      '[Install]',
      'WantedBy=multi-user.target',
      ''
    ].join('\n');
    return { name: input.name, unit, content };
  }

  function prunePreviews() {
    const now = clock();
    for (const [id, item] of previews) if (item.expiresAt <= now) previews.delete(id);
    while (previews.size >= MAX_PREVIEWS) previews.delete(previews.keys().next().value);
  }

  async function previewCustomUnit(input) {
    await guardEnabled();
    await ensureAvailable();
    guardRoot();
    const custom = await validateNodeTemplate(input);
    const file = pathModule.join(unitDirectory, custom.unit);
    try {
      await fsModule.promises.access(file);
      fail(409, 'unit service sudah ada', 'err.services_unit_exists', { unit: custom.unit });
    } catch (error) {
      if (error instanceof HttpError) throw error;
      if (error.code !== 'ENOENT') throw error;
    }
    prunePreviews();
    const previewId = randomBytes(16).toString('hex');
    const expiresAt = clock() + PREVIEW_TTL_MS;
    previews.set(previewId, { ...custom, expiresAt });
    return { previewId, unit: custom.unit, content: custom.content, expiresAt, risk: 'high' };
  }

  async function createCustomUnit(previewId) {
    await guardEnabled();
    await ensureAvailable();
    guardRoot();
    if (typeof previewId !== 'string' || !/^[a-f0-9]{32}$/.test(previewId)) {
      fail(400, 'preview service tidak valid', 'err.services_preview_expired');
    }
    const preview = previews.get(previewId);
    previews.delete(previewId);
    if (!preview || preview.expiresAt <= clock()) {
      fail(409, 'preview service tidak ditemukan atau kedaluwarsa', 'err.services_preview_expired');
    }
    const file = pathModule.join(unitDirectory, preview.unit);
    let created = false;
    try {
      const handle = await fsModule.promises.open(file, 'wx', 0o644);
      created = true;
      try {
        await handle.writeFile(preview.content, 'utf8');
        await handle.sync();
      } finally {
        await handle.close();
      }
      await invoke('systemctl', ['--no-ask-password', 'daemon-reload'], { operation: 'daemon-reload', timeoutMs: 30_000 });
    } catch (error) {
      if (error.code === 'EEXIST') {
        fail(409, 'unit service sudah ada', 'err.services_unit_exists', { unit: preview.unit });
      }
      if (!created) throw error;
      try {
        await fsModule.promises.unlink(file);
        await invoke('systemctl', ['--no-ask-password', 'daemon-reload'], { operation: 'daemon-reload', timeoutMs: 30_000 });
      } catch (recoveryError) {
        fail(500, 'gagal memulihkan file unit setelah reload systemd gagal', 'err.services_rollback_failed', {
          unit: preview.unit
        });
      }
      throw error;
    }
    audit({ action: 'service.create', unit: preview.unit, result: 'success', template: 'node' });
    return { created: true, unit: preview.unit, enabled: false, active: false };
  }

  return { status, list, detail, logs, action, daemonReload, previewCustomUnit, createCustomUnit };
}

module.exports = {
  ACTIONS, CUSTOM_NAME_RE, SERVICE_UNIT_RE, createSystemServices,
  parseListUnits, parseUnitFiles, parseProperties
};
