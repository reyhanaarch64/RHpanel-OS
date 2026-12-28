'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  defaultTerminalConfig,
  migrateLegacyKeybar,
  parseTerminalProperties,
  serializeTerminalProperties,
  validateTerminalConfig
} = require('./lib/terminal-properties');

test('terminal.properties serializes and parses keys, custom buttons, and escaped macros', () => {
  const config = defaultTerminalConfig();
  config.rows[1].push('@clear', '@copy', '@paste');
  config.macros.clear = 'clear\r';
  config.buttons.clear = { label: 'CLEAR', action: 'macro', macro: 'clear' };
  config.buttons.copy = { label: 'COPY', action: 'copy' };
  config.buttons.paste = { label: 'PASTE', action: 'paste' };
  const text = serializeTerminalProperties(config);
  assert.match(text, /macro\.clear = "clear\\r"/);
  assert.deepEqual(parseTerminalProperties(text), config);
});

test('terminal.properties rejects unsafe actions, missing references, and oversized rows', () => {
  const config = defaultTerminalConfig();
  config.buttons.bad = { label: 'BAD', action: 'javascript', value: 'alert(1)' };
  config.rows[0].push('@bad');
  assert.throws(() => validateTerminalConfig(config), /aksi button bad tidak dikenal/);
  assert.throws(() => parseTerminalProperties('extra-keys = [["@missing"],["ESC"]]\n'), /referensi button tidak ditemukan/);
  const tooMany = defaultTerminalConfig();
  tooMany.rows[0] = Array(13).fill('ESC');
  assert.throws(() => validateTerminalConfig(tooMany), /maksimal berisi 12 tombol/);
});

test('terminal.properties migrates the previous keybar without losing macros', () => {
  const config = migrateLegacyKeybar([
    [
      { label: 'F1', type: 'key', value: 'F1' },
      { label: 'ls', type: 'command', value: 'ls' }
    ],
    [{ label: '/', type: 'text', value: '/' }]
  ]);
  const roundtrip = parseTerminalProperties(serializeTerminalProperties(config));
  assert.deepEqual(roundtrip.rows, config.rows);
  assert.deepEqual(roundtrip.macros, { legacy_1_2: 'ls\r' });
  assert.deepEqual(roundtrip.buttons.legacy_1_1, { label: 'F1', action: 'key', value: 'F1' });
});
