'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeSettings, normalizeLayout, DEFAULT_SETTINGS } = require('./lib/prefs');
const { applyConf } = require('./lib/confwrite');

test('settings: default, clamp, dan nilai asing dibuang', () => {
  assert.deepEqual(normalizeSettings(undefined), DEFAULT_SETTINGS);
  const s = normalizeSettings({ theme: 'neon', fontScale: 9, accent: 'red', home: { cols: 99, labels: 'x' }, hack: 1,
    wallpaper: { id: '../../etc/passwd', dim: -5, blur: 100 }, terminal: { shell: 'bash' } });
  assert.equal(s.theme, 'auto');
  assert.equal(s.fontScale, 1.3);
  assert.equal(s.accent, DEFAULT_SETTINGS.accent);
  assert.equal(s.home.cols, 6);
  assert.equal(s.home.labels, true);
  assert.equal(s.wallpaper.id, null);
  assert.equal(s.wallpaper.dim, 0);
  assert.equal(s.wallpaper.blur, 24);
  assert.equal(s.terminal.shell, '/bin/bash');
  assert.equal('hack' in s, false);
});

test('settings: wallpaper id valid diterima', () => {
  assert.equal(normalizeSettings({ wallpaper: { id: 'abcdef0123456789.webp' } }).wallpaper.id, 'abcdef0123456789.webp');
});

test('settings: terminal keybar is no longer stored in settings.json', () => {
  const settings = normalizeSettings({ terminal: { keybar: [
    [{ label: 'F1', type: 'key', value: 'F1' }]
  ] } });
  assert.equal('keybar' in settings.terminal, false);
});

test('layout: id ganda dan item rusak dibersihkan', () => {
  const l = normalizeLayout({
    cols: 10,
    pages: [{ items: [
      { t: 'app', id: 'files' }, { t: 'app', id: 'files' }, { t: 'app', id: 'BAD ID' },
      { t: 'folder', id: 'f1', name: '  Tools  ', apps: ['terminal', 'files', 'x.y'] },
      { t: 'folder', id: 'f2', name: 'kosong', apps: [] }, { t: 'zzz' }
    ] }],
    dock: ['processes', 'terminal', 'packages'],
    hidden: ['zeta', 'files', 'BAD ID']
  });
  assert.equal(l.cols, 6);
  assert.deepEqual(l.pages[0].items, [
    { t: 'app', id: 'files' },
    { t: 'folder', id: 'f1', name: 'Tools', apps: ['terminal', 'x.y'] }
  ]);
  assert.deepEqual(l.dock, ['processes', 'packages']);
  assert.deepEqual(l.hidden, ['zeta']);
});

test('layout: kosong menghasilkan satu page kosong; batas page', () => {
  assert.deepEqual(normalizeLayout(null).pages, [{ items: [] }]);
  const many = normalizeLayout({ pages: Array.from({ length: 30 }, () => ({ items: [] })) });
  assert.equal(many.pages.length, 10);
});

test('applyConf mengganti baris, menambah key baru, menjaga komentar', () => {
  const out = applyConf('# hi\nmax_terminals = 8\nport = 9900\n', { max_terminals: 4, storage_quota_mb: 50 });
  assert.equal(out, '# hi\nmax_terminals = 4\nport = 9900\nstorage_quota_mb = 50\n');
});
