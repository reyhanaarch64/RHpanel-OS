'use strict';

const fs = require('fs');
const path = require('path');
const { runProcess } = require('./process-runner');

const TABLE = 'rhpanel';
const MARKER = 'RHpanel managed v1';

function executableCandidates(env = process.env) {
  return [...(env.PATH || '').split(path.delimiter).filter(Boolean).map(dir => path.join(dir, 'nft')),
    '/usr/sbin/nft', '/sbin/nft', '/usr/bin/nft', '/bin/nft'];
}

function findNftExecutable({ env = process.env, accessSync = fs.accessSync } = {}) {
  for (const candidate of [...new Set(executableCandidates(env))]) {
    try { accessSync(candidate, fs.constants.X_OK); return candidate; }
    catch (error) { /* try the next fixed candidate */ }
  }
  return null;
}

function portExpression(ports) {
  if (!ports.length) return '';
  const values = ports.map(({ from, to }) => from === to ? String(from) : from + '-' + to);
  return ' th dport { ' + values.join(', ') + ' }';
}

function ruleExpression(rule) {
  const inbound = rule.direction === 'inbound';
  const addressField = inbound ? 'source' : 'destination';
  const address = rule[addressField];
  const version = address.includes(':') ? 6 : 4;
  const addressExpr = 'ip' + (version === 6 ? '6' : '') + (inbound ? ' saddr ' : ' daddr ') + address;
  const protocolExpr = rule.protocol === 'icmp' ? 'ip protocol icmp' :
    rule.protocol === 'icmpv6' ? 'meta l4proto ipv6-icmp' : 'meta l4proto ' + rule.protocol;
  const ports = rule.protocol === 'tcp' || rule.protocol === 'udp' ? portExpression(rule.destinationPorts) : '';
  const action = rule.action === 'allow' ? 'accept' : 'drop';
  return '  ' + protocolExpr + ' ' + addressExpr + ports + ' ' + action + ' comment "rhpanel:' + rule.id + '"';
}

function rulesetScript(rules, { replace = false } = {}) {
  const grouped = { input: [], output: [] };
  for (const rule of rules) if (rule.enabled) grouped[rule.direction === 'inbound' ? 'input' : 'output'].push(ruleExpression(rule));
  const lines = [
    ...(replace ? ['delete table inet ' + TABLE] : []),
    'table inet ' + TABLE + ' {',
    '  comment "' + MARKER + '"',
    '  chain input { type filter hook input priority filter; policy accept;',
    ...grouped.input,
    '  }',
    '  chain output { type filter hook output priority filter; policy accept;',
    ...grouped.output,
    '  }',
    '}'
  ];
  return lines.join('\n') + '\n';
}

function deleteTableScript() {
  return 'delete table inet ' + TABLE + '\n';
}

function createNftables({ run = runProcess, findExecutable = findNftExecutable } = {}) {
  let executable = null;
  let version = null;
  async function detect() {
    if (!executable) executable = findExecutable();
    if (!executable) return { available: false, reason: 'nft_missing', provider: 'nftables', version: null };
    try {
      const result = await run(executable, ['--version'], { timeoutMs: 3000, maxOutput: 4096 });
      if (result.code !== 0) return { available: false, reason: 'nft_unavailable', provider: 'nftables', version: null };
      version = result.stdout.trim().slice(0, 80) || 'nftables';
      return { available: true, reason: null, provider: 'nftables', version };
    } catch (error) {
      return { available: false, reason: error.code === 'ENOENT' ? 'nft_missing' : 'nft_unavailable', provider: 'nftables', version: null };
    }
  }
  async function table() {
    const detected = await detect();
    if (!detected.available) return { exists: false, text: '', supported: false, reason: detected.reason };
    const result = await run(executable, ['list', 'table', 'inet', TABLE], { timeoutMs: 5000, maxOutput: 1024 * 1024 });
    if (result.code === 0) return { exists: true, text: result.stdout, supported: true, reason: null };
    if (/no such (?:file|table)|does not exist/i.test(result.stderr)) return { exists: false, text: '', supported: true, reason: null };
    throw Object.assign(new Error('gagal membaca table nftables'), { code: 'NFT_READ_FAILED' });
  }
  async function ensureOwned(expectedIds) {
    const current = await table();
    if (!current.supported) return current;
    if (!current.exists) return current;
    if (!current.text.includes('comment "' + MARKER + '"') ||
        !/chain input \{[^}]*hook input/m.test(current.text) ||
        !/chain output \{[^}]*hook output/m.test(current.text)) {
      throw Object.assign(new Error('table inet rhpanel sudah ada dan bukan milik RHpanel'), { code: 'NFT_CONFLICT' });
    }
    const actualIds = [...current.text.matchAll(/comment "rhpanel:([a-f0-9]{32})"/g)].map(match => match[1]).sort();
    const wantedIds = [...expectedIds].sort();
    if (actualIds.length !== wantedIds.length || actualIds.some((id, index) => id !== wantedIds[index])) {
      throw Object.assign(new Error('ruleset nftables berbeda dari state tersimpan RHpanel'), { code: 'NFT_CONFLICT' });
    }
    return current;
  }
  async function check(script) {
    const result = await run(executable, ['--check', '--file', '-'], { input: script, timeoutMs: 5000, maxOutput: 65536 });
    if (result.code !== 0) throw Object.assign(new Error('validasi ruleset nftables gagal'), { code: 'NFT_CHECK_FAILED', stderr: result.stderr.slice(0, 2048) });
  }
  async function apply(script) {
    const result = await run(executable, ['--file', '-'], { input: script, timeoutMs: 8000, maxOutput: 65536 });
    if (result.code !== 0) throw Object.assign(new Error('penerapan ruleset nftables gagal'), { code: 'NFT_APPLY_FAILED', stderr: result.stderr.slice(0, 2048) });
  }
  return {
    detect, table, ensureOwned, check, apply,
    script: rulesetScript, deleteScript: deleteTableScript,
    get executable() { return executable; }
  };
}

module.exports = { TABLE, MARKER, executableCandidates, findNftExecutable, rulesetScript, deleteTableScript, createNftables };
