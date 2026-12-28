'use strict';

const path = require('path');
const fs = require('fs');
const { readJson, writeTextAtomic } = require('../lib/store');
const {
  defaultTerminalConfig,
  migrateLegacyKeybar,
  parseTerminalProperties,
  serializeTerminalProperties,
  validateTerminalConfig
} = require('../lib/terminal-properties');

function registerTerminalConfigRoutes(app, { wrap, HttpError, dataDir }) {
  const configFile = path.join(dataDir, 'terminal.properties');
  const legacySettingsFile = path.join(dataDir, 'settings.json');
  let chain = Promise.resolve();
  const serial = fn => {
    const next = chain.then(fn, fn);
    chain = next.catch(() => {});
    return next;
  };

  async function readOrInitialize() {
    let text;
    try {
      const file = await fs.promises.open(configFile, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
      try {
        if (!(await file.stat()).isFile()) throw new Error('terminal.properties harus berupa file reguler');
        text = await file.readFile('utf8');
      } finally {
        await file.close();
      }
      try { return { text, config: parseTerminalProperties(text), error: null }; }
      catch (error) { return { text, config: null, error: error.message }; }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }

    const legacy = await readJson(legacySettingsFile, {});
    const keybar = legacy && legacy.terminal && legacy.terminal.keybar;
    const config = migrateLegacyKeybar(keybar);
    text = serializeTerminalProperties(config);
    await writeTextAtomic(configFile, text);
    return { text, config, error: null };
  }

  app.get('/api/terminal/config', wrap(async (req, res) => {
    res.json(await serial(readOrInitialize));
  }));

  app.put('/api/terminal/config', wrap(async (req, res) => {
    const body = req.body || {};
    let config;
    let text;
    try {
      if (typeof body.text === 'string' && body.config === undefined) {
        config = parseTerminalProperties(body.text);
        text = body.text.endsWith('\n') ? body.text : body.text + '\n';
        if (text.length > 32768) throw new Error('terminal.properties: file terlalu besar');
      } else if (body.text === undefined && body.config !== undefined) {
        config = validateTerminalConfig(body.config);
        text = serializeTerminalProperties(config);
      } else if (body.text === undefined && body.config === undefined && Array.isArray(body.legacyKeybar)) {
        config = migrateLegacyKeybar(body.legacyKeybar);
        text = serializeTerminalProperties(config);
      } else {
        throw new Error('kirim salah satu dari text atau config');
      }
    } catch (error) {
      throw new HttpError(400, error.message, 'err.terminal_config_invalid', { error: error.message });
    }

    await serial(async () => {
      await writeTextAtomic(configFile, text);
    });
    res.json({ text, config });
  }));

  return () => serial(readOrInitialize);
}

module.exports = registerTerminalConfigRoutes;
