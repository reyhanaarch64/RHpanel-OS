'use strict';

const http = require('http');

function registerAppRoutes(app, deps) {
  const { wrap, HttpError, guard, fs, fsp, path, crypto, spawn, describe, MAX_READ, appsDir, storageQuotaMB } = deps;
  const { checkIcon } = require('../lib/png');
  const root = appsDir;
  const ICON_BYTES = 512 * 1024;
  const QUOTA_MAX_MB = 4096;
  const TOKEN_TTL_MS = 6 * 60 * 60 * 1000;
  const hasGlibc = () => {
    try { return !!process.report.getReport().header.glibcVersionRuntime; } catch (error) { return true; }
  };
  const launchTokens = new Map();
  const backends = new Map();
  const permissions = new Set(['filesystem.read', 'filesystem.write', 'network']);
  const idRe = /^[a-z0-9](?:[a-z0-9.-]{0,62}[a-z0-9])?$/;
  const safeRelative = value => typeof value === 'string' && value.length > 0 && value.length <= 240 &&
    !value.includes('\\') && !value.includes('\0') && !path.posix.isAbsolute(value) &&
    value.split('/').every(part => part && part !== '.' && part !== '..');
  const manifestOf = async dir => {
    const file = path.join(dir, 'RhpanelManifest.json');
    const stat = await fsp.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 65536) throw new HttpError(400, 'RhpanelManifest.json tidak valid', 'err.manifest_invalid');
    let manifest;
    try { manifest = JSON.parse(await fsp.readFile(file, 'utf8')); }
    catch (error) { throw new HttpError(400, 'RhpanelManifest.json bukan JSON valid', 'err.manifest_not_json'); }
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) throw new HttpError(400, 'manifest harus object JSON', 'err.manifest_object');
    if (typeof manifest.id !== 'string' || !idRe.test(manifest.id)) throw new HttpError(400, 'id app tidak valid', 'err.app_id_invalid');
    if (typeof manifest.name !== 'string' || !manifest.name.trim() || manifest.name.length > 64) throw new HttpError(400, 'nama app tidak valid', 'err.app_name_invalid');
    if (typeof manifest.version !== 'string' || !/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(manifest.version)) {
      throw new HttpError(400, 'version harus mengikuti format semver', 'err.version_semver');
    }
    if (!safeRelative(manifest.entry) || !manifest.entry.startsWith('ui/') || !/\.html?$/i.test(manifest.entry)) {
      throw new HttpError(400, 'entry UI harus file HTML di folder ui/', 'err.entry_html');
    }
    const entry = path.join(dir, ...manifest.entry.split('/'));
    const entryStat = await fsp.lstat(entry);
    if (!entryStat.isFile() || entryStat.isSymbolicLink()) throw new HttpError(400, 'entry UI harus file biasa', 'err.entry_regular');
    const requested = manifest.permissions === undefined ? [] : manifest.permissions;
    if (!Array.isArray(requested) || requested.some(p => typeof p !== 'string' || !permissions.has(p)) ||
        new Set(requested).size !== requested.length) throw new HttpError(400, 'permissions manifest tidak valid', 'err.permissions_invalid');
    manifest.permissions = requested;
    if (manifest.backend !== undefined) {
      if (!manifest.backend || typeof manifest.backend !== 'object' || Array.isArray(manifest.backend) ||
          !safeRelative(manifest.backend.entry) || !/\.(js|cjs|mjs)$/i.test(manifest.backend.entry) ||
          (manifest.backend.autostart !== undefined && typeof manifest.backend.autostart !== 'boolean')) {
        throw new HttpError(400, 'backend manifest tidak valid', 'err.backend_manifest_invalid');
      }
      const backend = path.join(dir, ...manifest.backend.entry.split('/'));
      const backendStat = await fsp.lstat(backend);
      if (!backendStat.isFile() || backendStat.isSymbolicLink()) throw new HttpError(400, 'entry backend harus file biasa', 'err.backend_entry_regular');
      manifest.backend = {
        entry: manifest.backend.entry,
        autostart: manifest.backend.autostart !== false
      };
    }
    if (manifest.icon !== undefined) {
      if (!safeRelative(manifest.icon) || !manifest.icon.startsWith('assets/')) throw new HttpError(400, 'icon harus berada di folder assets/', 'err.icon_in_assets');
      if (!/\.png$/.test(manifest.icon)) throw new HttpError(400, 'icon harus berformat PNG (.png)', 'err.icon_png_only');
      const iconPath = path.join(dir, ...manifest.icon.split('/'));
      const iconStat = await fsp.lstat(iconPath);
      if (!iconStat.isFile() || iconStat.isSymbolicLink()) throw new HttpError(400, 'icon harus file biasa', 'err.icon_regular');
      const handle = await fsp.open(iconPath, 'r');
      let head;
      try { head = Buffer.alloc(24); await handle.read(head, 0, 24, 0); } finally { await handle.close(); }
      const bad = checkIcon(head, iconStat.size, { maxBytes: ICON_BYTES });
      if (bad) throw new HttpError(400, bad.msg, bad.code);
    }
    if (manifest.iconBackground !== undefined &&
        (typeof manifest.iconBackground !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(manifest.iconBackground))) {
      throw new HttpError(400, 'iconBackground harus hex #rrggbb', 'err.icon_bg_invalid');
    }
    if (manifest.storageQuotaMB !== undefined &&
        (!Number.isInteger(manifest.storageQuotaMB) || manifest.storageQuotaMB < 1 || manifest.storageQuotaMB > QUOTA_MAX_MB)) {
      throw new HttpError(400, 'storageQuotaMB harus bilangan bulat 1 sampai ' + QUOTA_MAX_MB, 'err.quota_invalid', { max: QUOTA_MAX_MB });
    }
    if (manifest.native !== undefined) {
      const n = manifest.native;
      const archOk = Array.isArray(n && n.arch) && n.arch.length > 0 && n.arch.every(a => ['x64', 'arm64', 'arm', 'riscv64', 'ppc64', 's390x', 'ia32'].includes(a));
      if (!n || typeof n !== 'object' || Array.isArray(n) || !archOk ||
          (n.libc !== undefined && !['glibc', 'musl'].includes(n.libc)) ||
          (n.napi !== undefined && (!Number.isInteger(n.napi) || n.napi < 1 || n.napi > 20))) {
        throw new HttpError(400, 'native manifest tidak valid', 'err.native_invalid');
      }
      if (!n.arch.includes(process.arch)) {
        throw new HttpError(400, 'addon native tidak cocok dengan arsitektur server (' + process.arch + ')', 'err.native_arch', { arch: process.arch });
      }
      if (n.libc && n.libc !== (hasGlibc() ? 'glibc' : 'musl')) {
        throw new HttpError(400, 'addon native butuh libc ' + n.libc, 'err.native_libc', { libc: n.libc });
      }
      const maxNapi = Number(process.versions.napi || 0);
      if (n.napi && n.napi > maxNapi) {
        throw new HttpError(400, 'addon native butuh N-API ' + n.napi + ', server mendukung sampai ' + maxNapi, 'err.native_napi', { need: n.napi, have: maxNapi });
      }
      manifest.native = { arch: n.arch.slice(), ...(n.libc ? { libc: n.libc } : {}), ...(n.napi ? { napi: n.napi } : {}) };
    }
    return manifest;
  };
  const packageDir = id => path.join(root, id);
  const storageRoot = path.dirname(root);
  const inAppStorage = target => target === storageRoot || target.startsWith(storageRoot + path.sep);
  const createLaunchToken = (id, withBridge = false) => {
    const token = crypto.randomBytes(24).toString('hex');
    const key = withBridge ? crypto.randomBytes(32).toString('hex') : null;
    launchTokens.set(token, { id, exp: Date.now() + TOKEN_TTL_MS, key });
    return { token, key };
  };
  const appInfo = async id => {
    await ensureRoot();
    if (!idRe.test(id)) throw new HttpError(400, 'id app tidak valid', 'err.app_id_invalid');
    const dir = packageDir(id);
    const stat = await fsp.lstat(dir);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new HttpError(400, 'folder app tidak valid', 'err.app_dir_invalid');
    const manifest = await manifestOf(dir);
    if (manifest.id !== id) throw new HttpError(400, 'id manifest tidak cocok dengan folder app', 'err.manifest_id_mismatch');
    const backend = backends.get(id);
    let iconVersion = null;
    if (manifest.icon) {
      const iconStat = await fsp.stat(path.join(dir, ...manifest.icon.split('/')));
      iconVersion = manifest.version + '-' + Math.floor(iconStat.mtimeMs) + '-' + iconStat.size;
    }
    return {
      id, name: manifest.name, version: manifest.version, description: String(manifest.description || '').slice(0, 240),
      icon: safeRelative(manifest.icon) ? manifest.icon : null, entry: manifest.entry,
      iconUrl: manifest.icon ? '/api/apps/' + id + '/icon' : null, iconVersion,
      iconBackground: manifest.iconBackground || null,
      native: manifest.native || null,
      quotaMB: manifest.storageQuotaMB || storageQuotaMB,
      permissions: manifest.permissions, hasBackend: !!manifest.backend,
      backend: manifest.backend ? {
        autostart: manifest.backend.autostart,
        status: backend ? backend.status : 'stopped',
        error: backend ? backend.error : null,
        log: backend ? backend.log.slice(-12000) : ''
      } : null
    };
  };
  const ensureRoot = async () => {
    for (const dir of [path.dirname(root), root]) {
      await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
      const stat = await fsp.lstat(dir);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new HttpError(500, 'folder data RHpanel tidak valid', 'err.data_dir_invalid');
      await fsp.chmod(dir, 0o700);
    }
  };
  const dataPath = id => path.join(packageDir(id), 'data');
  const dirSize = async (dir, cap = Infinity) => {
    let total = 0;
    const stack = [dir];
    while (stack.length && total <= cap) {
      const current = stack.pop();
      let names;
      try { names = await fsp.readdir(current, { withFileTypes: true }); } catch (error) { continue; }
      for (const entry of names) {
        const full = path.join(current, entry.name);
        if (entry.isDirectory()) stack.push(full);
        else if (entry.isFile()) {
          try { total += (await fsp.lstat(full)).size; } catch (error) { /* hilang saat dibaca */ }
        }
      }
    }
    return total;
  };
  const sizeCache = new Map();
  const cachedSize = async id => {
    const hit = sizeCache.get(id);
    if (hit && Date.now() - hit.at < 10000) return hit.size;
    const size = await dirSize(dataPath(id));
    sizeCache.set(id, { size, at: Date.now() });
    return size;
  };
  const storeLocks = new Map();
  const withStoreLock = (id, fn) => {
    const prev = storeLocks.get(id) || Promise.resolve();
    const next = prev.then(fn, fn);
    storeLocks.set(id, next.catch(() => {}));
    return next;
  };
  const storeFile = id => path.join(dataPath(id), '.rhpanel-storage.json');
  const readStore = async id => {
    try {
      const parsed = JSON.parse(await fsp.readFile(storeFile(id), 'utf8'));
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch (error) { return {}; }
  };
  const writeStore = async (id, store) => {
    await fsp.mkdir(dataPath(id), { recursive: true, mode: 0o700 });
    const tmp = storeFile(id) + '.' + crypto.randomBytes(4).toString('hex') + '.tmp';
    await fsp.writeFile(tmp, JSON.stringify(store), { mode: 0o600 });
    await fsp.rename(tmp, storeFile(id));
    sizeCache.delete(id);
  };
  const STORE_KEY = /^[A-Za-z0-9_.:-]{1,128}$/;
  const storageRpc = (info, body) => withStoreLock(info.id, async () => {
    const action = body.action;
    if (action === 'storage.keys') return { keys: Object.keys(await readStore(info.id)) };
    if (typeof body.key !== 'string' || !STORE_KEY.test(body.key)) throw new HttpError(400, 'key storage tidak valid', 'err.storage_key_invalid');
    const store = await readStore(info.id);
    if (action === 'storage.get') return { value: Object.prototype.hasOwnProperty.call(store, body.key) ? store[body.key] : null };
    if (action === 'storage.remove') {
      delete store[body.key];
      await writeStore(info.id, store);
      return { ok: true };
    }
    const encoded = JSON.stringify(body.value === undefined ? null : body.value);
    if (Buffer.byteLength(encoded) > 1024 * 1024) throw new HttpError(413, 'nilai storage melebihi 1 MB', 'err.storage_value_big');
    const used = await cachedSize(info.id);
    let existing = 0;
    try { existing = (await fsp.stat(storeFile(info.id))).size; } catch (error) { /* belum ada */ }
    store[body.key] = body.value === undefined ? null : body.value;
    const nextSize = Buffer.byteLength(JSON.stringify(store));
    if (used - existing + nextSize > info.quotaMB * 1024 * 1024) {
      throw new HttpError(413, 'kuota storage app terlampaui (' + info.quotaMB + ' MB)', 'err.quota_exceeded', { quota: info.quotaMB });
    }
    await writeStore(info.id, store);
    return { ok: true };
  });
  const appsList = async (usage = false) => {
    await ensureRoot();
    const names = await fsp.readdir(root);
    const out = [];
    for (const name of names) {
      if (!idRe.test(name)) continue;
      try {
        const info = await appInfo(name);
        if (usage) info.dataSize = await dirSize(dataPath(name));
        out.push(info);
      }
      catch (error) { out.push({ id: name, name, version: '', invalid: true, description: error.message }); }
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  };
  const appendLog = (service, text) => {
    service.log = (service.log + text).slice(-24000);
  };
  const startBackend = async id => {
    const info = await appInfo(id);
    if (!info.hasBackend) throw new HttpError(400, 'app ini tidak punya backend', 'err.no_backend');
    const existing = backends.get(id);
    if (existing && ['starting', 'running'].includes(existing.status)) return existing;
    const bwrap = '/usr/bin/bwrap';
    try { await fsp.access(bwrap, fs.constants.X_OK); }
    catch (error) {
      const unavailable = { status: 'failed', error: 'bubblewrap tidak tersedia; backend tidak dijalankan', log: '' };
      backends.set(id, unavailable);
      return unavailable;
    }
    const dir = packageDir(id);
    const manifest = await manifestOf(dir);
    await fsp.mkdir(path.join(dir, 'data'), { recursive: true, mode: 0o700 });
    await fsp.chmod(path.join(dir, 'data'), 0o700);
    const socket = path.join(dir, '.rhpanel.sock');
    await fsp.rm(socket, { force: true });
    const etcBinds = [];
    for (const name of ['resolv.conf', 'hosts', 'nsswitch.conf', 'localtime', 'ld.so.cache', 'ssl/certs', 'ca-certificates']) {
      const source = path.posix.join('/etc', name);
      if (name === 'resolv.conf' && !manifest.permissions.includes('network')) continue;
      if (await fsp.access(source).then(() => true, () => false)) etcBinds.push('--ro-bind', source, source);
    }
    const nodeRoot = process.execPath.startsWith('/usr/') ? null : path.dirname(path.dirname(process.execPath));
    const args = [
      '--die-with-parent', '--new-session', '--unshare-all', '--cap-drop', 'ALL',
      ...(manifest.permissions.includes('network') ? ['--share-net'] : []),
      '--ro-bind', '/usr', '/usr',
      '--symlink', 'usr/bin', '/bin',
      '--symlink', 'usr/lib', '/lib',
      '--symlink', 'usr/lib64', '/lib64',
      ...(nodeRoot && nodeRoot !== '/' ? ['--ro-bind', nodeRoot, nodeRoot] : []),
      ...etcBinds,
      '--dev', '/dev', '--tmpfs', '/tmp',
      '--bind', dir, '/app', '--chdir', '/app',
      process.execPath, '/app/' + manifest.backend.entry
    ];
    const service = { status: 'starting', error: null, log: '', child: null };
    const child = spawn(bwrap, args, {
      cwd: dir,
      env: {
        PATH: '/usr/bin:/bin', HOME: '/app/data', NODE_ENV: 'production',
        RHPANEL_APP_ID: id, RHPANEL_DATA: '/app/data', RHPANEL_SOCKET: '/app/.rhpanel.sock'
      },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    service.child = child;
    backends.set(id, service);
    child.stdout.on('data', data => appendLog(service, data.toString('utf8')));
    child.stderr.on('data', data => appendLog(service, data.toString('utf8')));
    child.on('spawn', () => { if (service.status === 'starting') service.status = 'running'; });
    child.on('error', error => {
      service.status = 'failed';
      service.error = 'backend gagal dimulai di sandbox';
      appendLog(service, '\n' + error.message + '\n');
    });
    child.on('close', code => {
      if (service.status !== 'stopped') {
        service.status = code === 0 ? 'stopped' : 'failed';
        service.error = code === 0 ? null : 'backend berhenti dengan exit code ' + code;
      }
      fsp.rm(socket, { force: true }).catch(() => {});
    });
    return service;
  };
  const stopBackend = async id => {
    const service = backends.get(id);
    if (!service || !service.child || service.child.exitCode !== null) {
      if (service) service.status = 'stopped';
      return;
    }
    service.status = 'stopped';
    service.child.kill('SIGTERM');
    await new Promise(resolve => {
      const timer = setTimeout(() => {
        if (service.child.exitCode === null) service.child.kill('SIGKILL');
        resolve();
      }, 2500);
      service.child.once('close', () => { clearTimeout(timer); resolve(); });
    });
  };
  const stopAll = async () => {
    await Promise.all([...backends.keys()].map(stopBackend));
  };
  const extractPackage = async zip => {
    await ensureRoot();
    const tmp = path.join(root, '.install-' + crypto.randomBytes(12).toString('hex'));
    await fsp.mkdir(tmp, { recursive: false, mode: 0o700 });
    let entries = 0;
    let total = 0;
    let sawNative = false;
    const seen = new Set();
    try {
      await deps.extract(zip, {
        dir: tmp,
        onEntry(entry) {
          const name = entry.fileName;
          const normalized = name.endsWith('/') ? name.slice(0, -1) : name;
          const top = normalized.split('/')[0];
          const mode = (entry.externalFileAttributes >> 16) & 0xFFFF;
          if (!normalized || normalized.startsWith('/') || normalized.includes('\\') ||
              normalized.split('/').some(part => !part || part === '.' || part === '..') ||
              /^[A-Za-z]:/.test(normalized)) throw new Error('package memuat path tidak aman');
          if (top === 'data' || top === '.rhpanel.sock') throw new Error('package memakai path internal RHpanel');
          if ((mode & 0xF000) === 0xA000) throw new Error('symlink tidak diizinkan dalam package');
          entries++;
          total += entry.uncompressedSize || 0;
          if (/\.node$/i.test(normalized)) sawNative = true;
          if (entries > 20000 || (entry.uncompressedSize || 0) > 100 * 1024 * 1024 || total > 400 * 1024 * 1024) {
            throw new Error('ukuran atau jumlah file package melebihi batas');
          }
          if (seen.has(normalized)) throw new Error('package punya entry duplikat');
          seen.add(normalized);
        }
      });
      const manifest = await manifestOf(tmp);
      if (sawNative && !manifest.native) {
        throw new HttpError(400, 'paket berisi file .node; deklarasikan native { arch } di manifest', 'err.native_undeclared');
      }
      return { tmp, manifest };
    } catch (error) {
      await fsp.rm(tmp, { recursive: true, force: true });
      throw error instanceof HttpError ? error : new HttpError(400, 'package tidak bisa dipasang: ' + error.message, 'err.package_install_failed', { reason: error.message });
    }
  };
  const inspectPackage = async req => {
    const source = await guard(req.body && req.body.path);
    if (!/\.rpk$/i.test(source)) throw new HttpError(400, 'file harus berekstensi .rpk', 'err.need_rpk');
    const stat = await fsp.stat(source);
    if (!stat.isFile() || stat.size > 100 * 1024 * 1024) throw new HttpError(413, 'file package melebihi batas 100 MB', 'err.package_too_big');
    const { tmp, manifest } = await extractPackage(source);
    await fsp.rm(tmp, { recursive: true, force: true });
    return manifest;
  };

  app.get('/api/apps', wrap(async (req, res) => res.json({ apps: await appsList(req.query.usage === '1') })));
  app.get('/api/apps/:id/icon', wrap(async (req, res) => {
    const info = await appInfo(req.params.id);
    if (!info.icon) throw new HttpError(404, 'app tidak punya icon', 'err.app_no_icon');
    const etag = '"' + info.iconVersion + '"';
    res.set({ ETag: etag, 'Cache-Control': 'private, no-cache', 'X-Content-Type-Options': 'nosniff' });
    if (req.headers['if-none-match'] === etag) return res.status(304).end();
    res.type('image/png').send(await fsp.readFile(path.join(packageDir(info.id), ...info.icon.split('/'))));
  }));
  app.post('/api/apps/inspect', wrap(async (req, res) => {
    const manifest = await inspectPackage(req);
    res.json({
      id: manifest.id, name: manifest.name, version: manifest.version,
      description: String(manifest.description || '').slice(0, 240),
      permissions: manifest.permissions,
      backend: manifest.backend ? { autostart: manifest.backend.autostart } : null
    });
  }));
  app.post('/api/apps/install', wrap(async (req, res) => {
    const source = await guard(req.body && req.body.path);
    if (!/\.rpk$/i.test(source)) throw new HttpError(400, 'file harus berekstensi .rpk', 'err.need_rpk');
    const stat = await fsp.stat(source);
    if (!stat.isFile() || stat.size > 100 * 1024 * 1024) throw new HttpError(413, 'file package melebihi batas 100 MB', 'err.package_too_big');
    await ensureRoot();
    const { tmp, manifest } = await extractPackage(source);
    const target = packageDir(manifest.id);
    const old = path.join(root, '.backup-' + crypto.randomBytes(12).toString('hex'));
    try {
      const oldStat = await fsp.lstat(target).catch(error => error.code === 'ENOENT' ? null : Promise.reject(error));
      if (oldStat && !req.body.replace) throw new HttpError(409, 'app sudah terpasang', 'err.app_installed');
      if (oldStat && (!oldStat.isDirectory() || oldStat.isSymbolicLink())) throw new HttpError(400, 'folder app tujuan tidak valid', 'err.app_target_invalid');
      if (oldStat) {
        await stopBackend(manifest.id);
        await fsp.rename(target, old);
        const oldData = path.join(old, 'data');
        const oldDataStat = await fsp.lstat(oldData).catch(error => error.code === 'ENOENT' ? null : Promise.reject(error));
        if (oldDataStat) {
          if (!oldDataStat.isDirectory() || oldDataStat.isSymbolicLink()) throw new HttpError(400, 'data aplikasi lama tidak valid', 'err.old_data_invalid');
          await fsp.cp(oldData, path.join(tmp, 'data'), { recursive: true, force: false, errorOnExist: true, dereference: false });
        }
      }
      await fsp.rename(tmp, target);
      if (oldStat) await fsp.rm(old, { recursive: true, force: true });
    } catch (error) {
      await fsp.rm(tmp, { recursive: true, force: true });
      if (await fsp.lstat(old).catch(() => null)) await fsp.rename(old, target).catch(() => {});
      throw error;
    }
    let backend = null;
    if (manifest.backend && manifest.backend.autostart) backend = await startBackend(manifest.id);
    res.json({ ok: true, app: await appInfo(manifest.id), backendStatus: backend && backend.status });
  }));
  app.post('/api/apps/:id/uninstall', wrap(async (req, res) => {
    await ensureRoot();
    if (!idRe.test(req.params.id)) throw new HttpError(400, 'id app tidak valid', 'err.app_id_invalid');
    await stopBackend(req.params.id);
    const dir = packageDir(req.params.id);
    const stat = await fsp.lstat(dir);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new HttpError(400, 'folder app tidak valid', 'err.app_dir_invalid');
    await fsp.rm(dir, { recursive: true, force: false });
    backends.delete(req.params.id);
    sizeCache.delete(req.params.id);
    for (const [token, record] of launchTokens) if (record.id === req.params.id) launchTokens.delete(token);
    res.json({ ok: true });
  }));
  app.post('/api/apps/:id/backend/:action', wrap(async (req, res) => {
    const { id, action } = req.params;
    const info = await appInfo(id);
    if (!info.hasBackend) throw new HttpError(400, 'app ini tidak punya backend', 'err.no_backend');
    if (action === 'start') {
      const service = await startBackend(id);
      return res.json({ status: service.status, error: service.error, log: service.log });
    }
    if (action === 'stop') {
      await stopBackend(id);
      return res.json({ status: 'stopped' });
    }
    throw new HttpError(404, 'aksi backend tidak dikenal', 'err.backend_action_unknown');
  }));
  app.post('/api/apps/:id/rpc', wrap(async (req, res) => {
    const { id } = req.params;
    const info = await appInfo(id);
    const body = req.body || {};
    if (body.action === 'files.list' || body.action === 'files.read' ||
        body.action === 'files.readImage' || body.action === 'files.write') {
      if (!info.permissions.includes('filesystem.' + (body.action === 'files.write' ? 'write' : 'read'))) {
        throw new HttpError(403, 'permission filesystem tidak diberikan', 'err.fs_permission_missing');
      }
      const target = await guard(body.path);
      if (inAppStorage(target)) throw new HttpError(403, 'folder internal RHpanel tidak tersedia untuk app', 'err.internal_dir_blocked');
      if (body.action === 'files.list') {
        if (!(await fsp.stat(target)).isDirectory()) throw new HttpError(400, 'path bukan folder', 'err.path_not_dir');
        const names = await fsp.readdir(target);
        const offset = body.offset === undefined ? 0 : body.offset;
        if (!Number.isSafeInteger(offset) || offset < 0) throw new HttpError(400, 'offset daftar file tidak valid', 'err.offset_invalid');
        const items = [];
        const page = names.slice(offset, offset + 500);
        for (const name of page) {
          const item = await describe(target, name);
          if (item) items.push(item);
        }
        const nextOffset = offset + page.length;
        return res.json({ items, nextOffset: nextOffset < names.length ? nextOffset : null });
      }
      if (body.action === 'files.read') {
        const stat = await fsp.stat(target);
        if (!stat.isFile() || stat.size > MAX_READ) throw new HttpError(413, 'file terlalu besar atau bukan file', 'err.file_big_or_missing');
        return res.json({ content: await fsp.readFile(target, 'utf8') });
      }
      if (body.action === 'files.readImage') {
        const ext = path.extname(target).toLowerCase();
        const mime = ext === '.png' ? 'image/png' : ['.jpg', '.jpeg'].includes(ext) ? 'image/jpeg' : null;
        if (!mime) throw new HttpError(400, 'hanya PNG dan JPG yang bisa dibaca', 'err.png_jpg_only');
        const stat = await fsp.stat(target);
        if (!stat.isFile() || stat.size > MAX_READ) throw new HttpError(413, 'gambar terlalu besar atau bukan file', 'err.image_big_or_missing');
        return res.json({ mime, data: (await fsp.readFile(target)).toString('base64') });
      }
      if (typeof body.content !== 'string' || Buffer.byteLength(body.content) > MAX_READ) {
        throw new HttpError(400, 'content file tidak valid atau terlalu besar', 'err.content_invalid');
      }
      const stat = await fsp.stat(target);
      if (!stat.isFile()) throw new HttpError(400, 'target harus file yang sudah ada', 'err.target_existing_file');
      await fsp.writeFile(target, body.content, 'utf8');
      return res.json({ ok: true });
    }
    if (typeof body.action === 'string' && body.action.startsWith('storage.') &&
        ['storage.get', 'storage.set', 'storage.remove', 'storage.keys'].includes(body.action)) {
      return res.json(await storageRpc(info, body));
    }
    if (body.action === 'backend') {
      if (!info.hasBackend) throw new HttpError(400, 'app ini tidak punya backend', 'err.no_backend');
      const service = backends.get(id);
      if (!service || !['starting', 'running'].includes(service.status)) throw new HttpError(503, 'backend app tidak berjalan', 'err.backend_not_running');
      const method = String(body.method || 'GET').toUpperCase();
      if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) throw new HttpError(400, 'method backend tidak diizinkan', 'err.backend_method');
      const route = typeof body.path === 'string' ? body.path : '/';
      if (!route.startsWith('/') || route.startsWith('//') || /[\r\n]/.test(route)) throw new HttpError(400, 'path backend tidak valid', 'err.backend_path');
      const payload = body.body === undefined ? null : Buffer.from(JSON.stringify(body.body));
      if (payload && payload.length > 1024 * 1024) throw new HttpError(413, 'request backend melebihi 1 MB', 'err.backend_request_big');
      const response = await new Promise((resolve, reject) => {
        const upstream = http.request({
          socketPath: path.join(packageDir(id), '.rhpanel.sock'), path: route, method,
          headers: payload ? { 'content-type': 'application/json', 'content-length': payload.length } : {}
        }, incoming => {
          const chunks = [];
          let size = 0;
          incoming.on('data', chunk => {
            size += chunk.length;
            if (size > 1024 * 1024) upstream.destroy(new Error('response backend melebihi 1 MB'));
            else chunks.push(chunk);
          });
          incoming.on('end', () => resolve({
            status: incoming.statusCode || 200,
            type: incoming.headers['content-type'] || 'application/octet-stream',
            body: Buffer.concat(chunks).toString('base64')
          }));
        });
        upstream.setTimeout(15000, () => upstream.destroy(new Error('backend timeout')));
        upstream.on('error', reject);
        if (payload) upstream.write(payload);
        upstream.end();
      });
      return res.json(response);
    }
    throw new HttpError(400, 'aksi app tidak dikenal', 'err.app_action_unknown');
  }));
  app.post('/api/apps/:id/launch', wrap(async (req, res) => {
    const info = await appInfo(req.params.id);
    const launch = createLaunchToken(info.id, true);
    res.json({ url: '/app-content/' + launch.token + '/' + info.id + '/' + info.entry, bridgeKey: launch.key, app: info });
  }));
  app.get('/app-content/:token/:id/*', wrap(async (req, res) => {
    const record = launchTokens.get(req.params.token);
    if (!record || record.exp < Date.now() || record.id !== req.params.id) throw new HttpError(404, 'app tidak tersedia', 'err.app_unavailable');
    record.exp = Date.now() + TOKEN_TTL_MS;
    const relative = req.params[0];
    if (!safeRelative(relative)) throw new HttpError(404, 'file app tidak ditemukan', 'err.app_file_missing');
    const dir = packageDir(record.id);
    const target = path.resolve(dir, ...relative.split('/'));
    if (target !== dir && !target.startsWith(dir + path.sep)) throw new HttpError(404, 'file app tidak ditemukan', 'err.app_file_missing');
    const real = await fsp.realpath(target);
    if (!real.startsWith(dir + path.sep)) throw new HttpError(404, 'file app tidak ditemukan', 'err.app_file_missing');
    const manifest = await manifestOf(dir);
    if (!relative.startsWith('ui/') && relative !== manifest.icon) throw new HttpError(404, 'resource app tidak tersedia', 'err.app_resource_unavailable');
    const stat = await fsp.stat(real);
    if (!stat.isFile()) throw new HttpError(404, 'file app tidak ditemukan', 'err.app_file_missing');
    const ext = path.extname(real).toLowerCase();
    const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2' };
    res.removeHeader('X-Frame-Options');
    res.set({
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' blob:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'; sandbox allow-scripts allow-forms"
    });
    if (ext === '.html') {
      if (!record.key) throw new HttpError(404, 'halaman app tidak tersedia', 'err.app_page_unavailable');
      let html = await fsp.readFile(real, 'utf8');
      const bridge = `<script>
(() => {
  let requestId = 0;
  const pending = new Map();
  const key = ${JSON.stringify(record.key)};
  const appId = ${JSON.stringify(record.id)};
  const request = (action, extra = {}) => new Promise((resolve, reject) => {
    const id = ++requestId;
    pending.set(id, { resolve, reject });
    parent.postMessage({ channel: 'rhpanel', id, appId, key, action, ...extra }, '*');
  });
  addEventListener('message', event => {
    if (event.source !== parent || !event.data) return;
    if (event.data.channel === 'rhpanel:result' && pending.has(event.data.id)) {
      const item = pending.get(event.data.id);
      pending.delete(event.data.id);
      event.data.error ? item.reject(new Error(event.data.error)) : item.resolve(event.data.result);
    }
  });
  const backend = async (path = '/', method = 'GET', body) => {
    const result = await request('backend', { path, method, body });
    const bytes = Uint8Array.from(atob(result.body), character => character.charCodeAt(0));
    const text = new TextDecoder().decode(bytes);
    try { result.body = JSON.parse(text); } catch (error) { result.body = text; }
    return result;
  };
  const files = Object.freeze({
    list: (path, offset = 0) => request('files.list', { path, offset }),
    read: path => request('files.read', { path }),
    readImage: path => request('files.readImage', { path }),
    write: (path, content) => request('files.write', { path, content })
  });
  const storage = Object.freeze({
    get: key => request('storage.get', { skey: key }).then(result => result.value),
    set: (key, value) => request('storage.set', { skey: key, value }).then(() => undefined),
    remove: key => request('storage.remove', { skey: key }).then(() => undefined),
    keys: () => request('storage.keys').then(result => result.keys)
  });
  let lifecycle = 'active';
  addEventListener('message', event => {
    if (event.source !== parent || !event.data || event.data.channel !== 'rhpanel:event') return;
    if (event.data.name !== 'pause' && event.data.name !== 'resume') return;
    lifecycle = event.data.name === 'pause' ? 'paused' : 'active';
    dispatchEvent(new Event('rhpanel:' + event.data.name));
  });
  window.RHpanel = Object.freeze({ backend, files, storage, get state() { return lifecycle; } });
})();
</script>`;
      html = html.includes('</body>') ? html.replace('</body>', bridge + '</body>') : html + bridge;
      return res.type('html').send(html);
    }
    res.type(types[ext] || 'application/octet-stream');
    fs.createReadStream(real).pipe(res);
  }));

  const startAutostart = async () => {
    const apps = await appsList();
    for (const item of apps) {
      if (item.invalid || !item.hasBackend || !item.backend.autostart) continue;
      startBackend(item.id).catch(error => console.error('[apps] gagal menjalankan backend', item.id, error));
    }
  };
  setTimeout(() => startAutostart().catch(error => console.error('[apps] gagal membaca daftar app', error)), 0).unref();
  setInterval(() => {
    const now = Date.now();
    for (const [token, record] of launchTokens) if (record.exp < now) launchTokens.delete(token);
  }, 60 * 1000).unref();
  setInterval(async () => {
    for (const [id, service] of backends) {
      if (!service || !['starting', 'running'].includes(service.status)) continue;
      try {
        const info = await appInfo(id);
        if (await dirSize(dataPath(id), info.quotaMB * 1024 * 1024 + 1) > info.quotaMB * 1024 * 1024) {
          await stopBackend(id);
          service.status = 'failed';
          service.error = 'kuota storage terlampaui (' + info.quotaMB + ' MB)';
        }
      } catch (error) { /* app sudah dihapus */ }
    }
  }, 60 * 1000).unref();
  return { stopAll };
}

module.exports = registerAppRoutes;
