'use strict';

const fs = require('fs');
const path = require('path');
const { writeJsonAtomic } = require('../../../lib/store');
const { TABLE, MARKER, rulesetScript, deleteTableScript } = require('./nftables');
const { runProcess } = require('./process-runner');
const { normalizeRule } = require('./validator');

async function readTransaction(file) {
  let tx;
  try { tx = JSON.parse(await fs.promises.readFile(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; else throw error; }
  if (!tx || tx.version !== 1 || !/^[a-f0-9]{32}$/.test(tx.id || '') ||
      !['applying', 'pending', 'rolling_back', 'confirmed', 'rolled_back', 'rollback_failed', 'failed'].includes(tx.status) ||
      !Number.isFinite(tx.deadline) || !tx.before || !Array.isArray(tx.before.rules) ||
      typeof tx.before.exists !== 'boolean' || !tx.after || !Array.isArray(tx.after.rules) ||
      typeof tx.after.exists !== 'boolean' || typeof tx.nftPath !== 'string' || !path.isAbsolute(tx.nftPath) ||
      !['add', 'update', 'delete'].includes(tx.change && tx.change.action) ||
      !['inbound', 'outbound'].includes(tx.change && tx.change.direction) ||
      !['low', 'medium', 'high', 'critical'].includes(tx.risk)) {
    throw new Error('metadata transaction firewall tidak valid');
  }
  for (const snapshot of [tx.before, tx.after]) {
    if (snapshot.version !== 1 || snapshot.rules.length > 500 || (!snapshot.exists && snapshot.rules.length)) {
      throw new Error('snapshot transaction firewall tidak valid');
    }
    const ids = new Set();
    for (const rule of snapshot.rules) {
      if (!rule || typeof rule.id !== 'string' || !/^[a-f0-9]{32}$/.test(rule.id) || ids.has(rule.id) ||
          normalizeRule(rule, rule.id).error) throw new Error('rule transaction firewall tidak valid');
      ids.add(rule.id);
    }
  }
  return tx;
}

async function runRollback(tx, { run = runProcess, writeState, transactionFile } = {}) {
  const tableResult = await run(tx.nftPath, ['list', 'table', 'inet', TABLE], { timeoutMs: 5000, maxOutput: 1024 * 1024 });
  const exists = tableResult.code === 0;
  if (exists && !tableResult.stdout.includes('comment "' + MARKER + '"')) {
    throw Object.assign(new Error('table firewall bukan milik RHpanel'), { code: 'NFT_CONFLICT' });
  }
  if (!exists && tableResult.code !== 0 && !/no such (?:file|table)|does not exist/i.test(tableResult.stderr)) {
    throw Object.assign(new Error('state table firewall tidak dapat dibaca'), { code: 'NFT_READ_FAILED' });
  }
  const actualIds = exists
    ? [...tableResult.stdout.matchAll(/comment "rhpanel:([a-f0-9]{32})"/g)].map(match => match[1]).sort()
    : [];
  const beforeIds = tx.before.rules.filter(rule => rule.enabled).map(rule => rule.id).sort();
  const alreadyRestored = tx.before.exists
    ? exists && actualIds.length === beforeIds.length && actualIds.every((id, index) => id === beforeIds[index])
    : !exists;
  if (alreadyRestored) {
    if (writeState) await writeState(tx.before);
    else if (transactionFile) await writeJsonAtomic(path.join(path.dirname(transactionFile), 'firewall-state.json'), tx.before);
    return;
  }
  if (exists) {
    const expectedIds = tx.after.rules.filter(rule => rule.enabled).map(rule => rule.id).sort();
    if (actualIds.length !== expectedIds.length || actualIds.some((id, index) => id !== expectedIds[index])) {
      throw Object.assign(new Error('ruleset firewall berubah di luar transaction RHpanel'), { code: 'NFT_CONFLICT' });
    }
  }

  if (tx.before.exists) {
    const script = rulesetScript(tx.before.rules, { replace: exists });
    const applied = await run(tx.nftPath, ['--file', '-'], { input: script, timeoutMs: 8000, maxOutput: 65536 });
    if (applied.code !== 0) throw Object.assign(new Error('rollback nftables gagal'), { code: 'NFT_ROLLBACK_FAILED' });
    const verified = await run(tx.nftPath, ['list', 'table', 'inet', TABLE], { timeoutMs: 5000, maxOutput: 1024 * 1024 });
    if (verified.code !== 0 || !verified.stdout.includes('comment "' + MARKER + '"')) {
      throw Object.assign(new Error('hasil rollback nftables tidak dapat diverifikasi'), { code: 'NFT_ROLLBACK_UNVERIFIED' });
    }
    const ids = [...verified.stdout.matchAll(/comment "rhpanel:([a-f0-9]{32})"/g)].map(match => match[1]).sort();
    const expected = tx.before.rules.filter(rule => rule.enabled).map(rule => rule.id).sort();
    if (ids.length !== expected.length || ids.some((id, index) => id !== expected[index])) {
      throw Object.assign(new Error('ruleset setelah rollback tidak sesuai snapshot'), { code: 'NFT_ROLLBACK_MISMATCH' });
    }
  } else if (exists) {
    const ids = [...tableResult.stdout.matchAll(/comment "rhpanel:([a-f0-9]{32})"/g)].map(match => match[1]);
    const expected = tx.after.rules.filter(rule => rule.enabled).map(rule => rule.id);
    if (ids.length !== expected.length || ids.some(id => !expected.includes(id))) {
      throw Object.assign(new Error('table firewall berubah di luar transaction RHpanel'), { code: 'NFT_CONFLICT' });
    }
    const removed = await run(tx.nftPath, ['--file', '-'], { input: deleteTableScript(), timeoutMs: 8000, maxOutput: 65536 });
    if (removed.code !== 0) throw Object.assign(new Error('table RHpanel tidak dapat dihapus saat rollback'), { code: 'NFT_ROLLBACK_FAILED' });
    const verified = await run(tx.nftPath, ['list', 'table', 'inet', TABLE], { timeoutMs: 5000, maxOutput: 1024 * 1024 });
    if (verified.code === 0) throw Object.assign(new Error('table RHpanel masih ada setelah rollback'), { code: 'NFT_ROLLBACK_UNVERIFIED' });
    if (!/no such (?:file|table)|does not exist/i.test(verified.stderr)) {
      throw Object.assign(new Error('hasil rollback firewall tidak dapat diverifikasi'), { code: 'NFT_ROLLBACK_UNVERIFIED' });
    }
  }

  const stateFile = transactionFile ? path.join(path.dirname(transactionFile), 'firewall-state.json') : null;
  if (writeState) await writeState(tx.before);
  else if (stateFile) await writeJsonAtomic(stateFile, tx.before);
}

module.exports = { readTransaction, runRollback };
