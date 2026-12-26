'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { applyConf } = require('../lib/confwrite');
const { SCHEMA } = require('../config');

// key panel.conf yang boleh diubah dari Settings (butuh restart). bind/port/scope sengaja read-only
const EDITABLE = ['max_terminals', 'max_auth_failures', 'auth_ban_minutes', 'file_ticket_minutes',
  'websocket_ticket_seconds', 'storage_quota_mb', 'max_read_bytes', 'trust_proxy'];

function registerSecurityRoutes(app, deps) {
  const { wrap, HttpError, auth, audit, config, state, appRoot } = deps;
  const fsp = fs.promises;
  let usageCache = { at: 0, bytes: 0 };

  async function dirBytes(dir) {
    let total = 0;
    const stack = [dir];
    while (stack.length) {
      const cur = stack.pop();
      let entries;
      try { entries = await fsp.readdir(cur, { withFileTypes: true }); } catch (error) { continue; }
      for (const e of entries) {
        const full = path.join(cur, e.name);
        if (e.isDirectory()) stack.push(full);
        else if (e.isFile()) { try { total += (await fsp.lstat(full)).size; } catch (error) { /* hilang */ } }
      }
    }
    return total;
  }

  app.get('/api/system', wrap(async (req, res) => {
    if (Date.now() - usageCache.at > 30000) usageCache = { at: Date.now(), bytes: await dirBytes(config.dataDir) };
    res.json({
      version: config.version, node: process.version, platform: os.platform() + ' ' + os.release(), arch: process.arch,
      hostname: os.hostname(), uptime: os.uptime(), processUptime: Math.floor(process.uptime()),
      user: { name: config.user.name, uid: config.user.uid, home: config.user.home },
      mode: config.mode, isFull: config.isFull, scope: config.scope,
      confPath: config.confPath, dataDir: config.dataDir, appsDir: config.appsDir,
      conf: config.public, editable: EDITABLE, warnings: config.warnings,
      dataBytes: usageCache.bytes
    });
  }));

  app.put('/api/system/conf', wrap(async (req, res) => {
    const body = req.body || {};
    const updates = {};
    for (const [key, raw] of Object.entries(body)) {
      if (!EDITABLE.includes(key)) throw new HttpError(400, 'key tidak boleh diubah dari Settings: ' + key, 'err.conf_key_locked', { key });
      const spec = SCHEMA[key];
      const n = typeof raw === 'number' ? raw : Number(raw);
      if (!Number.isInteger(n) || n < spec.min || n > spec.max) {
        throw new HttpError(400, key + ' harus antara ' + spec.min + ' dan ' + spec.max, 'err.conf_value_range', { key, min: spec.min, max: spec.max });
      }
      updates[key] = n;
    }
    if (!Object.keys(updates).length) throw new HttpError(400, 'tidak ada perubahan', 'err.conf_empty');
    const file = config.confPath || path.join(appRoot, 'panel.conf');
    let text = '';
    try { text = await fsp.readFile(file, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    const tmp = file + '.' + crypto.randomBytes(4).toString('hex') + '.tmp';
    await fsp.writeFile(tmp, applyConf(text, updates), { mode: 0o600 });
    await fsp.rename(tmp, file);
    audit.add('conf.change', { keys: Object.keys(updates) });
    res.json({ ok: true, restartRequired: true, file });
  }));

  app.get('/api/security', wrap(async (req, res) => {
    res.json({
      bans: auth.bans(),
      audit: audit.list(100),
      sessions: { terminals: state.terminalSessions.size, fileTickets: state.tickets.size, websocketTickets: state.websocketTickets.size },
      tokenFile: path.basename(config.tokenFile),
      limits: { maxAuthFailures: config.maxFail, banMinutes: Math.round(config.banMs / 60000), trustProxy: config.trustProxy }
    });
  }));

  app.post('/api/security/unban', wrap(async (req, res) => {
    const ip = String((req.body || {}).ip || '');
    if (!ip || ip.length > 64) throw new HttpError(400, 'ip tidak valid', 'err.ip_invalid');
    auth.unban(ip);
    audit.add('ban.clear', { ip });
    res.json({ ok: true });
  }));

  // ganti token: verifikasi token lama, tulis ulang token_file, semua sesi lain otomatis tidak valid
  app.post('/api/security/token', wrap(async (req, res) => {
    const { current, next } = req.body || {};
    if (typeof current !== 'string' || typeof next !== 'string') throw new HttpError(400, 'data tidak valid', 'err.data_invalid');
    const sha = v => crypto.createHash('sha256').update(v).digest();
    const live = (/^Bearer (.+)$/.exec(req.headers.authorization || '') || [])[1] || '';
    if (!crypto.timingSafeEqual(sha(current), sha(live))) throw new HttpError(403, 'token lama salah', 'err.token_current_wrong');
    if (next.length < 12 || next.length > 256 || /\s/.test(next)) throw new HttpError(400, 'token baru minimal 12 karakter tanpa spasi', 'err.token_new_weak');
    const tmp = config.tokenFile + '.' + crypto.randomBytes(4).toString('hex') + '.tmp';
    await fsp.writeFile(tmp, next + '\n', { mode: 0o600 });
    await fsp.rename(tmp, config.tokenFile);
    auth.setToken(next);
    audit.add('token.change', {});
    res.json({ ok: true });
  }));
}

module.exports = registerSecurityRoutes;
