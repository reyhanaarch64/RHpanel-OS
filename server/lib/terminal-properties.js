'use strict';

const { parseKv } = require('./kv');

const KEY_NAMES = new Set([
  'ESC', 'TAB', 'CTRL', 'ALT', 'HOME', 'END', 'PGUP', 'PGDN',
  'UP', 'DOWN', 'LEFT', 'RIGHT',
  'C-X', 'C-O', 'C-W', 'C-G', 'C-C', 'C-D', 'C-Z', 'C-L', 'C-R', 'C-U', 'C-K', 'C-Y',
  ...Array.from({ length: 12 }, (_, index) => 'F' + (index + 1))
]);
const ID_RE = /^[a-z][a-z0-9_-]{0,31}$/i;
const DEFAULT_CONFIG = {
  rows: [
    ['ESC', '@slash', '@minus', 'HOME', 'UP', 'END', 'PGUP'],
    ['TAB', 'CTRL', 'ALT', 'LEFT', 'DOWN', 'RIGHT', 'PGDN']
  ],
  buttons: {
    slash: { label: '/', action: 'text', value: '/' },
    minus: { label: '-', action: 'text', value: '-' }
  },
  macros: {}
};

function invalid(message) {
  throw new Error('terminal.properties: ' + message);
}

function plainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function validateTerminalConfig(input) {
  if (!plainObject(input)) invalid('konfigurasi harus berupa objek');
  if (Object.keys(input).some(key => !['rows', 'buttons', 'macros'].includes(key))) invalid('properti konfigurasi tidak dikenal');

  const macrosInput = plainObject(input.macros) ? input.macros : null;
  if (!macrosInput) invalid('macro harus berupa objek');
  if (Object.keys(macrosInput).length > 24) invalid('maksimal 24 macro');
  const macros = {};
  for (const [id, value] of Object.entries(macrosInput)) {
    if (!ID_RE.test(id)) invalid('nama macro tidak valid: ' + id);
    if (typeof value !== 'string' || !value.length || value.length > 2048 || value.includes('\0')) {
      invalid('isi macro ' + id + ' tidak valid');
    }
    macros[id] = value;
  }

  const buttonsInput = plainObject(input.buttons) ? input.buttons : null;
  if (!buttonsInput) invalid('button harus berupa objek');
  if (Object.keys(buttonsInput).length > 24) invalid('maksimal 24 button');
  const buttons = {};
  for (const [id, value] of Object.entries(buttonsInput)) {
    if (!ID_RE.test(id) || !plainObject(value)) invalid('definisi button tidak valid: ' + id);
    const label = typeof value.label === 'string' ? value.label.trim() : '';
    const action = value.action;
    if (!label || label.length > 12 || /[\0\r\n]/.test(label)) invalid('label button ' + id + ' tidak valid');
    if (action === 'key') {
      if (Object.keys(value).some(key => !['label', 'action', 'value'].includes(key)) || !KEY_NAMES.has(value.value)) {
        invalid('key pada button ' + id + ' tidak valid');
      }
      buttons[id] = { label, action, value: value.value };
    } else if (action === 'text') {
      if (Object.keys(value).some(key => !['label', 'action', 'value'].includes(key)) ||
          typeof value.value !== 'string' || !value.value.length || value.value.length > 256 || value.value.includes('\0')) {
        invalid('teks pada button ' + id + ' tidak valid');
      }
      buttons[id] = { label, action, value: value.value };
    } else if (action === 'macro') {
      if (Object.keys(value).some(key => !['label', 'action', 'macro'].includes(key)) ||
          typeof value.macro !== 'string' || !ID_RE.test(value.macro) || !Object.hasOwn(macros, value.macro)) {
        invalid('referensi macro pada button ' + id + ' tidak valid');
      }
      buttons[id] = { label, action, macro: value.macro };
    } else if (action === 'copy' || action === 'paste') {
      if (Object.keys(value).some(key => !['label', 'action'].includes(key))) invalid('button ' + id + ' memiliki properti asing');
      buttons[id] = { label, action };
    } else {
      invalid('aksi button ' + id + ' tidak dikenal');
    }
  }

  if (!Array.isArray(input.rows) || input.rows.length !== 2) invalid('extra-keys harus berisi tepat dua baris');
  const rows = input.rows.map((row, rowIndex) => {
    if (!Array.isArray(row) || row.length > 12) invalid('baris ' + (rowIndex + 1) + ' maksimal berisi 12 tombol');
    return row.map(entry => {
      if (typeof entry !== 'string') invalid('referensi tombol pada baris ' + (rowIndex + 1) + ' tidak valid');
      if (entry.startsWith('@')) {
        const id = entry.slice(1);
        if (!ID_RE.test(id) || !Object.hasOwn(buttons, id)) invalid('referensi button tidak ditemukan: ' + entry);
        return entry;
      }
      if (!KEY_NAMES.has(entry)) invalid('nama key tidak dikenal: ' + entry);
      return entry;
    });
  });
  if (!rows.some(row => row.length)) invalid('extra-keys tidak boleh kosong');

  return { rows, buttons, macros };
}

