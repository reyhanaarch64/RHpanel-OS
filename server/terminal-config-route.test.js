'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { HttpError } = require('./lib/errors');
const registerTerminalConfigRoutes = require('./routes/terminal-config');

test('terminal config route migrates legacy settings and rejects invalid raw edits without overwriting', async () => {
  const dataDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'rhpanel-terminal-'));
  try {
    await fs.promises.writeFile(path.join(dataDir, 'settings.json'), JSON.stringify({
      terminal: { keybar: [[{ label: 'ls', type: 'command', value: 'ls' }], [{ label: 'F1', type: 'key', value: 'F1' }]] }
    }));
    const handlers = {};
    const app = {
      get: (route, fn) => { handlers['GET ' + route] = fn; },
      put: (route, fn) => { handlers['PUT ' + route] = fn; }
    };
    registerTerminalConfigRoutes(app, { wrap: fn => fn, HttpError, dataDir });
    const get = async () => {
      const response = {};
      await handlers['GET /api/terminal/config']({}, { json(value) { Object.assign(response, value); } });
      return response;
    };
    const migrated = await get();
    assert.equal(migrated.config.macros.legacy_1_1, 'ls\r');
    assert.match(await fs.promises.readFile(path.join(dataDir, 'terminal.properties'), 'utf8'), /extra-keys = /);

    await assert.rejects(
      handlers['PUT /api/terminal/config']({ body: { text: 'extra-keys = [["@missing"],["ESC"]]\n' } }, { json() {} }),
      error => error instanceof HttpError && error.status === 400
    );
    assert.deepEqual((await get()).config, migrated.config);

    const imported = {};
    await handlers['PUT /api/terminal/config']({
      body: { legacyKeybar: [[{ label: 'CTRL+C', type: 'key', value: 'C-C' }], [{ label: 'copy', type: 'text', value: 'x' }]] }
    }, { json(value) { Object.assign(imported, value); } });
    assert.equal(imported.config.buttons.legacy_1_1.value, 'C-C');
    assert.equal(imported.config.buttons.legacy_2_1.value, 'x');
  } finally {
    await fs.promises.rm(dataDir, { recursive: true, force: true });
  }
});
