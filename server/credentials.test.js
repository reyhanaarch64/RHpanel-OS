'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { CredentialStore, resetToToken } = require('./lib/credentials');
const { tmp } = require('./testkit');

test('credential methods are stored as salted hashes with private permissions', () => {
  const dir = tmp();
  const file = path.join(dir, 'auth.json');
  const store = new CredentialStore(file);
  assert.equal(store.method(), 'token');

  store.set('pin', '123456');
  assert.equal(store.method(), 'pin');
  assert.equal(store.verify('pin', '123456'), true);
  assert.equal(store.verify('pin', '654321'), false);
  assert.equal(fs.readFileSync(file, 'utf8').includes('123456'), false);
  assert.equal(fs.statSync(file).mode & 0o077, 0);
  assert.equal(fs.statSync(dir).mode & 0o077, 0);
  assert.throws(() => store.set('pin', '12345'));

  store.set('pattern', '12369');
  assert.equal(store.verify('pattern', '12369'), true);
  assert.equal(store.verify('pattern', '12368'), false);
  assert.equal(fs.readFileSync(file, 'utf8').includes('12369'), false);
});

test('local recovery overwrites damaged auth state and restores token mode', () => {
  const file = path.join(tmp(), 'auth.json');
  fs.writeFileSync(file, '{broken');
  resetToToken(file);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { version: 1, method: 'token' });
  assert.equal(new CredentialStore(file).method(), 'token');
});

test('auth state rejects unknown fields instead of accepting accidental plaintext', () => {
  const file = path.join(tmp(), 'auth.json');
  fs.writeFileSync(file, JSON.stringify({
    version: 1, method: 'pin', salt: '0'.repeat(32), hash: '0'.repeat(64), credential: '123456'
  }));
  assert.throws(() => new CredentialStore(file), /kolom file auth tidak valid/);
});
