'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ensureDir, writeJsonAtomic } = require('../../lib/store');
const { runProcess } = require('./firewall/process-runner');

const MAX_MOUNTS = 500;
const MAX_ACCOUNTS = 2000;
const PREVIEW_TTL_MS = 60_000;
const MAX_PREVIEWS = 100;
const BACKUP_MAX = 25;
const DEFAULT_PATH = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';
const ACCOUNT_NAME = /^[A-Za-z_][A-Za-z0-9_.-]{0,31}\$?$/;
const ACL_PERMISSION = /^[r-][w-][x-]$/;
const FILESYSTEMS_WITHOUT_SAFE_STATFS = new Set([
  'autofs', 'binfmt_misc', 'cgroup', 'cgroup2', 'configfs', 'debugfs',
  'devpts', 'devtmpfs', 'efivarfs', 'fusectl', 'hugetlbfs', 'mqueue',
  'nsfs', 'nfs', 'nfs4', 'cifs', 'smb3', 'sshfs', '9p', 'ceph', 'afs', 'virtiofs',
  'proc', 'pstore', 'securityfs', 'sysfs', 'tracefs', 'tmpfs', 'ramfs'
]);
const PROTECTED_MOUNTS = new Set([
  '/', '/boot', '/dev', '/etc', '/home', '/lib', '/lib64', '/proc',
  '/root', '/run', '/sbin', '/sys', '/usr', '/var'
]);
const PROTECTED_MOUNT_TREES = new Set([
  '/boot', '/dev', '/etc', '/lib', '/lib64', '/proc',
  '/root', '/run', '/sbin', '/sys', '/usr', '/var'
]);

function decodeMountField(value) {
  return String(value || '').replace(/\\([0-7]{3})/g, (_, octal) => String.fromCharCode(parseInt(octal, 8)));
}

function parseMountInfo(text, limit = MAX_MOUNTS) {
  const items = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const fields = line.trim().split(/\s+/);
    const separator = fields.indexOf('-');
    if (separator < 6 || fields.length < separator + 4) continue;
    const ids = fields[2].split(':');
    if (ids.length !== 2 || !ids.every(value => /^\d+$/.test(value))) continue;
    const mountId = Number(fields[0]);
    const parentId = Number(fields[1]);
    if (!Number.isSafeInteger(mountId) || !Number.isSafeInteger(parentId)) continue;
    items.push({
      mountId, parentId, deviceId: fields[2],
      root: decodeMountField(fields[3]),
      target: decodeMountField(fields[4]),
      options: fields[5].split(',').filter(Boolean),
      optional: fields.slice(6, separator),
      type: decodeMountField(fields[separator + 1]),
      source: decodeMountField(fields[separator + 2]),
      superOptions: fields[separator + 3].split(',').filter(Boolean)
    });
    if (items.length >= limit) break;
  }
  return items;
}

function parseFstab(text, limit = MAX_MOUNTS) {
  const items = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const fields = trimmed.split(/\s+/);
    if (fields.length < 4 || fields.length > 6) continue;
    const source = decodeMountField(fields[0]);
    const target = decodeMountField(fields[1]);
    const type = fields[2];
    if (!source || /[\0\r\n]/.test(source + target) ||
        !path.posix.isAbsolute(target) || !/^[A-Za-z0-9_.+-]{1,64}$/.test(type)) continue;
    items.push({
      source, target: path.posix.normalize(target), type,
      options: decodeMountField(fields[3]).split(',').filter(Boolean),
      dump: /^\d+$/.test(fields[4] || '') ? Number(fields[4]) : 0,
      pass: /^\d+$/.test(fields[5] || '') ? Number(fields[5]) : 0
    });
    if (items.length >= limit) break;
  }
  return items;
}

function parsePasswd(text, limit = MAX_ACCOUNTS) {
  const items = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const fields = line.split(':');
    if (fields.length !== 7 || !ACCOUNT_NAME.test(fields[0]) || !/^\d+$/.test(fields[2]) || !/^\d+$/.test(fields[3])) continue;
    items.push({
      name: fields[0], uid: Number(fields[2]), gid: Number(fields[3]),
      home: fields[5], shell: fields[6]
    });
    if (items.length >= limit) break;
  }
  return items;
}

function parseGroup(text, limit = MAX_ACCOUNTS) {
  const items = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const fields = line.split(':');
    if (fields.length !== 4 || !ACCOUNT_NAME.test(fields[0]) || !/^\d+$/.test(fields[2])) continue;
    items.push({
      name: fields[0], gid: Number(fields[2]),
      members: fields[3] ? fields[3].split(',').filter(name => ACCOUNT_NAME.test(name)) : []
    });
    if (items.length >= limit) break;
  }
  return items;
}

function parseAcl(text) {
  const items = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const match = line.match(/^(default:)?(user|group|mask|other):([^:]*):([r-][w-][x-])(?:\s+#effective:([r-][w-][x-]))?$/);
    if (!match) continue;
    items.push({
      default: !!match[1], kind: match[2], qualifier: match[3] || null,
      permissions: match[4], effective: match[5] || null
    });
  }
  return items;
}

function formatAcl(items) {
  return items.map(item =>
    (item.default ? 'default:' : '') + item.kind + ':' +
    (item.qualifier || '') + ':' + item.permissions
  ).join('\n') + '\n';
}

function aclSignature(items) {
  return JSON.stringify(items.map(item => [
    item.default, item.kind, item.qualifier || '', item.permissions
  ]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))));
}

