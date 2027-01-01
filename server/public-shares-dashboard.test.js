'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { HttpError, wrap } = require('./lib/errors');
const registerPublicShares = require('./routes/public-shares');
const { fakeApp, tmp } = require('./testkit');

function png() {
  const data = Buffer.alloc(64);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(data);
  return data;
}

function setup(t, legacy = false) {
  const root = tmp();
  const dataDir = path.join(root, 'data');
  const publicFile = path.join(root, 'shared.txt');
  const publicDbPath = path.join(root, 'public_file.json');
  fs.mkdirSync(dataDir);
  fs.writeFileSync(publicFile, 'shared');
  const initialFiles = legacy
    ? { [publicFile]: { slug: 'abcdef1234', name: 'shared.txt', active: true } }
    : {};
  fs.writeFileSync(publicDbPath, JSON.stringify({ files: initialFiles }));
  const app = fakeApp();
  const lstatOrNull = async target => {
    try { return await fs.promises.lstat(target); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  };
  registerPublicShares(app, {
    wrap, HttpError, guard: async value => value, SCOPE: root, BLOCK: [],
    HOST: 'localhost', PORT: 9900, fs, fsp: fs.promises, path, crypto, os,
    archiver: () => { throw new Error('not used'); }, tickets: new Map(),
    lstatOrNull, inBlock: () => false, exists: async value => !!(await lstatOrNull(value)),
    dataDir, publicDir: path.join(__dirname, '..', 'public'), publicDbPath
  });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { app, root, publicFile };
}

test('publics dashboard lists only metadata-complete shares and serves validated thumbnails', async t => {
  const slug = 'abcdef1234';
  const { app, publicFile } = setup(t, true);
  const page = await app.call('GET', '/publics');
  assert.equal(page.file, path.join(__dirname, '..', 'public', 'publics.html'));
  assert.match(page.headers['Content-Security-Policy'], /default-src 'self'/);
  assert.deepEqual((await app.call('GET', '/publics/data')).body.items, []);
  assert.equal((await app.call('GET', '/p/' + slug + '/shared.txt')).status, 404);

  const image = png();
  const published = await app.call('POST', '/api/public/publish', {
    body: {
      path: publicFile, title: 'Rilis pertama', description: '**catatan**',
      thumbnailData: image.toString('base64')
    }
  });
  assert.equal(published.status, 200);
  assert.equal(published.body.title, 'Rilis pertama');
  assert.equal(published.body.description, '**catatan**');
  assert.equal(published.body.slug, slug);

  const catalog = await app.call('GET', '/publics/data');
  assert.equal(catalog.body.items.length, 1);
  assert.equal(catalog.body.items[0].title, 'Rilis pertama');
  assert.equal(catalog.body.items[0].url, '/p/' + slug + '/shared.txt');
  assert.equal(catalog.body.items[0].thumbnailUrl, '/publics/image/' + slug);
  const gotImage = await app.call('GET', '/publics/image/' + slug);
  assert.equal(gotImage.headers['Content-Type'], 'image/png');
  assert.deepEqual(gotImage.body, image);

  await app.call('POST', '/api/public/unpublish', { body: { path: publicFile } });
  assert.deepEqual((await app.call('GET', '/publics/data')).body.items, []);
  assert.equal((await app.call('GET', '/publics/image/' + slug)).status, 404);
});

test('public publication requires a name and bounds markdown and thumbnail inputs', async t => {
  const { app, publicFile } = setup(t);
  assert.equal((await app.call('POST', '/api/public/publish', {
    body: { path: publicFile }
  })).body.code, 'err.public_title_required');
  assert.equal((await app.call('POST', '/api/public/publish', {
    body: { path: publicFile, title: 'Valid', description: 'x'.repeat(501) }
  })).body.code, 'err.public_description_length');
  assert.equal((await app.call('POST', '/api/public/publish', {
    body: { path: publicFile, title: 'Valid', thumbnailData: Buffer.from('not an image').toString('base64') }
  })).body.code, 'err.public_thumbnail_format');
});
