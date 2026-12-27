'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { ensureDir, writeJsonAtomic } = require('../../../lib/store');
const { inspectPrivilege } = require('../privilege');
const { createNftables, TABLE, MARKER } = require('./nftables');
const { runProcess } = require('./process-runner');
const { readTransaction, runRollback } = require('./rollback');
const { normalizeRule, parseNetwork, classifyRisk } = require('./validator');

const TRANSACTION_MS = 60_000;
const AUDIT_MAX = 500;
const PREVIEW_MS = 60_000;
const PREVIEW_MAX = 100;
const BACKUP_MAX = 50;

function createFirewallService({
  dataDir, panelPort = 9900, HttpError,
  inspect = inspectPrivilege, adapter = createNftables(),
  run = runProcess, startWorker, clock = Date.now
}) {
  const developerFile = path.join(dataDir, 'developer-options.json');
  const stateFile = path.join(dataDir, 'firewall-state.json');
  const transactionFile = path.join(dataDir, 'firewall-transaction.json');
  const backupDir = path.join(dataDir, 'firewall-backups');
  const auditFile = path.join(dataDir, 'firewall-audit.json');
  let readyPromise;
  let queue = Promise.resolve();
  let safe = true;
  const workerRestarts = new Map();
  const previews = new Map();

  const fail = (status, message, code, params) => { throw new HttpError(status, message, code, params); };
  async function readJson(file, fallback) {
    try { return JSON.parse(await fs.promises.readFile(file, 'utf8')); }
    catch (error) {
      if (error.code === 'ENOENT') return fallback;
      throw error;
    }
  }
  const serialize = fn => {
    const next = queue.then(fn, fn);
    queue = next.catch(() => {});
    return next;
  };
  const fingerprint = value => crypto.createHash('sha256')
    .update(JSON.stringify(sortObject(value)))
    .digest('hex');
  function sortObject(value) {
    if (Array.isArray(value)) return value.map(sortObject);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, sortObject(value[key])]));
  }
  function requestWithoutPreview(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return input;
    const request = { ...input };
    delete request.previewId;
    return request;
  }
  async function readState() {
    const value = await readJson(stateFile, { version: 1, exists: false, rules: [] });
    if (!value || value.version !== 1 || typeof value.exists !== 'boolean' ||
        !Array.isArray(value.rules) || value.rules.length > 500 || (!value.exists && value.rules.length)) {
      fail(500, 'state firewall RHpanel tidak valid', 'err.firewall_state_invalid');
    }
    const seen = new Set();
    for (const rule of value.rules) {
      if (!rule || typeof rule.id !== 'string' || !/^[a-f0-9]{32}$/.test(rule.id) || seen.has(rule.id) ||
          normalizeRule(rule, rule.id).error) {
        fail(500, 'rule tersimpan pada state firewall tidak valid', 'err.firewall_state_invalid');
      }
      seen.add(rule.id);
    }
    return value;
  }
  async function writeState(value) {
    await writeJsonAtomic(stateFile, { version: 1, exists: value.exists, rules: value.rules });
  }
  async function readDeveloper() {
    const value = await readJson(developerFile, { version: 1, enabled: false });
    if (!value || value.version !== 1 || typeof value.enabled !== 'boolean') {
      fail(500, 'state Opsi Pengembang tidak valid', 'err.developer_invalid');
    }
    return { enabled: !!(value && value.enabled === true) };
  }
  async function writeDeveloper(enabled) {
    await writeJsonAtomic(developerFile, { version: 1, enabled });
  }
  async function audit(event) {
    const items = await readJson(auditFile, []);
    if (!Array.isArray(items)) throw new Error('audit firewall tidak valid');
    const list = items;
    list.push({ id: crypto.randomBytes(12).toString('hex'), at: clock(), actor: 'authenticated', ...event });
    await writeJsonAtomic(auditFile, list.slice(-AUDIT_MAX));
  }
  async function readAudit(limit = 100) {
    const items = await readJson(auditFile, []);
    if (!Array.isArray(items)) throw new Error('audit firewall tidak valid');
    return items.slice(-Math.min(100, Math.max(1, limit))).reverse();
  }
  async function pruneBackups(preserveId) {
    const names = await fs.promises.readdir(backupDir, { withFileTypes: true });
    const files = [];
    for (const entry of names) {
      if (!entry.isFile() || !/^[a-f0-9]{32}\.json$/.test(entry.name)) continue;
      if (entry.name === preserveId + '.json') continue;
      const file = path.join(backupDir, entry.name);
      files.push({ file, mtime: (await fs.promises.stat(file)).mtimeMs });
    }
    files.sort((a, b) => b.mtime - a.mtime);
    for (const stale of files.slice(BACKUP_MAX - 1)) await fs.promises.rm(stale.file);
  }

  async function startRollbackWorker() {
    if (startWorker) return startWorker(transactionFile);
    const workerPath = path.join(__dirname, 'rollback-worker.js');
    const child = require('child_process').spawn(process.execPath, [workerPath, transactionFile], {
      detached: true, stdio: 'ignore', windowsHide: true, env: { PATH: process.env.PATH || '' }
    });
    await new Promise((resolve, reject) => {
      child.once('spawn', resolve);
      child.once('error', reject);
    });
    child.once('exit', () => {
      readTransaction(transactionFile).then(current => {
        if (!current) { safe = false; return; }
        if (current.status === 'rollback_failed') { safe = false; return; }
        if (!['pending', 'rolling_back'].includes(current.status)) return;
        const launches = workerRestarts.get(current.id) || 0;
        if (launches >= 2) { safe = false; return; }
        workerRestarts.set(current.id, launches + 1);
        startRollbackWorker().catch(() => { safe = false; });
      }).catch(() => { safe = false; });
    });
    child.unref();
  }

  async function rollbackPending(tx, result = 'timeout') {
    const current = await readTransaction(transactionFile);
    if (!current) {
      safe = false;
      throw new Error('transaction firewall hilang saat rollback');
    }
    if (current.id !== tx.id || !['pending', 'applying', 'rolling_back'].includes(current.status)) return current;
    current.status = 'rolling_back';
    current.updatedAt = clock();
    await writeJsonAtomic(transactionFile, current);
    try {
      await runRollback(current, { run, transactionFile, writeState });
      current.status = 'rolled_back';
      current.result = result;
    } catch (error) {
      current.status = 'rollback_failed';
      current.errorCode = error.code || 'NFT_ROLLBACK_FAILED';
      safe = false;
      await audit({
        action: current.change.action, direction: current.change.direction,
        transactionId: current.id, risk: current.risk, result: 'rollback_failed',
        before: { ruleCount: current.before.rules.length }, after: { ruleCount: current.after.rules.length },
        code: current.errorCode
      });
    }
    current.completedAt = clock();
    await writeJsonAtomic(transactionFile, current);
    if (current.status === 'rolled_back') {
      await audit({
        action: current.change.action, direction: current.change.direction,
        transactionId: current.id, risk: current.risk, result: 'rolled_back', reason: result,
        before: { ruleCount: current.before.rules.length }, after: { ruleCount: current.after.rules.length }
      });
    }
    return current;
  }

  async function acquireLock(callback) {
    let handle;
    try { handle = await fs.promises.open(transactionFile + '.lock', 'wx', 0o600); }
    catch (error) {
      if (error.code === 'EEXIST') {
        try {
          const stat = await fs.promises.stat(transactionFile + '.lock');
          if (clock() - stat.mtimeMs > 30_000) {
            await fs.promises.rm(transactionFile + '.lock', { force: true });
            return acquireLock(callback);
          }
        } catch (statError) { if (statError.code !== 'ENOENT') throw statError; }
        return null;
      }
      throw error;
    }
    try { return await callback(); }
    finally {
      await handle.close().catch(() => {});
      await fs.promises.rm(transactionFile + '.lock', { force: true }).catch(() => {});
    }
  }

  async function initialize() {
    await ensureDir(dataDir);
    await ensureDir(backupDir);
    const tx = await readTransaction(transactionFile);
    if (tx && tx.status === 'rollback_failed') { safe = false; return; }
    if (!tx || !['pending', 'applying', 'rolling_back'].includes(tx.status)) return;
    if (tx.status === 'applying') {
      const result = await acquireLock(() => rollbackPending(tx, 'interrupted'));
      if (!result || result.status === 'rollback_failed') safe = false;
      return;
    }
    if (tx.deadline <= clock()) {
      const result = await acquireLock(() => rollbackPending(tx));
      if (!result || result.status === 'rollback_failed') safe = false;
      return;
    }
    try { await startRollbackWorker(); }
    catch (error) { safe = false; }
  }

  function ready() {
    if (!readyPromise) readyPromise = initialize().catch(error => { safe = false; throw error; });
    return readyPromise;
  }

  async function privilege() {
    return inspect();
  }

  async function capabilityStatus() {
    const p = await privilege();
    const tool = await adapter.detect();
    const available = p.status === 'root' && p.netAdmin && tool.available && safe;
    return {
      available,
      provider: 'nftables',
      privilege: p,
      reason: !safe ? 'rollback_safety_unavailable' : (p.status !== 'root' ? p.reason || 'root_required' : (!tool.available ? tool.reason : (!p.netAdmin ? 'net_admin_missing' : null))),
      tool
    };
  }

  async function developerStatus() {
    await ready();
    const stored = await readDeveloper();
    const p = await privilege();
    const firewall = await firewallStatus();
    return {
      enabled: stored.enabled && p.euid === 0,
      requested: stored.enabled,
      privilege: p,
      features: { firewall: { available: firewall.available, provider: firewall.provider, reason: firewall.reason } }
    };
  }

  async function isDeveloperEnabled() {
    await ready();
    const stored = await readDeveloper();
    const p = await privilege();
    return stored.enabled && p.euid === 0;
  }

  async function setDeveloperEnabled(enabled) {
    await ready();
    if (typeof enabled !== 'boolean') fail(400, 'status opsi pengembang tidak valid', 'err.developer_invalid');
    if (enabled) {
      const p = await privilege();
      if (p.euid !== 0) {
        if (p.status === 'non_root') fail(403, 'akses root diperlukan untuk mengaktifkan Opsi Pengembang', 'err.developer_root_required');
        fail(403, 'akses sistem terbatas; Opsi Pengembang tidak dapat diaktifkan', 'err.developer_restricted');
      }
    }
    await writeDeveloper(enabled);
    await audit({ action: 'developer.toggle', result: 'success', enabled });
    return developerStatus();
  }

  async function guardFirewall() {
    await ready();
    const dev = await readDeveloper();
    if (!dev.enabled) fail(403, 'Opsi Pengembang belum diaktifkan', 'err.developer_disabled');
    const p = await privilege();
    if (p.status === 'non_root') fail(403, 'akses root diperlukan', 'err.developer_root_required');
    if (p.status !== 'root' || !p.netAdmin) fail(403, 'akses sistem atau capability NET_ADMIN terbatas', 'err.developer_restricted');
    if (!safe) fail(503, 'keamanan rollback firewall belum dapat dipastikan', 'err.firewall_worker_unavailable');
    const tool = await adapter.detect();
    if (!tool.available) fail(501, 'nftables tidak tersedia pada sistem ini', 'err.firewall_unsupported', { reason: tool.reason });
  }

  async function currentState() {
    const stored = await readState();
    let table;
    try { table = await adapter.ensureOwned(stored.rules.filter(rule => rule.enabled).map(rule => rule.id)); }
    catch (error) {
      if (error.code === 'NFT_CONFLICT') fail(409, error.message, 'err.firewall_conflict');
      throw error;
    }
    if (!table.supported) fail(501, 'nftables tidak tersedia pada sistem ini', 'err.firewall_unsupported');
    if (table.exists !== stored.exists) fail(409, 'state nftables berbeda dari state tersimpan RHpanel', 'err.firewall_conflict');
    return stored;
  }

  async function firewallStatus() {
    await ready();
    const dev = await readDeveloper();
    const capabilities = await capabilityStatus();
    const p = capabilities.privilege;
    const tool = capabilities.tool;
    let current = null;
    let conflict = null;
    if (tool.available) {
      try { current = await currentState(); }
      catch (error) { conflict = error.code === 'NFT_CONFLICT' ? 'firewall_conflict' : 'firewall_state_unavailable'; }
    }
    const developerEnabled = dev.enabled && p.status === 'root';
    const supported = developerEnabled && capabilities.available && !conflict;
    return {
      available: supported,
      enabled: !!(current && current.exists),
      provider: 'nftables',
      version: tool.version,
      developerEnabled,
      privilege: p.status,
      reason: conflict || (!developerEnabled ? 'developer_disabled' : capabilities.reason),
      warning: 'firewall_coexistence'
    };
  }

  function buildChange(action, input, state) {
    const rules = state.rules.slice();
    let changedRule = null;
    let oldRule = null;
    let id = input && input.id;
    if (action === 'add' || action === 'update') {
      if (action === 'add' && id !== undefined) fail(400, 'id rule tidak boleh ditentukan client', 'err.firewall_invalid_rule');
      if (action === 'update') {
        if (typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id)) fail(400, 'id rule tidak valid', 'err.firewall_invalid_rule');
        const index = rules.findIndex(rule => rule.id === id);
        if (index < 0) fail(404, 'rule tidak ditemukan', 'err.firewall_rule_missing');
        oldRule = rules[index];
      } else id = crypto.randomBytes(16).toString('hex');
      const normalized = normalizeRule(input && input.rule, id);
      if (normalized.error) fail(400, 'rule firewall tidak valid', 'err.firewall_invalid_rule', { reason: normalized.error });
      changedRule = normalized.rule;
      if (action === 'add') rules.push(changedRule);
      else rules[rules.findIndex(rule => rule.id === id)] = changedRule;
    } else if (action === 'delete') {
      if (typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id)) fail(400, 'id rule tidak valid', 'err.firewall_invalid_rule');
      const index = rules.findIndex(rule => rule.id === id);
      if (index < 0) fail(404, 'rule tidak ditemukan', 'err.firewall_rule_missing');
      oldRule = rules[index];
      rules.splice(index, 1);
    } else fail(400, 'aksi rule tidak valid', 'err.firewall_invalid_rule');
    if (rules.length > 500) fail(400, 'jumlah rule RHpanel melewati batas 500', 'err.firewall_invalid_rule');
    const target = changedRule || oldRule;
    const network = parseNetwork(target[target.direction === 'inbound' ? 'source' : 'destination']);
    const broad = network && (network.version === 4 ? network.prefix < 24 : network.prefix < 64);
    return {
      before: state,
      after: { version: 1, exists: true, rules },
      change: { action, direction: target.direction, ruleId: target.id, rule: changedRule || null },
      risk: classifyRisk(target, { panelPort }),
      warnings: [
        'warning_firewall_coexistence',
        ...(broad ? ['broad_address_match'] : []),
        ...(target.action === 'allow' ? ['accept_may_not_override_other_chains'] : []),
        ...(target.direction === 'inbound' && target.action === 'drop' &&
          target.destinationPorts.some(port => (port.from <= 22 && port.to >= 22) || (port.from <= panelPort && port.to >= panelPort))
          ? ['management_access_may_be_blocked'] : [])
      ]
    };
  }

  async function preview(action, input) {
    await guardFirewall();
    const state = await currentState();
    const prepared = buildChange(action, input, state);
    const script = adapter.script(prepared.after.rules, { replace: state.exists });
    try { await adapter.check(script); }
    catch (error) {
      await audit({
        action, direction: prepared.change.direction, risk: prepared.risk, result: 'failed',
        before: { ruleCount: state.rules.length }, after: { ruleCount: prepared.after.rules.length },
        code: error.code || 'NFT_CHECK_FAILED'
      });
      fail(400, 'ruleset nftables tidak lolos validasi', 'err.firewall_apply_failed');
    }
    const now = clock();
    for (const [id, item] of previews) if (item.expiresAt <= now) previews.delete(id);
    while (previews.size >= PREVIEW_MAX) previews.delete(previews.keys().next().value);
    const previewId = crypto.randomBytes(24).toString('hex');
    const request = requestWithoutPreview(input);
    previews.set(previewId, {
      action, requestHash: fingerprint(request), stateHash: fingerprint(state),
      prepared, expiresAt: now + PREVIEW_MS
    });
    return {
      previewId,
      change: prepared.change, risk: prepared.risk, warnings: prepared.warnings,
      beforeCount: state.rules.length, afterCount: prepared.after.rules.length
    };
  }

  async function createTransaction(action, input) {
    return serialize(async () => {
      await guardFirewall();
      const oldTx = await readTransaction(transactionFile);
      if (oldTx && ['pending', 'rolling_back', 'applying'].includes(oldTx.status)) {
        fail(409, 'masih ada perubahan firewall yang menunggu konfirmasi', 'err.firewall_transaction_pending');
      }
      const previewId = input && input.previewId;
      const preview = typeof previewId === 'string' && /^[a-f0-9]{48}$/.test(previewId) ? previews.get(previewId) : null;
      if (!preview) fail(400, 'preview valid diperlukan sebelum menerapkan perubahan', 'err.firewall_preview_required');
      if (preview.expiresAt <= clock()) {
        previews.delete(previewId);
        fail(410, 'preview perubahan firewall sudah kedaluwarsa', 'err.firewall_preview_expired');
      }
      if (preview.action !== action || preview.requestHash !== fingerprint(requestWithoutPreview(input))) {
        fail(409, 'perubahan berbeda dari preview yang disetujui', 'err.firewall_preview_mismatch');
      }
      const state = await currentState();
      if (preview.stateHash !== fingerprint(state)) {
        previews.delete(previewId);
        fail(409, 'rules berubah sejak preview dibuat; buat preview baru', 'err.firewall_preview_expired');
      }
      const prepared = preview.prepared;
      const script = adapter.script(prepared.after.rules, { replace: state.exists });
      try { await adapter.check(script); }
      catch (error) {
        await audit({
          action, direction: prepared.change.direction, risk: prepared.risk, result: 'failed',
          before: { ruleCount: state.rules.length }, after: { ruleCount: prepared.after.rules.length },
          code: error.code || 'NFT_CHECK_FAILED'
        });
        fail(400, 'ruleset nftables tidak lolos validasi', 'err.firewall_apply_failed');
      }
      const id = crypto.randomBytes(16).toString('hex');
      const nftPath = adapter.executable;
      if (typeof nftPath !== 'string' || !path.isAbsolute(nftPath)) fail(501, 'binary nftables tidak tersedia', 'err.firewall_unsupported');
      const tx = {
        version: 1, id, status: 'applying', createdAt: clock(), deadline: clock() + TRANSACTION_MS,
        nftPath, before: state, after: prepared.after, change: prepared.change, risk: prepared.risk
      };
      const backupFile = path.join(backupDir, id + '.json');
      previews.delete(previewId);
      await pruneBackups(id);
      await writeJsonAtomic(backupFile, { version: 1, transactionId: id, createdAt: tx.createdAt, snapshot: state });
      await writeJsonAtomic(transactionFile, tx);
      try {
        await audit({
          action, direction: prepared.change.direction, transactionId: id, risk: prepared.risk,
          result: 'applying', before: { ruleCount: state.rules.length },
          after: { ruleCount: prepared.after.rules.length }
        });
      } catch (error) {
        tx.status = 'failed';
        tx.errorCode = 'AUDIT_WRITE_FAILED';
        tx.completedAt = clock();
        await writeJsonAtomic(transactionFile, tx);
        throw error;
      }
      try {
        await adapter.apply(script);
        const table = await adapter.ensureOwned(prepared.after.rules.filter(rule => rule.enabled).map(rule => rule.id));
        if (!table.exists) throw Object.assign(new Error('ruleset nftables tidak ditemukan setelah apply'), { code: 'NFT_VERIFY_FAILED' });
        await writeState(prepared.after);
      } catch (error) {
        try {
          const table = await adapter.table();
          if (state.exists) await adapter.apply(adapter.script(state.rules, { replace: table.exists }));
          else if (table.exists && table.text.includes('comment "' + MARKER + '"')) await adapter.apply(adapter.deleteScript());
          const restored = await adapter.ensureOwned(state.rules.filter(rule => rule.enabled).map(rule => rule.id));
          if (restored.exists !== state.exists) throw Object.assign(new Error('hasil pemulihan tidak sesuai snapshot'), { code: 'NFT_ROLLBACK_UNVERIFIED' });
          await writeState(state);
          tx.status = 'failed';
          tx.errorCode = error.code || 'NFT_APPLY_FAILED';
        } catch (rollbackError) {
          safe = false;
          tx.status = 'rollback_failed';
          tx.errorCode = rollbackError.code || 'NFT_ROLLBACK_FAILED';
        }
        tx.completedAt = clock();
        await writeJsonAtomic(transactionFile, tx);
        await audit({
          action, direction: prepared.change.direction, transactionId: id, risk: prepared.risk,
          result: tx.status, before: { ruleCount: state.rules.length },
          after: { ruleCount: prepared.after.rules.length }, code: tx.errorCode
        });
        fail(tx.status === 'rollback_failed' ? 500 : 502, tx.status === 'rollback_failed' ? 'apply gagal dan rollback tidak dapat diverifikasi' : 'perubahan firewall gagal diterapkan', tx.status === 'rollback_failed' ? 'err.firewall_rollback_failed' : 'err.firewall_apply_failed');
      }
      tx.status = 'pending';
      tx.deadline = clock() + TRANSACTION_MS;
      tx.appliedAt = clock();
      try { await writeJsonAtomic(transactionFile, tx); }
      catch (error) {
        await rollbackPending(tx, 'transaction_persist_failed');
        throw error;
      }
      try { await startRollbackWorker(); }
      catch {
        const result = await rollbackPending(tx, 'worker_unavailable');
        if (result.status === 'rollback_failed') {
          fail(500, 'rollback firewall gagal; gunakan console provider untuk pemulihan', 'err.firewall_rollback_failed');
        }
        fail(503, 'rollback otomatis tidak dapat dijamin; perubahan firewall dibatalkan', 'err.firewall_worker_unavailable');
      }
      await audit({
        action, direction: prepared.change.direction, transactionId: id, risk: prepared.risk,
        result: 'pending', before: { ruleCount: state.rules.length },
        after: { ruleCount: prepared.after.rules.length }
      });
      return { id, status: tx.status, deadline: tx.deadline, risk: tx.risk, change: tx.change, warnings: prepared.warnings };
    });
  }

  async function transactionStatus(id) {
    await ready();
    const tx = await readTransaction(transactionFile);
    if (!tx || tx.id !== id) fail(404, 'transaction tidak ditemukan', 'err.firewall_transaction_missing');
    return { id: tx.id, status: tx.status, deadline: tx.deadline, risk: tx.risk, change: tx.change, result: tx.result || null, errorCode: tx.errorCode || null };
  }

  async function confirmTransaction(id) {
    return serialize(async () => acquireLock(async () => {
      await guardFirewall();
      const tx = await readTransaction(transactionFile);
      if (!tx || tx.id !== id) fail(404, 'transaction tidak ditemukan', 'err.firewall_transaction_missing');
      if (tx.status !== 'pending') fail(409, 'transaction sudah selesai atau tidak dapat dikonfirmasi', 'err.firewall_transaction_expired');
      if (tx.deadline <= clock()) {
        await rollbackPending(tx);
        fail(410, 'waktu konfirmasi transaction sudah habis', 'err.firewall_transaction_expired');
      }
      tx.status = 'confirmed';
      tx.confirmedAt = clock();
      await writeJsonAtomic(transactionFile, tx);
      await audit({
        action: tx.change.action, direction: tx.change.direction, transactionId: tx.id,
        risk: tx.risk, result: 'success',
        before: { ruleCount: tx.before.rules.length }, after: { ruleCount: tx.after.rules.length }
      });
      return { id: tx.id, status: tx.status };
    }).then(value => {
      if (value === null) fail(409, 'transaction sedang diproses', 'err.firewall_transaction_busy');
      return value;
    }));
  }

  async function rollbackTransaction(id) {
    return serialize(async () => acquireLock(async () => {
      await guardFirewall();
      const tx = await readTransaction(transactionFile);
      if (!tx || tx.id !== id) fail(404, 'transaction tidak ditemukan', 'err.firewall_transaction_missing');
      if (tx.status !== 'pending') fail(409, 'transaction sudah selesai atau tidak dapat dibatalkan', 'err.firewall_transaction_expired');
      const result = await rollbackPending(tx, 'user');
      if (result.status === 'rollback_failed') fail(500, 'rollback firewall gagal; gunakan console provider untuk pemulihan', 'err.firewall_rollback_failed');
      return { id: result.id, status: result.status };
    }).then(value => {
      if (value === null) fail(409, 'transaction sedang diproses', 'err.firewall_transaction_busy');
      return value;
    }));
  }

  async function listRules(direction) {
    await guardFirewall();
    const state = await currentState();
    if (direction && !['inbound', 'outbound'].includes(direction)) fail(400, 'arah rule tidak valid', 'err.firewall_invalid_rule');
    return state.rules.filter(rule => !direction || rule.direction === direction);
  }

  async function getFirewallAudit() {
    await guardFirewall();
    return readAudit();
  }

  return {
    ready, developerStatus, isDeveloperEnabled, setDeveloperEnabled, firewallStatus, listRules,
    preview, createTransaction, transactionStatus, confirmTransaction,
    rollbackTransaction, getFirewallAudit
  };
}

module.exports = { createFirewallService, TRANSACTION_MS, AUDIT_MAX };
