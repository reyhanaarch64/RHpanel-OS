'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { sanitizeLogMessage } = require('./diagnostics');
const { runProcess } = require('./firewall/process-runner');

const DEFAULT_PATH = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';
const MAX_ENVIRONMENT_ITEMS = 500;
const MAX_PATH_ITEMS = 100;
const MAX_CRON_BYTES = 1024 * 1024;
const MAX_PREVIEWS = 100;
const PREVIEW_TTL_MS = 60_000;
const SECRET_ENV_NAME = /(?:pass(?:word|wd|phrase)?|secret|token|credential|key|auth|cookie|private|bearer|jwt|session)/i;
const USER_NAME_RE = /^[A-Za-z_][A-Za-z0-9_.-]{0,31}\$?$/;
const CRON_MACROS = new Set([
  '@reboot', '@yearly', '@annually', '@monthly', '@weekly',
  '@daily', '@midnight', '@hourly'
]);
const CRON_FIELDS = [
  { min: 0, max: 59 },
  { min: 0, max: 23 },
  { min: 1, max: 31 },
  { min: 1, max: 12, names: new Map([
    ['JAN', 1], ['FEB', 2], ['MAR', 3], ['APR', 4], ['MAY', 5], ['JUN', 6],
    ['JUL', 7], ['AUG', 8], ['SEP', 9], ['OCT', 10], ['NOV', 11], ['DEC', 12]
  ]) },
  { min: 0, max: 7, names: new Map([
    ['SUN', 0], ['MON', 1], ['TUE', 2], ['WED', 3], ['THU', 4], ['FRI', 5], ['SAT', 6]
  ]) }
];

