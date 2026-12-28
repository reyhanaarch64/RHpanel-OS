'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

async function ensureDir(dir) {
  await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
  const stat = await fs.promises.lstat(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('folder data tidak valid: ' + dir);
}

async function readJson(file, fallback) {
  try { return JSON.parse(await fs.promises.readFile(file, 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return fallback;
    throw error;
  }
}

async function writeJsonAtomic(file, value) {
  await ensureDir(path.dirname(file));
  const tmp = file + '.' + crypto.randomBytes(4).toString('hex') + '.tmp';
  await fs.promises.writeFile(tmp, JSON.stringify(value), { mode: 0o600 });
  await fs.promises.rename(tmp, file);
}

async function writeTextAtomic(file, text) {
  await ensureDir(path.dirname(file));
  const tmp = file + '.' + crypto.randomBytes(4).toString('hex') + '.tmp';
  try {
    await fs.promises.writeFile(tmp, text, { mode: 0o600 });
    await fs.promises.rename(tmp, file);
  } catch (error) {
    await fs.promises.rm(tmp, { force: true }).catch(() => {});
    throw error;
  }
}

module.exports = { ensureDir, readJson, writeJsonAtomic, writeTextAtomic };
