'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { HttpError } = require('./lib/errors');
const { tmp } = require('./testkit');
const { createFirewallService } = require('./services/system/firewall/service');
const { rulesetScript } = require('./services/system/firewall/nftables');
const { parseNetwork, normalizePorts, normalizeRule, classifyRisk } = require('./services/system/firewall/validator');

const id = '0123456789abcdef0123456789abcdef';

function fakeAdapter() {
  let current = { exists: false, text: '', supported: true, reason: null };
  const adapter = {
    executable: '/usr/sbin/nft',
    async detect() { return { available: true, provider: 'nftables', version: 'nftables v1.0' }; },
    async table() { return { ...current }; },
    async ensureOwned(expected) {
      if (current.exists && !current.text.includes('comment "RHpanel managed v1"')) {
        throw Object.assign(new Error('conflict'), { code: 'NFT_CONFLICT' });
      }
      const actual = [...current.text.matchAll(/comment "rhpanel:([a-f0-9]{32})"/g)].map(match => match[1]).sort();
      if (current.exists !== (expected.length > 0) || actual.length !== expected.length ||
          actual.some((value, index) => value !== [...expected].sort()[index])) {
        throw Object.assign(new Error('conflict'), { code: 'NFT_CONFLICT' });
      }
      return { ...current };
    },
    async check(script) { assert.match(script, /table inet rhpanel/); },
    async apply(script) {
      if (script.trim() === 'delete table inet rhpanel') {
        current = { exists: false, text: '', supported: true, reason: null };
        return;
      }
      const rules = [...script.matchAll(/comment "rhpanel:([a-f0-9]{32})"/g)].map(match => match[1]);
      current = {
        exists: true, supported: true, reason: null,
        text: 'table inet rhpanel {\n comment "RHpanel managed v1"\n chain input { type filter hook input priority filter; policy accept;\n' +
          rules.map(ruleId => ' comment "rhpanel:' + ruleId + '"\n').join('') +
          ' }\n chain output { type filter hook output priority filter; policy accept; }\n}\n'
      };
    },
    script: rulesetScript,
    deleteScript() { return 'delete table inet rhpanel\n'; }
  };
  return { adapter, get current() { return current; } };
}

function fixture(overrides = {}) {
  const dataDir = overrides.dataDir || tmp();
  const fake = fakeAdapter();
  const serviceOptions = {
    dataDir, panelPort: 9900, HttpError,
    inspect: () => ({ status: 'root', uid: 0, euid: 0, capabilityStatus: 'available', netAdmin: true, reason: null }),
    adapter: fake.adapter,
    startWorker: async () => {},
    run: async (command, args, options) => {
      if (args[0] === 'list') {
        const table = await fake.adapter.table();
        return table.exists ? { code: 0, stdout: table.text, stderr: '' } : { code: 1, stdout: '', stderr: 'No such file or directory' };
      }
      if (args[0] === '--file') {
        await fake.adapter.apply(options.input);
        return { code: 0, stdout: '', stderr: '' };
      }
      throw new Error('unexpected process invocation');
    }
  };
  const service = createFirewallService({ ...serviceOptions, ...overrides });
  const rule = {
    direction: 'inbound', action: 'drop', source: '0.0.0.0/0',
    protocol: 'tcp', destinationPorts: ['22', '80-81'], enabled: true, description: 'test'
  };
  return { service, fake, dataDir, rule, serviceOptions };
}

test('validator accepts IPv4/IPv6 CIDR and rejects malformed addresses and port ranges', () => {
  assert.equal(parseNetwork('203.0.113.1').cidr, '203.0.113.1/32');
  assert.equal(parseNetwork('2001:db8::/64').version, 6);
  assert.equal(parseNetwork('203.0.113.1/33'), null);
  assert.equal(parseNetwork('2001:db8:::1'), null);
  assert.deepEqual(normalizePorts(['22', '80-81']), [{ from: 22, to: 22 }, { from: 80, to: 81 }]);
  assert.equal(normalizePorts(['81-80']), null);
  assert.equal(normalizePorts([0]), null);
});

test('rule schema restricts direction, protocol family, ports, and untrusted descriptions', () => {
  const base = { direction: 'inbound', action: 'drop', source: '203.0.113.1', protocol: 'tcp', destinationPorts: [22] };
  assert.equal(normalizeRule(base, id).rule.id, id);
  assert.equal(normalizeRule({ ...base, source: 'invalid' }, id).error, 'invalid_address');
  assert.equal(normalizeRule({ ...base, protocol: 'icmpv6' }, id).error, 'protocol_family_mismatch');
  assert.equal(normalizeRule({ ...base, destinationPorts: [22], protocol: 'icmp' }, id).error, 'ports_not_allowed');
  assert.equal(normalizeRule({ ...base, description: 'bad\nentry' }, id).error, 'invalid_description');
  assert.equal(normalizeRule({ ...base, protocol: 'raw' }, id).error, 'invalid_protocol');
});

