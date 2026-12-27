'use strict';

const fs = require('fs');

const CAP_NET_ADMIN = 12;

function hasNetAdmin(status) {
  const match = String(status).match(/^CapEff:\s*([0-9a-f]+)$/mi);
  if (!match) return false;
  try { return (BigInt('0x' + match[1]) & (1n << BigInt(CAP_NET_ADMIN))) !== 0n; }
  catch (error) { return false; }
}

function inspectPrivilege({ getuid = process.getuid, geteuid = process.geteuid, readFile = fs.readFileSync, readlink = fs.readlinkSync } = {}) {
  let uid;
  let euid;
  try {
    if (typeof getuid !== 'function' || typeof geteuid !== 'function') {
      return { status: 'unknown', uid: null, euid: null, capabilityStatus: 'unknown', netAdmin: false, reason: 'uid_unavailable' };
    }
    uid = getuid();
    euid = geteuid();
    if (process.platform !== 'linux') {
      return { status: euid === 0 ? 'restricted_root' : 'non_root', uid, euid, capabilityStatus: 'unsupported', netAdmin: false, reason: 'linux_required' };
    }
    const procStatus = readFile('/proc/self/status', 'utf8');
    const netAdmin = hasNetAdmin(procStatus);
    if (euid !== 0) {
      return { status: 'non_root', uid, euid, capabilityStatus: netAdmin ? 'partial' : 'unavailable', netAdmin, reason: 'root_required' };
    }
    let inSeparateNetworkNamespace = false;
    try {
      inSeparateNetworkNamespace = readlink('/proc/self/ns/net') !== readlink('/proc/1/ns/net');
    } catch (error) { /* namespace comparison is advisory */ }
    let containerized = false;
    try {
      const cgroup = readFile('/proc/1/cgroup', 'utf8');
      containerized = /docker|containerd|kubepods|podman|lxc/i.test(cgroup);
    } catch (error) { /* cgroup metadata is advisory */ }
    if (!containerized) {
      for (const marker of ['/.dockerenv', '/run/.containerenv']) {
        try { readFile(marker); containerized = true; break; }
        catch (error) { /* try the next well-known container marker */ }
      }
    }
    const restricted = !netAdmin || inSeparateNetworkNamespace || containerized;
    return {
      status: restricted ? 'restricted_root' : 'root',
      uid, euid, capabilityStatus: netAdmin ? (inSeparateNetworkNamespace || containerized ? 'namespace_limited' : 'available') : 'missing_net_admin',
      netAdmin, reason: !netAdmin ? 'net_admin_missing' : (inSeparateNetworkNamespace || containerized ? 'network_namespace' : null)
    };
  } catch (error) {
    return { status: 'unknown', uid: Number.isInteger(uid) ? uid : null, euid: Number.isInteger(euid) ? euid : null, capabilityStatus: 'unknown', netAdmin: false, reason: 'inspection_failed' };
  }
}

module.exports = { CAP_NET_ADMIN, hasNetAdmin, inspectPrivilege };
