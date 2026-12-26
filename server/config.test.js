'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { loadConfig } = require('./config');
const { parseKv } = require('./lib/kv');

process.on('exit', () => fs.rmSync(path.join(__dirname, '..', '.test-tmp'), { recursive: true, force: true }));

function sandbox() {
  const base = path.join(__dirname, '..', '.test-tmp');
  fs.mkdirSync(base, { recursive: true });
  const root = fs.realpathSync(fs.mkdtempSync(path.join(base, 'cfg-')));
  const home = path.join(root, 'home');
  fs.mkdirSync(home);
  const app = path.join(root, 'app');
  fs.mkdirSync(app);
  const info = { uid: 1000, gid: 1000, username: 'tester', homedir: home };
  const load = (conf, argv = [], env = {}) => {
    if (conf !== null) fs.writeFileSync(path.join(app, 'panel.conf'), conf, { mode: 0o600 });
    return loadConfig(app, ['node', 'index.js', ...argv], env, info);
  };
  return { root, home, app, info, load };
}

test('parseKv: komentar, kutip, duplikat, nomor baris', () => {
  const m = parseKv('# c\n\na = 1\nb = "x y"\n');
  assert.equal(m.get('a').value, '1');
  assert.equal(m.get('b').value, 'x y');
  assert.throws(() => parseKv('a = 1\na = 2'), /:2: key duplikat/);
  assert.throws(() => parseKv('\n\nngawur'), /:3: format harus key = value/);
});

test('default tanpa file: scope user = home user proses', () => {
  const s = sandbox();
  const c = s.load(null);
  assert.equal(c.mode, 'user');
  assert.equal(c.isFull, false);
  assert.equal(c.scope, s.home);
  assert.equal(c.user.name, 'tester');
  assert.equal(c.port, 9900);
  assert.equal(c.host, '127.0.0.1');
  assert.equal(c.dataDir, path.join(s.home, '.rhpanel'));
  assert.equal(c.appsDir, path.join(s.home, '.rhpanel', 'apps'));
  assert.equal(c.trustProxy, 0);
});

test('scope full memakai /', () => {
  const s = sandbox();
  const c = s.load('scope = full\nport = 8080\n');
  assert.equal(c.isFull, true);
  assert.equal(c.scope, '/');
  assert.equal(c.port, 8080);
});

test('scope root ditolak, home jadi alias dengan warning', () => {
  const s = sandbox();
  assert.throws(() => s.load('scope = root'), /"user" atau "full"/);
  const c = s.load('scope = home');
  assert.equal(c.mode, 'user');
  assert.ok(c.warnings.some(w => /deprecated/.test(w)));
});

test('key tidak dikenal dan nilai invalid menyebut baris', () => {
  const s = sandbox();
  assert.throws(() => s.load('foo = 1'), /key tidak dikenal: foo/);
  assert.throws(() => s.load('\nport = 0'), /baris 2: port harus antara 1 dan 65535/);
  assert.throws(() => s.load('max_terminals = abc'), /bilangan bulat/);
  assert.throws(() => s.load('bind = bukan host!'), /bind/);
});

test('scope_path valid dan terlarang', () => {
  const s = sandbox();
  const proj = path.join(s.home, 'proj');
  fs.mkdirSync(proj);
  assert.equal(s.load('scope_path = ' + proj).scope, proj);
  assert.throws(() => s.load('scope_path = /proc'), /tidak boleh/);
  assert.throws(() => s.load('scope_path = /'), /hanya bisa/);
  assert.throws(() => s.load('scope_path = relatif'), /absolut/);
});

test('urutan lokasi: --config > RHPANEL_CONF > ./panel.conf', () => {
  const s = sandbox();
  const a = path.join(s.root, 'a.conf');
  const b = path.join(s.root, 'b.conf');
  fs.writeFileSync(a, 'port = 1111\n', { mode: 0o600 });
  fs.writeFileSync(b, 'port = 2222\n', { mode: 0o600 });
  fs.writeFileSync(path.join(s.app, 'panel.conf'), 'port = 3333\n', { mode: 0o600 });
  assert.equal(s.load(null, [], {}).port, 3333);
  assert.equal(s.load(null, [], { RHPANEL_CONF: b }).port, 2222);
  assert.equal(s.load(null, ['--config=' + a], { RHPANEL_CONF: b }).port, 1111);
  assert.throws(() => s.load(null, ['--config=' + path.join(s.root, 'tidak-ada.conf')]), /tidak ditemukan/);
});

test('~/.config/rhpanel/panel.conf dipakai bila tidak ada ./panel.conf', () => {
  const s = sandbox();
  const dir = path.join(s.home, '.config', 'rhpanel');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'panel.conf'), 'port = 4444\n', { mode: 0o600 });
  assert.equal(s.load(null).port, 4444);
});

test('permission terbuka menghasilkan warning', () => {
  const s = sandbox();
  s.load('port = 9000\n');
  fs.chmodSync(path.join(s.app, 'panel.conf'), 0o644);
  assert.ok(s.load(null).warnings.some(w => /chmod 600/.test(w)));
});

test('trust_proxy, kuota, dan path turunan bisa diatur', () => {
  const s = sandbox();
  const c = s.load('trust_proxy = 1\nstorage_quota_mb = 50\ndata_dir = ' + s.root + '/data\n');
  assert.equal(c.trustProxy, 1);
  assert.equal(c.storageQuotaMB, 50);
  assert.equal(c.appsDir, path.join(s.root, 'data', 'apps'));
  assert.throws(() => s.load('data_dir = relatif'), /absolut/);
});
