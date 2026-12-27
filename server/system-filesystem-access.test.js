'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { HttpError } = require('./lib/errors');
const {
  createSystemFilesystemAccess, parseAcl, parseFstab, parseGroup,
  parseMountInfo, parsePasswd
} = require('./services/system/filesystem-access');

function temporaryDirectory(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rhpanel-filesystem-access-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function createFixture(t, options = {}) {
  const root = temporaryDirectory(t);
  const procRoot = path.join(root, 'proc');
  const self = path.join(procRoot, 'self');
  const bin = path.join(root, 'bin');
  const dataDir = path.join(root, 'data');
  const mountPoint = path.join(root, 'mnt');
  const panelPath = path.join(root, 'panel');
  fs.mkdirSync(self, { recursive: true });
  fs.mkdirSync(bin);
  fs.mkdirSync(mountPoint);
  fs.mkdirSync(panelPath);
  for (const name of ['getfacl', 'setfacl', 'mount', 'umount', 'fuser', 'quota']) {
    const file = path.join(bin, name);
    fs.writeFileSync(file, '');
    fs.chmodSync(file, 0o755);
  }
  const mountInfoFile = path.join(self, 'mountinfo');
  const fstabFile = path.join(root, 'fstab');
  const passwdFile = path.join(root, 'passwd');
  const groupFile = path.join(root, 'group');
  const targetFile = path.join(root, 'document.txt');
  const device = path.join(root, 'device');
  const filesystemType = options.filesystemType || 'ext4';
  fs.writeFileSync(targetFile, 'test');
  fs.writeFileSync(device, '');
  fs.writeFileSync(passwdFile, [
    'root:x:0:0:root:/root:/bin/sh',
    'paneluser:x:1000:1000:Panel User:/home/paneluser:/bin/sh',
    'service:x:200:200::/nonexistent:/usr/sbin/nologin'
  ].join('\n') + '\n');
  fs.writeFileSync(groupFile, [
    'root:x:0:',
    'paneluser:x:1000:paneluser',
    'service:x:200:service'
  ].join('\n') + '\n');
  fs.writeFileSync(fstabFile, `${device} ${mountPoint} ${filesystemType} defaults 0 2\n`);
  let mounted = !!options.mounted;
  const updateMountInfo = () => fs.writeFileSync(mountInfoFile, mounted
    ? `42 25 8:17 / ${mountPoint.replace(/ /g, '\\040')} rw,relatime - ${filesystemType} ${device} rw\n`
    : '');
  updateMountInfo();
  let acl = 'user::rw-\ngroup::r--\nother::---\n';
  const calls = [];
  const audit = [];
  const run = async (command, args, runOptions = {}) => {
    const name = path.basename(command);
    calls.push({ name, args });
    if (name === 'getfacl') return { code: 0, stdout: acl, stderr: '' };
    if (name === 'setfacl') {
      if (args[0] === '--set-file=-') {
        acl = runOptions.input;
        return { code: 0, stdout: '', stderr: '' };
      }
      const action = args[0] === '--modify' ? 'set' : 'remove';
      const spec = args[1].split(':');
      const [kind, id, permissions] = spec;
      const lines = acl.trim().split('\n').filter(line => !line.startsWith(`${kind}:${id}:`));
      if (action === 'set') lines.push(`${kind}:${id}:${permissions}`);
      const entries = parseAcl(lines.join('\n'));
      const extended = entries.some(item => !item.default &&
        ['user', 'group'].includes(item.kind) && item.qualifier !== null);
      let mask = entries.find(item => !item.default && item.kind === 'mask');
      if (extended || mask) {
        const bits = entries.filter(item => !item.default &&
          ((item.kind === 'group' && item.qualifier === null) ||
           (['user', 'group'].includes(item.kind) && item.qualifier !== null)))
          .reduce((all, item) => all |
            (item.permissions[0] === 'r' ? 4 : 0) |
            (item.permissions[1] === 'w' ? 2 : 0) |
            (item.permissions[2] === 'x' ? 1 : 0), 0);
        const maskPermissions = (bits & 4 ? 'r' : '-') + (bits & 2 ? 'w' : '-') + (bits & 1 ? 'x' : '-');
        if (mask) lines = lines.map(line => line.startsWith('mask::') ? `mask::${maskPermissions}` : line);
        else lines.push(`mask::${maskPermissions}`);
      }
      acl = lines.join('\n') + '\n';
      return { code: 0, stdout: '', stderr: '' };
    }
    if (name === 'fuser') return { code: options.busy ? 0 : 1, stdout: '', stderr: '' };
    if (name === 'mount') { mounted = true; updateMountInfo(); return { code: 0, stdout: '', stderr: '' }; }
    if (name === 'umount') { mounted = false; updateMountInfo(); return { code: 0, stdout: '', stderr: '' }; }
    if (name === 'quota') return { code: 0, stdout: 'Disk quotas for user paneluser (uid 1000):\n/dev/test 12 20 30 none 1 2 3 none\n', stderr: '' };
    return { code: 1, stdout: '', stderr: 'unexpected command' };
  };
  const manager = createSystemFilesystemAccess({
    HttpError, dataDir, run, env: { PATH: bin }, procRoot, fstabFile,
    passwdFile, groupFile, getEuid: () => options.uid === undefined ? 0 : options.uid,
    osModule: { userInfo: () => ({ username: 'paneluser' }) },
    isDeveloperEnabled: async () => options.enabled !== false,
    protectedPaths: [panelPath], audit: event => audit.push(event)
  });
  return {
    manager, root, dataDir, mountPoint, panelPath, targetFile, calls, audit,
    isMounted: () => mounted, getAcl: () => acl, setAcl: value => { acl = value; },
    updateMountInfo: value => { mounted = value; updateMountInfo(); }
  };
}

test('filesystem parsers decode mount escapes and omit passwd credential fields', () => {
  assert.deepEqual(parseMountInfo(
    '42 25 8:17 / /media/test\\040disk rw,relatime shared:1 - ext4 /dev/test rw\n'
  ), [{
    mountId: 42, parentId: 25, deviceId: '8:17', root: '/',
    target: '/media/test disk', options: ['rw', 'relatime'],
    optional: ['shared:1'], type: 'ext4', source: '/dev/test', superOptions: ['rw']
  }]);
  assert.deepEqual(parseFstab('/dev/a /mnt/a ext4 defaults 0 2\n'), [{
    source: '/dev/a', target: '/mnt/a', type: 'ext4',
    options: ['defaults'], dump: 0, pass: 2
  }]);
  assert.deepEqual(parsePasswd('alice:HASH:1001:1002:Alice:/home/alice:/bin/sh\n'), [{
    name: 'alice', uid: 1001, gid: 1002,
    home: '/home/alice', shell: '/bin/sh'
  }]);
  assert.deepEqual(parseGroup('staff:x:1002:alice,bob\n'), [{
    name: 'staff', gid: 1002, members: ['alice', 'bob']
  }]);
  assert.deepEqual(parseAcl('user::rwx\ngroup:1001:r-x\ndefault:user:1002:rw-\n'), [
    { default: false, kind: 'user', qualifier: null, permissions: 'rwx', effective: null },
    { default: false, kind: 'group', qualifier: '1001', permissions: 'r-x', effective: null },
    { default: true, kind: 'user', qualifier: '1002', permissions: 'rw-', effective: null }
  ]);
  assert.deepEqual(parseAcl('user:1001:rwx #effective:r-x\n'), [
    { default: false, kind: 'user', qualifier: '1001', permissions: 'rwx', effective: 'r-x' }
  ]);
});

test('filesystem overview returns mount capacity, inode counts, users, groups, and quota without hashes', async t => {
  const { manager } = createFixture(t, { mounted: true });
  const result = await manager.overview();
  assert.equal(result.available, true);
  assert.equal(result.sections.mounts.available, true);
  assert.equal(result.sections.mounts.items[0].target.endsWith('/mnt'), true);
  assert.equal(typeof result.sections.mounts.items[0].capacity.totalBytes, 'number');
  assert.equal(typeof result.sections.mounts.items[0].inodes.total, 'number');
  assert.equal(result.sections.accounts.users[0].name, 'root');
  assert.equal(result.sections.accounts.users.some(user => 'password' in user), false);
  assert.equal(result.sections.accounts.groups[1].members[0], 'paneluser');
  assert.equal(result.sections.quotas.items[0].filesUsed, 1);
});

test('permission inspector reports ownership, modes, and numeric ACL without following symlinks', async t => {
  const { manager, targetFile, root, calls } = createFixture(t);
  const detail = await manager.inspectPermissions(targetFile);
  assert.equal(detail.path, targetFile);
  assert.match(detail.mode, /^[0-7]{4}$/);
  assert.equal(detail.acl.items[0].kind, 'user');
  assert.ok(calls.some(call => call.name === 'getfacl' && call.args.includes('--physical')));
  const link = path.join(root, 'document-link');
  fs.symlinkSync(targetFile, link);
  const linkDetail = await manager.inspectPermissions(link);
  assert.equal(linkDetail.kind, 'symlink');
  assert.equal(linkDetail.linkTarget, targetFile);
  assert.ok(calls.filter(call => call.name === 'getfacl').at(-1).args.includes(link));
});

test('mount overview skips statfs on network filesystems and protects RHpanel subpaths', async t => {
  const network = createFixture(t, { mounted: true, filesystemType: 'nfs' });
  const overview = await network.manager.overview();
  assert.equal(overview.sections.mounts.items[0].capacity, null);
  assert.equal(overview.sections.mounts.items[0].inodes, null);
  await assert.rejects(network.manager.previewMount({
    action: 'mount', target: path.join(network.panelPath, 'nested-mount')
  }), { code: 'err.system_filesystem_mount_protected' });
});

test('ACL changes require a safe single-path preview, exact confirmation, backup, and verification', async t => {
  const { manager, targetFile, dataDir, audit, calls } = createFixture(t);
  await assert.rejects(manager.previewAcl({
    action: 'set', path: targetFile, kind: 'user', id: 1001, permissions: 'rwx', recursive: true
  }), { code: 'err.system_filesystem_acl_invalid' });
  const preview = await manager.previewAcl({
    action: 'set', path: targetFile, kind: 'user', id: 1001, permissions: 'r-x'
  });
  assert.equal(preview.recursive, false);
  assert.ok(preview.changes.some(change => change.entry === 'user:1001'));
  assert.ok(preview.changes.some(change => change.entry === 'mask'));
  await assert.rejects(manager.applyAcl({
    previewId: preview.previewId, confirmation: path.dirname(targetFile)
  }), { code: 'err.system_filesystem_confirmation' });
  const applied = await manager.applyAcl({ previewId: preview.previewId, confirmation: targetFile });
  assert.equal(applied.applied, true);
  assert.match(fs.readFileSync(path.join(dataDir, 'filesystem-access-backups', applied.backupId + '.json'), 'utf8'), /group::r--/);
  assert.equal((await manager.listBackups())[0].id, applied.backupId);
  assert.ok(calls.some(call => call.name === 'setfacl'));
  assert.deepEqual(audit, [{ action: 'set', target: targetFile, backupId: applied.backupId }]);
});

test('ACL backup restoration is previewed, confirmed, and verified', async t => {
  const { manager, targetFile, calls, audit } = createFixture(t);
  const original = 'user::rw-\ngroup::r--\nother::---\n';
  const preview = await manager.previewAcl({
    action: 'set', path: targetFile, kind: 'user', id: 1001, permissions: 'r-x'
  });
  const applied = await manager.applyAcl({ previewId: preview.previewId, confirmation: targetFile });
  const restore = await manager.previewAclRollback({ backupId: applied.backupId });
  const result = await manager.applyAcl({ previewId: restore.previewId, confirmation: targetFile });
  assert.equal(result.applied, true);
  assert.equal(result.action, 'restore');
  assert.equal(calls.some(call => call.name === 'setfacl' && call.args[0] === '--set-file=-'), true);
  assert.deepEqual(result.acl, parseAcl(original));
  assert.equal(audit.length, 2);
});

test('ACL changes reject stale snapshots, recursive requests, and control characters', async t => {
  const { manager, targetFile, setAcl, calls } = createFixture(t);
  const preview = await manager.previewAcl({
    action: 'set', path: targetFile, kind: 'group', id: 1002, permissions: 'r--'
  });
  setAcl('user::rw-\ngroup::r--\nother::---\ngroup:1003:r-x\n');
  await assert.rejects(manager.applyAcl({
    previewId: preview.previewId, confirmation: targetFile
  }), { code: 'err.system_filesystem_stale' });
  await assert.rejects(manager.inspectPermissions(targetFile + '\n'), {
    code: 'err.system_filesystem_path_invalid'
  });
  assert.ok(!calls.some(call => call.name === 'setfacl'));
});

test('mount preview only targets safe fstab mounts and rejects stale or protected targets', async t => {
  const { manager, mountPoint, panelPath, calls, isMounted, updateMountInfo } = createFixture(t);
  const preview = await manager.previewMount({ action: 'mount', target: mountPoint });
  const fstabBefore = fs.readFileSync(path.join(path.dirname(mountPoint), 'fstab'), 'utf8');
  assert.equal(preview.risk, 'high');
  await assert.rejects(manager.applyMount({
    previewId: preview.previewId, confirmation: panelPath
  }), { code: 'err.system_filesystem_confirmation' });
  const applied = await manager.applyMount({ previewId: preview.previewId, confirmation: mountPoint });
  assert.equal(applied.mounted, true);
  assert.equal(isMounted(), true);
  assert.equal(fs.readFileSync(path.join(path.dirname(mountPoint), 'fstab'), 'utf8'), fstabBefore);
  assert.ok(calls.some(call => call.name === 'mount' && call.args[0] === mountPoint));

  const unmount = await manager.previewMount({ action: 'unmount', target: mountPoint });
  const unrelated = path.join(path.dirname(mountPoint), 'other');
  fs.mkdirSync(unrelated);
  updateMountInfo(false);
  await assert.rejects(manager.applyMount({
    previewId: unmount.previewId, confirmation: mountPoint
  }), { code: 'err.system_filesystem_mount_state_changed' });
  await assert.rejects(manager.previewMount({ action: 'mount', target: panelPath }), {
    code: 'err.system_filesystem_mount_protected'
  });
  await assert.rejects(manager.previewMount({ action: 'mount', target: '/boot/efi' }), {
    code: 'err.system_filesystem_mount_protected'
  });
  assert.ok(calls.every(call => !['sh', 'bash'].includes(call.name)));
});

test('mount backups can restore the prior mount state with a fresh preview', async t => {
  const { manager, mountPoint, isMounted } = createFixture(t);
  const preview = await manager.previewMount({ action: 'mount', target: mountPoint });
  const applied = await manager.applyMount({ previewId: preview.previewId, confirmation: mountPoint });
  const restore = await manager.previewMountRollback({ backupId: applied.backupId });
  assert.equal(restore.action, 'unmount');
  const result = await manager.applyMount({ previewId: restore.previewId, confirmation: mountPoint });
  assert.equal(result.mounted, false);
  assert.equal(isMounted(), false);
});

test('unmount refuses busy filesystems', async t => {
  const { manager, mountPoint, calls } = createFixture(t, { mounted: true, busy: true });
  await assert.rejects(manager.previewMount({ action: 'unmount', target: mountPoint }), {
    code: 'err.system_filesystem_busy'
  });
  assert.ok(calls.some(call => call.name === 'fuser'));
  assert.ok(!calls.some(call => call.name === 'umount'));
});

test('filesystem access enforces developer gate, Linux support, and root for mutations', async t => {
  const disabled = createFixture(t, { enabled: false });
  await assert.rejects(disabled.manager.overview(), { code: 'err.developer_disabled' });
  const nonRoot = createFixture(t, { uid: 1000 });
  await assert.rejects(nonRoot.manager.previewAcl({
    action: 'set', path: nonRoot.targetFile, kind: 'user', id: 1001, permissions: 'r--'
  }), { code: 'err.system_filesystem_root_required' });
  const unsupported = createSystemFilesystemAccess({
    HttpError, platform: 'win32', isDeveloperEnabled: async () => true
  });
  assert.deepEqual(await unsupported.status(), { available: false, reason: 'linux_required' });
});
