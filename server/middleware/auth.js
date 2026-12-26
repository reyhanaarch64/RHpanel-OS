'use strict';

const { sendError } = require('../lib/errors');

// ipOf: fungsi (req) => ip klien. dengan trust_proxy > 0 memakai req.ip (express), kalau tidak remoteAddress
function createAuth(token, { crypto, maxFail, banMs, ipOf, onEvent }) {
  const sha = value => crypto.createHash('sha256').update(String(value)).digest();
  const tokenHash = sha(token);
  const fails = new Map();
  const clientIp = ipOf || (req => req.socket.remoteAddress || 'x');

  setInterval(() => {
    const now = Date.now();
    for (const [ip, failure] of fails) {
      if (failure.until < now && now - failure.last > banMs) fails.delete(ip);
    }
  }, 10 * 60 * 1000).unref();

  function auth(req, res, next) {
    const ip = clientIp(req);
    const now = Date.now();
    let failure = fails.get(ip);
    if (failure && failure.until > now) {
      const minutes = Math.ceil((failure.until - now) / 60000);
      res.set('Retry-After', String(Math.ceil((failure.until - now) / 1000)));
      return sendError(res, 429, 'terlalu banyak percobaan salah, coba lagi ' + minutes + ' menit lagi', 'err.auth_banned', { minutes });
    }
    const match = /^Bearer (.+)$/.exec(req.headers.authorization || '');
    if (!match) return sendError(res, 401, 'token wajib (header Authorization: Bearer ...)', 'err.token_required');
    if (crypto.timingSafeEqual(sha(match[1]), tokenHash)) {
      fails.delete(ip);
      return next();
    }
    if (!failure || now - failure.last > banMs) failure = { n: 0, until: 0, last: now };
    failure.n++;
    failure.last = now;
    if (failure.n >= maxFail) {
      failure.until = now + banMs;
      failure.n = 0;
      if (onEvent) onEvent('auth.ban', { ip });
    } else if (onEvent) onEvent('auth.fail', { ip, attempts: failure.n });
    fails.set(ip, failure);
    console.log('[auth] token salah dari', ip, 'percobaan', failure.n);
    return sendError(res, 401, 'token salah', 'err.token_wrong');
  }

  // dipakai Settings > Keamanan
  auth.bans = () => {
    const now = Date.now();
    return [...fails.entries()].map(([ip, f]) => ({ ip, attempts: f.n, bannedUntil: f.until > now ? f.until : 0 }));
  };
  auth.unban = ip => fails.delete(ip);
  auth.setToken = next => { tokenHash.fill(0); sha(next).copy(tokenHash); fails.clear(); };
  return auth;
}

module.exports = { createAuth };
