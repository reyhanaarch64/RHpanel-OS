'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { HttpError } = require('./lib/errors');
const {
  createSystemRuntimeTasks, parseCrontab, parseLibraries,
  parseSystemdTimers, redactSensitiveText, validateCronExpression
} = require('./services/system/runtime-tasks');

function temporaryDirectory(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rhpanel-runtime-tasks-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function createTools(directory, names) {
  for (const name of names) {
    const file = path.join(directory, name);
    fs.writeFileSync(file, '');
    fs.chmodSync(file, 0o755);
  }
}

function createManager(directory, state = {}) {
  const bin = path.join(directory, 'bin');
  fs.mkdirSync(bin);
  createTools(bin, ['crontab', 'node', 'python3', 'go', 'java', 'gcc', 'clang', 'ldconfig', 'systemctl']);
  const env = { PATH: bin, API_TOKEN: 'env-secret-value', SAFE_SETTING: 'visible-value' };
  const calls = [];
  const audit = [];
  const manager = createSystemRuntimeTasks({
    HttpError, env, readEnv: () => env, userName: 'paneluser',
    isDeveloperEnabled: async () => true,
    run: async (command, args, options = {}) => {
      const name = path.basename(command);
      calls.push({ name, args, options });
      if (name === 'crontab' && args.at(-1) === '-l') {
        if (!state.crontab) return { code: 1, stdout: '', stderr: 'no crontab for paneluser\n' };
        return { code: 0, stdout: state.crontab, stderr: '' };
      }
      if (name === 'crontab' && args.at(-1) === '-') {
        state.crontab = options.input;
        return { code: 0, stdout: '', stderr: '' };
      }
      if (name === 'ldconfig') {
        return { code: 0, stdout: 'libdemo.so.1 (libc6,x86-64) => /usr/lib/libdemo.so.1\n', stderr: '' };
      }
      if (name === 'systemctl') {
        return {
          code: 0,
          stdout: 'Mon 2026-12-28 00:00:00 UTC 1h left Sun 2026-12-27 23:00:00 UTC 1h ago demo.timer demo.service\n',
          stderr: ''
        };
      }
      return { code: 0, stdout: name === 'java' ? '' : name + ' version 1.2\n', stderr: name === 'java' ? 'openjdk 21\n' : '' };
    },
    audit: event => audit.push(event)
  });
  return { manager, calls, audit, state, env };
}

test('cron expressions validate ranges, lists, steps, names, and macros', () => {
  assert.equal(validateCronExpression('*/15 0-23/2 1,15 JAN-MAR MON-FRI'), '*/15 0-23/2 1,15 JAN-MAR MON-FRI');
  assert.equal(validateCronExpression('@reboot'), '@reboot');
  assert.equal(validateCronExpression('0 0 32 * *'), null);
  assert.equal(validateCronExpression('0 24 * * *'), null);
  assert.equal(validateCronExpression('*/0 * * * *'), null);
  assert.equal(validateCronExpression('0 0 * * * extra'), null);
});

test('crontab and system inventory parsers omit comments, redact commands, and cap output', () => {
  const parsed = parseCrontab([
    '# comment',
    'MAILTO=admin@example.invalid',
    '0 2 * * * /usr/bin/backup --token=top-secret',
    '@daily /usr/bin/cleanup',
    'invalid cron row'
  ].join('\n'), 'paneluser');
  assert.equal(parsed.items.length, 2);
  assert.equal(parsed.items[0].user, 'paneluser');
  assert.equal(parsed.items[0].command, '/usr/bin/backup --token=[REDACTED]');
  assert.equal(redactSensitiveText('/usr/bin/job --password top-secret'), '/usr/bin/job --password [REDACTED]');
  assert.equal(parsed.items[0].valid, true);
  assert.equal(parsed.items[1].valid, true);
  assert.equal(parsed.unparsedCount, 1);
  assert.deepEqual(parseLibraries('libdemo.so.1 (libc6,x86-64) => /usr/lib/libdemo.so.1\n'), [
    { name: 'libdemo.so.1', abi: 'libc6,x86-64', path: '/usr/lib/libdemo.so.1' }
  ]);
  assert.deepEqual(parseSystemdTimers('Mon 00:00 1h left Sun 23:00 1h ago demo.timer demo.service'), [{
    timeInfo: 'Mon 00:00 1h left Sun 23:00 1h ago',
    unit: 'demo.timer', activates: 'demo.service'
  }]);
});

test('runtime overview masks secret environment values and reports absent tools without failing', async t => {
  const dir = temporaryDirectory(t);
  const { manager } = createManager(dir);
  const result = await manager.overview();
  assert.equal(result.available, true);
  assert.equal(result.environment.items.find(item => item.name === 'API_TOKEN').value, '[REDACTED]');
  assert.equal(result.environment.items.find(item => item.name === 'SAFE_SETTING').value, 'visible-value');
  assert.equal(JSON.stringify(result).includes('env-secret-value'), false);
  assert.equal(result.runtimes.find(item => item.name === 'php').available, false);
  assert.equal(result.runtimes.find(item => item.name === 'php').reason, 'not_found');
  assert.equal(result.libraries.items[0].name, 'libdemo.so.1');
  assert.equal(result.scheduledTasks.cron.available, true);
  assert.equal(result.scheduledTasks.systemdTimers.items[0].unit, 'demo.timer');
});

test('cron mutation is previewed, bound to the current user, stale-checked, and audited without commands', async t => {
  const dir = temporaryDirectory(t);
  const state = { crontab: '# retained\n0 2 * * * /usr/bin/backup --token=old-secret\n' };
  const { manager, calls, audit } = createManager(dir, state);
  const listed = await manager.cronList();
  const job = listed.items[0];
  assert.equal(job.command, '/usr/bin/backup --token=[REDACTED]');
  assert.equal(JSON.stringify(listed).includes('old-secret'), false);

  const preview = await manager.previewCron({
    action: 'edit', id: job.id, schedule: '15 3 * * 1-5',
    command: '/usr/bin/backup --token=new-secret'
  });
  assert.equal(preview.user, 'paneluser');
  assert.equal(preview.after.command, '/usr/bin/backup --token=[REDACTED]');
  assert.equal(JSON.stringify(preview).includes('new-secret'), false);
  await assert.rejects(manager.applyCron({
    previewId: preview.previewId, confirmation: 'another-user'
  }), error => error.code === 'err.runtime_cron_confirmation');
  assert.ok(!calls.some(call => call.name === 'crontab' && call.args.at(-1) === '-'));

  state.crontab += '# changed outside RHpanel\n';
  await assert.rejects(manager.applyCron({
    previewId: preview.previewId, confirmation: 'paneluser'
  }), error => error.code === 'err.runtime_cron_stale');
  assert.ok(!calls.some(call => call.name === 'crontab' && call.args.at(-1) === '-'));

  const next = await manager.previewCron({
    action: 'add', schedule: '0 4 * * *', command: '/usr/bin/report'
  });
  const applied = await manager.applyCron({ previewId: next.previewId, confirmation: 'paneluser' });
  assert.equal(applied.updated, true);
  assert.equal(applied.items.at(-1).schedule, '0 4 * * *');
  assert.ok(calls.every(call => call.name !== 'sh' && call.name !== 'bash'));
  const expectedTarget = typeof process.geteuid === 'function' && process.geteuid() === 0
    ? ['-u', 'paneluser'] : [];
  assert.ok(calls.filter(call => call.name === 'crontab').every(call =>
    JSON.stringify(call.args.slice(0, expectedTarget.length)) === JSON.stringify(expectedTarget)
  ));
  assert.deepEqual(audit, [{ action: 'add', user: 'paneluser' }]);
});

test('cron mutations reject invalid input and inaccessible system controls explicitly', async t => {
  const dir = temporaryDirectory(t);
  const { manager } = createManager(dir);
  await assert.rejects(manager.previewCron({
    action: 'add', schedule: '* * * * bad', command: 'echo test'
  }), error => error.code === 'err.runtime_cron_invalid');
  await assert.rejects(manager.previewCron({
    action: 'add', schedule: '* * * * *', command: 'echo ok\ncrontab -r'
  }), error => error.code === 'err.runtime_cron_command_invalid');
  const disabled = createSystemRuntimeTasks({
    HttpError, platform: 'linux', isDeveloperEnabled: async () => false
  });
  await assert.rejects(disabled.overview(), error => error.code === 'err.developer_disabled');
  const unsupported = createSystemRuntimeTasks({ HttpError, platform: 'win32' });
  assert.deepEqual(await unsupported.status(), { available: false, reason: 'linux_required' });
});
