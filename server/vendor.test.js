'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { SOURCES, copyAll, check } = require('../scripts/vendor');

function fakeRoot() {
  const base = path.join(__dirname, '..', '.test-tmp');
  fs.mkdirSync(base, { recursive: true });
  const root = fs.mkdtempSync(path.join(base, 'vendor-'));
  for (const src of SOURCES) {
    const dir = path.join(root, 'node_modules', src.pkg);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: src.pkg, version: src.pin || '1.0.0' }));
    fs.writeFileSync(path.join(dir, 'LICENSE'), 'MIT ' + src.pkg);
    for (const [from] of src.files) {
      fs.mkdirSync(path.dirname(path.join(dir, from)), { recursive: true });
      fs.writeFileSync(path.join(dir, from), 'content ' + src.pkg + ' ' + from);
    }
  }
  fs.mkdirSync(path.join(root, 'public'), { recursive: true });
  fs.writeFileSync(path.join(root, 'public', 'index.html'), '<script src="/vendor/xterm/xterm.js"></script>');
  return root;
}

process.on('exit', () => fs.rmSync(path.join(__dirname, '..', '.test-tmp'), { recursive: true, force: true }));

test('copyAll menyalin semua file, menulis lock dan lisensi; check lolos', () => {
  const root = fakeRoot();
  const lock = copyAll(root);
  assert.ok(fs.existsSync(path.join(root, 'public/vendor/xterm/xterm.js')));
  assert.ok(fs.existsSync(path.join(root, 'public/vendor/codemirror/mode/python.js')));
  assert.ok(fs.existsSync(path.join(root, 'public/vendor/fonts/material-symbols-rounded.woff2')));
  assert.ok(Object.keys(lock.files).some(f => f.startsWith('LICENSES/')));
  assert.deepEqual(check(root), []);
});

test('check mendeteksi file berubah, hilang, tambahan, dan URL eksternal', () => {
  const root = fakeRoot();
  copyAll(root);
  fs.appendFileSync(path.join(root, 'public/vendor/marked/marked.min.js'), 'x');
  fs.rmSync(path.join(root, 'public/vendor/dayjs/dayjs.min.js'));
  fs.writeFileSync(path.join(root, 'public/vendor/extra.js'), '1');
  fs.writeFileSync(path.join(root, 'public/index.html'), '<script src="https://cdn.example.com/a.js"></script>');
  const problems = check(root).join('\n');
  assert.match(problems, /hash berbeda: marked/);
  assert.match(problems, /hilang: dayjs/);
  assert.match(problems, /tidak ada di lock: extra\.js/);
  assert.match(problems, /URL eksternal/);
});

test('versi yang dipin harus cocok', () => {
  const root = fakeRoot();
  fs.writeFileSync(path.join(root, 'node_modules/marked/package.json'), JSON.stringify({ version: '16.0.0' }));
  assert.throws(() => copyAll(root), /seharusnya 15\.0\.7/);
});
