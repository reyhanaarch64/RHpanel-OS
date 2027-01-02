'use strict';
// RHpanel OS: panel administrasi VPS pribadi
// konfigurasi lewat panel.conf (lihat panel.conf.example); scope: user (default) atau full
const express = require('express');
const Busboy = require('busboy');
const archiver = require('archiver');
const extract = require('extract-zip');
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { pipeline } = require('stream/promises');
const { spawn } = require('child_process');
const { StringDecoder } = require('string_decoder');
const pty = require('node-pty');
const { loadConfig } = require('./server/config');
const { HttpError, describeErr, errorBody, sendError, wrap } = require('./server/lib/errors');
const { createFilesystem } = require('./server/lib/filesystem');
const { normIp } = require('./server/lib/network');
const { createAuth } = require('./server/middleware/auth');
const { CredentialStore } = require('./server/lib/credentials');
const { createAudit } = require('./server/lib/audit');
const { ensureDir } = require('./server/lib/store');
const registerPrefsRoutes = require('./server/routes/prefs');
const registerTerminalConfigRoutes = require('./server/routes/terminal-config');
const registerWallpaperRoutes = require('./server/routes/wallpapers');
const registerLangRoutes = require('./server/routes/lang');
const registerSecurityRoutes = require('./server/routes/security');
const registerDeveloperRoutes = require('./server/routes/developer');
const registerAuthRoutes = require('./server/routes/auth');
const { createFirewallService } = require('./server/services/system/firewall/service');
const { createSystemServices } = require('./server/services/system/system-services');
const { createSystemDiagnostics } = require('./server/services/system/diagnostics');
const { createSystemConfiguration } = require('./server/services/system/system-configuration');
const { createSystemRuntimeTasks } = require('./server/services/system/runtime-tasks');
const { createSystemFilesystemAccess } = require('./server/services/system/filesystem-access');
const state = require('./server/state');
const registerPublicShares = require('./server/routes/public-shares');
const registerProcessRoutes = require('./server/routes/processes');
const registerFileRoutes = require('./server/routes/files');
const registerScriptJobs = require('./server/services/script-jobs');
const registerPackageRoutes = require('./server/routes/packages');
const registerCleanerRoutes = require('./server/routes/cleaner');
const registerAppRoutes = require('./server/routes/apps');
const registerTerminalWebsocket = require('./server/terminal/websocket');

const config = loadConfig(__dirname);
for (const warning of config.warnings) console.warn('[config] ' + warning);
const {
  port: PORT, host: HOST, block: BLOCK, scope: SCOPE, maxRead: MAX_READ,
  maxFail: MAX_FAIL, banMs: BAN_MS, ticketMs: TICKET_MS,
  wsTicketMs: WS_TICKET_MS, maxTerminals: MAX_TERMINALS, mediaRe: MEDIA_RE
} = config;

let TOKEN;
try { TOKEN = fs.readFileSync(config.tokenFile, 'utf8').trim(); }
catch (error) {
  console.error('token_file tidak bisa dibaca (' + config.tokenFile + '): ' + error.message);
  process.exit(1);
}
if (TOKEN.length < 8) {
  console.error('token kosong atau kurang dari 8 karakter: ' + config.tokenFile);
  process.exit(1);
}
fs.mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
const credentials = new CredentialStore(path.join(config.dataDir, 'auth.json'));
const filesystem = createFilesystem({ scope: SCOPE, block: BLOCK, fs, path, crypto, HttpError, describeErr });
const {
  inBlock, guard, asList, lstatOrNull, exists,
  validName, rand, batchRes, eachItem, freeName, dirOf, describe
} = filesystem;
const audit = createAudit();
const auth = createAuth(TOKEN, {
  crypto, maxFail: MAX_FAIL, banMs: BAN_MS, credentials,
  ipOf: req => normIp(config.trustProxy ? req.ip : req.socket.remoteAddress) || 'x',
  onEvent: (type, detail) => audit.add(type, detail)
});

