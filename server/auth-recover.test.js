'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { recover } = require('../scripts/auth-recover');
const { CredentialStore } = require('./lib/credentials');
const { tmp } = require('./testkit');

function userInfo(home) {
  return { uid: 1000, gid: 1000, username: 'test', homedir: home };
}

test('CLI recovery switches back to token without changing its value', () => {
  const root = tmp();
  const tokenFile = path.join(root, 'token.txt');
  fs.writeFileSync(tokenFile, 'existing-token-123\n', { mode: 0o600 });
  const authFile = path.join(root, '.rhpanel', 'auth.json');
  new CredentialStore(authFile).set('pin', '123456');
  const lines = [];
  recover({ rootDir: root, args: [], userInfo: userInfo(root), output: line => lines.push(line) });
  assert.equal(new CredentialStore(authFile).method(), 'token');
  assert.equal(fs.readFileSync(tokenFile, 'utf8').trim(), 'existing-token-123');
  assert.ok(lines.some(line => line.includes('pm2 restart rhpanel')));
});

test('CLI recovery can generate a replacement token', () => {
  const root = tmp();
  const authFile = path.join(root, '.rhpanel', 'auth.json');
  new CredentialStore(authFile).set('pattern', '12369');
  const lines = [];
  recover({ rootDir: root, args: ['--new-token'], userInfo: userInfo(root), output: line => lines.push(line) });
  const token = fs.readFileSync(path.join(root, 'token.txt'), 'utf8').trim();
  assert.ok(token.length >= 32);
  assert.equal(fs.statSync(path.join(root, 'token.txt')).mode & 0o077, 0);
  assert.equal(new CredentialStore(authFile).method(), 'token');
  assert.ok(lines.some(line => line.includes(token)));
});
