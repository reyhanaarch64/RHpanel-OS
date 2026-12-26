'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('./layout-core');

const ids = ['files', 'terminal', 'processes', 'packages', 'apps', 'a', 'b', 'c'];
const base = () => L.defaultLayout(ids, { perPage: 4, dockSlots: 4 });
const pageIds = (layout, p) => layout.pages[p].items.map(i => (i.t === 'app' ? i.id : 'F:' + i.apps.join('+')));

test('defaultLayout: dock berisi app utama, sisanya dipaginasi', () => {
  const l = base();
  assert.deepEqual(l.dock, ['files', 'terminal', 'processes', 'packages']);
  assert.deepEqual(pageIds(l, 0), ['apps', 'a', 'b', 'c']);
});

test('moveApp: pindah dalam page memperhitungkan pergeseran indeks', () => {
  const l = base();
  const moved = L.moveApp(l, 'apps', { where: 'page', page: 0, index: 3 });
  assert.deepEqual(pageIds(moved, 0), ['a', 'b', 'apps', 'c']);
  const back = L.moveApp(moved, 'c', { where: 'page', page: 0, index: 0 });
  assert.deepEqual(pageIds(back, 0), ['c', 'a', 'b', 'apps']);
});

test('moveApp: ke dock penuh ditolak, dock dengan slot kosong diterima', () => {
  const l = base();
  assert.equal(L.moveApp(l, 'a', { where: 'dock', index: 0 }, { dockSlots: 4 }), null);
  const freed = L.removeApp(l, 'packages');
  const next = L.moveApp(freed, 'a', { where: 'dock', index: 1 }, { dockSlots: 4 });
  assert.deepEqual(next.dock, ['files', 'a', 'terminal', 'processes']);
});

test('moveApp: membuat page baru bila target page di luar jangkauan, lalu page kosong dibuang', () => {
  let l = L.defaultLayout(['x', 'y'], { dockSlots: 0, preferredDock: [] });
  l = L.moveApp(l, 'y', { where: 'page', page: 1, index: 0 });
  assert.equal(l.pages.length, 2);
  l = L.moveApp(l, 'y', { where: 'page', page: 0, index: 0 });
  assert.equal(l.pages.length, 1);
});

test('dropOnto: dua app jadi folder, app ketiga masuk folder', () => {
  let l = base();
  l = L.dropOnto(l, 'a', 'b', 'f1');
  assert.deepEqual(pageIds(l, 0), ['apps', 'F:b+a', 'c']);
  l = L.dropOnto(l, 'c', 'f1', 'f2');
  assert.deepEqual(pageIds(l, 0), ['apps', 'F:b+a+c']);
  assert.equal(L.dropOnto(l, 'apps', 'apps', 'f9'), null);
});

test('folder dengan satu app melebur; mengeluarkan app dari folder', () => {
  let l = L.dropOnto(base(), 'a', 'b', 'f1');
  l = L.moveApp(l, 'a', { where: 'page', page: 0, index: 0 });
  assert.deepEqual(pageIds(l, 0), ['a', 'apps', 'b', 'c']);
});

test('dropOnto: app dari dock tidak bisa membuat folder', () => {
  assert.equal(L.dropOnto(base(), 'files', 'a', 'f1'), null);
});

test('reconcile: buang app yang sudah di-uninstall, tambah app baru, dedupe, trim dock', () => {
  const l = base();
  l.pages[0].items.push({ t: 'app', id: 'ghost' }, { t: 'app', id: 'a' });
  const next = L.reconcile(l, ids.filter(i => i !== 'b').concat(['new1', 'new2']), { perPage: 4, dockSlots: 3 });
  const all = L.allIds(next);
  assert.equal(new Set(all).size, all.length);
  assert.ok(!all.includes('ghost') && !all.includes('b'));
  assert.ok(all.includes('new1') && all.includes('new2'));
  assert.equal(next.dock.length, 3);
  assert.ok(next.pages.every(p => p.items.length <= 4));
});

test('reconcile: layout kosong/rusak memakai default; renameFolder membatasi panjang', () => {
  assert.deepEqual(L.reconcile(null, ids, { perPage: 4 }).dock.length, 4);
  let l = L.dropOnto(base(), 'a', 'b', 'f1');
  l = L.renameFolder(l, 'f1', '  ' + 'x'.repeat(60));
  assert.equal(l.pages[0].items[1].name.length, 40);
});

test('hideApp/showApp: sembunyi dari home, reconcile tidak memunculkannya lagi, showApp memasang di akhir', () => {
  let l = L.hideApp(base(), 'a');
  assert.ok(l.hidden.includes('a'));
  assert.ok(!L.allIds(l).includes('a'));
  l = L.reconcile(l, ids, { perPage: 4, dockSlots: 4 });
  assert.ok(!L.allIds(l).includes('a') && l.hidden.includes('a'));
  l = L.showApp(l, 'a', { perPage: 4 });
  assert.ok(L.allIds(l).includes('a') && !l.hidden.includes('a'));
});

test('moveFolder: folder berpindah antar posisi/page', () => {
  let l = L.dropOnto(base(), 'a', 'b', 'f1');
  l = L.moveFolder(l, 'f1', { page: 0, index: 0 });
  assert.deepEqual(pageIds(l, 0), ['F:b+a', 'apps', 'c']);
  l = L.moveFolder(l, 'f1', { page: 1, index: 0 });
  assert.deepEqual(pageIds(l, 1), ['F:b+a']);
});

test('dissolveFolder: isi folder kembali jadi app biasa di posisi yang sama', () => {
  let l = L.dropOnto(base(), 'a', 'b', 'f1');
  l = L.dissolveFolder(l, 'f1');
  assert.deepEqual(pageIds(l, 0), ['apps', 'b', 'a', 'c']);
});
