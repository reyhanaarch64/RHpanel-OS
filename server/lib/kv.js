'use strict';

// parser format `key = value` (satu per baris). dipakai panel.conf dan file .lang
function parseKv(text, { name = 'file', keyRe = /^[A-Za-z0-9_.-]+$/, unquote = true } = {}) {
  const out = new Map();
  const lines = String(text).replace(/^\uFEFF/, '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) throw new Error(name + ':' + (i + 1) + ': format harus key = value');
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (!keyRe.test(key)) throw new Error(name + ':' + (i + 1) + ': key tidak valid: ' + key);
    if (out.has(key)) throw new Error(name + ':' + (i + 1) + ': key duplikat: ' + key);
    if (unquote && value.length >= 2 && ((value[0] === '"' && value.endsWith('"')) || (value[0] === "'" && value.endsWith("'")))) {
      value = value.slice(1, -1);
    }
    out.set(key, { value, line: i + 1 });
  }
  return out;
}

module.exports = { parseKv };
