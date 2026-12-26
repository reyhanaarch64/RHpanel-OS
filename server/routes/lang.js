'use strict';

const fs = require('fs');
const path = require('path');

const FILE_RE = /^[a-z]{2,3}_[A-Za-z0-9]{2,8}\.lang$/;

// /lang/* publik (dibutuhkan layar login). folder bawaan + folder bahasa tambahan milik user
function registerLangRoutes(app, { wrap, HttpError, appRoot, userLangDir }) {
  const builtin = path.join(appRoot, 'lang');
  const readList = async dir => {
    try {
      const data = JSON.parse(await fs.promises.readFile(path.join(dir, 'list.json'), 'utf8'));
      const out = {};
      for (const [file, label] of Object.entries(data || {})) {
        if (FILE_RE.test(file) && typeof label === 'string') out[file] = label.slice(0, 60);
      }
      return out;
    } catch (error) { return {}; }
  };

  app.get('/lang/list.json', wrap(async (req, res) => {
    const merged = { ...(await readList(builtin)), ...(await readList(userLangDir)) };
    res.set('Cache-Control', 'no-cache').json(merged);
  }));
  app.get('/lang/:file', wrap(async (req, res) => {
    if (!FILE_RE.test(req.params.file)) throw new HttpError(404, 'file bahasa tidak ditemukan', 'err.lang_missing');
    for (const dir of [userLangDir, builtin]) {
      const text = await fs.promises.readFile(path.join(dir, req.params.file), 'utf8').catch(() => null);
      if (text !== null) return res.set({ 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' }).type('text/plain; charset=utf-8').send(text);
    }
    throw new HttpError(404, 'file bahasa tidak ditemukan', 'err.lang_missing');
  }));
}

module.exports = registerLangRoutes;
