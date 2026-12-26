'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { checkIcon } = require('./lib/png');

const ROOT = path.join(__dirname, '..', 'examples');
const PERMS = new Set(['filesystem.read', 'filesystem.write', 'network']);

for (const name of fs.readdirSync(ROOT)) {
  test('contoh ' + name + ': manifest, entry, backend, dan ikon PNG valid', () => {
    const dir = path.join(ROOT, name);
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'RhpanelManifest.json'), 'utf8'));
    assert.match(manifest.id, /^[a-z0-9](?:[a-z0-9.-]{0,62}[a-z0-9])?$/);
    assert.match(manifest.version, /^\d+\.\d+\.\d+/);
    assert.ok(manifest.entry.startsWith('ui/') && fs.existsSync(path.join(dir, manifest.entry)));
    for (const p of manifest.permissions || []) assert.ok(PERMS.has(p), p);
    if (manifest.backend) assert.ok(fs.existsSync(path.join(dir, manifest.backend.entry)));
    assert.ok(manifest.icon.startsWith('assets/') && manifest.icon.endsWith('.png'));
    const file = path.join(dir, manifest.icon);
    const data = fs.readFileSync(file);
    assert.equal(checkIcon(data.subarray(0, 24), data.length), null);
  });
}
