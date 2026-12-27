'use strict';

// uji handler route tanpa express: app tiruan mencatat route lalu dipanggil langsung
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { HttpError, wrap } = require('./lib/errors');
const { createAuth } = require('./middleware/auth');
const { CredentialStore } = require('./lib/credentials');
const { createAudit } = require('./lib/audit');
const registerPrefs = require('./routes/prefs');
const registerWallpapers = require('./routes/wallpapers');
const registerSecurity = require('./routes/security');
const registerLang = require('./routes/lang');
const registerDeveloper = require('./routes/developer');
const { fakeApp, tmp } = require('./testkit');

const png = () => {
  const b = Buffer.alloc(64);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  return b;
};

test('settings dan layout: default, normalisasi, persist', async () => {
  const dataDir = tmp();
  const app = fakeApp();
  registerPrefs(app, { wrap, dataDir });
  assert.equal((await app.call('GET', '/api/settings')).body.theme, 'auto');
  const put = await app.call('PUT', '/api/settings', { body: { theme: 'dark', home: { cols: 99 }, hacker: 1 } });
  assert.equal(put.body.theme, 'dark');
  assert.equal(put.body.home.cols, 6);
  assert.equal('hacker' in put.body, false);
  const withWallpaper = await app.call('PUT', '/api/settings', { body: { theme: 'dark', wallpaper: { id: 'system-galaxy' } } });
  assert.equal(withWallpaper.body.wallpaper.id, 'system-galaxy');
  const invalidWallpaper = await app.call('PUT', '/api/settings', { body: { theme: 'dark', wallpaper: { id: 'system-unknown' } } });
  assert.equal(invalidWallpaper.body.wallpaper.id, null);
  assert.equal((await app.call('GET', '/api/settings')).body.theme, 'dark');
  assert.equal((await app.call('GET', '/api/layout')).body.layout, null);
  await app.call('PUT', '/api/layout', { body: { pages: [{ items: [{ t: 'app', id: 'files' }, { t: 'app', id: 'files' }] }], dock: [], hidden: ['x'] } });
  const layout = (await app.call('GET', '/api/layout')).body.layout;
  assert.equal(layout.pages[0].items.length, 1);
  assert.deepEqual(layout.hidden, ['x']);
  assert.equal(fs.statSync(path.join(dataDir, 'settings.json')).mode & 0o077, 0, 'file privat');
});

