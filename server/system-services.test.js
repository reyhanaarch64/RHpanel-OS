'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { HttpError } = require('./lib/errors');
const {
  createSystemServices, parseListUnits, parseProperties, parseUnitFiles
} = require('./services/system/system-services');

const availableRun = async (command, args) => {
  if (command === 'journalctl') return { code: 0, stdout: 'log line\n', stderr: '' };
  if (args[0] === '--version') return { code: 0, stdout: 'systemd 255 (255.4)\n', stderr: '' };
  if (args[0] === 'show' && args.includes('--property=Version')) return { code: 0, stdout: 'Version=255\n', stderr: '' };
  if (args[0] === 'show') {
    return {
      code: 0,
      stdout: [
        'Id=demo.service', 'Description=Demo service', 'LoadState=loaded',
        'ActiveState=active', 'SubState=running', 'UnitFileState=enabled',
        'FragmentPath=/etc/systemd/system/demo.service', 'Type=simple',
        'MainPID=123', 'Requires=network.target dbus.service', 'Wants=',
        'After=network.target', 'Before=', 'Conflicts=', 'Requisite=', 'PartOf='
      ].join('\n'),
      stderr: ''
    };
  }
  if (args[0] === 'list-units') {
    return { code: 0, stdout: 'demo.service loaded active running Demo service\nfailed.service loaded failed failed Failed service\n', stderr: '' };
  }
  if (args[0] === 'list-unit-files') {
    return { code: 0, stdout: 'demo.service enabled enabled\ninactive.service disabled enabled\n', stderr: '' };
  }
  return { code: 0, stdout: '', stderr: '' };
};

