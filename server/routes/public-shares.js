'use strict';

const { createPublicShareService } = require('../services/public-share');

function registerPublicShares(app, deps) {
  const { wrap, HttpError, guard, path, fsp, crypto, dataDir, publicDir, tickets, lstatOrNull } = deps;
  const {
    publicShares, dropPublicUnder, newPublicSlug, publicUrl, mimeByName, normExclude,
    savePublicShares, serveDirShare
  } = createPublicShareService(deps);
  const thumbnailDir = path.join(dataDir, 'public-thumbnails');
  const thumbnailLimit = 5 * 1024 * 1024;
  const thumbnailTypes = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', avif: 'image/avif' };
  const thumbnailIdRe = /^[a-f0-9]{32}\.(png|jpg|webp|avif)$/;

  function sniffThumbnail(buf) {
    if (buf.length < 16) return null;
    if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
    if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'webp';
    if (buf.toString('latin1', 4, 8) === 'ftyp' && ['avif', 'avis'].includes(buf.toString('latin1', 8, 12))) return 'avif';
    return null;
  }

  async function saveThumbnail(data) {
    if (data.length > Math.ceil(thumbnailLimit * 4 / 3) + 4) {
      throw new HttpError(413, 'thumbnail maksimal 5 MB', 'err.public_thumbnail_size');
    }
    if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data)) {
      throw new HttpError(400, 'thumbnail tidak valid', 'err.public_thumbnail_format');
    }
    const buf = Buffer.from(data, 'base64');
    if (!buf.length || buf.length > thumbnailLimit) throw new HttpError(413, 'thumbnail maksimal 5 MB', 'err.public_thumbnail_size');
    const kind = sniffThumbnail(buf);
    if (!kind) throw new HttpError(400, 'thumbnail harus PNG, JPEG, WebP, atau AVIF', 'err.public_thumbnail_format');
    const id = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 32) + '.' + kind;
    await fsp.mkdir(thumbnailDir, { recursive: true, mode: 0o700 });
    const file = path.join(thumbnailDir, id);
    if (!(await lstatOrNull(file))) {
      const tmp = file + '.' + crypto.randomBytes(4).toString('hex') + '.tmp';
      try {
        await fsp.writeFile(tmp, buf, { mode: 0o600, flag: 'wx' });
        await fsp.rename(tmp, file);
      } catch (error) {
        await fsp.rm(tmp, { force: true });
        if (error.code !== 'EEXIST') throw error;
      }
    }
    return id;
  }

  // url publikasi: file /p/slug/nama, folder /p/slug/
  function entryUrl(req, e, key) {
    return publicUrl(req, e.slug, e.type === 'dir' ? '' : (e.name || path.basename(key)));
  }

  app.get('/publics', (req, res) => {
    res.set({
      'Cache-Control': 'no-cache',
      'Content-Security-Policy': "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer'
    });
    res.sendFile(path.join(publicDir, 'publics.html'), error => {
      if (error && !res.headersSent) res.status(404).end();
    });
  });

  // dashboard publik, tanpa token; entri lama tanpa metadata wajib sengaja tidak ditampilkan.
  app.get('/publics/data', wrap(async (req, res) => {
    const items = [];
    for (const [filePath, e] of Object.entries(publicShares.files)) {
      if (!e.active || !/^[a-f0-9]{8,16}$/.test(String(e.slug || '')) ||
          typeof e.title !== 'string' || !e.title.trim() || !['file', 'dir'].includes(e.type)) continue;
      let real;
      try { real = await guard(filePath); } catch (error) { continue; }
      const st = await lstatOrNull(real);
      const isDir = e.type === 'dir';
      if (!st || (isDir ? !st.isDirectory() : !st.isFile())) continue;
      items.push({
        slug: e.slug,
        title: e.title,
        description: typeof e.description === 'string' ? e.description : '',
        type: isDir ? 'dir' : 'file',
        name: e.name || path.basename(real),
        url: '/p/' + e.slug + (isDir ? '/' : '/' + encodeURIComponent(e.name || path.basename(real))),
        thumbnailUrl: e.thumbnail && thumbnailIdRe.test(e.thumbnail) ? '/publics/image/' + e.slug : null,
        size: st.isFile() ? st.size : null,
        updatedAt: e.updatedAt || e.createdAt || null
      });
    }
    items.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    res.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
    res.json({ items });
  }));

  app.get('/publics/image/:slug', wrap(async (req, res) => {
    const slug = String(req.params.slug || '').toLowerCase();
    if (!/^[a-f0-9]{8,16}$/.test(slug)) return res.status(404).end();
    const entry = Object.values(publicShares.files).find(e =>
      e.slug === slug && e.active && typeof e.title === 'string' && e.title.trim() && e.thumbnail
    );
    if (!entry || !thumbnailIdRe.test(entry.thumbnail)) return res.status(404).end();
    const data = await fsp.readFile(path.join(thumbnailDir, entry.thumbnail)).catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (!data) return res.status(404).end();
    const ext = entry.thumbnail.split('.').pop();
    res.set({
      'Content-Type': thumbnailTypes[ext],
      'Cache-Control': 'public, max-age=86400, immutable',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox"
    });
    res.send(data);
  }));

  // publik, tanpa token
  app.get(['/p/:slug', '/p/:slug/*'], wrap(async (req, res) => {
    const slug = String(req.params.slug || '').toLowerCase();
    if (!/^[a-f0-9]{8,16}$/.test(slug)) return res.status(404).send('tidak ditemukan');
    let entry = null, filePath = null;
    for (const [p, e] of Object.entries(publicShares.files)) {
      if (e.slug === slug) { entry = e; filePath = p; break; }
    }
    if (!entry || !entry.active || typeof entry.title !== 'string' || !entry.title.trim()) return res.status(404).send('tidak dipublikasikan');
    if (entry.type === 'dir') {
      let root;
      try { root = await guard(filePath); } catch (e) { return res.status(404).send('tidak ditemukan'); }
      return serveDirShare(req, res, entry, root);
    }
    let real;
    try { real = await guard(filePath); } catch (e) { return res.status(404).send('tidak ditemukan'); }
    const st = await lstatOrNull(real);
    if (!st || !st.isFile()) return res.status(404).send('bukan file');
    entry.hits = (entry.hits || 0) + 1;
    entry.lastAccess = Date.now();
    try { savePublicShares(); } catch (e) { /* abaikan */ }
    res.set({
      'Content-Type': mimeByName(entry.name || path.basename(real)),
      'Content-Length': String(st.size),
      'Content-Disposition': 'inline; filename="' + String(entry.name || path.basename(real)).replace(/["\\]/g, '_') + '"',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
      'Cache-Control': 'public, max-age=120',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox"
    });
    res.sendFile(real, { dotfiles: 'allow' }, err => {
      if (err && !res.headersSent) res.status(404).end();
    });
  }));
  app.options(['/p/:slug', '/p/:slug/*'], (req, res) => {
    res.set({
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': '86400'
    }).status(204).end();
  });

  app.get('/api/public', wrap(async (req, res) => {
    const items = [];
    for (const [filePath, e] of Object.entries(publicShares.files)) {
      const st = await lstatOrNull(filePath);
      const isDir = e.type === 'dir';
      items.push({
        path: filePath,
        name: e.name || path.basename(filePath),
        title: typeof e.title === 'string' ? e.title : '',
        description: typeof e.description === 'string' ? e.description : '',
        thumbnail: e.thumbnail && thumbnailIdRe.test(e.thumbnail) ? e.thumbnail : null,
        needsRepublish: !(typeof e.title === 'string' && e.title.trim()),
        type: isDir ? 'dir' : 'file',
        recursive: isDir ? !!e.recursive : undefined,
        exclude: isDir ? (e.exclude || []) : undefined,
        slug: e.slug,
        active: !!e.active && !!(typeof e.title === 'string' && e.title.trim()),
        url: typeof e.title === 'string' && e.title.trim() ? entryUrl(req, e, filePath) : null,
        createdAt: e.createdAt || null,
        updatedAt: e.updatedAt || null,
        hits: e.hits || 0,
        lastAccess: e.lastAccess || null,
        exists: !!(st && (isDir ? st.isDirectory() : st.isFile())),
        size: st && st.isFile() ? st.size : null
      });
    }
    items.sort((a, b) => {
      if (a.active !== b.active) return a.active ? -1 : 1;
      return (b.updatedAt || 0) - (a.updatedAt || 0);
    });
    res.json({ items });
  }));

  app.post('/api/public/publish', wrap(async (req, res) => {
    const body = req.body || {};
    const input = body.path;
    if (typeof input !== 'string') throw new HttpError(400, 'path wajib', 'err.path_required');
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    if (!title) throw new HttpError(400, 'nama publik wajib diisi', 'err.public_title_required');
    if (Array.from(title).length > 120) throw new HttpError(400, 'nama publik maksimal 120 karakter', 'err.public_title_length');
    if (body.description !== undefined && typeof body.description !== 'string') {
      throw new HttpError(400, 'deskripsi tidak valid', 'err.public_description');
    }
    const description = String(body.description || '');
    if (Array.from(description).length > 500) throw new HttpError(400, 'deskripsi maksimal 500 karakter', 'err.public_description_length');
    if (body.removeThumbnail !== undefined && typeof body.removeThumbnail !== 'boolean') {
      throw new HttpError(400, 'thumbnail tidak valid', 'err.public_thumbnail_format');
    }
    if (body.thumbnailData !== undefined && typeof body.thumbnailData !== 'string') {
      throw new HttpError(400, 'thumbnail tidak valid', 'err.public_thumbnail_format');
    }
    const real = await guard(input);
    const st = await fsp.lstat(real);
    const isDir = st.isDirectory();
    if (!isDir && !st.isFile()) throw new HttpError(400, 'hanya file atau folder yang bisa dipublikasikan', 'err.publish_type');
    if (isDir && real === '/') throw new HttpError(400, 'folder / terlalu luas untuk dipublikasikan', 'err.publish_root');
    const name = path.basename(real);
    const now = Date.now();
    let e = publicShares.files[real];
    const previousThumbnail = e && e.thumbnail;
    // jenisnya berubah (file jadi folder atau sebaliknya) → dianggap entri baru
    if (e && ((e.type === 'dir' ? 'dir' : 'file') !== (isDir ? 'dir' : 'file'))) e = null;
    let thumbnail = e && e.thumbnail || null;
    if (body.removeThumbnail) thumbnail = null;
    if (body.thumbnailData) thumbnail = await saveThumbnail(body.thumbnailData);
    if (!e) {
      // entri baru / setelah dihapus dari data → slug random baru
      e = { slug: newPublicSlug(), name, active: true, createdAt: now, updatedAt: now, hits: 0, lastAccess: null };
      if (isDir) { e.type = 'dir'; e.recursive = false; e.exclude = []; }
      publicShares.files[real] = e;
    } else {
      // cabut lalu publish lagi → slug tetap
      e.name = name;
      e.active = true;
      e.updatedAt = now;
      if (!e.slug) e.slug = newPublicSlug();
    }
    e.title = title;
    e.description = description;
    e.thumbnail = thumbnail;
    e.type = isDir ? 'dir' : 'file';
    if (isDir) {
      if (typeof body.recursive === 'boolean') e.recursive = body.recursive;
      if (body.exclude !== undefined) e.exclude = normExclude(body.exclude);
    }
    savePublicShares();
    res.json({
      ok: true,
      path: real,
      name: e.name,
      title: e.title,
      description: e.description,
      thumbnail: e.thumbnail,
      type: isDir ? 'dir' : 'file',
      recursive: isDir ? !!e.recursive : undefined,
      exclude: isDir ? e.exclude : undefined,
      slug: e.slug,
      active: true,
      url: entryUrl(req, e, real),
      hits: e.hits || 0
    });
  }));

  // ubah mode dan pengecualian folder yang sudah dipublikasikan
  app.post('/api/public/settings', wrap(async (req, res) => {
    const body = req.body || {};
    if (typeof body.path !== 'string') throw new HttpError(400, 'path wajib', 'err.path_required');
    const real = await guard(body.path);
    const e = publicShares.files[real];
    if (!e || e.type !== 'dir' || typeof e.title !== 'string' || !e.title.trim()) {
      throw new HttpError(404, 'folder belum dipublikasikan ulang', 'err.folder_not_published');
    }
    if (typeof body.recursive === 'boolean') e.recursive = body.recursive;
    if (body.exclude !== undefined) e.exclude = normExclude(body.exclude);
    e.updatedAt = Date.now();
    savePublicShares();
    res.json({ ok: true, path: real, recursive: !!e.recursive, exclude: e.exclude || [] });
  }));

  app.post('/api/public/unpublish', wrap(async (req, res) => {
    const input = req.body && req.body.path;
    if (typeof input !== 'string') throw new HttpError(400, 'path wajib', 'err.path_required');
    const real = await guard(input);
    const e = publicShares.files[real];
    if (!e) throw new HttpError(404, 'belum pernah dipublikasikan', 'err.not_published');
    e.active = false;
    e.updatedAt = Date.now();
    savePublicShares();
    res.json({
      ok: true,
      path: real,
      name: e.name,
      slug: e.slug,
      active: false,
      url: entryUrl(req, e, real)
    });
  }));

  // hapus entri dari database publikasi (bukan file fisik) → publish lagi dapat URL baru
  app.post('/api/public/remove', wrap(async (req, res) => {
    const input = req.body && req.body.path;
    if (typeof input !== 'string') throw new HttpError(400, 'path wajib', 'err.path_required');
    const real = await guard(input);
    const e = publicShares.files[real];
    if (!e) throw new HttpError(404, 'tidak ada di data publikasi', 'err.not_in_publish_data');
    const snapshot = { path: real, name: e.name, slug: e.slug, thumbnail: e.thumbnail };
    delete publicShares.files[real];
    savePublicShares();
    res.json({ ok: true, removed: snapshot });
  }));

  app.get('/dl/:id', (req, res) => {
    const t = tickets.get(req.params.id);
    if (!t || t.exp < Date.now()) { tickets.delete(req.params.id); return res.status(404).send('tiket kedaluwarsa'); }
    res.set('Content-Security-Policy', "default-src 'none'; sandbox");
    const cb = err => { if (err && !res.headersSent) res.status(404).end(); };
    if (t.inline) res.sendFile(t.real, { dotfiles: 'allow' }, cb);
    else res.download(t.real, path.basename(t.real), { dotfiles: 'allow' }, cb);
  });
  return { publicShares, dropPublicUnder };
}

module.exports = registerPublicShares;