test('developer routes expose host info and forward firewall transactions through the service', async () => {
  const service = {
    developerStatus: async () => ({ enabled: false }),
    setDeveloperEnabled: async enabled => ({ enabled }),
    firewallStatus: async () => ({ provider: 'nftables' }),
    listRules: async direction => [{ direction }],
    preview: async (action, body) => ({ action, id: body.id }),
    createTransaction: async (action, body) => ({ action, id: body.id, previewId: body.previewId }),
    transactionStatus: async id => ({ id }),
    confirmTransaction: async id => ({ id, status: 'confirmed' }),
    rollbackTransaction: async id => ({ id, status: 'rolled_back' }),
    getFirewallAudit: async () => [{ result: 'success' }]
  };
  const systemServices = {
    status: async () => ({ available: true, systemdVersion: 255 }),
    list: async query => ({ items: [{ unit: 'demo.service', query }], total: 1 }),
    detail: async unit => ({ unit }),
    logs: async (unit, lines) => ({ unit, lines }),
    action: async (unit, action, confirmation) => ({ unit, action, confirmation }),
    daemonReload: async () => ({ reloaded: true }),
    previewCustomUnit: async body => ({ unit: body.name + '.service' }),
    createCustomUnit: async previewId => ({ created: true, previewId })
  };
  const systemDiagnostics = {
    status: async () => ({ available: true }),
    overview: async () => ({ available: true, mode: 'snapshot' }),
    logs: async (source, lines) => ({ source, lines })
  };
  const systemConfiguration = {
    status: async () => ({ available: true, writable: true }),
    overview: async () => ({ available: true, sections: {} }),
    listBackups: async () => [{ id: 'backup' }],
    previewSysctl: async input => ({ key: input.key, previewId: 'preview' }),
    applySysctl: async previewId => ({ previewId, applied: true }),
    previewLimits: async input => ({ user: input.user, previewId: 'preview' }),
    applyLimits: async previewId => ({ previewId, applied: true }),
    previewHostname: async input => ({ hostname: input.hostname, previewId: 'preview' }),
    applyHostname: async previewId => ({ previewId, applied: true }),
    previewTimezone: async input => ({ timezone: input.timezone, previewId: 'preview' }),
    applyTimezone: async previewId => ({ previewId, applied: true }),
    previewSwap: async input => ({ action: input.action, previewId: 'preview' }),
    applySwap: async previewId => ({ previewId, applied: true }),
    rollback: async backupId => ({ backupId, rolledBack: true })
  };
  const systemRuntimeTasks = {
    status: () => ({ available: true, user: 'paneluser' }),
    overview: async () => ({ available: true, runtimes: [] }),
    cronList: async () => ({ available: true, user: 'paneluser', items: [] }),
    previewCron: async input => ({ action: input.action, previewId: 'runtime-preview' }),
    applyCron: async input => ({ updated: true, previewId: input.previewId })
  };
  const systemFilesystemAccess = {
    status: async () => ({ available: true, writable: true }),
    overview: async () => ({ available: true, sections: {} }),
    inspectPermissions: async target => ({ path: target, acl: { available: true, items: [] } }),
    listBackups: async () => [{ id: 'fs-backup' }],
    previewMount: async input => ({ action: input.action, previewId: 'mount-preview' }),
    applyMount: async input => ({ applied: true, previewId: input.previewId }),
    previewMountRollback: async input => ({ backupId: input.backupId, previewId: 'mount-rollback' }),
    previewAcl: async input => ({ action: input.action, previewId: 'acl-preview' }),
    previewAclRollback: async input => ({ backupId: input.backupId, previewId: 'acl-rollback' }),
    applyAcl: async input => ({ applied: true, previewId: input.previewId })
  };
  const app = fakeApp();
  registerDeveloper(app, {
    wrap, service, systemServices, systemDiagnostics, systemConfiguration, systemRuntimeTasks,
    systemFilesystemAccess,
    getSystemInfo: () => ({ hostname: 'test-host', privilege: { status: 'non_root' } })
  });
  assert.equal((await app.call('GET', '/api/system/info')).body.hostname, 'test-host');
  assert.equal((await app.call('PUT', '/api/developer/status', { body: { enabled: true } })).body.enabled, true);
  assert.equal((await app.call('GET', '/api/developer/firewall/rules?direction=outbound')).body.rules[0].direction, 'outbound');
  assert.equal((await app.call('POST', '/api/developer/firewall/rules/preview', { body: { action: 'delete', id: 'x' } })).body.action, 'delete');
  assert.equal((await app.call('POST', '/api/developer/firewall/transactions', { body: { action: 'add', id: 'x' } })).status, 202);
  assert.equal((await app.call('GET', '/api/developer/firewall/transactions/x')).body.id, 'x');
  assert.equal((await app.call('POST', '/api/developer/firewall/transactions/x/confirm')).body.status, 'confirmed');
  assert.equal((await app.call('POST', '/api/developer/firewall/transactions/x/rollback')).body.status, 'rolled_back');
  const deleted = await app.call('DELETE', '/api/developer/firewall/rules/x', { body: { previewId: 'preview-token' } });
  assert.equal(deleted.status, 202);
  assert.equal(deleted.body.id, 'x');
  assert.equal(deleted.body.previewId, 'preview-token');
  assert.equal((await app.call('GET', '/api/developer/firewall/audit')).body.items[0].result, 'success');
  assert.equal((await app.call('GET', '/api/developer/services/status')).body.systemdVersion, 255);
  assert.equal((await app.call('GET', '/api/developer/services?q=demo')).body.items[0].query, 'demo');
  assert.equal((await app.call('GET', '/api/developer/services/demo.service')).body.unit, 'demo.service');
  assert.equal((await app.call('GET', '/api/developer/services/demo.service/logs?lines=25')).body.lines, 25);
  assert.equal((await app.call('POST', '/api/developer/services/demo.service/action', {
    body: { action: 'restart', confirmation: 'demo.service' }
  })).body.action, 'restart');
  assert.equal((await app.call('POST', '/api/developer/services/daemon-reload')).body.reloaded, true);
  assert.equal((await app.call('POST', '/api/developer/services/custom/preview', {
    body: { name: 'hello' }
  })).body.unit, 'hello.service');
  assert.equal((await app.call('POST', '/api/developer/services/custom', {
    body: { previewId: 'abc' }
  })).status, 201);
  assert.equal((await app.call('GET', '/api/developer/diagnostics/status')).body.available, true);
  assert.equal((await app.call('GET', '/api/developer/diagnostics')).body.mode, 'snapshot');
  assert.deepEqual((await app.call('GET', '/api/developer/diagnostics/logs?source=events&lines=25')).body, {
    source: 'events', lines: '25'
  });
  assert.equal((await app.call('GET', '/api/developer/configuration/status')).body.writable, true);
  assert.equal((await app.call('GET', '/api/developer/configuration')).body.available, true);
  assert.equal((await app.call('GET', '/api/developer/configuration/backups')).body.items[0].id, 'backup');
  assert.equal((await app.call('POST', '/api/developer/configuration/sysctl/preview', {
    body: { key: 'vm.swappiness', value: '20' }
  })).body.key, 'vm.swappiness');
  assert.equal((await app.call('POST', '/api/developer/configuration/sysctl', {
    body: { previewId: 'preview' }
  })).body.applied, true);
  assert.equal((await app.call('POST', '/api/developer/configuration/limits/preview', {
    body: { user: 'app' }
  })).body.user, 'app');
  assert.equal((await app.call('POST', '/api/developer/configuration/limits', {
    body: { previewId: 'preview' }
  })).body.applied, true);
  assert.equal((await app.call('POST', '/api/developer/configuration/hostname/preview', {
    body: { hostname: 'panel.example' }
  })).body.hostname, 'panel.example');
  assert.equal((await app.call('POST', '/api/developer/configuration/hostname', {
    body: { previewId: 'preview' }
  })).body.applied, true);
  assert.equal((await app.call('POST', '/api/developer/configuration/timezone/preview', {
    body: { timezone: 'UTC' }
  })).body.timezone, 'UTC');
  assert.equal((await app.call('POST', '/api/developer/configuration/timezone', {
    body: { previewId: 'preview' }
  })).body.applied, true);
  assert.equal((await app.call('POST', '/api/developer/configuration/swap/preview', {
    body: { action: 'enable' }
  })).body.action, 'enable');
  assert.equal((await app.call('POST', '/api/developer/configuration/swap', {
    body: { previewId: 'preview' }
  })).body.applied, true);
  assert.equal((await app.call('POST', '/api/developer/configuration/rollback', {
    body: { backupId: 'backup' }
  })).body.rolledBack, true);
  assert.equal((await app.call('GET', '/api/developer/runtime/status')).body.user, 'paneluser');
  assert.equal((await app.call('GET', '/api/developer/runtime')).body.available, true);
  assert.equal((await app.call('GET', '/api/developer/runtime/cron')).body.user, 'paneluser');
  assert.equal((await app.call('POST', '/api/developer/runtime/cron/preview', {
    body: { action: 'add' }
  })).body.previewId, 'runtime-preview');
  assert.equal((await app.call('POST', '/api/developer/runtime/cron/apply', {
    body: { previewId: 'runtime-preview' }
  })).body.updated, true);
  assert.equal((await app.call('GET', '/api/developer/filesystem/status')).body.writable, true);
  assert.equal((await app.call('GET', '/api/developer/filesystem')).body.available, true);
  assert.equal((await app.call('GET', '/api/developer/filesystem/permissions?path=%2Ftmp%2Fexample')).body.path, '/tmp/example');
  assert.equal((await app.call('GET', '/api/developer/filesystem/backups')).body.items[0].id, 'fs-backup');
  assert.equal((await app.call('POST', '/api/developer/filesystem/mount/preview', {
    body: { action: 'unmount', target: '/mnt/backup' }
  })).body.previewId, 'mount-preview');
  assert.equal((await app.call('POST', '/api/developer/filesystem/mount/apply', {
    body: { previewId: 'mount-preview' }
  })).body.applied, true);
  assert.equal((await app.call('POST', '/api/developer/filesystem/mount/rollback/preview', {
    body: { backupId: 'fs-backup' }
  })).body.previewId, 'mount-rollback');
  assert.equal((await app.call('POST', '/api/developer/filesystem/acl/preview', {
    body: { action: 'set', path: '/tmp/example', kind: 'user', id: 1000, permissions: 'r--' }
  })).body.previewId, 'acl-preview');
  assert.equal((await app.call('POST', '/api/developer/filesystem/acl/rollback/preview', {
    body: { backupId: 'fs-backup' }
  })).body.previewId, 'acl-rollback');
  assert.equal((await app.call('POST', '/api/developer/filesystem/acl/apply', {
    body: { previewId: 'acl-preview' }
  })).body.applied, true);
});