test('risk classification is server-derived and ruleset generation uses only validated fields', () => {
  const normalized = normalizeRule({
    direction: 'inbound', action: 'drop', source: '0.0.0.0/0',
    protocol: 'tcp', destinationPorts: [9900]
  }, id).rule;
  assert.equal(classifyRisk(normalized, { panelPort: 9900 }), 'high');
  const script = rulesetScript([normalized]);
  assert.match(script, /table inet rhpanel/);
  assert.match(script, /ip saddr 0\.0\.0\.0\/0/);
  assert.match(script, /th dport \{ 9900 \} drop comment "rhpanel:0123456789abcdef0123456789abcdef"/);
  assert.doesNotMatch(script, /flush ruleset/);
});

test('developer activation requires root while firewall changes use preview, pending confirmation, and audit', async () => {
  const nonRoot = fixture({ inspect: () => ({ status: 'non_root', netAdmin: false, reason: 'root_required' }) });
  await assert.rejects(nonRoot.service.setDeveloperEnabled(true), error => error.code === 'err.developer_root_required');

  const restrictedRoot = fixture({
    inspect: () => ({ status: 'restricted_root', uid: 0, euid: 0, netAdmin: false, reason: 'net_admin_missing' })
  });
  assert.equal((await restrictedRoot.service.setDeveloperEnabled(true)).enabled, true);
  await assert.rejects(
    restrictedRoot.service.preview('add', { rule: restrictedRoot.rule }),
    error => error.code === 'err.developer_restricted'
  );

  const f = fixture();
  assert.equal((await f.service.setDeveloperEnabled(true)).enabled, true);
  await assert.rejects(f.service.preview('add', { rule: { ...f.rule, source: 'bad; flush ruleset' } }), error => error.code === 'err.firewall_invalid_rule');
  const stale = await f.service.preview('add', { rule: { ...f.rule, description: 'stale preview' } });
  const preview = await f.service.preview('add', { rule: f.rule });
  assert.equal(preview.risk, 'high');
  assert.ok(preview.warnings.includes('management_access_may_be_blocked'));
  assert.ok(preview.warnings.includes('broad_address_match'));
  await assert.rejects(
    f.service.createTransaction('add', { rule: f.rule }),
    error => error.code === 'err.firewall_preview_required'
  );
  await assert.rejects(
    f.service.createTransaction('add', { rule: { ...f.rule, description: 'changed' }, previewId: preview.previewId }),
    error => error.code === 'err.firewall_preview_mismatch'
  );

  const tx = await f.service.createTransaction('add', { rule: f.rule, previewId: preview.previewId });
  assert.equal(tx.status, 'pending');
  assert.equal(f.fake.current.exists, true);
  assert.equal((await f.service.listRules('inbound')).length, 1);
  assert.deepEqual(await f.service.confirmTransaction(tx.id), { id: tx.id, status: 'confirmed' });
  await assert.rejects(
    f.service.createTransaction('add', { rule: f.rule, previewId: preview.previewId }),
    error => error.code === 'err.firewall_preview_required'
  );
  await assert.rejects(
    f.service.createTransaction('add', { rule: { ...f.rule, description: 'stale preview' }, previewId: stale.previewId }),
    error => error.code === 'err.firewall_preview_expired'
  );
  assert.equal((await f.service.transactionStatus(tx.id)).status, 'confirmed');
  assert.ok((await f.service.getFirewallAudit()).some(event => event.result === 'success'));
  assert.equal(fs.statSync(path.join(f.dataDir, 'firewall-state.json')).mode & 0o077, 0);
});

test('explicit rollback restores the previous snapshot and records its result', async () => {
  const f = fixture();
  await f.service.setDeveloperEnabled(true);
  const preview = await f.service.preview('add', { rule: f.rule });
  const tx = await f.service.createTransaction('add', { rule: f.rule, previewId: preview.previewId });
  const result = await f.service.rollbackTransaction(tx.id);
  assert.equal(result.status, 'rolled_back');
  assert.equal(f.fake.current.exists, false);
  assert.equal((await f.service.transactionStatus(tx.id)).status, 'rolled_back');
  assert.ok((await f.service.getFirewallAudit()).some(event => event.result === 'rolled_back'));
});

test('startup recovers an interrupted firewall apply without starting the timer worker', async () => {
  const f = fixture();
  await f.service.setDeveloperEnabled(true);
  const preview = await f.service.preview('add', { rule: f.rule });
  const tx = await f.service.createTransaction('add', { rule: f.rule, previewId: preview.previewId });
  const file = path.join(f.dataDir, 'firewall-transaction.json');
  const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
  stored.status = 'applying';
  fs.writeFileSync(file, JSON.stringify(stored));

  const restarted = createFirewallService({
    ...f.serviceOptions,
    startWorker: async () => { throw new Error('timer worker must not start for interrupted apply'); }
  });
  await restarted.ready();
  assert.equal(f.fake.current.exists, false);
  assert.equal((await restarted.transactionStatus(tx.id)).status, 'rolled_back');
});

test('firewall apply is rolled back when the automatic rollback worker cannot start', async () => {
  const f = fixture({ startWorker: async () => { throw new Error('spawn failed'); } });
  await f.service.setDeveloperEnabled(true);
  const preview = await f.service.preview('add', { rule: f.rule });
  await assert.rejects(
    f.service.createTransaction('add', { rule: f.rule, previewId: preview.previewId }),
    error => error.code === 'err.firewall_worker_unavailable'
  );
  assert.equal(f.fake.current.exists, false);
});
