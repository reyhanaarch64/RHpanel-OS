'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { HttpError } = require('./lib/errors');
const {
  createSystemDiagnostics, decodeAddress, parseDiskStats, parseFailedServices,
  parseJournalOutput, parseMeminfo, parseMounts, parseNetworkStats,
  parseSocketTable, readCpuCounters, sanitizeLogMessage
} = require('./services/system/diagnostics');

test('system parsers read memory, CPU, mounts, disk I/O, and network counters', () => {
  const memory = parseMeminfo([
    'MemTotal: 8192 kB', 'MemAvailable: 4096 kB', 'SwapTotal: 1024 kB', 'SwapFree: 512 kB'
  ].join('\n'));
  assert.deepEqual(memory, {
    totalBytes: 8 * 1024 * 1024, availableBytes: 4 * 1024 * 1024,
    swapTotalBytes: 1024 * 1024, swapFreeBytes: 512 * 1024
  });
  assert.deepEqual(readCpuCounters('cpu  100 10 20 70 5 0 0 0 50 10\n'), { total: 205, idle: 75 });
  assert.deepEqual(parseMounts('root / ext4 rw 0 0\nproc /proc proc rw 0 0\n/dev/data /mnt/data\\040disk xfs rw 0 0\n'), [
    { mountPoint: '/', fileSystem: 'ext4' }, { mountPoint: '/mnt/data disk', fileSystem: 'xfs' }
  ]);
  assert.deepEqual(parseDiskStats('8 0 sda 12 0 30 0 14 0 50 0 0 0 0\n')[0], {
    name: 'sda', readSectors: 30, writtenSectors: 50, readsCompleted: 12, writesCompleted: 14
  });
  assert.deepEqual(parseNetworkStats('Inter-| Receive | Transmit\n face |bytes packets errs drop fifo frame compressed multicast|bytes packets errs drop fifo colls carrier compressed\neth0: 100 2 0 1 0 0 0 0 200 3 0 0 0 0 0 0\n')[0], {
    name: 'eth0', rxBytes: 100, rxPackets: 2, rxErrors: 0, rxDrops: 1,
    txBytes: 200, txPackets: 3, txErrors: 0, txDrops: 0
  });
});

test('socket and failed-service parsers keep only listening TCP and bound UDP entries', () => {
  assert.equal(decodeAddress('0100007F', 4), '127.0.0.1');
  assert.equal(decodeAddress('00000000000000000000000001000000', 6), '::1');
  const ports = parseSocketTable([
    ' sl local_address rem_address st tx_queue rx_queue tr tm->when retrnsmt uid timeout inode',
    ' 0: 0100007F:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000 1000 0 111',
    ' 1: 0100007F:1F91 00000000:0000 01 00000000:00000000 00:00000000 00000000 1000 0 112'
  ].join('\n'), 'tcp', 4);
  assert.deepEqual(ports, [{ protocol: 'tcp', family: 'IPv4', address: '127.0.0.1', port: 8080 }]);
  assert.deepEqual(parseFailedServices('● demo.service loaded failed failed Demo failed service\n'), [{
    unit: 'demo.service', loadState: 'loaded', activeState: 'failed',
    subState: 'failed', description: 'Demo failed service'
  }]);
});

test('journal output removes controls and redacts credentials and recognized tokens', () => {
  const message = sanitizeLogMessage('token=\"sensitive-value\" access_token=abc Authorization: Bearer xyz ghp_abcdefghijklmnopqrstuvwxyz123456');
  assert.equal(message, 'token=\"[REDACTED]\" access_token=[REDACTED] Authorization: Bearer [REDACTED] [REDACTED]');
  const entries = parseJournalOutput(JSON.stringify({
    __REALTIME_TIMESTAMP: '1766800000000000', PRIORITY: '3',
    _SYSTEMD_UNIT: 'demo.service', MESSAGE: 'password=hunter2'
  }));
  assert.equal(entries.length, 1);
  assert.equal(entries[0].unit, 'demo.service');
  assert.equal(entries[0].message, 'password=[REDACTED]');
  assert.ok(entries[0].timestamp);
});

