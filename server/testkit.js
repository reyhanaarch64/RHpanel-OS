'use strict';

// alat bantu tes: app express tiruan yang mencatat route lalu memanggil handler langsung
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { describeErr } = require('./lib/errors');

function fakeApp() {
  const routes = [];
  const add = method => (route, ...handlers) => {
    const handler = handlers[handlers.length - 1];
    (Array.isArray(route) ? route : [route]).forEach(item => routes.push({ method, route: item, handler }));
  };
  const app = { get: add('GET'), post: add('POST'), put: add('PUT'), delete: add('DELETE'), options: add('OPTIONS') };
  app.call = async (method, url, req = {}) => {
    const [pathname, queryString] = url.split('?');
    const match = routes.find(r => {
      if (r.method !== method) return false;
      const a = r.route.split('/');
      const b = pathname.split('/');
      if (a[a.length - 1] === '*') return b.length >= a.length && a.slice(0, -1).every((seg, i) => seg.startsWith(':') || seg === b[i]);
      return a.length === b.length && a.every((seg, i) => seg.startsWith(':') || seg === b[i]);
    });
    assert.ok(match, 'route tidak ada: ' + method + ' ' + url);
    const params = {};
    match.route.split('/').forEach((seg, i) => {
      if (seg.startsWith(':')) params[seg.slice(1)] = pathname.split('/')[i];
      else if (seg === '*') params[0] = pathname.split('/').slice(i).join('/');
    });
    const out = { status: 200, headers: {}, body: undefined };
    const res = {
      status(code) { out.status = code; return this; }, json(value) { out.body = value; return this; },
      set(a, b) { if (typeof a === 'object') Object.assign(out.headers, a); else out.headers[a] = b; return this; },
      type() { return this; }, removeHeader() {}, send(value) { out.body = value; return this; },
      sendFile(file) { out.file = file; return this; }, end() { return this; }
    };
    const headers = req.headers || {};
    const request = {
      params, query: Object.fromEntries(new URLSearchParams(queryString || '')), body: req.body, headers,
      protocol: req.protocol || 'http', originalUrl: url,
      get(name) { return headers[name.toLowerCase()] || headers[name] || undefined; }
    };
    try { await match.handler(request, res, err => { throw err; }); } catch (error) {
      const d = describeErr(error);
      return { status: d.status, body: { error: d.msg, code: d.code, params: d.params } };
    }
    return out;
  };
  return app;
}

const tmp = () => {
  const base = path.join(__dirname, '..', '.test-tmp');
  fs.mkdirSync(base, { recursive: true });
  return fs.mkdtempSync(path.join(base, 'routes-'));
};
process.on('exit', () => fs.rmSync(path.join(__dirname, '..', '.test-tmp'), { recursive: true, force: true }));


module.exports = { fakeApp, tmp };
