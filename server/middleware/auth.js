'use strict';

const { sendError } = require('../lib/errors');

const COOKIE = 'rhpanel_session';
const SESSION_MS = 12 * 60 * 60 * 1000;

function createAuth(token, { crypto, maxFail, banMs, ipOf, onEvent, credentials }) {
  const sha = value => crypto.createHash('sha256').update(String(value)).digest();
  let tokenHash = sha(token);
  const fails = new Map();
  const sessions = new Map();
  const clientIp = ipOf || (req => (req.socket && req.socket.remoteAddress) || 'x');

  function cookieValue(req) {
    const header = req.headers.cookie || '';
    for (const part of header.split(';')) {
      const i = part.indexOf('=');
      if (i < 0 || part.slice(0, i).trim() !== COOKIE) continue;
      try { return decodeURIComponent(part.slice(i + 1).trim()); } catch (error) { return ''; }
    }
    return '';
  }

  function ban(ip, res) {
    const failure = fails.get(ip);
    if (!failure || failure.until <= Date.now()) return false;
    const seconds = Math.ceil((failure.until - Date.now()) / 1000);
    res.set('Retry-After', String(seconds));
    sendError(res, 429, 'terlalu banyak percobaan salah, coba lagi ' + Math.ceil(seconds / 60) + ' menit lagi', 'err.auth_banned', { minutes: Math.ceil(seconds / 60) });
    return true;
  }

  function failed(ip) {
    const now = Date.now();
    let failure = fails.get(ip);
    if (!failure || now - failure.last > banMs) failure = { n: 0, until: 0, last: now };
    failure.n++;
    failure.last = now;
    if (failure.n >= maxFail) {
      failure.until = now + banMs;
      failure.n = 0;
      if (onEvent) onEvent('auth.ban', { ip });
    } else if (onEvent) onEvent('auth.fail', { ip, attempts: failure.n });
    fails.set(ip, failure);
    console.log('[auth] credential salah dari', ip, 'percobaan', failure.n);
  }

  function tokenMatches(value) {
    const actual = sha(value);
    return crypto.timingSafeEqual(actual, tokenHash);
  }

  function verifyCredential(method, value) {
    const active = credentials ? credentials.method() : 'token';
    if (method !== active || typeof value !== 'string') return false;
    if (method === 'token') return tokenMatches(value);
    return credentials.verify(method, value);
  }

  function auth(req, res, next) {
    const ip = clientIp(req);
    if (ban(ip, res)) return;
    const session = cookieValue(req);
    if (session) {
      const key = sha(session).toString('hex');
      const expires = sessions.get(key);
      if (expires && expires > Date.now()) return next();
      sessions.delete(key);
      res.set('Set-Cookie', clearCookie());
      return sendError(res, 401, 'sesi habis, masuk lagi', 'err.token_required');
    }
    const match = /^Bearer (.+)$/.exec(req.headers.authorization || '');
    if (match && (!credentials || credentials.method() === 'token') && tokenMatches(match[1])) return next();
    if (match) failed(ip);
    return sendError(res, 401, 'login wajib', 'err.token_required');
  }

  auth.method = () => (credentials ? credentials.method() : 'token');
  auth.verifyCredential = verifyCredential;
  auth.authenticate = (method, value, req) => {
    const ip = clientIp(req);
    const failure = fails.get(ip);
    if (failure && failure.until > Date.now()) {
      return { ok: false, banned: Math.ceil((failure.until - Date.now()) / 1000) };
    }
    if (verifyCredential(method, value)) {
      fails.delete(ip);
      return { ok: true };
    }
    failed(ip);
    return { ok: false };
  };
  auth.createSession = () => {
    const now = Date.now();
    for (const [key, expires] of sessions) if (expires <= now) sessions.delete(key);
    if (sessions.size >= 512) throw new Error('terlalu banyak sesi aktif');
    const value = crypto.randomBytes(32).toString('base64url');
    sessions.set(sha(value).toString('hex'), now + SESSION_MS);
    return value;
  };
  auth.sessionCookie = value => COOKIE + '=' + encodeURIComponent(value) + '; Path=/; HttpOnly; SameSite=Strict; Secure; Max-Age=' + Math.floor(SESSION_MS / 1000);
  auth.clearCookie = clearCookie;
  auth.destroySession = req => {
    const value = cookieValue(req);
    if (value) sessions.delete(sha(value).toString('hex'));
  };
  auth.clearSessions = () => sessions.clear();
  auth.sessionCount = () => sessions.size;
  auth.bans = () => {
    const now = Date.now();
    return [...fails.entries()].map(([ip, f]) => ({ ip, attempts: f.n, bannedUntil: f.until > now ? f.until : 0 }));
  };
  auth.unban = ip => fails.delete(ip);
  auth.setToken = next => { tokenHash.fill(0); tokenHash = sha(next); sessions.clear(); fails.clear(); };
  auth.setMethod = (method, value) => {
    if (!credentials) throw new Error('penyimpanan credential tidak tersedia');
    credentials.set(method, value);
    sessions.clear();
    fails.clear();
  };
  return auth;
}

function clearCookie() {
  return COOKIE + '=; Path=/; HttpOnly; SameSite=Strict; Secure; Max-Age=0';
}

module.exports = { createAuth, COOKIE, SESSION_MS };
