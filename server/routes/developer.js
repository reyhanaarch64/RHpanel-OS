'use strict';

const { systemInfo } = require('../services/system/info');

function registerDeveloperRoutes(app, {
  wrap, service, systemServices, systemDiagnostics, systemConfiguration,
  systemRuntimeTasks, systemFilesystemAccess, getSystemInfo = systemInfo
}) {
  app.get('/api/system/info', wrap(async (req, res) => {
    res.json(getSystemInfo());
  }));

  app.get('/api/developer/status', wrap(async (req, res) => {
    res.json(await service.developerStatus());
  }));
  app.put('/api/developer/status', wrap(async (req, res) => {
    res.json(await service.setDeveloperEnabled((req.body || {}).enabled));
  }));

  app.get('/api/developer/firewall/status', wrap(async (req, res) => {
    res.json(await service.firewallStatus());
  }));
  app.get('/api/developer/firewall/rules', wrap(async (req, res) => {
    res.json({ rules: await service.listRules(req.query.direction || null) });
  }));
  app.post('/api/developer/firewall/rules/preview', wrap(async (req, res) => {
    const body = req.body || {};
    res.json(await service.preview(body.action, body));
  }));
  app.post('/api/developer/firewall/transactions', wrap(async (req, res) => {
    const body = req.body || {};
    res.status(202).json(await service.createTransaction(body.action, body));
  }));
  app.get('/api/developer/firewall/transactions/:id', wrap(async (req, res) => {
    res.json(await service.transactionStatus(req.params.id));
  }));
  app.post('/api/developer/firewall/transactions/:id/confirm', wrap(async (req, res) => {
    res.json(await service.confirmTransaction(req.params.id));
  }));
  app.post('/api/developer/firewall/transactions/:id/rollback', wrap(async (req, res) => {
    res.json(await service.rollbackTransaction(req.params.id));
  }));
  app.delete('/api/developer/firewall/rules/:id', wrap(async (req, res) => {
    res.status(202).json(await service.createTransaction('delete', {
      id: req.params.id, previewId: (req.body || {}).previewId
    }));
  }));
  app.get('/api/developer/firewall/audit', wrap(async (req, res) => {
    res.json({ items: await service.getFirewallAudit() });
  }));

  app.get('/api/developer/services/status', wrap(async (req, res) => {
    res.json(await systemServices.status());
  }));
  app.get('/api/developer/services', wrap(async (req, res) => {
    res.json(await systemServices.list(req.query.q || ''));
  }));
  app.get('/api/developer/services/:unit/logs', wrap(async (req, res) => {
    res.json(await systemServices.logs(req.params.unit, Number(req.query.lines) || 100));
  }));
  app.get('/api/developer/services/:unit', wrap(async (req, res) => {
    res.json(await systemServices.detail(req.params.unit));
  }));
  app.post('/api/developer/services/:unit/action', wrap(async (req, res) => {
    const body = req.body || {};
    res.json(await systemServices.action(req.params.unit, body.action, body.confirmation));
  }));
  app.post('/api/developer/services/daemon-reload', wrap(async (req, res) => {
    res.json(await systemServices.daemonReload());
  }));
  app.post('/api/developer/services/custom/preview', wrap(async (req, res) => {
    res.json(await systemServices.previewCustomUnit(req.body || {}));
  }));
  app.post('/api/developer/services/custom', wrap(async (req, res) => {
    res.status(201).json(await systemServices.createCustomUnit((req.body || {}).previewId));
  }));

  app.get('/api/developer/diagnostics/status', wrap(async (req, res) => {
    res.json(await systemDiagnostics.status());
  }));
  app.get('/api/developer/diagnostics', wrap(async (req, res) => {
    res.json(await systemDiagnostics.overview());
  }));
  app.get('/api/developer/diagnostics/logs', wrap(async (req, res) => {
    res.json(await systemDiagnostics.logs(req.query.source || '', req.query.lines));
  }));

  app.get('/api/developer/configuration/status', wrap(async (req, res) => {
    res.json(await systemConfiguration.status());
  }));
  app.get('/api/developer/configuration', wrap(async (req, res) => {
    res.json(await systemConfiguration.overview());
  }));
  app.get('/api/developer/configuration/backups', wrap(async (req, res) => {
    res.json({ items: await systemConfiguration.listBackups() });
  }));
  app.post('/api/developer/configuration/sysctl/preview', wrap(async (req, res) => {
    res.json(await systemConfiguration.previewSysctl(req.body || {}));
  }));
  app.post('/api/developer/configuration/sysctl', wrap(async (req, res) => {
    res.json(await systemConfiguration.applySysctl((req.body || {}).previewId));
  }));
  app.post('/api/developer/configuration/limits/preview', wrap(async (req, res) => {
    res.json(await systemConfiguration.previewLimits(req.body || {}));
  }));
  app.post('/api/developer/configuration/limits', wrap(async (req, res) => {
    res.json(await systemConfiguration.applyLimits((req.body || {}).previewId));
  }));
  app.post('/api/developer/configuration/hostname/preview', wrap(async (req, res) => {
    res.json(await systemConfiguration.previewHostname(req.body || {}));
  }));
  app.post('/api/developer/configuration/hostname', wrap(async (req, res) => {
    res.json(await systemConfiguration.applyHostname((req.body || {}).previewId));
  }));
  app.post('/api/developer/configuration/timezone/preview', wrap(async (req, res) => {
    res.json(await systemConfiguration.previewTimezone(req.body || {}));
  }));
  app.post('/api/developer/configuration/timezone', wrap(async (req, res) => {
    res.json(await systemConfiguration.applyTimezone((req.body || {}).previewId));
  }));
  app.post('/api/developer/configuration/swap/preview', wrap(async (req, res) => {
    res.json(await systemConfiguration.previewSwap(req.body || {}));
  }));
  app.post('/api/developer/configuration/swap', wrap(async (req, res) => {
    res.json(await systemConfiguration.applySwap((req.body || {}).previewId));
  }));
  app.post('/api/developer/configuration/rollback', wrap(async (req, res) => {
    res.json(await systemConfiguration.rollback((req.body || {}).backupId));
  }));

  app.get('/api/developer/runtime/status', wrap(async (req, res) => {
    res.json(await systemRuntimeTasks.status());
  }));
  app.get('/api/developer/runtime', wrap(async (req, res) => {
    res.json(await systemRuntimeTasks.overview());
  }));
  app.get('/api/developer/runtime/cron', wrap(async (req, res) => {
    res.json(await systemRuntimeTasks.cronList());
  }));
  app.post('/api/developer/runtime/cron/preview', wrap(async (req, res) => {
    res.json(await systemRuntimeTasks.previewCron(req.body || {}));
  }));
  app.post('/api/developer/runtime/cron/apply', wrap(async (req, res) => {
    res.json(await systemRuntimeTasks.applyCron(req.body || {}));
  }));

  app.get('/api/developer/filesystem/status', wrap(async (req, res) => {
    res.json(await systemFilesystemAccess.status());
  }));
  app.get('/api/developer/filesystem', wrap(async (req, res) => {
    res.json(await systemFilesystemAccess.overview());
  }));
  app.get('/api/developer/filesystem/permissions', wrap(async (req, res) => {
    res.json(await systemFilesystemAccess.inspectPermissions(req.query.path || ''));
  }));
  app.get('/api/developer/filesystem/backups', wrap(async (req, res) => {
    res.json({ items: await systemFilesystemAccess.listBackups() });
  }));
  app.post('/api/developer/filesystem/mount/preview', wrap(async (req, res) => {
    res.json(await systemFilesystemAccess.previewMount(req.body || {}));
  }));
  app.post('/api/developer/filesystem/mount/apply', wrap(async (req, res) => {
    res.json(await systemFilesystemAccess.applyMount(req.body || {}));
  }));
  app.post('/api/developer/filesystem/mount/rollback/preview', wrap(async (req, res) => {
    res.json(await systemFilesystemAccess.previewMountRollback(req.body || {}));
  }));
  app.post('/api/developer/filesystem/acl/preview', wrap(async (req, res) => {
    res.json(await systemFilesystemAccess.previewAcl(req.body || {}));
  }));
  app.post('/api/developer/filesystem/acl/rollback/preview', wrap(async (req, res) => {
    res.json(await systemFilesystemAccess.previewAclRollback(req.body || {}));
  }));
  app.post('/api/developer/filesystem/acl/apply', wrap(async (req, res) => {
    res.json(await systemFilesystemAccess.applyAcl(req.body || {}));
  }));
}

module.exports = registerDeveloperRoutes;