// anti brute force: salah token 5x, ip diblok 15 menit
const { tickets, websocketTickets, terminalSessions } = state;
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of tickets) if (v.exp < now) tickets.delete(k);
  for (const [k, v] of websocketTickets) if (v.exp < now) websocketTickets.delete(k);
}, 10 * 60 * 1000).unref();

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', config.trustProxy > 0 ? config.trustProxy : false);
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self' ws: wss:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
  });
  next();
});
// JSON body diparsing setelah autentikasi endpoint API.

const PUB = path.join(__dirname, 'public');
const escHtml = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
app.get(['/', '/index.html'], wrap(async (req, res) => {
  const html = (await fsp.readFile(path.join(PUB, 'index.html'), 'utf8')).replace(/\{\{HOSTNAME\}\}/g, escHtml(os.hostname())).replace(/\{\{VERSION\}\}/g, escHtml(config.version));
  res.type('html').set('Cache-Control', 'no-cache').send(html);
}));
app.get('/manifest.webmanifest', (req, res) => {
  const host = os.hostname();
  res.type('application/manifest+json').set('Cache-Control', 'no-cache').send(JSON.stringify({
    id: '/', name: 'RHpanel', short_name: 'RHpanel', description: 'Panel administrasi VPS RHpanel',
    start_url: '/', scope: '/', display: 'standalone', orientation: 'any', lang: 'id',
    background_color: '#f2f2f7', theme_color: '#f2f2f7', categories: ['utilities', 'productivity'],
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }
    ]
  }));
});
registerLangRoutes(app, { wrap, HttpError, appRoot: __dirname, userLangDir: path.join(config.user.home, '.config', 'rhpanel', 'lang') });
registerAuthRoutes(app, { wrap, auth, audit, jsonParser: express.json({ limit: '4kb' }) });
// Semua request API diautentikasi sebelum body parser maupun static fallback.
app.use('/api', auth);
app.use('/api', express.json({ limit: '25mb' }));
app.use(express.static(PUB, { index: false, dotfiles: 'ignore', maxAge: 0 }));


const { publicShares, dropPublicUnder } = registerPublicShares(app, {
  wrap, HttpError, guard, SCOPE, BLOCK, HOST, PORT, fs, fsp, path, crypto, os, archiver,
  tickets, lstatOrNull, inBlock, exists, dataDir: config.dataDir, publicDir: PUB,
  publicDbPath: path.join(__dirname, 'public_file.json')
});
registerFileRoutes(app, {
  wrap, HttpError, guard, SCOPE, publicShares, dropPublicUnder, fs, fsp, path,
  Busboy, pipeline, archiver, extract, MEDIA_RE, rand, eachItem, asList, validName, describe,
  inBlock, lstatOrNull, exists, freeName, batchRes, describeErr, MAX_READ, tickets, TICKET_MS, crypto, dirOf
});
app.get('/api/ping', wrap(async (req, res) => {
  let disk = null;
  try {
    const s = await fsp.statfs('/');
    disk = { total: s.blocks * s.bsize, free: s.bavail * s.bsize };
  } catch (e) { /* abaikan */ }
  res.json({
    ok: true, version: config.version, hostname: os.hostname(), scope: SCOPE, home: config.isFull ? config.user.home : SCOPE,
    full: config.isFull, user: config.user.name, uptime: os.uptime(),
    load: os.loadavg(), mem: { total: os.totalmem(), free: os.freemem() }, disk,
    node: process.version, platform: os.platform() + ' ' + os.release()
  });
}));