function redactSensitiveText(value) {
  return sanitizeLogMessage(value)
    .replace(/(--?(?:password|passwd|passphrase|pwd|pass|token|secret|api[_-]?key|private[_-]?key|credential|client[_-]?secret|access[_-]?key|cookie|authorization|auth|key)(?:=|\s+))("[^"]*"|'[^']*'|[^\s,;]+)/ig, '$1[REDACTED]')
    .replace(/(^|\s)(?:-u|--user)(?:=|\s+)("[^"]*"|'[^']*'|[^\s,;]+)/ig, '$1-u [REDACTED]');
}

function cronValue(value, field) {
  const upper = value.toUpperCase();
  const named = field.names && field.names.get(upper);
  if (named !== undefined) return named;
  if (!/^\d{1,2}$/.test(value)) return null;
  const number = Number(value);
  return number >= field.min && number <= field.max ? number : null;
}

function validCronField(value, field) {
  if (!value || value.length > 80) return false;
  return value.split(',').every(part => {
    if (!part) return false;
    const stepParts = part.split('/');
    if (stepParts.length > 2) return false;
    const step = stepParts.length === 2 ? Number(stepParts[1]) : 1;
    if (!Number.isInteger(step) || step < 1 || step > field.max - field.min + 1) return false;

    const base = stepParts[0];
    if (base === '*') return true;
    const range = base.split('-');
    if (range.length > 2) return false;
    const start = cronValue(range[0], field);
    if (start === null) return false;
    if (range.length === 1) return true;
    const end = cronValue(range[1], field);
    return end !== null && start <= end;
  });
}

function validateCronExpression(expression) {
  if (typeof expression !== 'string' || !expression.trim() || expression.length > 256) return null;
  const normalized = expression.trim().replace(/\s+/g, ' ');
  if (CRON_MACROS.has(normalized.toLowerCase())) return normalized.toLowerCase();
  const fields = normalized.split(' ');
  if (fields.length !== 5 || !fields.every((field, index) => validCronField(field, CRON_FIELDS[index]))) return null;
  return fields.join(' ');
}

function normalizeCrontab(text) {
  const value = String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  return value ? value.replace(/\n*$/, '\n') : '';
}

function splitCrontab(text) {
  const normalized = normalizeCrontab(text);
  return normalized ? normalized.slice(0, -1).split('\n') : [];
}

function cronJobId(index, line) {
  return crypto.createHash('sha256').update(String(index) + '\0' + line).digest('hex');
}

function parseCronJob(line, index, user) {
  const source = String(line || '').trim();
  if (!source || source.startsWith('#') || /^[A-Za-z_][A-Za-z0-9_]*\s*=/.test(source)) return null;

  let schedule;
  let command;
  const macro = source.match(/^(@\w+)\s+(.+)$/);
  if (macro) {
    schedule = macro[1].toLowerCase();
    command = macro[2];
  } else {
    const match = source.match(/^(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(.+)$/);
    if (!match) return null;
    schedule = match.slice(1, 6).join(' ');
    command = match[6];
  }
  return {
    id: cronJobId(index, line),
    schedule: sanitizeLogMessage(schedule).slice(0, 256),
    command: redactSensitiveText(command),
    user,
    valid: validateCronExpression(schedule) !== null,
    lineIndex: index
  };
}

function parseCrontab(text, user) {
  const lines = splitCrontab(text);
  const items = [];
  for (let index = 0; index < lines.length; index++) {
    const job = parseCronJob(lines[index], index, user);
    if (job) items.push(job);
  }
  return { lines, items, unparsedCount: lines.filter(line => {
    const source = line.trim();
    return source && !source.startsWith('#') && !/^[A-Za-z_][A-Za-z0-9_]*\s*=/.test(source) &&
      !parseCronJob(line, -1, user);
  }).length };
}

function parseLibraries(text, limit = 500) {
  const items = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const match = line.match(/^\s*(\S+)\s+\(([^)]+)\)\s+=>\s+(\/\S+)$/);
    if (!match) continue;
    items.push({ name: match[1], abi: match[2], path: match[3] });
    if (items.length >= limit) break;
  }
  return items;
}

function parseSystemdTimers(text, limit = 200) {
  const items = [];
  for (const source of String(text || '').split(/\r?\n/)) {
    const fields = source.trim().split(/\s+/);
    if (fields.length < 3) continue;
    const unitIndex = fields.findIndex((field, index) =>
      index < fields.length - 1 && /^[A-Za-z0-9_.@:-]+\.timer$/.test(field) &&
      /^[A-Za-z0-9_.@:-]+\.(?:service|target)$/.test(fields[index + 1]));
    if (unitIndex < 0) continue;
    items.push({
      timeInfo: sanitizeLogMessage(fields.slice(0, unitIndex).join(' ')).slice(0, 256),
      unit: fields[unitIndex],
      activates: fields[unitIndex + 1]
    });
    if (items.length >= limit) break;
  }
  return items;
}

function createSystemRuntimeTasks({
  HttpError,
  run = runProcess,
  platform = process.platform,
  env = process.env,
  readEnv = () => env,
  fsModule = fs,
  pathModule = path,
  osModule = os,
  processModule = process,
  getEuid = process.geteuid,
  userName = (() => { try { return os.userInfo().username; } catch (error) { return 'unknown'; } })(),
  isDeveloperEnabled = async () => true,
  clock = Date.now,
  randomBytes = crypto.randomBytes,
  audit = () => {}
}) {
  const previews = new Map();

  function fail(status, message, code) {
    throw new HttpError(status, message, code);
  }

  async function guardEnabled() {
    if (!await isDeveloperEnabled()) {
      fail(403, 'Opsi Pengembang belum diaktifkan', 'err.developer_disabled');
    }
  }

  function pathEntries() {
    const value = String((readEnv() || {}).PATH || '');
    return [...new Set(value.split(pathModule.delimiter).filter(Boolean))].slice(0, MAX_PATH_ITEMS);
  }

  function directoryIsTrusted(directory) {
    if (!pathModule.isAbsolute(directory)) return false;
    try {
      const realDirectory = fsModule.realpathSync(directory);
      const stat = fsModule.statSync(realDirectory);
      if (!stat.isDirectory() || (stat.mode & 0o002)) return false;
      if (typeof getEuid === 'function' && getEuid() === 0 && (stat.uid !== 0 || (stat.mode & 0o022))) return false;
      return realDirectory;
    } catch (error) {
      return false;
    }
  }

  function findExecutable(name) {
    if (!/^[A-Za-z0-9_.+-]{1,64}$/.test(name)) return null;
    const searchPath = pathEntries().length ? pathEntries() : DEFAULT_PATH.split(':');
    for (const directory of searchPath) {
      const trustedDirectory = directoryIsTrusted(directory);
      if (!trustedDirectory) continue;
      try {
        const executable = fsModule.realpathSync(pathModule.join(trustedDirectory, name));
        const stat = fsModule.statSync(executable);
        if (!stat.isFile() || !(stat.mode & 0o111) || (stat.mode & 0o002)) continue;
        if (typeof getEuid === 'function' && getEuid() === 0 && (stat.uid !== 0 || (stat.mode & 0o022))) continue;
        return executable;
      } catch (error) {
        if (error.code !== 'ENOENT' && error.code !== 'EACCES' && error.code !== 'ENOTDIR') throw error;
      }
    }
    return null;
  }

  function environmentOverview() {
    const source = readEnv() || {};
    const items = Object.keys(source).sort().slice(0, MAX_ENVIRONMENT_ITEMS).map(name => {
      const value = String(source[name] || '');
      return {
        name: sanitizeLogMessage(name).slice(0, 256),
        value: SECRET_ENV_NAME.test(name) ? '[REDACTED]' : redactSensitiveText(value).slice(0, 2048),
        redacted: SECRET_ENV_NAME.test(name)
      };
    });
    return { items, total: Object.keys(source).length, truncated: Object.keys(source).length > items.length };
  }

  function pathOverview() {
    const source = String((readEnv() || {}).PATH || '');
    const items = source.split(pathModule.delimiter).filter(Boolean).slice(0, MAX_PATH_ITEMS).map(value => {
      const absolute = pathModule.isAbsolute(value);
      let directory = false;
      try { directory = absolute && fsModule.statSync(value).isDirectory(); }
      catch (error) { directory = false; }
      return { path: sanitizeLogMessage(value).slice(0, 1024), absolute, directory };
    });
    return { items, total: source ? source.split(pathModule.delimiter).filter(Boolean).length : 0 };
  }

  async function probeRuntime(name, executableName, args) {
    const executable = findExecutable(executableName);
    if (!executable) return { name, available: false, reason: 'not_found', version: '' };
    try {
      const result = await run(executable, args, { timeoutMs: 5000, maxOutput: 64 * 1024 });
      if (result.code !== 0) return { name, available: false, reason: 'probe_failed', version: '' };
      const version = redactSensitiveText([result.stdout, result.stderr].filter(Boolean).join('\n'))
        .split(/\r?\n/).find(line => line.trim()) || '';
      return { name, available: true, reason: null, version: version.slice(0, 300) };
    } catch (error) {
      if (error.code === 'ENOENT') return { name, available: false, reason: 'not_found', version: '' };
      if (error.code === 'TIMEOUT' || error.code === 'OUTPUT_LIMIT') {
        return { name, available: false, reason: 'probe_failed', version: '' };
      }
      throw error;
    }
  }

  async function runtimeInventory() {
    const tools = [
      ['python', 'python3', ['--version']],
      ['php', 'php', ['--version']],
      ['go', 'go', ['version']],
      ['java', 'java', ['-version']],
      ['gcc', 'gcc', ['--version']],
      ['clang', 'clang', ['--version']]
    ];
    const node = {
      name: 'node', available: true, reason: null,
      version: redactSensitiveText(processModule.version || '')
    };
    return [node, ...await Promise.all(tools.map(([name, executable, args]) => probeRuntime(name, executable, args)))];
  }

  async function sharedLibraries() {
    const executable = findExecutable('ldconfig');
    if (!executable) return { available: false, reason: 'ldconfig_missing', items: [] };
    try {
      const result = await run(executable, ['-p'], { timeoutMs: 5000, maxOutput: 1024 * 1024 });
      if (result.code !== 0) return { available: false, reason: 'source_unavailable', items: [] };
      const items = parseLibraries(result.stdout);
      return { available: true, reason: null, items, total: items.length, truncated: items.length >= 500 };
    } catch (error) {
      if (error.code === 'ENOENT') return { available: false, reason: 'ldconfig_missing', items: [] };
      if (error.code === 'TIMEOUT' || error.code === 'OUTPUT_LIMIT') {
        return { available: false, reason: 'source_unavailable', items: [] };
      }
      throw error;
    }
  }

  async function systemdTimers() {
    const executable = findExecutable('systemctl');
    if (!executable) return { available: false, reason: 'systemctl_missing', items: [] };
    try {
      const result = await run(executable, [
        'list-timers', '--all', '--no-legend', '--plain', '--no-pager', '--no-ask-password'
      ], { timeoutMs: 8000, maxOutput: 512 * 1024 });
      if (result.code !== 0) return { available: false, reason: 'systemd_unavailable', items: [] };
      const items = parseSystemdTimers(result.stdout);
      return { available: true, reason: null, items, total: items.length, truncated: items.length >= 200 };
    } catch (error) {
      if (error.code === 'ENOENT') return { available: false, reason: 'systemctl_missing', items: [] };
      if (error.code === 'TIMEOUT' || error.code === 'OUTPUT_LIMIT') {
        return { available: false, reason: 'systemd_unavailable', items: [] };
      }
      throw error;
    }
  }

  async function status() {
    await guardEnabled();
    if (platform !== 'linux') return { available: false, reason: 'linux_required' };
    return {
      available: true, reason: null, user: userName,
      cronAvailable: !!findExecutable('crontab'),
      librariesAvailable: !!findExecutable('ldconfig')
    };
  }

  async function overview() {
    const current = await status();
    if (!current.available) return current;
    const [runtimes, libraries, cron, timers] = await Promise.all([
      runtimeInventory(),
      sharedLibraries(),
      cronList(),
      systemdTimers()
    ]);
    return {
      available: true, environment: environmentOverview(), path: pathOverview(),
      runtimes, libraries, scheduledTasks: { cron, systemdTimers: timers }
    };
  }

  function crontabCommand() {
    return findExecutable('crontab');
  }

  function crontabArgs(action) {
    if (typeof getEuid === 'function' && getEuid() === 0) {
      if (typeof userName !== 'string' || !USER_NAME_RE.test(userName)) {
        fail(501, 'nama pengguna RHpanel tidak dapat ditentukan dengan aman', 'err.runtime_cron_unavailable');
      }
      return ['-u', userName, action];
    }
    return [action];
  }

  async function readCrontab() {
    const executable = crontabCommand();
    if (!executable) return { available: false, reason: 'crontab_missing', content: '' };
    let result;
    try {
      result = await run(executable, crontabArgs('-l'), { timeoutMs: 8000, maxOutput: MAX_CRON_BYTES });
    } catch (error) {
      if (error.code === 'ENOENT') return { available: false, reason: 'crontab_missing', content: '' };
      if (error.code === 'TIMEOUT' || error.code === 'OUTPUT_LIMIT') {
        fail(503, 'crontab tidak merespons dalam batas aman', 'err.runtime_cron_operation_failed');
      }
      throw error;
    }
    if (result.code === 0) return { available: true, reason: null, content: normalizeCrontab(result.stdout) };
    if (/no crontab for\b/i.test(String(result.stderr || ''))) {
      return { available: true, reason: null, content: '' };
    }
    if (/permission denied|not authorized|access denied/i.test(String(result.stderr || ''))) {
      fail(403, 'izin untuk membaca crontab ditolak', 'err.runtime_cron_permission');
    }
    fail(500, 'gagal membaca crontab', 'err.runtime_cron_operation_failed');
  }

  function publicJob(job) {
    if (!job) return null;
    const { lineIndex, ...visible } = job;
    return visible;
  }

  async function cronList() {
    await guardEnabled();
    const result = await readCrontab();
    if (!result.available) {
      return { available: false, reason: result.reason, user: userName, items: [], unparsedCount: 0 };
    }
    const parsed = parseCrontab(result.content, userName);
    return {
      available: true, reason: null, user: userName,
      items: parsed.items.map(publicJob), total: parsed.items.length,
      unparsedCount: parsed.unparsedCount
    };
  }

  function prunePreviews() {
    const now = clock();
    for (const [id, preview] of previews) if (preview.expiresAt <= now) previews.delete(id);
    while (previews.size >= MAX_PREVIEWS) previews.delete(previews.keys().next().value);
  }

  function validateCommand(value) {
    if (typeof value !== 'string' || !value.trim() || value.length > 4096 || /[\x00-\x1f\x7f]/.test(value)) {
      fail(400, 'perintah cron tidak valid', 'err.runtime_cron_command_invalid');
    }
    return value.trim();
  }

  async function previewCron(input = {}) {
    await guardEnabled();
    if (platform !== 'linux') fail(501, 'cron hanya tersedia di Linux', 'err.runtime_cron_unavailable');
    const action = input.action;
    if (!['add', 'edit', 'delete'].includes(action)) {
      fail(400, 'aksi cron tidak valid', 'err.runtime_cron_action_invalid');
    }
    const snapshot = await readCrontab();
    if (!snapshot.available) fail(501, 'crontab tidak tersedia', 'err.runtime_cron_unavailable');
    const parsed = parseCrontab(snapshot.content, userName);
    const lines = parsed.lines.slice();
    let before = null;
    let after = null;
    let schedule = '';

    if (action === 'add' || action === 'edit') {
      schedule = validateCronExpression(input.schedule);
      if (!schedule) fail(400, 'ekspresi cron tidak valid', 'err.runtime_cron_invalid');
      const command = validateCommand(input.command);
      after = { schedule, command, user: userName, valid: true };
    }
    if (action === 'edit' || action === 'delete') {
      if (typeof input.id !== 'string' || !/^[a-f0-9]{64}$/.test(input.id)) {
        fail(400, 'identitas tugas cron tidak valid', 'err.runtime_cron_job_invalid');
      }
      const job = parsed.items.find(item => item.id === input.id);
      if (!job) fail(404, 'tugas cron tidak ditemukan', 'err.runtime_cron_job_missing');
      before = publicJob(job);
      if (action === 'delete') lines.splice(job.lineIndex, 1);
      else lines[job.lineIndex] = schedule + ' ' + after.command;
    } else {
      lines.push(schedule + ' ' + after.command);
    }

    const updated = normalizeCrontab(lines.join('\n'));
    if (Buffer.byteLength(updated, 'utf8') > MAX_CRON_BYTES) {
      fail(413, 'ukuran crontab melebihi batas', 'err.runtime_cron_too_large');
    }
    prunePreviews();
    const previewId = randomBytes(24).toString('hex');
    const expiresAt = clock() + PREVIEW_TTL_MS;
    previews.set(previewId, {
      action, user: userName, original: snapshot.content, updated,
      expiresAt, before, after: after && { ...after, command: redactSensitiveText(after.command) }
    });
    return {
      previewId, action, user: userName, expiresAt,
      before, after: after && { ...after, command: redactSensitiveText(after.command) },
      unparsedCount: parsed.unparsedCount
    };
  }

  async function applyCron(input = {}) {
    await guardEnabled();
    if (typeof input.previewId !== 'string' || !/^[a-f0-9]{48}$/.test(input.previewId)) {
      fail(400, 'pratinjau cron tidak valid', 'err.runtime_cron_preview_expired');
    }
    prunePreviews();
    const preview = previews.get(input.previewId);
    if (!preview || preview.expiresAt <= clock()) {
      previews.delete(input.previewId);
      fail(410, 'pratinjau cron tidak ditemukan atau kedaluwarsa', 'err.runtime_cron_preview_expired');
    }
    if (input.confirmation !== preview.user || preview.user !== userName) {
      fail(403, 'konfirmasi kudu sarua jeung pamaké nu ngajalankeun RHpanel', 'err.runtime_cron_confirmation');
    }
    const current = await readCrontab();
    if (!current.available) fail(501, 'crontab tidak tersedia', 'err.runtime_cron_unavailable');
    if (current.content !== preview.original) {
      previews.delete(input.previewId);
      fail(409, 'crontab berubah setelah pratinjau dibuat', 'err.runtime_cron_stale');
    }
    const executable = crontabCommand();
    if (!executable) fail(501, 'crontab tidak tersedia', 'err.runtime_cron_unavailable');
    let result;
    try {
      result = await run(executable, crontabArgs('-'), {
        input: preview.updated, timeoutMs: 10_000, maxOutput: 64 * 1024
      });
    } catch (error) {
      if (error.code === 'ENOENT') fail(501, 'crontab tidak tersedia', 'err.runtime_cron_unavailable');
      if (error.code === 'TIMEOUT' || error.code === 'OUTPUT_LIMIT') {
        fail(503, 'crontab tidak merespons dalam batas aman', 'err.runtime_cron_operation_failed');
      }
      throw error;
    }
    if (result.code !== 0) {
      if (/permission denied|not authorized|access denied/i.test(String(result.stderr || ''))) {
        fail(403, 'izin untuk mengubah crontab ditolak', 'err.runtime_cron_permission');
      }
      fail(500, 'gagal memperbarui crontab', 'err.runtime_cron_operation_failed');
    }
    const verified = await readCrontab();
    if (!verified.available || verified.content !== preview.updated) {
      previews.delete(input.previewId);
      fail(500, 'crontab tidak sama dengan hasil perubahan yang diminta', 'err.runtime_cron_operation_failed');
    }
    previews.delete(input.previewId);
    audit({ action: preview.action, user: preview.user });
    return {
      updated: true, action: preview.action, user: preview.user,
      items: parseCrontab(verified.content, userName).items.map(publicJob)
    };
  }

  return { status, overview, cronList, previewCron, applyCron };
}

module.exports = {
  createSystemRuntimeTasks, parseCronJob, parseCrontab, parseLibraries,
  parseSystemdTimers, redactSensitiveText, validateCronExpression
};
