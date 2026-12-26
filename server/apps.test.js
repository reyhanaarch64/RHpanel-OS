'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { HttpError, wrap } = require('./lib/errors');
const registerApps = require('./routes/apps');
const { fakeApp, tmp } = require('./testkit');

const ICON = fs.readFileSync(path.join(__dirname, '..', 'examples', 'hello-rpk', 'assets', 'icon.png'));

function makeApp(appsDir, id, manifest, icon = ICON) {
  const dir = path.join(appsDir, id);
  fs.mkdirSync(path.join(dir, 'ui'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'ui', 'index.html'), '<html><body>hi</body></html>');
  fs.writeFileSync(path.join(dir, 'assets', 'icon.png'), icon);
  fs.writeFileSync(path.join(dir, 'RhpanelManifest.json'), JSON.stringify({
    id, name: id, version: '1.0.0', entry: 'ui/index.html', icon: 'assets/icon.png', permissions: [], ...manifest
  }));
}

function setup() {
  const base = tmp();
  const appsDir = path.join(base, 'apps');
  fs.mkdirSync(appsDir, { recursive: true });
  const app = fakeApp();
  registerApps(app, {
    wrap, HttpError, guard: async p => p, fs, fsp: fs.promises, path, crypto, spawn, describe: async () => null,
    MAX_READ: 1024 * 1024, appsDir, storageQuotaMB: 100, extract: async () => {}
  });
  return { app, appsDir };
}

test('daftar app: ikon PNG valid disajikan dengan ETag, ikon palsu ditandai invalid', async () => {
  const { app, appsDir } = setup();
  makeApp(appsDir, 'good.app', { name: 'Good', native: { arch: [process.arch] } });
  makeApp(appsDir, 'fake.icon', {}, Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(100)]));
  makeApp(appsDir, 'svg.icon', { icon: 'assets/icon.svg' });
  const list = (await app.call('GET', '/api/apps?usage=1')).body.apps;
  const good = list.find(a => a.id === 'good.app');
  assert.equal(good.iconUrl, '/api/apps/good.app/icon');
  assert.equal(good.quotaMB, 100);
  assert.deepEqual(good.native, { arch: [process.arch] });
  assert.equal(typeof good.dataSize, 'number');
  assert.ok(list.find(a => a.id === 'fake.icon').invalid, 'ikon bukan PNG ditolak');
  assert.ok(list.find(a => a.id === 'svg.icon').invalid, 'ikon svg ditolak');
  const icon = await app.call('GET', '/api/apps/good.app/icon');
  assert.ok(Buffer.isBuffer(icon.body) && icon.body.equals(ICON));
  assert.ok(icon.headers.ETag);
  const cached = await app.call('GET', '/api/apps/good.app/icon', { headers: { 'if-none-match': icon.headers.ETag } });
  assert.equal(cached.status, 304);
});

test('manifest native: arsitektur tidak cocok ditolak', async () => {
  const { app, appsDir } = setup();
  makeApp(appsDir, 'wrong.arch', { native: { arch: ['s390x'] } });
  const bad = (await app.call('GET', '/api/apps')).body.apps.find(a => a.id === 'wrong.arch');
  assert.ok(bad.invalid);
});

test('RHpanel.storage: set/get/keys/remove, key tidak valid, kuota, terisolasi per app', async () => {
  const { app, appsDir } = setup();
  makeApp(appsDir, 'one', { storageQuotaMB: 1 });
  makeApp(appsDir, 'two', {});
  const rpc = (id, body) => app.call('POST', '/api/apps/' + id + '/rpc', { body });
  assert.equal((await rpc('one', { action: 'storage.set', key: 'name', value: { a: 1 } })).body.ok, true);
  assert.deepEqual((await rpc('one', { action: 'storage.get', key: 'name' })).body.value, { a: 1 });
  assert.equal((await rpc('two', { action: 'storage.get', key: 'name' })).body.value, null, 'app lain tidak melihat data');
  assert.deepEqual((await rpc('one', { action: 'storage.keys' })).body.keys, ['name']);
  assert.equal((await rpc('one', { action: 'storage.set', key: '../x', value: 1 })).body.code, 'err.storage_key_invalid');
  const big = 'x'.repeat(600 * 1024);
  assert.equal((await rpc('one', { action: 'storage.set', key: 'a', value: big })).body.ok, true);
  assert.equal((await rpc('one', { action: 'storage.set', key: 'b', value: big })).body.code, 'err.quota_exceeded');
  await rpc('one', { action: 'storage.remove', key: 'a' });
  assert.deepEqual((await rpc('one', { action: 'storage.keys' })).body.keys, ['name']);
  assert.equal((await rpc('one', { action: 'files.list', path: '/' })).body.code, 'err.fs_permission_missing');
});

test('launch: token + bridge key; halaman HTML mendapat bridge dengan storage dan lifecycle', async () => {
  const { app, appsDir } = setup();
  makeApp(appsDir, 'launch.me', {});
  const launch = (await app.call('POST', '/api/apps/launch.me/launch', { body: {} })).body;
  assert.match(launch.url, /^\/app-content\/[a-f0-9]+\/launch\.me\/ui\/index\.html$/);
  assert.equal(launch.bridgeKey.length, 64);
  const [, , token, id, ...rest] = launch.url.split('/');
  const page = await app.call('GET', '/app-content/:token/:id/*'.replace(':token', token).replace(':id', id).replace('*', rest.join('/')));
  assert.equal(page.status, 200);
  const html = String(page.body);
  assert.match(html, /storage\.get/);
  assert.match(html, /skey/);
  assert.match(html, /rhpanel:event/);
  const noKey = await app.call('GET', '/app-content/zzzz/launch.me/ui/index.html');
  assert.equal(noKey.status, 404);
});
