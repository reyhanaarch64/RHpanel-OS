'use strict';

const { HttpError } = require('../lib/errors');

function registerAuthRoutes(app, { wrap, auth, audit, jsonParser }) {
  app.get('/api/auth/info', (req, res) => res.set('Cache-Control', 'no-store').json({ method: auth.method() }));

  app.post('/api/auth/logout', (req, res) => {
    auth.destroySession(req);
    res.set('Set-Cookie', auth.clearCookie());
    res.json({ ok: true });
  });

  app.post('/api/auth/login', jsonParser, wrap(async (req, res) => {
    const body = req.body || {};
    const result = auth.authenticate(body.method, body.credential, req);
    if (result.banned) {
      res.set('Retry-After', String(result.banned));
      throw new HttpError(429, 'terlalu banyak percobaan salah, coba lagi nanti', 'err.auth_banned', { minutes: Math.ceil(result.banned / 60) });
    }
    if (!result.ok) throw new HttpError(401, 'credential salah', 'err.token_wrong');
    const session = auth.createSession();
    res.set('Set-Cookie', auth.sessionCookie(session));
    audit.add('auth.login', {});
    res.json({ ok: true, method: auth.method() });
  }));
}

module.exports = registerAuthRoutes;
