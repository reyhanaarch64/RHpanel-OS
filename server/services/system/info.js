'use strict';

const fs = require('fs');
const os = require('os');
const { inspectPrivilege } = require('./privilege');

function readOsRelease(readFile = fs.readFileSync) {
  try {
    const values = {};
    for (const line of readFile('/etc/os-release', 'utf8').split('\n')) {
      const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
      if (!match) continue;
      values[match[1]] = match[2].replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1');
    }
    return values.PRETTY_NAME || values.NAME || null;
  } catch (error) { return null; }
}

function systemInfo({ osModule = os, processModule = process, readFile = fs.readFileSync, privilege = inspectPrivilege() } = {}) {
  const available = value => typeof value === 'string' && value ? value : null;
  const safe = fn => { try { return fn(); } catch (error) { return null; } };
  const uptime = safe(() => osModule.uptime());
  return {
    hostname: available(safe(() => osModule.hostname())),
    platform: available(readOsRelease(readFile)),
    kernel: available(safe(() => osModule.release())),
    architecture: available(safe(() => typeof osModule.arch === 'function' ? osModule.arch() : processModule.arch)),
    uptimeSeconds: Number.isFinite(uptime) ? uptime : null,
    privilege
  };
}

module.exports = { readOsRelease, systemInfo };