test('diagnostics snapshots are read-only and calculate CPU, disk, and network rates', async () => {
  let sampledAt = 1000;
  let sample = {
    cpu: 'cpu 100 0 50 850 0 0 0 0\n',
    disk: '8 0 sda 10 0 100 0 10 0 200 0 0 0 0\n',
    network: 'Inter-| Receive | Transmit\n face |bytes packets errs drop fifo frame compressed multicast|bytes packets errs drop fifo colls carrier compressed\neth0: 1000 2 0 0 0 0 0 0 2000 3 0 0 0 0 0 0\n'
  };
  const fixtures = {
    '/proc/meminfo': 'MemTotal: 8192 kB\nMemAvailable: 4096 kB\nSwapTotal: 1024 kB\nSwapFree: 512 kB\n',
    '/proc/self/mounts': 'root / ext4 rw 0 0\n/dev/bad /mnt/unreadable ext4 rw 0 0\n',
    '/proc/net/tcp': 'sl local_address rem_address st\n 0: 0100007F:1F90 00000000:0000 0A\n',
    '/proc/net/tcp6': 'sl local_address rem_address st\n',
    '/proc/net/udp': 'sl local_address rem_address st\n',
    '/proc/net/udp6': 'sl local_address rem_address st\n'
  };
  const fsModule = {
    readFileSync(file) {
      if (file === '/proc/stat') return sample.cpu;
      if (file === '/proc/diskstats') return sample.disk;
      if (file === '/proc/net/dev') return sample.network;
      if (Object.hasOwn(fixtures, file)) return fixtures[file];
      throw Object.assign(new Error('missing'), { code: 'ENOENT' });
    },
    statfsSync: mountPoint => {
      if (mountPoint === '/mnt/unreadable') throw Object.assign(new Error('denied'), { code: 'EACCES' });
      return { bsize: 4096, blocks: 1000, bfree: 400, bavail: 350, files: 100, ffree: 40 };
    }
  };
  const manager = createSystemDiagnostics({
    HttpError, fsModule, osModule: { cpus: () => [{}, {}], loadavg: () => [0.1, 0.2, 0.3] },
    clock: () => sampledAt,
    run: async (command, args) => command === 'systemctl'
      ? { code: 0, stdout: 'demo.service loaded failed failed Demo service\n', stderr: '' }
      : { code: 0, stdout: '', stderr: '' }
  });
  const first = await manager.overview();
  assert.equal(first.available, true);
  assert.equal(first.mode, 'snapshot');
  assert.equal(first.sections.cpu.usagePercent, null);
  assert.equal(first.sections.diskIo.items[0].readBytesPerSecond, null);
  assert.equal(first.health.state, 'warning');

  sampledAt = 2000;
  sample = {
    cpu: 'cpu 200 0 100 1000 0 0 0 0\n',
    disk: '8 0 sda 20 0 110 0 20 0 220 0 0 0 0\n',
    network: 'Inter-| Receive | Transmit\n face |bytes packets errs drop fifo frame compressed multicast|bytes packets errs drop fifo colls carrier compressed\neth0: 1200 3 0 0 0 0 0 0 2400 4 0 0 0 0 0 0\n'
  };
  const second = await manager.overview();
  assert.equal(second.sections.cpu.usagePercent, 50);
  assert.equal(second.sections.diskIo.items[0].readBytesPerSecond, 10 * 512);
  assert.equal(second.sections.network.items[0].rxBytesPerSecond, 200);
  assert.equal(second.sections.storage.items[0].mountPoint, '/');
  assert.equal(second.sections.storage.unavailableMounts, 1);
  assert.equal(second.failedServices.items[0].unit, 'demo.service');
});

test('diagnostics reports unsupported platforms and respects the developer toggle', async () => {
  const unsupported = createSystemDiagnostics({ HttpError, platform: 'win32' });
  assert.deepEqual(await unsupported.status(), { available: false, reason: 'linux_required' });
  assert.deepEqual(await unsupported.overview(), { available: false, reason: 'linux_required' });

  const disabled = createSystemDiagnostics({ HttpError, isDeveloperEnabled: async () => false });
  await assert.rejects(disabled.overview(), error => error.code === 'err.developer_disabled');
  await assert.rejects(disabled.logs('events'), error => error.code === 'err.developer_disabled');
});

test('journal requests use bounded snapshots and distinguish unavailable sources', async () => {
  const calls = [];
  const manager = createSystemDiagnostics({
    HttpError, isDeveloperEnabled: async () => true,
    run: async (command, args, options) => {
      calls.push({ command, args, options });
      return { code: 0, stdout: JSON.stringify({ MESSAGE: 'event' }) + '\n', stderr: '' };
    }
  });
  const result = await manager.logs('events', 10000);
  assert.equal(result.available, true);
  assert.equal(result.mode, 'snapshot');
  assert.equal(result.range, '1h');
  assert.equal(calls[0].args.includes('--since=1 hour ago'), true);
  assert.equal(calls[0].args.includes('--lines=200'), true);
  assert.equal(calls[0].options.maxOutput, 512 * 1024);
  await manager.logs('kernel', 5);
  await manager.logs('boot', 5);
  assert.ok(calls[1].args.includes('-k'));
  assert.ok(calls[2].args.includes('-b'));
  await assert.rejects(manager.logs('arbitrary'), error => error.code === 'err.diagnostics_log_source_invalid');

  const missing = createSystemDiagnostics({
    HttpError, run: async () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }); }
  });
  const unavailable = await missing.logs('kernel');
  assert.equal(unavailable.available, false);
  assert.equal(unavailable.reason, 'journal_unavailable');
  assert.equal(unavailable.source, 'kernel');
  assert.equal(unavailable.mode, 'snapshot');
  assert.deepEqual(unavailable.items, []);

  const restricted = createSystemDiagnostics({
    HttpError, run: async () => ({
      code: 1, stdout: '', stderr: 'dmesg: read kernel buffer failed: Operation not permitted'
    })
  });
  const denied = await restricted.logs('kernel');
  assert.equal(denied.available, false);
  assert.equal(denied.reason, 'permission_denied');
});