function temporaryDirectory(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rhpanel-system-services-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('systemd output parsers preserve service states, descriptions, and dependencies', () => {
  const units = parseListUnits('● demo.service loaded active running Demo service with spaces\napp\\x20one.service loaded inactive dead App with a space\n');
  assert.deepEqual(units.get('demo.service'), {
    unit: 'demo.service', loadState: 'loaded', state: 'active',
    subState: 'running', description: 'Demo service with spaces'
  });
  assert.deepEqual([...parseUnitFiles('demo.service enabled enabled\n')], [['demo.service', 'enabled']]);
  assert.equal(units.get('app\\x20one.service').state, 'inactive');
  assert.deepEqual(parseProperties('Id=demo.service\nDescription=One=Two\n'), {
    Id: 'demo.service', Description: 'One=Two'
  });
});

test('service list merges active units and installed unit files and supports filtering', async () => {
  const manager = createSystemServices({
    HttpError, run: availableRun, getEuid: () => 0, isDeveloperEnabled: async () => true
  });
  const result = await manager.list('inactive');
  assert.equal(result.total, 1);
  assert.deepEqual(result.items[0], {
    unit: 'inactive.service', description: 'inactive.service', state: 'inactive',
    subState: 'dead', unitFileState: 'disabled', enabled: false, protected: false
  });
});

test('service details expose dependency data and mark protected units', async () => {
  const manager = createSystemServices({
    HttpError, run: availableRun, getEuid: () => 0, isDeveloperEnabled: async () => true,
    readCgroup: () => '0::/system.slice/rhpanel.service'
  });
  const detail = await manager.detail('demo.service');
  assert.equal(detail.state, 'active');
  assert.deepEqual(detail.dependencies.requires, ['network.target', 'dbus.service']);
  assert.equal(detail.currentUnit, false);
  assert.equal(detail.protected, false);
  const protectedManager = createSystemServices({
    HttpError, run: availableRun, getEuid: () => 0, isDeveloperEnabled: async () => true,
    readCgroup: () => '0::/system.slice/demo.service'
  });
  assert.equal((await protectedManager.detail('demo.service')).protected, true);
});

test('invalid unit names never reach systemctl and protected actions require exact confirmation', async () => {
  const calls = [];
  const manager = createSystemServices({
    HttpError, run: async (command, args, opts) => {
      calls.push(args);
      return availableRun(command, args, opts);
    },
    getEuid: () => 0, isDeveloperEnabled: async () => true
  });
  await assert.rejects(manager.detail('../demo.service'), error => error.code === 'err.services_unit_invalid');
  assert.equal(calls.length, 0);
  await assert.rejects(manager.action('ssh.service', 'restart'), error => error.code === 'err.services_critical_confirmation');
  assert.ok(!calls.some(args => args.includes('restart')), 'restart is not executed before critical confirmation');
});

test('service actions execute through systemctl and return the resulting state', async () => {
  const calls = [];
  const manager = createSystemServices({
    HttpError,
    run: async (command, args, options) => {
      calls.push({ command, args });
      return availableRun(command, args, options);
    },
    getEuid: () => 0, isDeveloperEnabled: async () => true
  });
  const result = await manager.action('demo.service', 'restart');
  assert.equal(result.action, 'restart');
  assert.equal(result.service.state, 'active');
  assert.ok(calls.some(call => call.command === 'systemctl' && call.args.includes('restart')));
  assert.ok(calls.every(call => call.command !== 'sh' && call.command !== 'bash'));
});

test('disabling a runtime-enabled service only changes its runtime enablement', async () => {
  let actionArgs;
  const manager = createSystemServices({
    HttpError, getEuid: () => 0, isDeveloperEnabled: async () => true,
    run: async (command, args, options) => {
      if (args[0] === 'show' && !args.includes('--property=Version')) {
        return {
          code: 0, stderr: '',
          stdout: 'Id=demo.service\nLoadState=loaded\nActiveState=active\nUnitFileState=enabled-runtime\n'
        };
      }
      if (args.includes('disable')) actionArgs = args;
      return availableRun(command, args, options);
    }
  });
  await manager.action('demo.service', 'disable');
  assert.deepEqual(actionArgs, ['--no-ask-password', '--runtime', 'disable', 'demo.service']);
});

test('custom Node.js unit preview validates inputs, writes only its generated unit, and reloads systemd', async t => {
  const dir = temporaryDirectory(t);
  const workDir = path.join(dir, 'app $data');
  fs.mkdirSync(workDir);
  const script = path.join(workDir, 'server "main".js');
  fs.writeFileSync(script, 'process.exit(0)\n');
  const unitDirectory = path.join(dir, 'systemd');
  fs.mkdirSync(unitDirectory);
  const calls = [];
  const manager = createSystemServices({
    HttpError, unitDirectory, nodePath: process.execPath, getEuid: () => 0,
    isDeveloperEnabled: async () => true,
    readPasswd: async () => 'root:x:0:0:root:/root:/bin/sh\nrhapp:x:1001:1001::/home/rhapp:/usr/sbin/nologin\n',
    run: async (command, args, options) => {
      calls.push({ command, args });
      return availableRun(command, args, options);
    }
  });
  const preview = await manager.previewCustomUnit({
    template: 'node', name: 'hello-world', workingDirectory: workDir,
    scriptPath: script, user: 'rhapp'
  });
  assert.equal(preview.unit, 'rhpanel-custom-hello-world.service');
  assert.match(preview.content, /NoNewPrivileges=yes/);
  assert.match(preview.content, /User=rhapp/);
  assert.ok(preview.content.includes('WorkingDirectory="' + workDir.replace('$', () => '$$') + '"'));
  assert.ok(preview.content.includes('ExecStart="' + process.execPath + '" "' + script.replace('$', () => '$$').replace(/"/g, '\\"') + '"'));
  const created = await manager.createCustomUnit(preview.previewId);
  assert.equal(created.created, true);
  assert.equal(fs.readFileSync(path.join(unitDirectory, preview.unit), 'utf8'), preview.content);
  assert.ok(calls.some(call => call.args.includes('daemon-reload')));
  await assert.rejects(manager.createCustomUnit(preview.previewId), error => error.code === 'err.services_preview_expired');
});

test('failed daemon reload removes the newly created unit and reports the original failure', async t => {
  const dir = temporaryDirectory(t);
  const workDir = path.join(dir, 'app');
  fs.mkdirSync(workDir);
  const script = path.join(workDir, 'server.js');
  fs.writeFileSync(script, 'process.exit(0)\n');
  const unitDirectory = path.join(dir, 'systemd');
  fs.mkdirSync(unitDirectory);
  let reloads = 0;
  const manager = createSystemServices({
    HttpError, unitDirectory, nodePath: process.execPath, getEuid: () => 0,
    isDeveloperEnabled: async () => true,
    readPasswd: async () => 'rhapp:x:1001:1001::/home/rhapp:/usr/sbin/nologin\n',
    run: async (command, args, options) => {
      if (args.includes('daemon-reload') && ++reloads === 1) {
        return { code: 1, stdout: '', stderr: 'reload failed' };
      }
      return availableRun(command, args, options);
    }
  });
  const preview = await manager.previewCustomUnit({
    template: 'node', name: 'rollback', workingDirectory: workDir,
    scriptPath: script, user: 'rhapp'
  });
  await assert.rejects(manager.createCustomUnit(preview.previewId), error => error.code === 'err.services_operation_failed');
  assert.equal(fs.existsSync(path.join(unitDirectory, preview.unit)), false);
  assert.equal(reloads, 2, 'systemd reload runs again after cleanup');
});

test('systemd absence is reported as unsupported and non-root cannot mutate services', async () => {
  const unavailable = createSystemServices({
    HttpError, platform: 'darwin', getEuid: () => 0, isDeveloperEnabled: async () => true
  });
  assert.deepEqual(await unavailable.status(), { available: false, reason: 'linux_required' });
  const nonRoot = createSystemServices({
    HttpError, run: availableRun, getEuid: () => 1000, isDeveloperEnabled: async () => true
  });
  await assert.rejects(nonRoot.action('demo.service', 'stop'), error => error.code === 'err.services_root_required');
});

test('missing systemd and manager connection failures are reported as unsupported', async () => {
  const missing = createSystemServices({
    HttpError, run: async () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }); },
    getEuid: () => 0, isDeveloperEnabled: async () => true
  });
  assert.deepEqual(await missing.status(), { available: false, reason: 'systemctl_missing' });
  const disconnected = createSystemServices({
    HttpError,
    run: async (command, args) => args[0] === '--version'
      ? { code: 0, stdout: 'systemd 255\n', stderr: '' }
      : { code: 1, stdout: '', stderr: 'Failed to connect to bus' },
    getEuid: () => 0, isDeveloperEnabled: async () => true
  });
  assert.deepEqual(await disconnected.status(), { available: false, reason: 'systemd_unavailable' });
});

test('systemd package versions with distribution suffixes are detected', async () => {
  const manager = createSystemServices({
    HttpError,
    run: async (command, args) => args[0] === '--version'
      ? { code: 0, stdout: 'systemd 257\n', stderr: '' }
      : { code: 0, stdout: 'Version=257.13-1~deb13u1\n', stderr: '' },
    getEuid: () => 0, isDeveloperEnabled: async () => true
  });
  assert.equal((await manager.status()).systemdVersion, '257.13-1~deb13u1');
});

test('unknown services and permission failures have distinct error codes', async () => {
  const unknown = createSystemServices({
    HttpError,
    run: async (command, args) => {
      if (args[0] === '--version') return { code: 0, stdout: 'systemd 255\n', stderr: '' };
      if (args[0] === 'show' && args.includes('--property=Version')) return { code: 0, stdout: 'Version=255', stderr: '' };
      return { code: 1, stdout: 'LoadState=not-found\n', stderr: 'Unit missing.service could not be found.' };
    },
    getEuid: () => 0, isDeveloperEnabled: async () => true
  });
  await assert.rejects(unknown.detail('missing.service'), error => error.code === 'err.services_unit_missing');

  const denied = createSystemServices({
    HttpError,
    run: async (command, args) => {
      if (args[0] === '--version') return { code: 0, stdout: 'systemd 255\n', stderr: '' };
      if (args[0] === 'show' && args.includes('--property=Version')) return { code: 0, stdout: 'Version=255', stderr: '' };
      if (args[0] === 'show') {
        return { code: 0, stdout: 'Id=demo.service\nLoadState=loaded\nActiveState=active\n', stderr: '' };
      }
      if (args.includes('restart')) return { code: 1, stdout: '', stderr: 'Access denied' };
      return availableRun(command, args);
    },
    getEuid: () => 0, isDeveloperEnabled: async () => true
  });
  await assert.rejects(denied.action('demo.service', 'restart'), error => error.code === 'err.services_permission');
});
