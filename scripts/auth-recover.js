'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { loadConfig } = require('../server/config');
const { resetToToken } = require('../server/lib/credentials');

function writeToken(file, token) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = file + '.' + crypto.randomBytes(8).toString('hex') + '.tmp';
  try {
    fs.writeFileSync(tmp, token + '\n', { mode: 0o600, flag: 'wx' });
    fs.renameSync(tmp, file);
    fs.chmodSync(file, 0o600);
  } catch (error) {
    try { fs.rmSync(tmp, { force: true }); } catch (cleanupError) { /* abaikan */ }
    throw error;
  }
}

function recover({ rootDir, args = [], env = process.env, userInfo, output = console.log }) {
  let newToken = false;
  let configSeen = false;
  for (const arg of args) {
    if (arg === '--new-token' && !newToken) newToken = true;
    else if (arg.startsWith('--config=') && arg.length > '--config='.length && !configSeen) configSeen = true;
    else throw new Error('opsi: npm run auth:recover [-- --new-token] [--config=/path/panel.conf]');
  }
  const config = loadConfig(rootDir, args, env, userInfo);
  let token;
  if (newToken) {
    token = crypto.randomBytes(32).toString('base64url');
    writeToken(config.tokenFile, token);
  } else {
    try { token = fs.readFileSync(config.tokenFile, 'utf8').trim(); }
    catch (error) {
      if (error.code === 'ENOENT') throw new Error('token file tidak ditemukan; jalankan lagi dengan --new-token');
      throw new Error('token file tidak bisa dibaca: ' + error.message);
    }
    if (token.length < 8) throw new Error('token file kosong atau tidak valid; jalankan lagi dengan --new-token');
  }
  resetToToken(path.join(config.dataDir, 'auth.json'));
  output('mode login dikembalikan ke token.');
  output('file token: ' + config.tokenFile);
  if (newToken) output('token baru (simpan sekarang): ' + token);
  output('restart panel setelah ini, misalnya: pm2 restart rhpanel');
}

if (require.main === module) {
  try {
    recover({ rootDir: path.join(__dirname, '..'), args: process.argv.slice(2) });
  } catch (error) {
    console.error('[auth:recover] ' + error.message);
    process.exitCode = 1;
  }
}

module.exports = { recover };