function parseTerminalProperties(text) {
  if (typeof text !== 'string' || text.length > 32768) invalid('file terlalu besar atau bukan teks');
  const entries = parseKv(text, { name: 'terminal.properties', unquote: false });
  let rows = null;
  const buttons = {};
  const macros = {};
  for (const [key, entry] of entries) {
    let value;
    try { value = JSON.parse(entry.value); }
    catch (error) { invalid('baris ' + entry.line + ': nilai harus JSON yang valid'); }
    if (key === 'extra-keys') {
      rows = value;
    } else if (key.startsWith('button.')) {
      const id = key.slice('button.'.length);
      if (Object.hasOwn(buttons, id)) invalid('button duplikat: ' + id);
      buttons[id] = value;
    } else if (key.startsWith('macro.')) {
      const id = key.slice('macro.'.length);
      if (Object.hasOwn(macros, id)) invalid('macro duplikat: ' + id);
      macros[id] = value;
    } else {
      invalid('key tidak dikenal pada baris ' + entry.line + ': ' + key);
    }
  }
  if (rows === null) invalid('extra-keys tidak ditemukan');
  return validateTerminalConfig({ rows, buttons, macros });
}

function serializeTerminalProperties(input) {
  const config = validateTerminalConfig(input);
  const lines = [
    '# Terminal Extra Keys Configuration',
    'extra-keys = ' + JSON.stringify(config.rows)
  ];
  Object.keys(config.macros).sort().forEach(id => {
    lines.push('macro.' + id + ' = ' + JSON.stringify(config.macros[id]));
  });
  Object.keys(config.buttons).sort().forEach(id => {
    lines.push('button.' + id + ' = ' + JSON.stringify(config.buttons[id]));
  });
  const text = lines.join('\n') + '\n';
  if (text.length > 32768) invalid('file terlalu besar');
  return text;
}

function defaultTerminalConfig() {
  return JSON.parse(JSON.stringify(DEFAULT_CONFIG));
}

function migrateLegacyKeybar(input) {
  if (!Array.isArray(input)) return defaultTerminalConfig();
  const config = { rows: [[], []], buttons: {}, macros: {} };
  input.slice(0, 2).forEach((row, rowIndex) => {
    if (!Array.isArray(row)) return;
    row.slice(0, 12).forEach((item, itemIndex) => {
      if (!plainObject(item) || typeof item.label !== 'string') return;
      const id = 'legacy_' + (rowIndex + 1) + '_' + (itemIndex + 1);
      const label = item.label.trim();
      if (!label || label.length > 12 || /[\0\r\n]/.test(label)) return;
      if (item.type === 'key' && KEY_NAMES.has(item.value)) {
        config.buttons[id] = { label, action: 'key', value: item.value };
      } else if (item.type === 'text' && typeof item.value === 'string' &&
                 item.value.length > 0 && item.value.length <= 256 && !item.value.includes('\0')) {
        config.buttons[id] = { label, action: 'text', value: item.value };
      } else if (item.type === 'command' && typeof item.value === 'string' &&
                 item.value.trim() && item.value.length <= 256 && !/[\0\r\n]/.test(item.value)) {
        const macro = 'legacy_' + (rowIndex + 1) + '_' + (itemIndex + 1);
        config.macros[macro] = item.value + '\r';
        config.buttons[id] = { label, action: 'macro', macro };
      } else {
        return;
      }
      config.rows[rowIndex].push('@' + id);
    });
  });
  try { return validateTerminalConfig(config); }
  catch (error) { return defaultTerminalConfig(); }
}

module.exports = {
  KEY_NAMES,
  defaultTerminalConfig,
  migrateLegacyKeybar,
  parseTerminalProperties,
  serializeTerminalProperties,
  validateTerminalConfig
};
