'use strict';

const net = require('net');

function ipv4Number(value) {
  return value.split('.').reduce((number, part) => (number << 8n) | BigInt(Number(part)), 0n);
}

function ipv6Number(value) {
  let input = value.toLowerCase();
  if (input.includes('.')) {
    const at = input.lastIndexOf(':');
    const tail = input.slice(at + 1).split('.').map(Number);
    if (tail.length !== 4 || tail.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    const high = ((tail[0] << 8) | tail[1]).toString(16);
    const low = ((tail[2] << 8) | tail[3]).toString(16);
    input = input.slice(0, at) + ':' + high + ':' + low;
  }
  const halves = input.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const groups = halves.length === 2 ? [...left, ...Array(8 - left.length - right.length).fill('0'), ...right] : left;
  if (groups.length !== 8 || groups.some(group => !/^[a-f0-9]{1,4}$/.test(group))) return null;
  return groups.reduce((number, group) => (number << 16n) | BigInt('0x' + group), 0n);
}

function parseNetwork(input) {
  if (typeof input !== 'string' || !input || input.trim() !== input || /\s/.test(input)) return null;
  const pieces = input.split('/');
  if (pieces.length > 2) return null;
  const version = net.isIP(pieces[0]);
  if (!version) return null;
  const bits = version === 4 ? 32 : 128;
  if (pieces.length === 2 && !/^\d{1,3}$/.test(pieces[1])) return null;
  const prefix = pieces.length === 2 ? Number(pieces[1]) : bits;
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > bits) return null;
  const value = version === 4 ? ipv4Number(pieces[0]) : ipv6Number(pieces[0]);
  if (value === null) return null;
  return { version, prefix, bits, value, cidr: pieces.length === 2 ? input : input + '/' + bits };
}

function normalizePorts(ports) {
  if (ports === undefined || ports === null) return [];
  if (!Array.isArray(ports) || ports.length > 32) return null;
  const result = [];
  for (const port of ports) {
    let from;
    let to;
    if (Number.isInteger(port)) from = to = port;
    else if (typeof port === 'string') {
      const match = /^(\d{1,5})(?:-(\d{1,5}))?$/.exec(port);
      if (!match) return null;
      from = Number(match[1]);
      to = match[2] ? Number(match[2]) : from;
    } else if (port && typeof port === 'object' && !Array.isArray(port) &&
        Number.isInteger(port.from) && Number.isInteger(port.to)) {
      from = port.from;
      to = port.to;
    } else return null;
    if (from < 1 || to > 65535 || to < from) return null;
    result.push({ from, to });
  }
  const seen = new Set();
  if (result.some(range => { const key = range.from + '-' + range.to; if (seen.has(key)) return true; seen.add(key); return false; })) return null;
  return result.sort((a, b) => a.from - b.from || a.to - b.to);
}

function normalizeRule(input, id) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { error: 'invalid_shape' };
  const direction = input.direction;
  const action = input.action;
  const protocol = input.protocol;
  if (!['inbound', 'outbound'].includes(direction)) return { error: 'invalid_direction' };
  if (!['allow', 'drop'].includes(action)) return { error: 'invalid_action' };
  if (!['tcp', 'udp', 'icmp', 'icmpv6'].includes(protocol)) return { error: 'invalid_protocol' };
  const field = direction === 'inbound' ? 'source' : 'destination';
  const network = parseNetwork(input[field]);
  if (!network) return { error: 'invalid_address' };
  if ((protocol === 'icmp' && network.version !== 4) || (protocol === 'icmpv6' && network.version !== 6)) return { error: 'protocol_family_mismatch' };
  const destinationPorts = normalizePorts(input.destinationPorts);
  if (!destinationPorts) return { error: 'invalid_ports' };
  if (!['tcp', 'udp'].includes(protocol) && destinationPorts.length) return { error: 'ports_not_allowed' };
  const description = input.description === undefined ? '' : input.description;
  if (typeof description !== 'string' || description.length > 160 || /[\u0000-\u001f\u007f]/.test(description)) return { error: 'invalid_description' };
  const enabled = input.enabled === undefined ? true : input.enabled;
  if (typeof enabled !== 'boolean') return { error: 'invalid_enabled' };
  return {
    rule: { id, direction, action, [field]: network.cidr, protocol, destinationPorts, enabled, description: description.trim() },
    network
  };
}

function classifyRisk(rule, { panelPort } = {}) {
  const field = rule.direction === 'inbound' ? 'source' : 'destination';
  const network = parseNetwork(rule[field]);
  const broad = network && (network.version === 4 ? network.prefix < 24 : network.prefix < 64);
  const managementPort = rule.direction === 'inbound' && rule.action === 'drop' &&
    rule.destinationPorts.some(port => (port.from <= 22 && port.to >= 22) || (panelPort && port.from <= panelPort && port.to >= panelPort));
  if (broad || managementPort) return 'high';
  if (rule.protocol === 'tcp' || rule.protocol === 'udp') return 'medium';
  return 'low';
}

module.exports = { parseNetwork, normalizePorts, normalizeRule, classifyRisk };
