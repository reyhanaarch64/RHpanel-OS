'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { HttpError, wrap } = require('./lib/errors');
const { fakeApp, tmp } = require('./testkit');
const registerCleanerRoutes = require('./routes/cleaner');

function setup(t) {
  const root = tmp();
  const home = path.join(root, 'home');
  const aptDir = path.join(root, 'apt');
  const npmDir = path.join(home, '.npm');
  const nodeGypDir = path.join(home, '.cache', 'node-gyp');
  const copilotDir = path.join(home, '.cache', 'copilot', 'pkg', 'linux-x64');
  fs.mkdirSync(aptDir, { recursive: true });
  fs.mkdirSync(npmDir, { recursive: true });
  fs.mkdirSync(nodeGypDir, { recursive: true });
  fs.mkdirSync(path.join(copilotDir, '1.0.0'), { recursive: true });
  fs.mkdirSync(path.join(copilotDir, '1.1.0'), { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(aptDir, 'cached.deb'), 'apt archive');
  fs.writeFileSync(path.join(npmDir, 'cache'), 'npm cache');
  fs.writeFileSync(path.join(nodeGypDir, 'header'), 'node header');
  fs.writeFileSync(path.join(copilotDir, '1.0.0', 'old'), 'old');
  fs.writeFileSync(path.join(copilotDir, '1.1.0', 'latest'), 'latest');
  const weirdName = 'orphan\ncontrol-file';
  fs.writeFileSync(path.join(home, weirdName), '');
  fs.writeFileSync(path.join(home, 'ordinary-empty'), '');
  const calls = [];
  const execFile = (command, args, options, callback) => {
    calls.push({ command, args });
    if (command === 'npm' && args[0] === 'config') {
      callback(null, npmDir + '\n', '');
      return;
    }
    if (command === 'du') {
      callback(null, '123\t' + args[args.length - 1] + '\n', '');
      return;
    }
    callback(null, '', '');
  };
  const app = fakeApp();
  registerCleanerRoutes(app, {
    wrap, HttpError, home, fs, fsp: fs.promises, path, crypto, execFile, aptDir
  });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { app, home, aptDir, npmDir, nodeGypDir, copilotDir, weirdName, calls };
}

test('cleaner scans without deleting and keeps latest Copilot version out of choices', async t => {
  const { app, home, aptDir, nodeGypDir, copilotDir, weirdName, calls } = setup(t);
  const scanned = await app.call('GET', '/api/cleaner/scan');
  assert.equal(scanned.status, 200);
  assert.deepEqual(scanned.body.categories.map(item => item.id), ['apt', 'npm', 'node-gyp']);
  assert.equal(scanned.body.copilot.latestVersion, '1.1.0');
  assert.deepEqual(scanned.body.copilot.versions.map(item => item.version), ['1.0.0']);
  assert.equal(scanned.body.controlFiles.length, 1);
  assert.equal(scanned.body.controlFiles[0].displayName, JSON.stringify(weirdName));
  assert.equal(fs.existsSync(path.join(aptDir, 'cached.deb')), true);
  assert.equal(fs.existsSync(path.join(nodeGypDir, 'header')), true);
  assert.equal(calls.some(call => call.command === 'apt-get' || call.args.includes('clean')), false);
  assert.equal(fs.existsSync(path.join(copilotDir, '1.1.0', 'latest')), true);
  assert.equal(fs.existsSync(path.join(home, 'ordinary-empty')), true);
});

test('cleaner requires confirmation and only removes explicitly selected items', async t => {
  const { app, home, aptDir, nodeGypDir, copilotDir, weirdName, calls } = setup(t);
  const scan = await app.call('GET', '/api/cleaner/scan');
  const controlId = scan.body.controlFiles[0].id;
  const rejected = await app.call('POST', '/api/cleaner/clean', {
    body: { categories: ['apt'], copilotVersions: [], controlFileIds: [], confirmed: false }
  });
  assert.equal(rejected.status, 400);
  assert.equal(rejected.body.code, 'err.cleaner_confirm');

  const result = await app.call('POST', '/api/cleaner/clean', {
    body: {
      categories: ['node-gyp'],
      copilotVersions: ['1.0.0'],
      controlFileIds: [controlId],
      confirmed: true
    }
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.ok, true);
  assert.equal(fs.existsSync(nodeGypDir), false);
  assert.equal(fs.existsSync(path.join(copilotDir, '1.0.0')), false);
  assert.equal(fs.existsSync(path.join(copilotDir, '1.1.0')), true);
  assert.equal(fs.existsSync(path.join(home, weirdName)), false);
  assert.equal(fs.existsSync(path.join(home, 'ordinary-empty')), true);
  assert.equal(fs.existsSync(path.join(aptDir, 'cached.deb')), true);
  assert.equal(calls.some(call => call.command === 'apt-get'), false);
});

test('cleaner rejects unknown categories and Copilot latest version', async t => {
  const { app, copilotDir } = setup(t);
  const invalidCategory = await app.call('POST', '/api/cleaner/clean', {
    body: { categories: ['everything'], copilotVersions: [], controlFileIds: [], confirmed: true }
  });
  assert.equal(invalidCategory.status, 400);
  const latest = await app.call('POST', '/api/cleaner/clean', {
    body: { categories: [], copilotVersions: ['1.1.0'], controlFileIds: [], confirmed: true }
  });
  assert.equal(latest.status, 200);
  assert.equal(latest.body.ok, false);
  assert.equal(fs.existsSync(path.join(copilotDir, '1.1.0', 'latest')), true);
});

test('cleaner runs only explicitly selected system cache commands', async t => {
  const { app, calls, nodeGypDir } = setup(t);
  const result = await app.call('POST', '/api/cleaner/clean', {
    body: {
      categories: ['apt', 'npm'],
      copilotVersions: [],
      controlFileIds: [],
      confirmed: true
    }
  });
  assert.equal(result.status, 200);
  assert.deepEqual(
    calls.filter(call => call.command === 'apt-get' || (call.command === 'npm' && call.args[0] === 'cache'))
      .map(call => [call.command, call.args]),
    [['apt-get', ['clean']], ['npm', ['cache', 'clean', '--force']]]
  );
  assert.equal(fs.existsSync(nodeGypDir), true);
});

test('cleaner refuses to recursively remove a symlinked node-gyp cache', async t => {
  const { app, home, nodeGypDir } = setup(t);
  const outside = path.join(home, 'elsewhere');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'keep'), 'keep');
  fs.rmSync(nodeGypDir, { recursive: true });
  fs.symlinkSync(outside, nodeGypDir);
  const result = await app.call('POST', '/api/cleaner/clean', {
    body: { categories: ['node-gyp'], copilotVersions: [], controlFileIds: [], confirmed: true }
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.ok, false);
  assert.equal(fs.readFileSync(path.join(outside, 'keep'), 'utf8'), 'keep');
});
