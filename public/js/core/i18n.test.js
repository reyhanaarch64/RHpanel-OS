'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const I18N = require('./i18n');

test('parseLang: komentar, nilai dengan =, escape newline, key tidak valid diabaikan', () => {
  const d = I18N.parseLang('# c\nui.homescreen = beranda\nui.eq = a = b\nui.nl = baris1\\nbaris2\n!bad = x\n');
  assert.equal(d['ui.homescreen'], 'beranda');
  assert.equal(d['ui.eq'], 'a = b');
  assert.equal(d['ui.nl'], 'baris1\nbaris2');
  assert.equal('!bad' in d, false);
});

test('format placeholder; placeholder tak dikenal dibiarkan', () => {
  assert.equal(I18N.format('{count} item dihapus', { count: 3 }), '3 item dihapus');
  assert.equal(I18N.format('halo {x}', {}), 'halo {x}');
});

test('tr mengembalikan key mentah bila hilang; errText memakai code', () => {
  assert.equal(I18N.tr('tidak.ada.key'), 'tidak.ada.key');
  assert.equal(I18N.errText({ message: 'pesan mentah' }), 'pesan mentah');
});