function aclPermissionBits(value) {
  return (value[0] === 'r' ? 4 : 0) | (value[1] === 'w' ? 2 : 0) | (value[2] === 'x' ? 1 : 0);
}

function aclPermissions(bits) {
  return (bits & 4 ? 'r' : '-') + (bits & 2 ? 'w' : '-') + (bits & 1 ? 'x' : '-');
}

function simulateAcl(items, mutation) {
  const keyMatch = item => !item.default && item.kind === mutation.kind && item.qualifier === mutation.id;
  const next = items.filter(item => !(mutation.action === 'remove' && keyMatch(item)))
    .map(item => ({ ...item }));
  if (mutation.action === 'set') {
    const updated = next.find(keyMatch);
    if (updated) updated.permissions = mutation.permissions;
    else next.push({
      default: false, kind: mutation.kind,
      qualifier: mutation.id, permissions: mutation.permissions
    });
  }
  const extended = next.some(item => !item.default &&
    ((item.kind === 'user' || item.kind === 'group') && item.qualifier !== null));
  const mask = next.find(item => !item.default && item.kind === 'mask' && item.qualifier === null);
  if (extended || mask) {
    const bits = next.filter(item => !item.default &&
      ((item.kind === 'group' && item.qualifier === null) ||
       ((item.kind === 'user' || item.kind === 'group') && item.qualifier !== null)))
      .reduce((all, item) => all | aclPermissionBits(item.permissions), 0);
    if (mask) mask.permissions = aclPermissions(bits);
    else next.push({ default: false, kind: 'mask', qualifier: null, permissions: aclPermissions(bits) });
  }
  return next;
}

function changedAclEntries(before, after) {
  const byKey = items => new Map(items.map(item => [
    [item.default, item.kind, item.qualifier || ''].join(':'),
    item.permissions
  ]));
  const oldItems = byKey(before);
  const newItems = byKey(after);
  const keys = new Set([...oldItems.keys(), ...newItems.keys()]);
  return [...keys].filter(key => oldItems.get(key) !== newItems.get(key)).map(key => {
    const [isDefault, kind, qualifier] = key.split(':');
    return {
      entry: (isDefault === 'true' ? 'default:' : '') + kind + (qualifier ? ':' + qualifier : ''),
      before: oldItems.get(key) || null,
      after: newItems.get(key) || null
    };
  });
}

function pathContains(parent, child) {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
}

