'use strict';

// ubah/tambah baris `key = value` di teks panel.conf tanpa merusak komentar. dipakai Settings (whitelist key)
function applyConf(text, updates) {
  const lines = String(text).split('\n');
  const pending = new Map(Object.entries(updates).map(([k, v]) => [k, String(v)]));
  for (let i = 0; i < lines.length; i++) {
    const m = /^\s*([A-Za-z0-9_.-]+)\s*=/.exec(lines[i]);
    if (m && pending.has(m[1])) {
      lines[i] = m[1] + ' = ' + pending.get(m[1]);
      pending.delete(m[1]);
    }
  }
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  for (const [k, v] of pending) lines.push(k + ' = ' + v);
  return lines.join('\n') + '\n';
}

module.exports = { applyConf };
