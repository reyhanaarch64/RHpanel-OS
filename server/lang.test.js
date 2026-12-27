'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { parseKv } = require('./lib/kv');

const ROOT = path.join(__dirname, '..');
const KEY = /^[A-Za-z0-9_.-]+$/;
const load = file => {
  const map = parseKv(fs.readFileSync(path.join(ROOT, 'lang', file), 'utf8'), { name: file, keyRe: KEY, unquote: false });
  return new Map([...map].map(([k, v]) => [k, v.value]));
};
const list = JSON.parse(fs.readFileSync(path.join(ROOT, 'lang', 'list.json'), 'utf8'));
const files = Object.keys(list);

function walk(dir, out = []) {
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    if (name === 'vendor') continue;
    if (fs.statSync(full).isDirectory()) walk(full, out);
    else if (/\.(js|html)$/.test(name) && !/\.test\.js$/.test(name)) out.push(full);
  }
  return out;
}

test('list.json menunjuk ke file yang ada', () => {
  assert.ok(files.includes('id_ID.lang') && files.includes('en_US.lang'));
  for (const f of files) assert.ok(fs.existsSync(path.join(ROOT, 'lang', f)), f);
});

test('semua bahasa punya key yang sama dengan id_ID', () => {
  const base = new Set(load('id_ID.lang').keys());
  for (const f of files) {
    const keys = new Set(load(f).keys());
    const missing = [...base].filter(k => !keys.has(k));
    const extra = [...keys].filter(k => !base.has(k));
    assert.deepEqual({ f, missing, extra }, { f, missing: [], extra: [] });
  }
});

test('placeholder {x} konsisten antar bahasa', () => {
  const base = load('id_ID.lang');
  for (const f of files) {
    const other = load(f);
    for (const [k, v] of base) {
      const a = (v.match(/\{\w+\}/g) || []).sort().join();
      const b = ((other.get(k) || '').match(/\{\w+\}/g) || []).sort().join();
      assert.equal(b, a, f + ' ' + k);
    }
  }
});

test('setiap key yang dipakai di klien (tr(), data-i18n) ada di id_ID', () => {
  const base = load('id_ID.lang');
  const namespaces = [...new Set([...base.keys()].map(k => k.split('.')[0]))].filter(ns => ns !== 'err');
  const literal = new RegExp("'((?:" + namespaces.join('|') + ")\\.[A-Za-z0-9_.-]*)'", 'g');
  const known = key => base.has(key) || [...base.keys()].some(k => k.startsWith(key));
  const used = new Map();
  for (const file of walk(path.join(ROOT, 'public'))) {
    const src = fs.readFileSync(file, 'utf8').replace(/setSetting\('[^']*'/g, 'setSetting(');
    for (const m of src.matchAll(literal)) used.set(m[1], file);
    for (const m of src.matchAll(/data-i18n(?:-[a-z]+)?="([A-Za-z0-9_.-]+)"/g)) used.set(m[1], file);
  }
  const missing = [...used].filter(([k]) => !known(k)).map(([k, f]) => k + ' (' + path.relative(ROOT, f) + ')');
  assert.deepEqual(missing, []);
});

test('setiap kode error server (err.*) ada di bahasa', () => {
  const base = load('id_ID.lang');
  const used = new Set();
  const dirs = [path.join(ROOT, 'server'), path.join(ROOT, 'index.js')];
  const scan = p => {
    if (fs.statSync(p).isDirectory()) fs.readdirSync(p).forEach(n => scan(path.join(p, n)));
    else if (/\.js$/.test(p) && !/\.test\.js$/.test(p)) {
      for (const m of fs.readFileSync(p, 'utf8').matchAll(/'(err\.[a-z0-9_]+)'/g)) used.add(m[1]);
    }
  };
  dirs.forEach(scan);
  assert.deepEqual([...used].filter(k => !base.has(k)), []);
});

test('tab file manager dan tombol home memakai key terjemahan', () => {
  const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  const labels = [
    ['filePublic', 'files.publikasikan'],
    ['fileSort', 'files.urutkan'],
    ['fileAdd', 'files.tambah'],
    ['fileRefresh', 'files.segarkan'],
    ['fileSelect', 'files.pilih'],
    ['sbCopy', 'files.salin'],
    ['sbCut', 'files.pindahkan'],
    ['sbZip', 'files.zip'],
    ['sbDel', 'files.hapus'],
    ['sbMore', 'common.more']
  ];
  for (const [id, key] of labels) {
    const match = html.match(new RegExp(`<button\\b(?=[^>]*\\bid="${id}")[^>]*>[\\s\\S]*?<\\/button>`));
    assert.ok(match, 'missing button: ' + id);
    assert.ok(match[0].includes(`data-i18n="${key}"`), id + ' needs ' + key);
  }
  assert.match(html, /id="osHomeButton"[^>]*data-i18n-aria="ui\.home"/);
});
