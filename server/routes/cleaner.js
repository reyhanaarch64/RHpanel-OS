'use strict';

const { execFile: systemExecFile } = require('child_process');

function registerCleanerRoutes(app, deps) {
  const { wrap, HttpError, home, fs, fsp, path, crypto } = deps;
  const execFile = deps.execFile || systemExecFile;
  const aptDir = deps.aptDir || '/var/cache/apt/archives';
  const nodeGypDir = path.join(home, '.cache', 'node-gyp');
  const copilotDir = path.join(home, '.cache', 'copilot', 'pkg', 'linux-x64');
  const versionRe = /^\d+\.\d+\.\d+$/;
  let cleaning = false;

  function runCommand(command, args, timeout = 120000) {
    return new Promise((resolve, reject) => {
      execFile(command, args, {
        timeout,
        maxBuffer: 4 * 1024 * 1024,
        env: Object.assign({}, process.env, { LC_ALL: 'C' })
      }, (error, stdout, stderr) => {
        if (error) {
          error.stderr = String(stderr || '');
          reject(error);
          return;
        }
        resolve(String(stdout || ''));
      });
    });
  }

  async function lstatOrNull(target) {
    try { return await fsp.lstat(target); }
    catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
      throw error;
    }
  }

  async function sizeOf(target) {
    const output = await runCommand('du', ['-sb', '--', target], 30000);
    const match = /^(\d+)\s/.exec(output);
    if (!match) throw new Error('du mengembalikan ukuran yang tidak valid');
    const size = Number(match[1]);
    if (!Number.isSafeInteger(size)) throw new Error('ukuran cache di luar batas');
    return size;
  }

  async function measuredCategory(id, target) {
    try {
      const stat = await lstatOrNull(target);
      return {
        id,
        path: target,
        sizeBytes: stat ? await sizeOf(target) : 0,
        available: true
      };
    } catch (error) {
      return { id, path: target, sizeBytes: null, available: false, error: error.message };
    }
  }

  async function npmCachePath() {
    const value = (await runCommand('npm', ['config', 'get', 'cache'], 15000)).trim();
    if (!value || !path.isAbsolute(value)) throw new Error('npm mengembalikan path cache yang tidak valid');
    const target = path.resolve(value);
    if (target === path.parse(target).root) throw new Error('path cache npm terlalu luas');
    return target;
  }

  function compareVersion(a, b) {
    const aa = a.split('.').map(Number);
    const bb = b.split('.').map(Number);
    for (let i = 0; i < 3; i++) if (aa[i] !== bb[i]) return aa[i] - bb[i];
    return 0;
  }

  async function copilotVersions() {
    const rootStat = await lstatOrNull(copilotDir);
    if (!rootStat) return { available: true, path: copilotDir, latestVersion: null, versions: [] };
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
      throw new Error('folder cache Copilot bukan folder biasa');
    }
    const entries = await fsp.readdir(copilotDir, { withFileTypes: true });
    const versions = entries
      .filter(entry => entry.isDirectory() && versionRe.test(entry.name))
      .map(entry => entry.name)
      .sort(compareVersion);
    const latestVersion = versions.at(-1) || null;
    const oldVersions = versions.slice(0, -1);
    const rows = await Promise.all(oldVersions.map(async version => ({
      version,
      sizeBytes: await sizeOf(path.join(copilotDir, version))
    })));
    return {
      available: true,
      path: copilotDir,
      latestVersion,
      versions: rows,
      sizeBytes: rows.reduce((total, item) => total + item.sizeBytes, 0)
    };
  }

  function controlFileId(name, mtimeMs) {
    return crypto.createHash('sha256')
      .update(name + '\0' + String(mtimeMs))
      .digest('hex')
      .slice(0, 24);
  }

  function hasControlByte(name) {
    return /[\x00-\x1f\x7f]/.test(name);
  }

  async function controlFiles() {
    const entries = await fsp.readdir(home, { withFileTypes: true });
    const files = [];
    for (const entry of entries) {
      if (!hasControlByte(entry.name) || !entry.isFile()) continue;
      const target = path.join(home, entry.name);
      const stat = await lstatOrNull(target);
      if (!stat || !stat.isFile() || stat.isSymbolicLink() || stat.size !== 0) continue;
      files.push({
        id: controlFileId(entry.name, stat.mtimeMs),
        displayName: JSON.stringify(entry.name),
        modifiedAt: stat.mtimeMs
      });
    }
    files.sort((a, b) => a.displayName.localeCompare(b.displayName));
    return files;
  }

  async function scan() {
    let npm;
    try {
      const target = await npmCachePath();
      npm = await measuredCategory('npm', target);
    } catch (error) {
      npm = {
        id: 'npm',
        path: path.join(home, '.npm'),
        sizeBytes: null,
        available: false,
        error: error.message
      };
    }
    const [apt, nodeGyp, copilot, generatedFiles] = await Promise.all([
      measuredCategory('apt', aptDir),
      measuredCategory('node-gyp', nodeGypDir),
      copilotVersions().catch(error => ({
        available: false,
        path: copilotDir,
        latestVersion: null,
        versions: [],
        sizeBytes: null,
        error: error.message
      })),
      controlFiles()
    ]);
    return { categories: [apt, npm, nodeGyp], copilot, controlFiles: generatedFiles };
  }

  function requestArray(body, key, max, pattern) {
    const value = body[key];
    if (!Array.isArray(value) || value.length > max ||
        value.some(item => typeof item !== 'string' || !pattern.test(item)) ||
        new Set(value).size !== value.length) {
      throw new HttpError(400, 'pilihan pembersihan tidak valid', 'err.cleaner_selection');
    }
    return value;
  }

  function errorMessage(error) {
    return String(error.stderr || error.message || 'operasi gagal').trim().slice(0, 240);
  }

  async function removeCacheDirectory(target, label) {
    const stat = await lstatOrNull(target);
    if (!stat) return;
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error(label + ' bukan folder biasa');
    const [realHome, realTarget] = await Promise.all([fsp.realpath(home), fsp.realpath(target)]);
    if (!realTarget.startsWith(realHome + path.sep)) throw new Error(label + ' berada di luar folder pengguna');
    await fsp.rm(realTarget, { recursive: true, force: false });
  }

  async function cleanControlFile(id) {
    const current = new Map((await controlFiles()).map(file => [file.id, file]));
    const candidate = current.get(id);
    if (!candidate) throw new Error('file berubah atau sudah tidak ditemukan; scan ulang dulu');
    const name = JSON.parse(candidate.displayName);
    const target = path.join(home, name);
    const stat = await lstatOrNull(target);
    if (!stat || !stat.isFile() || stat.isSymbolicLink() || stat.size !== 0 ||
        !hasControlByte(name) || controlFileId(name, stat.mtimeMs) !== id) {
      throw new Error('file berubah dan tidak dihapus; scan ulang dulu');
    }
    await fsp.unlink(target);
  }

  app.get('/api/cleaner/scan', wrap(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(await scan());
  }));

  app.post('/api/cleaner/clean', wrap(async (req, res) => {
    const body = req.body || {};
    if (body.confirmed !== true) throw new HttpError(400, 'konfirmasi pembersihan wajib', 'err.cleaner_confirm');
    const categories = requestArray(body, 'categories', 3, /^(apt|npm|node-gyp)$/);
    const versions = requestArray(body, 'copilotVersions', 100, versionRe);
    const controlIds = requestArray(body, 'controlFileIds', 200, /^[a-f0-9]{24}$/);
    if (!categories.length && !versions.length && !controlIds.length) {
      throw new HttpError(400, 'pilih minimal satu item', 'err.cleaner_empty');
    }
    if (cleaning) throw new HttpError(409, 'pembersihan lain sedang berjalan', 'err.cleaner_busy');
    cleaning = true;
    const results = [];
    const attempt = async (id, operation) => {
      try {
        await operation();
        results.push({ id, ok: true });
      } catch (error) {
        results.push({ id, ok: false, error: errorMessage(error) });
      }
    };
    try {
      for (const category of categories) {
        if (category === 'apt') {
          await attempt(category, () => runCommand('apt-get', ['clean']));
        } else if (category === 'npm') {
          await attempt(category, () => runCommand('npm', ['cache', 'clean', '--force']));
        } else {
          await attempt(category, () => removeCacheDirectory(nodeGypDir, 'cache node-gyp'));
        }
      }
      if (versions.length) {
        const current = await copilotVersions();
        const allowed = new Set(current.versions.map(item => item.version));
        for (const version of versions) {
          await attempt('copilot:' + version, async () => {
            if (!allowed.has(version)) throw new Error('versi Copilot berubah atau merupakan versi terbaru');
            const target = path.join(copilotDir, version);
            const stat = await lstatOrNull(target);
            if (!stat || !stat.isDirectory() || stat.isSymbolicLink()) {
              throw new Error('folder versi Copilot berubah; scan ulang dulu');
            }
            const realRoot = await fsp.realpath(copilotDir);
            const realHome = await fsp.realpath(home);
            const realTarget = await fsp.realpath(target);
            if (!realRoot.startsWith(realHome + path.sep) ||
                !realTarget.startsWith(realRoot + path.sep)) {
              throw new Error('folder versi berada di luar cache Copilot pengguna');
            }
            await fsp.rm(realTarget, { recursive: true, force: false });
          });
        }
      }
      for (const id of controlIds) await attempt('control:' + id, () => cleanControlFile(id));
      res.json({ ok: results.every(result => result.ok), results });
    } finally {
      cleaning = false;
    }
  }));
}

module.exports = registerCleanerRoutes;
