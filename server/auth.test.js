'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const path = require('path');
const { createAuth } = require('./middleware/auth');
const { CredentialStore } = require('./lib/credentials');
const registerAuthRoutes = require('./routes/auth');
const { wrap } = require('./lib/errors');
const { createAudit } = require('./lib/audit');
const { fakeApp, tmp } = require('./testkit');

test('login credentials exchange for an HttpOnly session and mode changes revoke it', () => {
  const credentials = new CredentialStore(path.join(tmp(), 'auth.json'));
  credentials.set('pin', '123456');
  const auth = createAuth('default-token-1234', {
    crypto, credentials, maxFail: 5, banMs: 60000, ipOf: req => req.ip || '127.0.0.1'
  });
  const req = { ip: '127.0.0.1', headers: {} };
  assert.equal(auth.authenticate('token', 'default-token-1234', req).ok, false);
  assert.equal(auth.authenticate('pin', '123456', req).ok, true);

  const session = auth.createSession();
  assert.match(auth.sessionCookie(session), /HttpOnly; SameSite=Strict; Secure/);
  let passed = false;
  const res = { set() {}, status() { return this; }, json() { return this; } };
  auth({ ip: req.ip, headers: { cookie: 'rhpanel_session=' + session } }, res, () => { passed = true; });
  assert.equal(passed, true);

  auth.setMethod('token');
  passed = false;
  auth({ ip: req.ip, headers: { cookie: 'rhpanel_session=' + session } }, res, () => { passed = true; });
  assert.equal(passed, false);
});

test('public login endpoint reveals only the active mode and issues a session cookie', async () => {
  const credentials = new CredentialStore(path.join(tmp(), 'auth.json'));
  credentials.set('pin', '123456');
  const auth = createAuth('default-token-1234', {
    crypto, credentials, maxFail: 5, banMs: 60000, ipOf: req => req.ip || '127.0.0.1'
  });
  const audit = createAudit();
  const app = fakeApp();
  registerAuthRoutes(app, { wrap, auth, audit, jsonParser: (req, res, next) => next() });
  assert.deepEqual((await app.call('GET', '/api/auth/info')).body, { method: 'pin' });
  const bad = await app.call('POST', '/api/auth/login', { ip: '127.0.0.1', body: { method: 'pin', credential: '654321' } });
  assert.equal(bad.status, 401);
  const ok = await app.call('POST', '/api/auth/login', { ip: '127.0.0.1', body: { method: 'pin', credential: '123456' } });
  assert.equal(ok.body.ok, true);
  assert.match(ok.headers['Set-Cookie'], /HttpOnly/);
  const cookie = /rhpanel_session=([^;]+)/.exec(ok.headers['Set-Cookie'])[1];
  const logout = await app.call('POST', '/api/auth/logout', { headers: { cookie: 'rhpanel_session=' + cookie } });
  assert.equal(logout.body.ok, true);
  assert.match(logout.headers['Set-Cookie'], /Max-Age=0/);
});
