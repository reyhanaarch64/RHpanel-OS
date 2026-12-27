'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { ensureDir } = require('../lib/store');
const { SYSTEM_WALLPAPERS, isSystemWallpaperId, renderSystemWallpaper } = require('../lib/system-wallpapers');

const MAX_BYTES = 10 * 1024 * 1024;
const MAX_FILES = 30;
const ID_RE = /^[a-f0-9]{16}\.(png|jpg|webp|avif)$/;
const TYPES = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', avif: 'image/avif' };

// kenali format dari magic bytes (SVG sengaja tidak didukung)
function sniffImage(buf) {
  if (buf.length < 16) return null;
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  if (buf.toString('latin1', 4, 8) === 'ftyp' && ['avif', 'avis'].includes(buf.toString('latin1', 8, 12))) return 'avif';
  return null;
}

function registerWallpaperRoutes(app, { wrap, HttpError, guard, dataDir }) {
  const dir = path.join(dataDir, 'wallpapers');
  const settingsFile = path.join(dataDir, 'settings.json');
  const fsp = fs.promises;

  async function list() {
    await ensureDir(dir);
    const out = [];
    for (const name of await fsp.readdir(dir)) {
      if (!ID_RE.test(name)) continue;
      const st = await fsp.stat(path.join(dir, name));
      out.push({ id: name, size: st.size, mtime: st.mtimeMs });
    }
    return out.sort((a, b) => b.mtime - a.mtime);
  }

  app.get('/api/wallpapers', wrap(async (req, res) => res.json({
    items: await list(),
    system: SYSTEM_WALLPAPERS.map(({ id, name }) => ({ id, name }))
  })));

  // sumber: { data: base64 } (upload dari perangkat) atau { path } (gambar di disk, dalam scope panel)
  app.post('/api/wallpapers', wrap(async (req, res) => {
    const body = req.body || {};
    let buf;
    if (typeof body.path === 'string') {
      const real = await guard(body.path);
      const st = await fsp.stat(real);
      if (!st.isFile() || st.size > MAX_BYTES) throw new HttpError(413, 'gambar terlalu besar (maks 10 MB) atau bukan file', 'err.wallpaper_big');
      buf = await fsp.readFile(real);
    } else if (typeof body.data === 'string') {
      if (body.data.length > Math.ceil(MAX_BYTES * 4 / 3) + 16) throw new HttpError(413, 'gambar terlalu besar (maks 10 MB) atau bukan file', 'err.wallpaper_big');
      buf = Buffer.from(body.data, 'base64');
      if (buf.length > MAX_BYTES) throw new HttpError(413, 'gambar terlalu besar (maks 10 MB) atau bukan file', 'err.wallpaper_big');
    } else {
      throw new HttpError(400, 'sumber wallpaper tidak valid', 'err.wallpaper_source');
    }
    const kind = sniffImage(buf);
    if (!kind) throw new HttpError(400, 'format gambar tidak didukung (PNG, JPEG, WebP, AVIF)', 'err.wallpaper_format');
    const id = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16) + '.' + kind;
    const existing = await list();
    if (!existing.some(item => item.id === id)) {
      if (existing.length >= MAX_FILES) throw new HttpError(409, 'jumlah wallpaper maksimal ' + MAX_FILES, 'err.wallpaper_limit', { max: MAX_FILES });
      const file = path.join(dir, id);
      const tmp = file + '.' + crypto.randomBytes(4).toString('hex') + '.tmp';
      await fsp.writeFile(tmp, buf, { mode: 0o600 });
      await fsp.rename(tmp, file);
    }
    res.json({ id });
  }));

  app.get('/api/wallpapers/:id', wrap(async (req, res) => {
    if (isSystemWallpaperId(req.params.id)) {
      res.set({ 'Content-Type': 'image/svg+xml', 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff' });
      return res.send(renderSystemWallpaper(req.params.id));
    }
    if (!ID_RE.test(req.params.id)) throw new HttpError(404, 'wallpaper tidak ditemukan', 'err.wallpaper_missing');
    const file = path.join(dir, req.params.id);
    const data = await fsp.readFile(file).catch(() => null);
    if (!data) throw new HttpError(404, 'wallpaper tidak ditemukan', 'err.wallpaper_missing');
    res.set({ 'Content-Type': TYPES[req.params.id.split('.')[1]], 'Cache-Control': 'private, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' });
    res.send(data);
  }));

  app.get('/login-wallpaper', wrap(async (req, res) => {
    let id = null;
    try {
      const settings = JSON.parse(await fsp.readFile(settingsFile, 'utf8'));
      id = settings && settings.wallpaper && settings.wallpaper.id;
    } catch (error) {
      if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
    }
    if (isSystemWallpaperId(id)) {
      res.set({ 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      return res.send(renderSystemWallpaper(id));
    }
    if (typeof id !== 'string' || !ID_RE.test(id)) return res.status(404).end();
    const data = await fsp.readFile(path.join(dir, id)).catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (!data) return res.status(404).end();
    res.set({ 'Content-Type': TYPES[id.split('.')[1]], 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.send(data);
  }));

  app.delete('/api/wallpapers/:id', wrap(async (req, res) => {
    if (!ID_RE.test(req.params.id)) throw new HttpError(404, 'wallpaper tidak ditemukan', 'err.wallpaper_missing');
    await fsp.rm(path.join(dir, req.params.id), { force: true });
    res.json({ ok: true });
  }));
}

module.exports = registerWallpaperRoutes;
module.exports.sniffImage = sniffImage;
