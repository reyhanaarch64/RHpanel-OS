'use strict';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// baca header PNG (signature + IHDR) tanpa decode gambar. buf minimal 24 byte pertama file.
function pngInfo(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 24) return null;
  if (!buf.subarray(0, 8).equals(SIGNATURE)) return null;
  if (buf.readUInt32BE(8) !== 13 || buf.toString('latin1', 12, 16) !== 'IHDR') return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

// kembalikan kode error atau null bila ikon valid
function checkIcon(buf, size, { min = 128, max = 1024, maxBytes = 512 * 1024 } = {}) {
  const info = pngInfo(buf);
  if (!info) return { code: 'err.icon_not_png', msg: 'isi icon bukan file PNG yang valid' };
  if (size > maxBytes) return { code: 'err.icon_too_big', msg: 'file icon melebihi 512 KB' };
  if (info.width !== info.height) return { code: 'err.icon_not_square', msg: 'icon harus persegi' };
  if (info.width < min || info.width > max) return { code: 'err.icon_size_range', msg: 'ukuran icon harus 128 sampai 1024 px' };
  return null;
}

module.exports = { pngInfo, checkIcon, SIGNATURE };
