'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { parseKv } = require('./lib/kv');

const VERSION = '0.11.0';
const HOSTNAME = /^(?=.{1,253}$)(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(?:\.(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?))*\.?$/;
const SCOPES = ['user', 'full'];

// type: int | bool | str. min/max hanya untuk int.
const SCHEMA = Object.freeze({
  bind: { type: 'str', def: '127.0.0.1' },
  port: { type: 'int', def: 9900, min: 1, max: 65535 },
  scope: { type: 'str', def: 'user' },
  scope_path: { type: 'str', def: '' },
  token_file: { type: 'str', def: '' },
  data_dir: { type: 'str', def: '' },
  apps_dir: { type: 'str', def: '' },
  max_read_bytes: { type: 'int', def: 5 * 1024 * 1024, min: 1024, max: 100 * 1024 * 1024 },
  max_auth_failures: { type: 'int', def: 5, min: 1, max: 100 },
  auth_ban_minutes: { type: 'int', def: 15, min: 1, max: 24 * 60 },
  file_ticket_minutes: { type: 'int', def: 5, min: 1, max: 60 },
  websocket_ticket_seconds: { type: 'int', def: 120, min: 1, max: 600 },
  max_terminals: { type: 'int', def: 8, min: 1, max: 100 },
  trust_proxy: { type: 'int', def: 0, min: 0, max: 5 },
  storage_quota_mb: { type: 'int', def: 100, min: 1, max: 100000 }
});

function configError(message) {
  throw new Error('panel.conf: ' + message);
}

function coerce(key, entry) {
  const spec = SCHEMA[key];
  const where = 'baris ' + entry.line + ': ' + key + ' ';
  if (spec.type === 'int') {
    if (!/^-?\d+$/.test(entry.value)) configError(where + 'harus bilangan bulat');
    const n = Number(entry.value);
    if (!Number.isSafeInteger(n) || n < spec.min || n > spec.max) {
      configError(where + 'harus antara ' + spec.min + ' dan ' + spec.max);
    }
    return n;
  }
  return entry.value;
}

// urutan: --config=<path> > $RHPANEL_CONF > ./panel.conf > ~/.config/rhpanel/panel.conf > /etc/rhpanel/panel.conf
function locateConfig(appRoot, argv, env, home) {
  const flag = argv.find(arg => arg.startsWith('--config='));
  const explicit = flag ? flag.slice('--config='.length) : (env.RHPANEL_CONF || '');
  if (explicit) {
    if (!path.isAbsolute(explicit)) return { file: path.resolve(explicit), required: true };
    return { file: explicit, required: true };
  }
  const candidates = [
    path.join(appRoot, 'panel.conf'),
    path.join(home, '.config', 'rhpanel', 'panel.conf'),
    '/etc/rhpanel/panel.conf'
  ];
  for (const file of candidates) if (fs.existsSync(file)) return { file, required: false };
  return { file: null, required: false };
}

function loadConfig(rootDir, argv = process.argv, env = process.env, userInfo = os.userInfo()) {
  const appRoot = fs.realpathSync(rootDir);
  const user = Object.freeze({ uid: userInfo.uid, gid: userInfo.gid, name: userInfo.username, home: userInfo.homedir });
  const warnings = [];
  const located = locateConfig(appRoot, argv, env, user.home);
  let entries = new Map();
  if (located.required && !fs.existsSync(located.file)) configError('file tidak ditemukan: ' + located.file);
  if (located.file) {
    let text;
    try { text = fs.readFileSync(located.file, 'utf8'); }
    catch (error) { configError('gagal dibaca (' + located.file + '): ' + error.message); }
    try { entries = parseKv(text, { name: path.basename(located.file) }); }
    catch (error) { throw new Error('panel.conf: ' + error.message); }
    if (process.platform !== 'win32') {
      try {
        if (fs.statSync(located.file).mode & 0o044) warnings.push(located.file + ' bisa dibaca group/other; jalankan chmod 600');
      } catch (error) { /* abaikan */ }
    }
  } else if (located.required) {
    configError('file tidak ditemukan');
  }

  const unknown = [...entries.keys()].filter(key => !Object.prototype.hasOwnProperty.call(SCHEMA, key));
  if (unknown.length) configError('key tidak dikenal: ' + unknown.join(', '));
  const config = {};
  for (const [key, spec] of Object.entries(SCHEMA)) {
    config[key] = entries.has(key) ? coerce(key, entries.get(key)) : spec.def;
  }

  if (!config.bind || config.bind.trim() !== config.bind || (!net.isIP(config.bind) && !HOSTNAME.test(config.bind))) {
    configError('bind harus berupa alamat IP atau hostname yang valid');
  }
  let mode = config.scope;
  if (mode === 'home') {
    warnings.push('scope "home" sudah deprecated, pakai "user"');
    mode = 'user';
  }
  if (!SCOPES.includes(mode)) configError('scope harus "user" atau "full" ("root" sudah dihapus)');
  const isFull = mode === 'full';

  let scope = '/';
  if (!isFull) {
    const requested = config.scope_path || user.home;
    if (!path.isAbsolute(requested)) configError('scope_path harus path absolut');
    try { scope = fs.realpathSync(requested); }
    catch (error) { configError('scope_path tidak dapat diakses: ' + error.message); }
    if (!fs.statSync(scope).isDirectory()) configError('scope_path harus folder');
    if (scope === '/') configError('scope_path "/" hanya bisa dipakai dengan scope = full');
    if (['/dev', '/proc', '/sys', '/tmp'].some(root => scope === root || scope.startsWith(root + '/'))) {
      configError('scope_path tidak boleh berada di /dev, /proc, /sys, atau /tmp');
    }
  }

  const abs = (value, fallback) => {
    const v = value || fallback;
    if (!path.isAbsolute(v)) configError('path harus absolut: ' + v);
    return path.normalize(v);
  };
  const dataDir = abs(config.data_dir, path.join(user.home, '.rhpanel'));
  const appsDir = abs(config.apps_dir, path.join(dataDir, 'apps'));
  const tokenFile = abs(config.token_file, path.join(appRoot, 'token.txt'));

  return Object.freeze({
    version: VERSION,
    confPath: located.file,
    warnings: Object.freeze(warnings),
    user,
    mode,
    isFull,
    port: config.port,
    host: config.bind,
    block: null,
    scope,
    tokenFile,
    dataDir,
    appsDir,
    trustProxy: config.trust_proxy,
    storageQuotaMB: config.storage_quota_mb,
    maxRead: config.max_read_bytes,
    maxFail: config.max_auth_failures,
    banMs: config.auth_ban_minutes * 60 * 1000,
    ticketMs: config.file_ticket_minutes * 60 * 1000,
    wsTicketMs: config.websocket_ticket_seconds * 1000,
    maxTerminals: config.max_terminals,
    mediaRe: /\.(png|jpe?g|gif|webp|bmp|ico|svg|mp4|webm|mov|m4v|mp3|wav|ogg|m4a|flac|aac)$/i,
    // nilai yang aman ditampilkan di Settings (read-only)
    public: Object.freeze({
      bind: config.bind, port: config.port, scope: mode, scope_path: isFull ? '' : scope,
      max_terminals: config.max_terminals, max_auth_failures: config.max_auth_failures,
      auth_ban_minutes: config.auth_ban_minutes, trust_proxy: config.trust_proxy,
      storage_quota_mb: config.storage_quota_mb
    })
  });
}

module.exports = { loadConfig, SCHEMA, VERSION };
