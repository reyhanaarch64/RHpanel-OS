'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const METHODS = ['token', 'pattern', 'pin'];
const SCRYPT = Object.freeze({ N: 1 << 15, r: 8, p: 1, keylen: 32, maxmem: 64 * 1024 * 1024 });

function validCredential(method, value) {
  if (typeof value !== 'string') return false;
  if (method === 'pin') return /^\d{6,12}$/.test(value);
  if (method === 'pattern') return /^[1-9]{5,9}$/.test(value) && new Set(value).size === value.length;
  return false;
}

function writeState(file, next) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
  const tmp = file + '.' + crypto.randomBytes(8).toString('hex') + '.tmp';
  try {
    fs.writeFileSync(tmp, JSON.stringify(next) + '\n', { mode: 0o600, flag: 'wx' });
    fs.renameSync(tmp, file);
    fs.chmodSync(file, 0o600);
  } catch (error) {
    try { fs.rmSync(tmp, { force: true }); } catch (cleanupError) { /* abaikan */ }
    throw error;
  }
}

function resetToToken(file) {
  writeState(file, { version: 1, method: 'token' });
}

class CredentialStore {
  constructor(file) {
    this.file = file;
    this.state = { version: 1, method: 'token' };
    try {
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('file auth harus berupa file biasa');
      fs.chmodSync(path.dirname(file), 0o700);
      fs.chmodSync(file, 0o600);
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!parsed || parsed.version !== 1 || !METHODS.includes(parsed.method)) throw new Error('format tidak valid');
      const keys = Object.keys(parsed).sort().join(',');
      const expectedKeys = parsed.method === 'token' ? 'method,version' : 'hash,method,salt,version';
      if (keys !== expectedKeys) throw new Error('kolom file auth tidak valid');
      if (parsed.method !== 'token' &&
          (typeof parsed.salt !== 'string' || !/^[a-f0-9]{32}$/.test(parsed.salt) ||
           typeof parsed.hash !== 'string' || !/^[a-f0-9]{64}$/.test(parsed.hash))) {
        throw new Error('hash credential tidak valid');
      }
      this.state = parsed;
    } catch (error) {
      if (error.code !== 'ENOENT') throw new Error('file auth tidak valid (' + file + '): ' + error.message);
    }
  }

  method() {
    return this.state.method;
  }

  verify(method, value) {
    if (method !== this.state.method || method === 'token' || !validCredential(method, value)) return false;
    const expected = Buffer.from(this.state.hash, 'hex');
    const actual = crypto.scryptSync(value, Buffer.from(this.state.salt, 'hex'), SCRYPT.keylen, SCRYPT);
    return crypto.timingSafeEqual(actual, expected);
  }

  set(method, value) {
    if (!METHODS.includes(method)) throw new Error('metode auth tidak valid');
    let next = { version: 1, method };
    if (method !== 'token') {
      if (!validCredential(method, value)) throw new Error('credential tidak memenuhi format metode ' + method);
      const salt = crypto.randomBytes(16);
      next = {
        version: 1,
        method,
        salt: salt.toString('hex'),
        hash: crypto.scryptSync(value, salt, SCRYPT.keylen, SCRYPT).toString('hex')
      };
    }
    writeState(this.file, next);
    this.state = next;
  }
}

module.exports = { CredentialStore, METHODS, validCredential, resetToToken };
