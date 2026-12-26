'use strict';

// menyalin library frontend dari node_modules ke public/vendor supaya panel bisa jalan offline.
//   npm install && npm run vendor          -> salin + tulis vendor.lock.json
//   npm run vendor:check                   -> verifikasi hash + pastikan tidak ada URL https:// di index.html
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const CM_MODES = ['clike', 'css', 'diff', 'dockerfile', 'go', 'htmlmixed', 'javascript', 'lua', 'markdown', 'nginx',
  'perl', 'php', 'properties', 'python', 'ruby', 'rust', 'shell', 'sql', 'toml', 'xml', 'yaml'];
const CM_ADDONS = ['mode/simple', 'edit/matchbrackets', 'edit/closebrackets', 'search/searchcursor', 'selection/active-line'];
const FONT_WEIGHTS = { inter: [400, 500, 600, 700, 800], 'jetbrains-mono': [400, 600] };

// pkg, versi yang dipin (null = bebas), pasangan [sumber di paket, tujuan di public/vendor]
const SOURCES = [
  { pkg: '@xterm/xterm', pin: '5.5.0', files: [['lib/xterm.js', 'xterm/xterm.js'], ['css/xterm.css', 'xterm/xterm.css']] },
  { pkg: '@xterm/addon-fit', pin: '0.10.0', files: [['lib/addon-fit.js', 'xterm/addon-fit.js']] },
  {
    pkg: 'codemirror', pin: '5.65.16',
    files: [
      ['lib/codemirror.js', 'codemirror/codemirror.js'], ['lib/codemirror.css', 'codemirror/codemirror.css'],
      ['mode/meta.js', 'codemirror/mode/meta.js'],
      ...CM_ADDONS.map(a => ['addon/' + a + '.js', 'codemirror/addon/' + a + '.js']),
      ...CM_MODES.map(m => ['mode/' + m + '/' + m + '.js', 'codemirror/mode/' + m + '.js'])
    ]
  },
  { pkg: 'marked', pin: '15.0.7', files: [['marked.min.js', 'marked/marked.min.js']] },
  {
    pkg: 'dayjs', pin: '1.11.13',
    files: [['dayjs.min.js', 'dayjs/dayjs.min.js'], ['plugin/relativeTime.js', 'dayjs/plugin/relativeTime.js'], ['locale/id.js', 'dayjs/locale/id.js']]
  },
  {
    pkg: '@fontsource/inter', pin: null,
    files: FONT_WEIGHTS.inter.map(w => ['files/inter-latin-' + w + '-normal.woff2', 'fonts/inter-' + w + '.woff2'])
  },
  {
    pkg: '@fontsource/jetbrains-mono', pin: null,
    files: FONT_WEIGHTS['jetbrains-mono'].map(w => ['files/jetbrains-mono-latin-' + w + '-normal.woff2', 'fonts/jetbrains-mono-' + w + '.woff2'])
  },
  { pkg: 'material-symbols', pin: null, files: [['material-symbols-rounded.woff2', 'fonts/material-symbols-rounded.woff2']] }
];

const sha256 = buf => crypto.createHash('sha256').update(buf).digest('hex');

function listFiles(dir, base = dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    if (fs.statSync(full).isDirectory()) listFiles(full, base, out);
    else out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out.sort();
}

function copyAll(root) {
  const nm = path.join(root, 'node_modules');
  const out = path.join(root, 'public', 'vendor');
  const lock = { generated: 'npm run vendor', versions: {}, files: {} };
  fs.rmSync(out, { recursive: true, force: true });
  for (const src of SOURCES) {
    const pkgDir = path.join(nm, src.pkg);
    let version;
    try { version = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8')).version; }
    catch (error) { throw new Error('paket belum terpasang: ' + src.pkg + ' (jalankan npm install)'); }
    if (src.pin && version !== src.pin) throw new Error(src.pkg + ' versi ' + version + ', seharusnya ' + src.pin);
    lock.versions[src.pkg] = version;
    for (const [from, to] of src.files) {
      const source = path.join(pkgDir, from);
      if (!fs.existsSync(source)) throw new Error('file tidak ada di ' + src.pkg + ': ' + from);
      const target = path.join(out, to);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(source, target);
      lock.files[to] = sha256(fs.readFileSync(target));
    }
    // lisensi tiap paket
    for (const name of fs.readdirSync(pkgDir)) {
      if (/^licen[sc]e(\.|$)/i.test(name)) {
        const target = path.join(out, 'LICENSES', src.pkg.replace('/', '__') + '.' + name);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.copyFileSync(path.join(pkgDir, name), target);
        lock.files['LICENSES/' + path.basename(target)] = sha256(fs.readFileSync(target));
      }
    }
  }
  fs.writeFileSync(path.join(root, 'vendor.lock.json'), JSON.stringify(lock, null, 2) + '\n');
  return lock;
}

function check(root) {
  const problems = [];
  const lockFile = path.join(root, 'vendor.lock.json');
  if (!fs.existsSync(lockFile)) return ['vendor.lock.json tidak ada (jalankan npm run vendor)'];
  const lock = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
  const out = path.join(root, 'public', 'vendor');
  for (const [file, hash] of Object.entries(lock.files)) {
    const full = path.join(out, file);
    if (!fs.existsSync(full)) problems.push('hilang: ' + file);
    else if (sha256(fs.readFileSync(full)) !== hash) problems.push('hash berbeda: ' + file);
  }
  for (const file of listFiles(out)) if (!(file in lock.files)) problems.push('tidak ada di lock: ' + file);
  const html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
  for (const m of html.matchAll(/(?:src|href)="(https?:\/\/[^"]+)"/g)) problems.push('index.html masih memuat URL eksternal: ' + m[1]);
  return problems;
}

module.exports = { SOURCES, CM_MODES, copyAll, check, listFiles };

if (require.main === module) {
  const root = path.join(__dirname, '..');
  try {
    if (process.argv.includes('--check')) {
      const problems = check(root);
      if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
      console.log('vendor ok');
    } else {
      const lock = copyAll(root);
      console.log('vendor: ' + Object.keys(lock.files).length + ' file disalin');
    }
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
