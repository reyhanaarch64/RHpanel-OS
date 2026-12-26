'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { HttpError } = require('./lib/errors');
const { createFilesystem } = require('./lib/filesystem');

test('allows normal file operations in the panel app directory without widening scope', async t => {
  const scope = fs.mkdtempSync(path.join(os.tmpdir(), 'private-panel-filesystem-'));
  t.after(() => fs.rmSync(scope, { recursive: true, force: true }));
  const appRoot = path.join(scope, 'private-panel-vps');
  fs.mkdirSync(appRoot);
  const file = path.join(appRoot, 'write-test.txt');

  const filesystem = createFilesystem({
    scope,
    block: null,
    fs,
    path,
    crypto: require('node:crypto'),
    HttpError,
    describeErr: error => ({ msg: error.message })
  });

  assert.equal(filesystem.inBlock(appRoot), false);
  assert.equal(await filesystem.guard(appRoot, { destructive: true }), appRoot);
  await fs.promises.writeFile(await filesystem.guard(file), 'allowed');
  assert.equal(fs.readFileSync(file, 'utf8'), 'allowed');
  await assert.rejects(filesystem.guard(os.tmpdir()), error => error instanceof HttpError && error.status === 403);
  await assert.rejects(filesystem.guard(scope, { destructive: true }), error => error instanceof HttpError && error.status === 403);
});
