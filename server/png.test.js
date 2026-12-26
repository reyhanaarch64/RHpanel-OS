'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { pngInfo, checkIcon, SIGNATURE } = require('./lib/png');

function png(w, h) {
  const b = Buffer.alloc(33);
  SIGNATURE.copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'latin1');
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
}

test('png valid dan ukuran terbaca', () => {
  assert.deepEqual(pngInfo(png(512, 512)), { width: 512, height: 512 });
  assert.equal(checkIcon(png(512, 512), 4000), null);
});

test('bukan png: svg, jpeg, terlalu pendek', () => {
  assert.equal(checkIcon(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="512"></svg>'), 60).code, 'err.icon_not_png');
  assert.equal(checkIcon(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40)]), 44).code, 'err.icon_not_png');
  assert.equal(checkIcon(Buffer.alloc(10), 10).code, 'err.icon_not_png');
});

test('tidak persegi, di luar rentang, terlalu besar', () => {
  assert.equal(checkIcon(png(512, 256), 4000).code, 'err.icon_not_square');
  assert.equal(checkIcon(png(64, 64), 4000).code, 'err.icon_size_range');
  assert.equal(checkIcon(png(2048, 2048), 4000).code, 'err.icon_size_range');
  assert.equal(checkIcon(png(512, 512), 600 * 1024).code, 'err.icon_too_big');
});
