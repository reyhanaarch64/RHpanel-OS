'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { HttpError } = require('./lib/errors');
const {
  createSystemConfiguration, parseFstabSwaps, parseManagedLimits,
  parseManagedSysctl, parseMeminfo, parseModules, parseProcLimits, parseSwapTable
} = require('./services/system/system-configuration');

function temporaryDirectory(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rhpanel-system-config-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function fixture(t, options = {}) {
  const dir = temporaryDirectory(t);
  const procRoot = path.join(dir, 'proc');
  fs.mkdirSync(path.join(procRoot, 'self'), { recursive: true });
  const dataDir = path.join(dir, 'data');
  const sysctlFile = path.join(dir, 'sysctl.d', '99-rhpanel.conf');
  const limitsFile = path.join(dir, 'limits.d', '99-rhpanel.conf');
  const fstabFile = path.join(dir, 'fstab');
  const hostnameFile = path.join(dir, 'hostname');
  const swapSource = path.join(dir, 'swapfile');
  fs.writeFileSync(swapSource, 'swap');
  fs.writeFileSync(fstabFile, swapSource + ' none swap sw 0 0\n');
  fs.writeFileSync(hostnameFile, 'old-host\n');
  fs.writeFileSync(path.join(procRoot, 'self/limits'), [
    'Limit                     Soft Limit           Hard Limit           Units',
    'Max open files            1024                 4096                 files',
    'Max processes             1000                 2000                 processes'
  ].join('\n'));
  fs.writeFileSync(path.join(procRoot, 'modules'), 'demo 4096 2 - Live 0xffffffffc0000000\n');
  const meminfoFile = path.join(procRoot, 'meminfo');
  let activeSwap = options.activeSwap !== false;
  let availableMemory = 1024 * 1024;
  const writeProcSwap = () => fs.writeFileSync(path.join(procRoot, 'swaps'), [
    'Filename Type Size Used Priority',
    activeSwap ? swapSource + ' file 8192 4096 -2' : ''
  ].filter(Boolean).join('\n') + '\n');
  const writeMeminfo = () => fs.writeFileSync(meminfoFile, [
    'MemTotal: 2097152 kB',
    'MemAvailable: ' + availableMemory + ' kB',
    'SwapTotal: 8192 kB',
    'SwapFree: ' + (activeSwap ? '4096' : '8192') + ' kB'
  ].join('\n') + '\n');
  writeProcSwap();
  writeMeminfo();

  const values = {
    'vm.swappiness': 60,
    'vm.vfs_cache_pressure': 100,
    'net.core.somaxconn': 4096
  };
  let hostname = 'old-host';
  let timezone = 'UTC';
  const calls = [];
  const run = async (command, args) => {
    calls.push({ command, args });
    if (command === 'sysctl' && args[0] === '-n') {
      return Object.hasOwn(values, args[1])
        ? { code: 0, stdout: String(values[args[1]]) + '\n', stderr: '' }
        : { code: 1, stdout: '', stderr: 'unknown key' };
    }
    if (command === 'sysctl' && args[0] === '-w') {
      const match = args[1].match(/^([^=]+)=(\d+)$/);
      if (!match || !Object.hasOwn(values, match[1])) return { code: 1, stdout: '', stderr: 'unknown key' };
      values[match[1]] = Number(match[2]);
      return { code: 0, stdout: args[1] + '\n', stderr: '' };
    }
    if (command === 'hostnamectl' && args[0] === 'set-hostname') {
      hostname = args[1];
      fs.writeFileSync(hostnameFile, hostname + '\n');
      return { code: 0, stdout: '', stderr: '' };
    }
    if (command === 'timedatectl' && args[0] === 'show') {
      return { code: 0, stdout: [
        'Timezone=' + timezone, 'NTP=yes', 'NTPSynchronized=yes', 'LocalRTC=no'
      ].join('\n'), stderr: '' };
    }
    if (command === 'timedatectl' && args[0] === 'list-timezones') {
      return { code: 0, stdout: 'UTC\nAsia/Jakarta\nAmerica/Los_Angeles\n', stderr: '' };
    }
    if (command === 'timedatectl' && args[0] === 'set-timezone') {
      timezone = args[1];
      return { code: 0, stdout: '', stderr: '' };
    }
    if (command === 'swapon' || command === 'swapoff') {
      activeSwap = command === 'swapon';
      writeProcSwap();
      writeMeminfo();
      return { code: 0, stdout: '', stderr: '' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };
  const osModule = {
    type: () => 'Linux', release: () => '6.1.0-test', arch: () => 'x64',
    hostname: () => hostname
  };
  const manager = createSystemConfiguration({
    dataDir, HttpError, fsModule: fs, osModule, run, procRoot, fstabFile, hostnameFile,
    sysctlFile, limitsFile, readPasswd: async () => 'root:x:0:0:root:/root:/bin/sh\napp:x:1001:1001::/home/app:/usr/sbin/nologin\n',
    getEuid: options.getEuid || (() => 0),
    isDeveloperEnabled: options.isDeveloperEnabled || (async () => true),
    platform: options.platform || 'linux',
    audit: options.audit || (() => {})
  });
  return {
    manager, dir, calls, values, sysctlFile, limitsFile, swapSource,
    setAvailableMemory(value) { availableMemory = value; writeMeminfo(); },
    getHostname: () => hostname, getTimezone: () => timezone,
    isSwapActive: () => activeSwap
  };
}

test('system configuration parsers bound swap, limits, modules, and managed settings', () => {
  assert.deepEqual(parseMeminfo('MemTotal: 100 kB\nMemAvailable: 50 kB\n'), {
    MemTotal: 102400, MemAvailable: 51200
  });
  assert.deepEqual(parseSwapTable(
    'Filename Type Size Used Priority\n/swap\\040one file 100 20 -2\n'
  ), [{ source: '/swap one', type: 'file', sizeBytes: 102400, usedBytes: 20480, priority: -2 }]);
  assert.deepEqual(parseFstabSwaps('/swapfile none swap sw 0 0\n/dev/vdb1 none ext4 defaults 0 0\n'), [
    { source: '/swapfile' }
  ]);
  assert.deepEqual(parseModules('demo 4096 2 other,third Live 0x0\n'), [{
    name: 'demo', sizeBytes: 4096, useCount: 2, dependencies: ['other', 'third'], state: 'Live'
  }]);
  assert.deepEqual(parseProcLimits([
    'Limit Soft Limit Hard Limit Units', 'Max open files 1024 4096 files'
  ].join('\n')), [{ name: 'Max open files', soft: '1024', hard: '4096', units: 'files' }]);
  assert.deepEqual(parseManagedSysctl('# Managed by RHpanel. Do not edit this file manually.\nvm.swappiness = 25\n'), {
    'vm.swappiness': 25
  });
  assert.deepEqual(parseManagedLimits('# Managed by RHpanel. Do not edit this file manually.\napp soft nofile 1024\n'), [
    { user: 'app', kind: 'soft', resource: 'nofile', value: '1024' }
  ]);
  assert.throws(() => parseManagedSysctl('# other owner\nvm.swappiness = 10\n'), { code: 'MANAGED_FILE_CONFLICT' });
  assert.throws(() => parseManagedLimits('# Managed by RHpanel. Do not edit this file manually.\napp soft exec 1\n'), {
    code: 'MANAGED_FILE_INVALID'
  });
});

test('system configuration overview returns bounded read-only host sections', async t => {
  const { manager } = fixture(t);
  const overview = await manager.overview();
  assert.equal(overview.available, true);
  assert.equal(overview.sections.kernel.release, '6.1.0-test');
  assert.equal(overview.sections.sysctl.items.find(item => item.key === 'vm.swappiness').activeValue, 60);
  assert.equal(overview.sections.limits.process[0].name, 'Max open files');
  assert.equal(overview.sections.swap.items[0].active, true);
  assert.equal(overview.sections.modules.items[0].name, 'demo');
  assert.equal(overview.sections.host.active, 'old-host');
  assert.equal(overview.sections.time.timezone, 'UTC');
});

test('sysctl changes are allowlisted, previewed, persisted in the RHpanel file, and rollbackable', async t => {
  const fixtureData = fixture(t);
  const { manager, values, sysctlFile, calls } = fixtureData;
  await assert.rejects(manager.previewSysctl({ key: 'kernel.panic', value: '10' }), {
    code: 'err.system_config_sysctl_invalid'
  });
  await assert.rejects(manager.previewSysctl({ key: 'vm.swappiness', value: '201' }), {
    code: 'err.system_config_sysctl_value_invalid'
  });
  const preview = await manager.previewSysctl({ key: 'vm.swappiness', value: '25' });
  assert.equal(preview.before, 60);
  assert.equal(preview.after, 25);
  const applied = await manager.applySysctl(preview.previewId);
  assert.equal(values['vm.swappiness'], 25);
  assert.match(fs.readFileSync(sysctlFile, 'utf8'), /vm\.swappiness = 25/);
  assert.ok(calls.some(call => call.command === 'sysctl' && call.args.includes('vm.swappiness=25')));
  assert.equal((await manager.listBackups())[0].id, applied.backupId);
  values['vm.swappiness'] = 30;
  await assert.rejects(manager.rollback(applied.backupId), {
    code: 'err.system_config_backup_stale'
  });
  values['vm.swappiness'] = 25;
  await manager.rollback(applied.backupId);
  assert.equal(values['vm.swappiness'], 60);
  assert.equal(fs.existsSync(sysctlFile), false);
});

test('system configuration rejects stale previews and refuses to replace an unmanaged file', async t => {
  const { manager, values, sysctlFile } = fixture(t);
  const preview = await manager.previewSysctl({ key: 'vm.swappiness', value: '20' });
  values['vm.swappiness'] = 80;
  await assert.rejects(manager.applySysctl(preview.previewId), {
    code: 'err.system_config_preview_expired'
  });
  fs.mkdirSync(path.dirname(sysctlFile), { recursive: true });
  fs.writeFileSync(sysctlFile, 'user setting\n');
  await assert.rejects(manager.previewSysctl({ key: 'vm.swappiness', value: '20' }), {
    code: 'err.system_config_managed_file_conflict'
  });
});

test('limits validation allows only existing non-root accounts and writes rollbackable managed data', async t => {
  const { manager, limitsFile } = fixture(t);
  await assert.rejects(manager.previewLimits({
    user: 'root', resource: 'nofile', soft: '10', hard: '20'
  }), { code: 'err.system_config_limits_invalid' });
  await assert.rejects(manager.previewLimits({
    user: 'app', resource: 'nofile', soft: '20', hard: '10'
  }), { code: 'err.system_config_limits_invalid' });
  const preview = await manager.previewLimits({
    user: 'app', resource: 'nofile', soft: '1024', hard: '4096'
  });
  assert.equal(preview.applyOn, 'new_pam_session');
  const result = await manager.applyLimits(preview.previewId);
  assert.match(fs.readFileSync(limitsFile, 'utf8'), /app soft nofile 1024/);
  const removal = await manager.previewLimits({ user: 'app', resource: 'nofile', remove: true });
  const removed = await manager.applyLimits(removal.previewId);
  assert.doesNotMatch(fs.readFileSync(limitsFile, 'utf8'), /app soft nofile/);
  await manager.rollback(removed.backupId);
  assert.match(fs.readFileSync(limitsFile, 'utf8'), /app soft nofile 1024/);
  await manager.rollback(result.backupId);
  assert.equal(fs.existsSync(limitsFile), false);
});

test('hostname and timezone use validated preview tokens and can be rolled back', async t => {
  const fixtureData = fixture(t);
  const { manager, getHostname, getTimezone } = fixtureData;
  await assert.rejects(manager.previewHostname({ hostname: '-bad-host' }), {
    code: 'err.system_config_hostname_invalid'
  });
  const hostPreview = await manager.previewHostname({ hostname: 'new-panel.example' });
  const hostResult = await manager.applyHostname(hostPreview.previewId);
  assert.equal(getHostname(), 'new-panel.example');
  await manager.rollback(hostResult.backupId);
  assert.equal(getHostname(), 'old-host');

  await assert.rejects(manager.previewTimezone({ timezone: '../../etc/passwd' }), {
    code: 'err.system_config_timezone_invalid'
  });
  const timePreview = await manager.previewTimezone({ timezone: 'Asia/Jakarta' });
  const timeResult = await manager.applyTimezone(timePreview.previewId);
  assert.equal(getTimezone(), 'Asia/Jakarta');
  await manager.rollback(timeResult.backupId);
  assert.equal(getTimezone(), 'UTC');
});

test('swap can only toggle configured devices and rejects unsafe swapoff previews', async t => {
  const fixtureData = fixture(t);
  const { manager, swapSource, calls, setAvailableMemory, isSwapActive } = fixtureData;
  setAvailableMemory(1);
  await assert.rejects(manager.previewSwap({ action: 'disable', source: swapSource }), {
    code: 'err.system_config_swap_memory_risk'
  });
  assert.equal(calls.some(call => call.command === 'swapoff'), false);
  setAvailableMemory(1024 * 1024);
  const preview = await manager.previewSwap({ action: 'disable', source: swapSource });
  const result = await manager.applySwap(preview.previewId);
  assert.equal(isSwapActive(), false);
  await manager.rollback(result.backupId);
  assert.equal(isSwapActive(), true);
  await assert.rejects(manager.previewSwap({ action: 'enable', source: '/tmp/unlisted-swap' }), {
    code: 'err.system_config_swap_invalid'
  });
});

test('system configuration honors platform, developer toggle, and root mutation gates', async t => {
  const unsupported = fixture(t, { platform: 'win32' });
  assert.deepEqual(await unsupported.manager.status(), { available: false, reason: 'linux_required' });
  assert.deepEqual(await unsupported.manager.overview(), { available: false, reason: 'linux_required' });

  const disabled = fixture(t, { isDeveloperEnabled: async () => false });
  await assert.rejects(disabled.manager.status(), { code: 'err.developer_disabled' });

  const nonRoot = fixture(t, { getEuid: () => 1000 });
  assert.equal((await nonRoot.manager.status()).writable, false);
  await assert.rejects(nonRoot.manager.previewSysctl({ key: 'vm.swappiness', value: '10' }), {
    code: 'err.system_config_root_required'
  });
});