registerPackageRoutes(app, { wrap, isFull: config.isFull, spawn });
registerCleanerRoutes(app, {
  wrap, HttpError, home: config.user.home, fs, fsp, path, crypto
});
const apps = registerAppRoutes(app, {
  wrap, HttpError, guard, fs, fsp, path, crypto, spawn, describe, MAX_READ, extract,
  appsDir: config.appsDir, storageQuotaMB: config.storageQuotaMB
});
const ensureTerminalConfig = registerTerminalConfigRoutes(app, { wrap, HttpError, dataDir: config.dataDir });
registerPrefsRoutes(app, { wrap, dataDir: config.dataDir, ensureTerminalConfig });
registerWallpaperRoutes(app, { wrap, HttpError, guard, dataDir: config.dataDir });
registerSecurityRoutes(app, { wrap, HttpError, auth, audit, config, state, appRoot: __dirname });
const developerService = createFirewallService({ dataDir: config.dataDir, panelPort: PORT, HttpError });
const systemServices = createSystemServices({
  HttpError,
  isDeveloperEnabled: () => developerService.isDeveloperEnabled(),
  audit: event => audit.add('system.service', event)
});
const systemDiagnostics = createSystemDiagnostics({
  HttpError,
  isDeveloperEnabled: () => developerService.isDeveloperEnabled()
});
const systemConfiguration = createSystemConfiguration({
  HttpError, dataDir: config.dataDir,
  isDeveloperEnabled: () => developerService.isDeveloperEnabled(),
  audit: event => audit.add('system.configuration', event)
});
const systemRuntimeTasks = createSystemRuntimeTasks({
  HttpError,
  isDeveloperEnabled: () => developerService.isDeveloperEnabled(),
  audit: event => audit.add('system.runtime', event)
});
const systemFilesystemAccess = createSystemFilesystemAccess({
  HttpError, dataDir: config.dataDir,
  isDeveloperEnabled: () => developerService.isDeveloperEnabled(),
  audit: event => audit.add('system.filesystem', event),
  protectedPaths: [process.cwd(), config.dataDir]
});
registerDeveloperRoutes(app, {
  wrap, service: developerService, systemServices, systemDiagnostics,
  systemConfiguration, systemRuntimeTasks, systemFilesystemAccess
});

const scriptJobs = registerScriptJobs(app, {
  wrap, HttpError, guard, rand, fs, os, spawn, StringDecoder, terminalSessions, stopAppBackends: apps.stopAll
});
registerProcessRoutes(app, {
  wrap, HttpError, SCOPE, terminalSessions, websocketTickets,
  WS_TICKET_MS, MAX_TERMINALS, normIp, jobs: scriptJobs.jobs, crypto
});

app.use('/api', (req, res) => sendError(res, 404, 'endpoint tidak ada', 'err.endpoint_missing'));

app.use((err, req, res, next) => {
  const d = describeErr(err);
  if (d.status >= 500) console.error('[error]', req.method, req.url, err);
  if (res.headersSent) return next(err);
  res.status(d.status).json(errorBody(d));
});

const server = app.listen(PORT, HOST, () => {
  console.log('RHpanel OS ' + config.version + ' jalan di ' + HOST + ':' + PORT + ' | user: ' + config.user.name + ' | scope: ' + config.mode + (config.isFull ? '' : ' (' + SCOPE + ')') + ' | config: ' + (config.confPath || 'default'));
});
const settingsFile = path.join(config.dataDir, 'settings.json');
const getShell = () => {
  try {
    const shell = JSON.parse(fs.readFileSync(settingsFile, 'utf8')).terminal.shell;
    if (typeof shell === 'string' && /^\/[A-Za-z0-9._\/-]{1,120}$/.test(shell)) { fs.accessSync(shell, fs.constants.X_OK); return shell; }
  } catch (error) { /* pakai default */ }
  return '/bin/bash';
};
registerTerminalWebsocket(server, {
  terminalSessions, websocketTickets, normIp, MAX_TERMINALS, SCOPE, isFull: config.isFull, user: config.user, getShell, crypto, pty
});
server.requestTimeout = 0;
server.headersTimeout = 60000;
