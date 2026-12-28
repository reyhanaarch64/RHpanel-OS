'use strict';

const path = require('path');
const { readJson, writeJsonAtomic } = require('../lib/store');
const { normalizeSettings, normalizeLayout } = require('../lib/prefs');

// settings.json dan layout.json disimpan di data dir user (sinkron antar device)
function registerPrefsRoutes(app, { wrap, dataDir, ensureTerminalConfig = async () => {} }) {
  const settingsFile = path.join(dataDir, 'settings.json');
  const layoutFile = path.join(dataDir, 'layout.json');
  let chain = Promise.resolve();
  const serial = fn => { const next = chain.then(fn, fn); chain = next.catch(() => {}); return next; };

  app.get('/api/settings', wrap(async (req, res) => {
    await ensureTerminalConfig();
    res.json(normalizeSettings(await readJson(settingsFile, {})));
  }));
  app.put('/api/settings', wrap(async (req, res) => {
    await ensureTerminalConfig();
    const value = normalizeSettings(req.body);
    await serial(() => writeJsonAtomic(settingsFile, value));
    res.json(value);
  }));
  app.get('/api/layout', wrap(async (req, res) => {
    const stored = await readJson(layoutFile, null);
    res.json({ layout: stored ? normalizeLayout(stored) : null });
  }));
  app.put('/api/layout', wrap(async (req, res) => {
    const value = normalizeLayout(req.body);
    await serial(() => writeJsonAtomic(layoutFile, value));
    res.json({ layout: value });
  }));
  app.delete('/api/layout', wrap(async (req, res) => {
    await serial(() => require('fs').promises.rm(layoutFile, { force: true }));
    res.json({ ok: true });
  }));
}

module.exports = registerPrefsRoutes;