test('wallpaper: upload, list, ambil, tolak bukan gambar/svg, hapus', async () => {
  const dataDir = tmp();
  const app = fakeApp();
  registerWallpapers(app, { wrap, HttpError, guard: async p => p, dataDir });
  const up = await app.call('POST', '/api/wallpapers', { body: { data: png().toString('base64') } });
  assert.match(up.body.id, /^[a-f0-9]{16}\.png$/);
  const collection = await app.call('GET', '/api/wallpapers');
  assert.equal(collection.body.items.length, 1);
  assert.equal(collection.body.system.length, 10);
  const got = await app.call('GET', '/api/wallpapers/' + up.body.id);
  assert.equal(got.headers['Content-Type'], 'image/png');
  const generated = await app.call('GET', '/api/wallpapers/system-galaxy');
  assert.equal(generated.headers['Content-Type'], 'image/svg+xml');
  assert.match(generated.body.toString(), /<svg .*width="1080" height="1920"/);
  fs.writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify({ wallpaper: { id: up.body.id } }));
  const loginWallpaper = await app.call('GET', '/login-wallpaper');
  assert.equal(loginWallpaper.headers['Content-Type'], 'image/png');
  assert.equal(loginWallpaper.headers['Cache-Control'], 'no-store');
  assert.deepEqual(loginWallpaper.body, png());
  fs.writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify({ wallpaper: { id: 'system-galaxy' } }));
  const systemLoginWallpaper = await app.call('GET', '/login-wallpaper');
  assert.equal(systemLoginWallpaper.headers['Content-Type'], 'image/svg+xml');
  assert.deepEqual(systemLoginWallpaper.body, generated.body);
  assert.equal((await app.call('DELETE', '/api/wallpapers/system-galaxy')).status, 404);
  const svg = await app.call('POST', '/api/wallpapers', { body: { data: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg">'.padEnd(64, ' ')).toString('base64') } });
  assert.equal(svg.status, 400);
  assert.equal(svg.body.code, 'err.wallpaper_format');
  assert.equal((await app.call('GET', '/api/wallpapers/..%2Fetc')).status, 404);
  const file = path.join(dataDir, 'x.png');
  fs.writeFileSync(file, png());
  assert.equal((await app.call('POST', '/api/wallpapers', { body: { path: file } })).body.id, up.body.id, 'konten sama = id sama');
  await app.call('DELETE', '/api/wallpapers/' + up.body.id);
  assert.equal((await app.call('GET', '/api/wallpapers')).body.items.length, 0);
});

test('security: ganti token, token lama salah, unban, audit, edit panel.conf', async () => {
  const dir = tmp();
  const tokenFile = path.join(dir, 'token.txt');
  fs.writeFileSync(tokenFile, 'token-lama-123456\n');
  const confPath = path.join(dir, 'panel.conf');
  fs.writeFileSync(confPath, '# komentar\nmax_terminals = 8\n');
  const audit = createAudit();
  const credentials = new CredentialStore(path.join(dir, 'auth.json'));
  const auth = createAuth('token-lama-123456', { crypto, credentials, maxFail: 2, banMs: 60000, onEvent: (t, d) => audit.add(t, d) });
  const state = { terminalSessions: new Map(), tickets: new Map(), websocketTickets: new Map() };
  const config = { version: '0.2.0', user: { name: 'u', uid: 1, home: dir }, mode: 'user', isFull: false, scope: dir, confPath, dataDir: dir, appsDir: dir, public: { max_terminals: 8 }, warnings: [], tokenFile, maxFail: 2, banMs: 60000, trustProxy: 0 };
  const app = fakeApp();
  registerSecurity(app, { wrap, HttpError, auth, audit, config, state, appRoot: dir });
  const bad = await app.call('POST', '/api/security/token', { body: { current: 'salah', next: 'token-baru-123456' }, headers: { authorization: 'Bearer token-lama-123456' } });
  assert.equal(bad.body.code, 'err.token_current_wrong');
  const weak = await app.call('POST', '/api/security/token', { body: { current: 'token-lama-123456', next: 'pendek' }, headers: { authorization: 'Bearer token-lama-123456' } });
  assert.equal(weak.body.code, 'err.token_new_weak');
  const ok = await app.call('POST', '/api/security/token', { body: { current: 'token-lama-123456', next: 'token-baru-123456' }, headers: { authorization: 'Bearer token-lama-123456' } });
  assert.equal(ok.body.ok, true);
  assert.equal(fs.readFileSync(tokenFile, 'utf8').trim(), 'token-baru-123456');
  const next = () => { throw new Error('tidak boleh lolos'); };
  const res = { status() { return this; }, json() { return this; }, set() { return this; } };
  let passed = false;
  auth({ headers: { authorization: 'Bearer token-baru-123456' }, socket: { remoteAddress: '1.1.1.1' } }, res, () => { passed = true; });
  assert.ok(passed, 'token baru diterima');
  auth({ headers: { authorization: 'Bearer token-lama-123456' }, socket: { remoteAddress: '2.2.2.2' } }, res, next);
  auth({ headers: { authorization: 'Bearer token-lama-123456' }, socket: { remoteAddress: '2.2.2.2' } }, res, next);
  const info = (await app.call('GET', '/api/security')).body;
  assert.equal(info.bans[0].ip, '2.2.2.2');
  assert.ok(info.audit.some(e => e.type === 'auth.ban'));
  await app.call('POST', '/api/security/unban', { body: { ip: '2.2.2.2' } });
  assert.equal((await app.call('GET', '/api/security')).body.bans.length, 0);
  const mode = await app.call('POST', '/api/security/auth-method', { body: { current: 'token-baru-123456', method: 'pin', credential: '123456' } });
  assert.equal(mode.body.method, 'pin');
  assert.equal(auth.method(), 'pin');
  assert.equal(credentials.verify('pin', '123456'), true);
  assert.equal(fs.readFileSync(path.join(dir, 'auth.json'), 'utf8').includes('123456'), false);
  const locked = await app.call('PUT', '/api/system/conf', { body: { port: 1 } });
  assert.equal(locked.body.code, 'err.conf_key_locked');
  const range = await app.call('PUT', '/api/system/conf', { body: { max_terminals: 9999 } });
  assert.equal(range.body.code, 'err.conf_value_range');
  await app.call('PUT', '/api/system/conf', { body: { max_terminals: 4 } });
  assert.equal(fs.readFileSync(confPath, 'utf8'), '# komentar\nmax_terminals = 4\n');
});

test('lang: list gabungan, file bawaan, nama file berbahaya ditolak', async () => {
  const userDir = tmp();
  fs.writeFileSync(path.join(userDir, 'list.json'), JSON.stringify({ 'fr_FR.lang': 'Français' }));
  fs.writeFileSync(path.join(userDir, 'fr_FR.lang'), 'ui.x = salut');
  const app = fakeApp();
  registerLang(app, { wrap, HttpError, appRoot: path.join(__dirname, '..'), userLangDir: userDir });
  const list = (await app.call('GET', '/lang/list.json')).body;
  assert.equal(list['id_ID.lang'], 'Bahasa Indonesia');
  assert.equal(list['fr_FR.lang'], 'Français');
  assert.match((await app.call('GET', '/lang/id_ID.lang')).body, /ui\.masuk/);
  assert.equal((await app.call('GET', '/lang/fr_FR.lang')).body, 'ui.x = salut');
  assert.equal((await app.call('GET', '/lang/..%2Fpackage.json')).status, 404);
  assert.equal((await app.call('GET', '/lang/evil.lang')).status, 404);
});
