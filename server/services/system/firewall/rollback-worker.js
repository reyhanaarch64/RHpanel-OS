'use strict';

const fs = require('fs');
const crypto = require('crypto');
const path = require('path');
const { readJson, writeJsonAtomic } = require('../../../lib/store');
const { runRollback, readTransaction } = require('./rollback');
const { runProcess } = require('./process-runner');

async function withLock(file, fn) {
  let lock;
  try { lock = await fs.promises.open(file + '.lock', 'wx', 0o600); }
  catch (error) {
    if (error.code === 'EEXIST') {
      try {
        const stat = await fs.promises.stat(file + '.lock');
        if (Date.now() - stat.mtimeMs > 30_000) {
          await fs.promises.rm(file + '.lock', { force: true });
          return withLock(file, fn);
        }
      } catch (statError) { if (statError.code !== 'ENOENT') throw statError; }
      return false;
    }
    throw error;
  }
  try { return await fn(); }
  finally {
    await lock.close().catch(() => {});
    await fs.promises.rm(file + '.lock', { force: true }).catch(() => {});
  }
}

async function rollbackWorker(file) {
  const resolved = path.resolve(file);
  if (!/^firewall-transaction\.json$/.test(path.basename(resolved))) throw new Error('path transaction tidak valid');
  const tx = await readTransaction(resolved);
  if (!tx) throw new Error('transaction firewall tidak ditemukan');
  const delay = tx.status === 'rolling_back' ? 0 : Math.max(0, tx.deadline - Date.now());
  if (delay) await new Promise(resolve => setTimeout(resolve, delay));
  while (true) {
    const acquired = await withLock(resolved, async () => {
      const current = await readTransaction(resolved);
      if (!current || current.id !== tx.id || !['pending', 'rolling_back'].includes(current.status)) return true;
      current.status = 'rolling_back';
      current.updatedAt = Date.now();
      await writeJsonAtomic(resolved, current);
      try {
        await runRollback(current, { run: runProcess, transactionFile: resolved });
        current.status = 'rolled_back';
        current.result = 'timeout';
      } catch (error) {
        current.status = 'rollback_failed';
        current.errorCode = error.code || 'NFT_ROLLBACK_FAILED';
      }
      current.completedAt = Date.now();
      await writeJsonAtomic(resolved, current);
      const auditFile = path.join(path.dirname(resolved), 'firewall-audit.json');
      const audit = await readJson(auditFile, []);
      if (!Array.isArray(audit)) throw new Error('audit firewall tidak valid');
      const events = audit;
      events.push({
        id: crypto.randomBytes(12).toString('hex'),
        at: Date.now(), actor: 'system', action: current.change.action,
        direction: current.change.direction, transactionId: current.id, risk: current.risk,
        result: current.status === 'rolled_back' ? 'rolled_back' : 'rollback_failed',
        before: { ruleCount: current.before.rules.length },
        after: { ruleCount: current.after.rules.length },
        ...(current.errorCode ? { code: current.errorCode } : {})
      });
      await writeJsonAtomic(auditFile, events.slice(-500));
      return true;
    });
    if (acquired) return;
    const current = await readTransaction(resolved);
    if (!current || current.id !== tx.id || !['pending', 'rolling_back'].includes(current.status)) return;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

if (require.main === module) {
  rollbackWorker(process.argv[2]).catch(error => {
    console.error('[firewall-rollback]', error.code || 'ROLLBACK_WORKER_FAILED');
    process.exitCode = 1;
  });
}

module.exports = { rollbackWorker };