function createSystemFilesystemAccess({
  HttpError, dataDir, run = runProcess, fsModule = fs, osModule = os, pathModule = path,
  platform = process.platform, getEuid = process.geteuid, env = process.env,
  isDeveloperEnabled = async () => true, audit = () => {},
  procRoot = '/proc', fstabFile = '/etc/fstab',
  passwdFile = '/etc/passwd', groupFile = '/etc/group',
  protectedPaths = [process.cwd()], clock = Date.now, randomBytes = crypto.randomBytes
}) {
  const previews = new Map();
  let queue = Promise.resolve();
  const fail = (status, message, code, params) => { throw new HttpError(status, message, code, params); };
  const serialize = fn => {
    const next = queue.then(fn, fn);
    queue = next.catch(() => {});
    return next;
  };
  const fingerprint = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');

  async function guardDeveloper() {
    if (!await isDeveloperEnabled()) fail(403, 'Opsi Pengembang belum diaktifkan', 'err.developer_disabled');
  }

  async function guardEnabled() {
    await guardDeveloper();
    if (platform !== 'linux') fail(501, 'inspeksi filesystem hanya tersedia di Linux', 'err.system_filesystem_unsupported');
  }

  function trustedExecutable(name) {
    const searchPath = [
      ...String(env.PATH || '').split(pathModule.delimiter).filter(Boolean),
      ...DEFAULT_PATH.split(pathModule.delimiter)
    ];
    for (const directory of searchPath) {
      try {
        if (!pathModule.isAbsolute(directory)) continue;
        const realDirectory = fsModule.realpathSync(directory);
        const dirStat = fsModule.statSync(realDirectory);
        if (!dirStat.isDirectory() || (dirStat.mode & 0o002)) continue;
        if (typeof getEuid === 'function' && getEuid() === 0 &&
            (dirStat.uid !== 0 || (dirStat.mode & 0o022))) continue;
        const executable = fsModule.realpathSync(pathModule.join(realDirectory, name));
        const stat = fsModule.statSync(executable);
        if (!stat.isFile() || !(stat.mode & 0o111) || (stat.mode & 0o002)) continue;
        if (typeof getEuid === 'function' && getEuid() === 0 &&
            (stat.uid !== 0 || (stat.mode & 0o022))) continue;
        return executable;
      } catch (error) {
        if (!['ENOENT', 'EACCES', 'ENOTDIR'].includes(error.code)) throw error;
      }
    }
    return null;
  }

  async function readText(file, missing = '') {
    try { return await fsModule.promises.readFile(file, 'utf8'); }
    catch (error) {
      if (error.code === 'ENOENT') return missing;
      throw error;
    }
  }

  async function readMounts() {
    return parseMountInfo(await readText(pathModule.join(procRoot, 'self/mountinfo')));
  }

  async function readFstab() {
    return parseFstab(await readText(fstabFile));
  }

  function sourcesMatch(configured, mounted) {
    if (configured === mounted) return true;
    let expected = configured;
    if (/^UUID=[A-Fa-f0-9-]+$/.test(configured)) expected = '/dev/disk/by-uuid/' + configured.slice(5);
    else if (/^LABEL=[A-Za-z0-9_.+-]+$/.test(configured)) expected = '/dev/disk/by-label/' + configured.slice(6);
    if (!pathModule.isAbsolute(expected) || !pathModule.isAbsolute(mounted)) return false;
    try {
      return fsModule.realpathSync(expected) === fsModule.realpathSync(mounted);
    } catch (error) {
      if (['ENOENT', 'EACCES', 'EPERM'].includes(error.code)) return false;
      throw error;
    }
  }

  async function runTool(name, args, input = '') {
    const executable = trustedExecutable(name);
    if (!executable) {
      const error = new Error(name + ' not available');
      error.code = 'TOOL_MISSING';
      throw error;
    }
    return run(executable, args, { input, timeoutMs: 10_000, maxOutput: 512 * 1024 });
  }

  async function checkedTool(name, args, input = '') {
    let result;
    try { result = await runTool(name, args, input); }
    catch (error) {
      if (error.code === 'TOOL_MISSING' || error.code === 'ENOENT') {
        fail(501, 'utilitas filesystem tidak tersedia', 'err.system_filesystem_tool_unavailable', { tool: name });
      }
      if (error.code === 'TIMEOUT' || error.code === 'OUTPUT_LIMIT') {
        fail(503, 'utilitas filesystem melewati batas aman', 'err.system_filesystem_operation_failed');
      }
      throw error;
    }
    if (result.code !== 0) {
      if (/permission denied|operation not permitted|access denied/i.test(String(result.stderr || ''))) {
        fail(403, 'izin operasi filesystem ditolak', 'err.system_filesystem_permission');
      }
      fail(500, 'operasi filesystem gagal', 'err.system_filesystem_operation_failed');
    }
    return String(result.stdout || '');
  }

  async function status() {
    await guardDeveloper();
    if (platform !== 'linux') return { available: false, reason: 'linux_required' };
    return {
      available: true,
      writable: typeof getEuid === 'function' && getEuid() === 0,
      features: {
        acl: !!trustedExecutable('getfacl') && !!trustedExecutable('setfacl'),
        quota: !!trustedExecutable('quota'),
        mount: !!trustedExecutable('mount') && !!trustedExecutable('umount') && !!trustedExecutable('fuser')
      }
    };
  }

  async function accountsOverview() {
    const [passwdText, groupText] = await Promise.all([
      readText(passwdFile), readText(groupFile)
    ]);
    const users = parsePasswd(passwdText);
    const groups = parseGroup(groupText);
    return {
      users, groups,
      usersTotal: passwdText.split(/\r?\n/).filter(Boolean).length,
      groupsTotal: groupText.split(/\r?\n/).filter(Boolean).length,
      usersTruncated: users.length >= MAX_ACCOUNTS,
      groupsTruncated: groups.length >= MAX_ACCOUNTS
    };
  }

  async function mountOverview() {
    const mounts = await readMounts();
    const items = await Promise.all(mounts.map(async item => {
      if (FILESYSTEMS_WITHOUT_SAFE_STATFS.has(item.type) ||
          item.type === 'fuse' || item.type.startsWith('fuse.')) {
        return { ...item, capacity: null, inodes: null };
      }
      try {
        const stat = await fsModule.promises.statfs(item.target);
        const blockSize = Number(stat.bsize);
        const totalBytes = Number(stat.blocks) * blockSize;
        const freeBytes = Number(stat.bavail) * blockSize;
        const totalInodes = Number(stat.files);
        const freeInodes = Number(stat.ffree);
        return {
          ...item,
          capacity: { totalBytes, usedBytes: Math.max(0, totalBytes - Number(stat.bfree) * blockSize), freeBytes },
          inodes: {
            total: totalInodes, free: freeInodes,
            used: Math.max(0, totalInodes - freeInodes),
            usedPercent: totalInodes ? Math.round((totalInodes - freeInodes) / totalInodes * 1000) / 10 : null
          }
        };
      } catch (error) {
        return { ...item, capacity: null, inodes: null };
      }
    }));
    const fstab = await readFstab();
    for (const item of items) {
      const entry = fstab.find(value => value.target === item.target && value.type !== 'swap');
      item.fstabConfigured = !!entry;
      item.mounted = true;
      item.manageable = !!entry && entry.type === item.type &&
        sourcesMatch(entry.source, item.source) && !protectedMount(item.target);
    }
    for (const entry of fstab) {
      if (entry.type === 'swap' || items.some(item => item.target === entry.target)) continue;
      items.push({
        mountId: null, parentId: null, deviceId: null, root: '/',
        target: entry.target, options: entry.options, optional: [],
        type: entry.type, source: entry.source, superOptions: [],
        capacity: null, inodes: null, fstabConfigured: true,
        mounted: false, manageable: !protectedMount(entry.target)
      });
    }
    return { items: items.slice(0, MAX_MOUNTS), total: items.length, truncated: items.length >= MAX_MOUNTS };
  }

  async function quotaOverview() {
    const username = osModule.userInfo().username;
    if (!ACCOUNT_NAME.test(username)) {
      const error = new Error('invalid process user name');
      error.code = 'TOOL_UNAVAILABLE';
      throw error;
    }
    const output = await checkedTool('quota', ['-v', '-u', username]);
    const items = [];
    for (const line of output.split(/\r?\n/)) {
      const match = line.trim().match(/^(\S+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\S+)$/);
      if (!match) continue;
      items.push({
        filesystem: match[1], usedKiB: Number(match[2]), softLimitKiB: Number(match[3]),
        hardLimitKiB: Number(match[4]), blockGrace: match[5],
        filesUsed: Number(match[6]), filesSoftLimit: Number(match[7]),
        filesHardLimit: Number(match[8]), fileGrace: match[9]
      });
    }
    return { user: username, items, total: items.length };
  }

  async function overview() {
    const current = await status();
    if (!current.available) return current;
    const results = await Promise.allSettled([
      mountOverview(), accountsOverview(),
      trustedExecutable('quota') ? quotaOverview() : Promise.reject(Object.assign(new Error(), { code: 'TOOL_MISSING' }))
    ]);
    const section = result => {
      if (result.status === 'fulfilled') return { available: true, ...result.value };
      const error = result.reason;
      if (error.code === 'TOOL_MISSING' || error.code === 'TOOL_UNAVAILABLE' ||
          error.code === 'EACCES' || error.code === 'EPERM' ||
          error.code === 'ENOENT' || error.code === 'err.system_filesystem_permission' ||
          error.code === 'err.system_filesystem_tool_unavailable' ||
          error.code === 'err.system_filesystem_operation_failed') {
        return { available: false, reason: ['EACCES', 'EPERM', 'err.system_filesystem_permission'].includes(error.code) ? 'permission_denied' : 'source_unavailable' };
      }
      throw error;
    };
    return {
      available: true,
      sampledAt: clock(),
      sections: {
        mounts: section(results[0]),
        accounts: section(results[1]),
        quotas: section(results[2])
      }
    };
  }

  function resolveTarget(input) {
    if (typeof input !== 'string' || !input || input.length > 4096 || /[\0\r\n]/.test(input) ||
        !pathModule.isAbsolute(input)) {
      fail(400, 'path filesystem tidak valid', 'err.system_filesystem_path_invalid');
    }
    return pathModule.resolve(input);
  }

  async function inspectPermissions(input) {
    await guardEnabled();
    const target = resolveTarget(input);
    let stat;
    try { stat = await fsModule.promises.lstat(target); }
    catch (error) {
      if (error.code === 'ENOENT') fail(404, 'path tidak ditemukan', 'err.system_filesystem_path_missing');
      throw error;
    }
    const accounts = await accountsOverview();
    const user = accounts.users.find(item => item.uid === stat.uid);
    const group = accounts.groups.find(item => item.gid === stat.gid);
    const kind = stat.isSymbolicLink() ? 'symlink' :
      stat.isDirectory() ? 'directory' : stat.isFile() ? 'file' : 'other';
    const permissions = (stat.mode & 0o7777).toString(8).padStart(4, '0');
    const result = {
      path: target, kind, mode: permissions,
      symbolicMode: [
        stat.mode & 0o400 ? 'r' : '-', stat.mode & 0o200 ? 'w' : '-', stat.mode & 0o100 ? 'x' : '-',
        stat.mode & 0o040 ? 'r' : '-', stat.mode & 0o020 ? 'w' : '-', stat.mode & 0o010 ? 'x' : '-',
        stat.mode & 0o004 ? 'r' : '-', stat.mode & 0o002 ? 'w' : '-', stat.mode & 0o001 ? 'x' : '-'
      ].join(''),
      uid: stat.uid, user: user ? user.name : String(stat.uid),
      gid: stat.gid, group: group ? group.name : String(stat.gid),
      sizeBytes: stat.size, modifiedAt: stat.mtimeMs,
      linkTarget: stat.isSymbolicLink() ? await fsModule.promises.readlink(target) : null
    };
    const acl = await readAcl(target);
    return {
      ...result,
      acl: { available: acl.available, reason: acl.reason, items: acl.items }
    };
  }

  function protectedMount(target) {
    let resolved = target;
    try { resolved = fsModule.realpathSync(target); } catch (error) {
      if (!['ENOENT', 'EACCES', 'EPERM'].includes(error.code)) throw error;
    }
    if (PROTECTED_MOUNTS.has(target) || PROTECTED_MOUNTS.has(resolved) ||
        [...PROTECTED_MOUNT_TREES].some(root => pathContains(root, target) || pathContains(root, resolved))) {
      return true;
    }
    const activePaths = [process.cwd(), process.execPath, process.argv[1]];
    const protectedSet = [...protectedPaths, ...activePaths]
      .filter(value => typeof value === 'string' && pathModule.isAbsolute(value))
      .map(value => pathModule.resolve(value));
    return protectedSet.some(value =>
      pathContains(target, value) || pathContains(value, target) ||
      pathContains(resolved, value) || pathContains(value, resolved)
    );
  }

  async function mountSafety(action, target) {
    if (protectedMount(target)) fail(409, 'filesystem sistem atau RHpanel tidak boleh di-mount/unmount dari sini', 'err.system_filesystem_mount_protected');
    const [mounts, fstab] = await Promise.all([readMounts(), readFstab()]);
    const mounted = mounts.find(item => item.target === target);
    const configuredEntries = fstab.filter(item => item.target === target && item.type !== 'swap');
    if (configuredEntries.length > 1) {
      fail(409, 'target memiliki entri fstab yang ambigu', 'err.system_filesystem_mount_fstab_ambiguous');
    }
    const configured = configuredEntries[0];
    if (!configured) fail(400, 'target harus berasal dari entri filesystem pada fstab', 'err.system_filesystem_mount_unconfigured');
    if (action === 'mount') {
      if (mounted) fail(409, 'filesystem sudah ter-mount', 'err.system_filesystem_mount_state_changed');
      let stat;
      try { stat = await fsModule.promises.stat(target); }
      catch (error) {
        if (error.code === 'ENOENT') fail(404, 'mount point tidak ditemukan', 'err.system_filesystem_mount_point_missing');
        throw error;
      }
      if (!stat.isDirectory()) fail(400, 'mount point harus berupa direktori', 'err.system_filesystem_mount_point_invalid');
      const linkStat = await fsModule.promises.lstat(target);
      if (linkStat.isSymbolicLink()) fail(409, 'mount point symbolic link tidak didukung', 'err.system_filesystem_mount_protected');
      const names = await fsModule.promises.readdir(target);
      if (names.length) fail(409, 'mount point tidak kosong; operasi ditolak agar data tidak tertutup', 'err.system_filesystem_mount_point_not_empty');
    } else {
      if (!mounted) fail(409, 'filesystem tidak sedang ter-mount', 'err.system_filesystem_mount_state_changed');
      if (mounted.type !== configured.type || !sourcesMatch(configured.source, mounted.source)) {
        fail(409, 'filesystem aktif tidak cocok dengan entri fstab target', 'err.system_filesystem_mount_source_mismatch');
      }
      if (mounts.some(item => item.target !== target && pathContains(target, item.target))) {
        fail(409, 'filesystem memiliki mount turunan yang harus dilepas lebih dulu', 'err.system_filesystem_mount_children');
      }
      const fuser = trustedExecutable('fuser');
      if (!fuser) fail(501, 'fuser tidak tersedia untuk memeriksa filesystem yang sedang dipakai', 'err.system_filesystem_busy_unknown');
      let busy;
      try { busy = await run(fuser, ['--mount', '--', target], { timeoutMs: 5000, maxOutput: 64 * 1024 }); }
      catch (error) {
        if (error.code === 'TIMEOUT' || error.code === 'OUTPUT_LIMIT') fail(503, 'pemeriksaan filesystem aktif melewati batas aman', 'err.system_filesystem_operation_failed');
        throw error;
      }
      if (busy.code === 0) fail(409, 'filesystem sedang dipakai proses lain', 'err.system_filesystem_busy');
      if (busy.code !== 1) fail(503, 'status filesystem aktif tidak dapat dipastikan', 'err.system_filesystem_busy_unknown');
    }
    return { mounts, mounted: !!mounted, configured };
  }

  function prunePreviews() {
    const now = clock();
    for (const [id, preview] of previews) if (preview.expiresAt <= now) previews.delete(id);
    while (previews.size >= MAX_PREVIEWS) previews.delete(previews.keys().next().value);
  }

  function requireRoot() {
    if (typeof getEuid !== 'function' || getEuid() !== 0) {
      fail(403, 'akses root diperlukan untuk mengubah filesystem', 'err.system_filesystem_root_required');
    }
  }

  async function writeBackup(type, snapshot) {
    const id = randomBytes(16).toString('hex');
    const directory = pathModule.join(dataDir, 'filesystem-access-backups');
    await ensureDir(directory);
    await fsModule.promises.chmod(directory, 0o700);
    const file = pathModule.join(directory, id + '.json');
    await writeJsonAtomic(file, { version: 1, id, type, createdAt: clock(), applied: false, ...snapshot });
    await fsModule.promises.chmod(file, 0o600);
    const names = (await fsModule.promises.readdir(directory)).filter(name => /^[a-f0-9]{32}\.json$/.test(name));
    const values = [];
    for (const name of names) {
      try {
        const value = JSON.parse(await fsModule.promises.readFile(pathModule.join(directory, name), 'utf8'));
        values.push({ name, createdAt: Number(value.createdAt) || 0 });
      } catch (error) {
        if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
      }
    }
    values.sort((a, b) => a.name === id + '.json' ? -1 : (b.createdAt - a.createdAt));
    for (const stale of values.slice(BACKUP_MAX)) {
      await fsModule.promises.unlink(pathModule.join(directory, stale.name)).catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
    }
    return id;
  }

  async function markBackupApplied(id) {
    const directory = pathModule.join(dataDir, 'filesystem-access-backups');
    const file = pathModule.join(directory, id + '.json');
    const stat = await fsModule.promises.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o077)) {
      fail(500, 'backup filesystem tidak aman', 'err.system_filesystem_backup_invalid');
    }
    const value = JSON.parse(await fsModule.promises.readFile(file, 'utf8'));
    if (value.version !== 1 || value.id !== id) {
      fail(500, 'backup filesystem tidak konsisten', 'err.system_filesystem_backup_invalid');
    }
    await writeJsonAtomic(file, { ...value, applied: true });
    await fsModule.promises.chmod(file, 0o600);
  }

  async function readBackup(id, expectedType) {
    if (typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id)) {
      fail(400, 'backup filesystem tidak valid', 'err.system_filesystem_backup_invalid');
    }
    const file = pathModule.join(dataDir, 'filesystem-access-backups', id + '.json');
    try {
      const stat = await fsModule.promises.lstat(file);
      if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o077)) {
        fail(400, 'file backup filesystem tidak aman', 'err.system_filesystem_backup_invalid');
      }
      const value = JSON.parse(await fsModule.promises.readFile(file, 'utf8'));
      if (!value || value.version !== 1 || value.id !== id || value.type !== expectedType ||
          value.applied !== true) {
        fail(404, 'backup filesystem tidak ditemukan', 'err.system_filesystem_backup_missing');
      }
      const target = resolveTarget(value.target);
      if (expectedType === 'acl') {
        if (typeof value.acl !== 'string' || value.acl.length > 512 * 1024 ||
            !parseAcl(value.acl).length) {
          fail(400, 'backup ACL tidak valid', 'err.system_filesystem_backup_invalid');
        }
      } else if (typeof value.source !== 'string' || typeof value.filesystem !== 'string' ||
          typeof value.previousMounted !== 'boolean') {
        fail(400, 'backup mount tidak valid', 'err.system_filesystem_backup_invalid');
      }
      return { ...value, target };
    } catch (error) {
      if (error instanceof HttpError) throw error;
      if (error.code === 'ENOENT' || error instanceof SyntaxError) {
        fail(404, 'backup filesystem tidak ditemukan', 'err.system_filesystem_backup_missing');
      }
      throw error;
    }
  }

  async function previewMount(input = {}) {
    await guardEnabled();
    requireRoot();
    const action = input.action;
    if (!['mount', 'unmount'].includes(action)) fail(400, 'aksi mount tidak valid', 'err.system_filesystem_mount_action_invalid');
    const target = resolveTarget(input.target);
    const current = await mountSafety(action, target);
    prunePreviews();
    const id = randomBytes(24).toString('hex');
    const state = {
      mounts: current.mounts.map(item => [item.mountId, item.target, item.source, item.type]),
      fstab: current.configured
    };
    previews.set(id, {
      type: 'mount', action, target, stateFingerprint: fingerprint(state),
      configured: current.configured, expiresAt: clock() + PREVIEW_TTL_MS
    });
    return {
      previewId: id, action, target, source: current.configured.source,
      filesystem: current.configured.type, expiresAt: clock() + PREVIEW_TTL_MS,
      risk: 'high', requiresConfirmation: target,
      warning: action === 'unmount' ? 'mount_unmount_data_access' : 'mount_cover_data'
    };
  }

  async function applyMount(input = {}) {
    await guardEnabled();
    requireRoot();
    if (typeof input.previewId !== 'string' || !/^[a-f0-9]{48}$/.test(input.previewId)) {
      fail(400, 'pratinjau mount tidak valid', 'err.system_filesystem_preview_expired');
    }
    const preview = previews.get(input.previewId);
    if (!preview || preview.expiresAt <= clock()) {
      previews.delete(input.previewId);
      fail(410, 'pratinjau mount kedaluwarsa', 'err.system_filesystem_preview_expired');
    }
    if (input.confirmation !== preview.target) {
      fail(403, 'konfirmasi harus sama dengan mount point', 'err.system_filesystem_confirmation');
    }
    return serialize(async () => {
      const current = await mountSafety(preview.action, preview.target);
      const currentState = {
        mounts: current.mounts.map(item => [item.mountId, item.target, item.source, item.type]),
        fstab: current.configured
      };
      if (fingerprint(currentState) !== preview.stateFingerprint) {
        previews.delete(input.previewId);
        fail(409, 'status filesystem berubah setelah preview', 'err.system_filesystem_stale');
      }
      const backupId = await writeBackup('mount', {
        action: preview.action, target: preview.target,
        source: preview.configured.source, filesystem: preview.configured.type,
        previousMounted: preview.action === 'unmount'
      });
      const name = preview.action === 'mount' ? 'mount' : 'umount';
      await checkedTool(name, [preview.target]);
      await markBackupApplied(backupId);
      const mounts = await readMounts();
      const mounted = mounts.some(item => item.target === preview.target);
      if (mounted !== (preview.action === 'mount')) {
        previews.delete(input.previewId);
        fail(500, 'status mount akhir tidak sesuai perubahan', 'err.system_filesystem_operation_failed');
      }
      previews.delete(input.previewId);
      audit({ action: preview.action, target: preview.target, backupId });
      return { applied: true, action: preview.action, target: preview.target, mounted, backupId };
    });
  }

  async function previewMountRollback(input = {}) {
    await guardEnabled();
    requireRoot();
    const backup = await readBackup(input.backupId, 'mount');
    const action = backup.previousMounted ? 'mount' : 'unmount';
    const current = await mountSafety(action, backup.target);
    if (current.mounted !== !backup.previousMounted ||
        current.configured.source !== backup.source ||
        current.configured.type !== backup.filesystem) {
      fail(409, 'status mount tidak cocok untuk memulihkan backup', 'err.system_filesystem_stale');
    }
    prunePreviews();
    const id = randomBytes(24).toString('hex');
    const state = {
      mounts: current.mounts.map(item => [item.mountId, item.target, item.source, item.type]),
      fstab: current.configured
    };
    previews.set(id, {
      type: 'mount', action, target: backup.target,
      stateFingerprint: fingerprint(state), configured: current.configured,
      expiresAt: clock() + PREVIEW_TTL_MS
    });
    return {
      previewId: id, action, target: backup.target, source: backup.source,
      filesystem: backup.filesystem, expiresAt: clock() + PREVIEW_TTL_MS,
      risk: 'high', requiresConfirmation: backup.target,
      warning: action === 'unmount' ? 'mount_unmount_data_access' : 'mount_cover_data'
    };
  }

  function validateAclMutation(input) {
    const numericId = typeof input.id === 'number'
      ? Number.isSafeInteger(input.id) && input.id >= 0 ? String(input.id) : null
      : typeof input.id === 'string' && /^\d{1,10}$/.test(input.id) ? String(Number(input.id)) : null;
    if (input.recursive === true || !['set', 'remove'].includes(input.action) ||
        !['user', 'group'].includes(input.kind) ||
        numericId === null || !Number.isSafeInteger(Number(numericId))) {
      fail(400, 'entri ACL tidak valid', 'err.system_filesystem_acl_invalid');
    }
    if (input.action === 'set' && (typeof input.permissions !== 'string' || !ACL_PERMISSION.test(input.permissions))) {
      fail(400, 'permission ACL harus berbentuk rwx, contoh rw-', 'err.system_filesystem_acl_permissions_invalid');
    }
    return { action: input.action, kind: input.kind, id: numericId, permissions: input.permissions };
  }

  async function readAcl(target) {
    const executable = trustedExecutable('getfacl');
    if (!executable) return { available: false, reason: 'tool_missing', text: '', items: [] };
    let result;
    try {
      result = await run(executable, [
        '--absolute-names', '--numeric', '--omit-header', '--physical', '--', target
      ], { timeoutMs: 10_000, maxOutput: 512 * 1024 });
    } catch (error) {
      if (error.code === 'TIMEOUT' || error.code === 'OUTPUT_LIMIT') {
        fail(503, 'getfacl melewati batas aman', 'err.system_filesystem_operation_failed');
      }
      if (error.code === 'ENOENT') return { available: false, reason: 'tool_missing', text: '', items: [] };
      throw error;
    }
    if (result.code !== 0) {
      if (/permission denied|operation not permitted|access denied/i.test(String(result.stderr || ''))) {
        return { available: false, reason: 'permission_denied', text: '', items: [] };
      }
      return { available: false, reason: 'unsupported', text: '', items: [] };
    }
    const text = String(result.stdout || '');
    return { available: true, reason: null, text, items: parseAcl(text) };
  }

  async function previewAcl(input = {}) {
    await guardEnabled();
    requireRoot();
    if (!trustedExecutable('setfacl') || !trustedExecutable('getfacl')) {
      fail(501, 'getfacl dan setfacl harus tersedia untuk mengubah ACL', 'err.system_filesystem_acl_unavailable');
    }
    const target = resolveTarget(input.path);
    const mutation = validateAclMutation(input);
    const stat = await fsModule.promises.lstat(target).catch(error => {
      if (error.code === 'ENOENT') fail(404, 'path tidak ditemukan', 'err.system_filesystem_path_missing');
      throw error;
    });
    if (stat.isSymbolicLink()) fail(400, 'ACL symlink tidak diubah; pilih target file secara eksplisit', 'err.system_filesystem_acl_symlink');
    const before = await readAcl(target);
    if (!before.available) fail(501, 'ACL tidak dapat dibaca pada filesystem target', 'err.system_filesystem_acl_unavailable');
    const keyMatch = item => !item.default && item.kind === mutation.kind && item.qualifier === mutation.id;
    const existing = before.items.find(keyMatch) || null;
    if (mutation.action === 'remove' && !existing) {
      fail(404, 'entri ACL tidak ditemukan', 'err.system_filesystem_acl_entry_missing');
    }
    const spec = mutation.action === 'set'
      ? `${mutation.kind}:${mutation.id}:${mutation.permissions}`
      : `${mutation.kind}:${mutation.id}`;
    const afterItems = simulateAcl(before.items, mutation);
    const changes = changedAclEntries(before.items, afterItems);
    const maskChanged = changes.some(change => change.entry === 'mask');
    const affectedEntries = maskChanged
      ? before.items.filter(item => !item.default &&
        ((item.kind === 'group' && item.qualifier === null) ||
         ((item.kind === 'user' || item.kind === 'group') && item.qualifier !== null))).length
      : 1;
    prunePreviews();
    const previewId = randomBytes(24).toString('hex');
    previews.set(previewId, {
      type: 'acl', target, mutation, spec, before: before.text,
      expiresAt: clock() + PREVIEW_TTL_MS
    });
    return {
      previewId, target, action: mutation.action, kind: mutation.kind,
      id: mutation.id, permissions: mutation.permissions || null,
      before: existing ? existing.permissions : null,
      after: mutation.action === 'set' ? mutation.permissions : null,
      changes, affectedEntries, recursive: false, impact: 1, risk: 'medium',
      warning: 'acl_single_path'
    };
  }

  async function previewAclRollback(input = {}) {
    await guardEnabled();
    requireRoot();
    if (!trustedExecutable('setfacl') || !trustedExecutable('getfacl')) {
      fail(501, 'getfacl dan setfacl harus tersedia untuk memulihkan ACL', 'err.system_filesystem_acl_unavailable');
    }
    const backup = await readBackup(input.backupId, 'acl');
    const stat = await fsModule.promises.lstat(backup.target).catch(error => {
      if (error.code === 'ENOENT') fail(404, 'path tidak ditemukan', 'err.system_filesystem_path_missing');
      throw error;
    });
    if (stat.isSymbolicLink()) fail(400, 'ACL symlink tidak diubah', 'err.system_filesystem_acl_symlink');
    const before = await readAcl(backup.target);
    if (!before.available) fail(409, 'ACL target tidak dapat dibaca', 'err.system_filesystem_acl_stale');
    prunePreviews();
    const previewId = randomBytes(24).toString('hex');
    previews.set(previewId, {
      type: 'acl', target: backup.target,
      mutation: { action: 'restore' }, before: before.text,
      restoreText: backup.acl, backupId: backup.id,
      expiresAt: clock() + PREVIEW_TTL_MS
    });
    return {
      previewId, target: backup.target, action: 'restore',
      before: before.items.length, after: parseAcl(backup.acl).length,
      recursive: false, impact: 1, risk: 'high', warning: 'acl_single_path'
    };
  }

  async function applyAcl(input = {}) {
    await guardEnabled();
    requireRoot();
    if (typeof input.previewId !== 'string' || !/^[a-f0-9]{48}$/.test(input.previewId)) {
      fail(400, 'pratinjau ACL tidak valid', 'err.system_filesystem_preview_expired');
    }
    const preview = previews.get(input.previewId);
    if (!preview || preview.expiresAt <= clock()) {
      previews.delete(input.previewId);
      fail(410, 'pratinjau ACL kedaluwarsa', 'err.system_filesystem_preview_expired');
    }
    if (input.confirmation !== preview.target) {
      fail(403, 'konfirmasi harus sama dengan path target', 'err.system_filesystem_confirmation');
    }
    return serialize(async () => {
      const stat = await fsModule.promises.lstat(preview.target).catch(error => {
        if (error.code === 'ENOENT') fail(404, 'path tidak ditemukan', 'err.system_filesystem_path_missing');
        throw error;
      });
      if (stat.isSymbolicLink()) fail(409, 'target berubah menjadi symlink', 'err.system_filesystem_acl_stale');
      const current = await readAcl(preview.target);
      if (!current.available) fail(409, 'ACL target tidak dapat dibaca ulang', 'err.system_filesystem_acl_stale');
      if (current.text !== preview.before) {
        previews.delete(input.previewId);
        fail(409, 'ACL berubah setelah preview', 'err.system_filesystem_stale');
      }
      const backupId = await writeBackup('acl', {
        target: preview.target, acl: formatAcl(parseAcl(preview.before)),
        entries: parseAcl(preview.before)
      });
      if (preview.mutation.action === 'restore') {
        await checkedTool('setfacl', ['--set-file=-', '--physical', '--', preview.target], preview.restoreText);
      } else {
        const args = preview.mutation.action === 'set'
          ? ['--modify', preview.spec, '--physical', '--', preview.target]
          : ['--remove', preview.spec, '--physical', '--', preview.target];
        await checkedTool('setfacl', args);
      }
      await markBackupApplied(backupId);
      const after = await readAcl(preview.target);
      if (!after.available) fail(500, 'ACL setelah perubahan tidak dapat diverifikasi', 'err.system_filesystem_operation_failed');
      const expectedAcl = preview.mutation.action === 'restore'
        ? parseAcl(preview.restoreText)
        : simulateAcl(parseAcl(preview.before), preview.mutation);
      const entry = after.items.find(item => !item.default &&
        item.kind === preview.mutation.kind && item.qualifier === preview.mutation.id);
      if (aclSignature(after.items) !== aclSignature(expectedAcl) ||
          (preview.mutation.action === 'set' && (!entry || entry.permissions !== preview.mutation.permissions)) ||
          (preview.mutation.action === 'remove' && entry)) {
        previews.delete(input.previewId);
        fail(500, 'ACL akhir tidak sesuai perubahan yang diminta', 'err.system_filesystem_operation_failed');
      }
      previews.delete(input.previewId);
      audit({ action: preview.mutation.action, target: preview.target, backupId });
      return { applied: true, target: preview.target, action: preview.mutation.action, backupId, acl: after.items };
    });
  }

  async function listBackups() {
    await guardEnabled();
    const directory = pathModule.join(dataDir, 'filesystem-access-backups');
    let names;
    try { names = await fsModule.promises.readdir(directory); }
    catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
    const items = [];
    for (const name of names) {
      if (!/^[a-f0-9]{32}\.json$/.test(name)) continue;
      try {
        const file = pathModule.join(directory, name);
        const stat = await fsModule.promises.lstat(file);
        if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o077)) continue;
        const value = JSON.parse(await fsModule.promises.readFile(file, 'utf8'));
        if (value.version !== 1 || value.id !== name.slice(0, 32) ||
            !['acl', 'mount'].includes(value.type) || value.applied !== true) continue;
        items.push({
          id: value.id, type: value.type, target: value.target,
          createdAt: value.createdAt, restorable: true
        });
      } catch (error) {
        if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
      }
    }
    return items.sort((a, b) => b.createdAt - a.createdAt).slice(0, BACKUP_MAX);
  }

  return {
    status, overview, inspectPermissions,
    previewMount, applyMount, previewMountRollback, previewAcl,
    previewAclRollback, applyAcl, listBackups
  };
}

module.exports = {
  createSystemFilesystemAccess, decodeMountField, parseMountInfo,
  parseFstab, parsePasswd, parseGroup, parseAcl, pathContains
};
