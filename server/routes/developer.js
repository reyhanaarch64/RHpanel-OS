'use strict';

const { systemInfo } = require('../services/system/info');

function registerDeveloperRoutes(app, { wrap, service, getSystemInfo = systemInfo }) {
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
}

module.exports = registerDeveloperRoutes;
