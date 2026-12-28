'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const script = path.join(__dirname, '..', 'run-panel.sh');

test('run-panel help and argument validation do not install anything', () => {
  const help = spawnSync('sh', [script, '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--root/);

  const invalid = spawnSync('sh', [script, '--unknown'], { encoding: 'utf8' });
  assert.equal(invalid.status, 2);
  assert.match(invalid.stderr, /pemakaian:/);
});

test('run-panel requires explicit opt-in when invoked as root', {
  skip: typeof process.getuid !== 'function' ||
    process.getuid() !== 0 ||
    !require('node:fs').existsSync('/etc/debian_version')
}, () => {
  const result = spawnSync('sh', [script], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /--root/);
});
