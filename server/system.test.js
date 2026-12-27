'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { hasNetAdmin, inspectPrivilege } = require('./services/system/privilege');
const { readOsRelease, systemInfo } = require('./services/system/info');

test('privilege detection distinguishes root, restricted root, non-root, and unknown', () => {
  const caps = 'CapEff:\t0000000000001000\n';
  const root = inspectPrivilege({
    getuid: () => 0, geteuid: () => 0,
    readFile: file => { if (file === '/proc/self/status') return caps; throw new Error('missing'); },
    readlink: () => 'net:[1]'
  });
  assert.equal(root.status, 'root');
  assert.equal(root.netAdmin, true);
  assert.equal(hasNetAdmin('CapEff:\t0000000000000000\n'), false);
  const restricted = inspectPrivilege({
    getuid: () => 0, geteuid: () => 0,
    readFile: file => { if (file === '/proc/self/status') return 'CapEff:\t0000000000000000\n'; throw new Error('missing'); },
    readlink: () => 'net:[1]'
  });
  assert.equal(restricted.status, 'restricted_root');
  assert.equal(inspectPrivilege({ getuid: () => 1000, geteuid: () => 1000 }).status, 'non_root');
  assert.equal(inspectPrivilege({ getuid: () => 0, geteuid: () => 0, readFile: () => { throw new Error('denied'); } }).status, 'unknown');
});

test('system info uses OS sources and reports unavailable distribution without guessing', () => {
  assert.equal(readOsRelease(() => 'NAME="Test Linux"\nPRETTY_NAME="Test Linux 1"\n'), 'Test Linux 1');
  assert.equal(readOsRelease(() => { throw new Error('missing'); }), null);
  const info = systemInfo({
    osModule: { hostname: () => 'host', platform: () => 'linux', release: () => '6.1', arch: () => 'arm64', uptime: () => 30 },
    processModule: { arch: 'x64' }, readFile: () => { throw new Error('missing'); },
    privilege: { status: 'non_root' }
  });
  assert.deepEqual(info, {
    hostname: 'host', platform: null, kernel: '6.1', architecture: 'arm64', uptimeSeconds: 30,
    privilege: { status: 'non_root' }
  });
});
