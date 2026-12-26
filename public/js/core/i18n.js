'use strict';

// sistem bahasa RHpanel OS: hanya untuk UI sistem dan aplikasi bawaan.
// file bahasa: /lang/<kode>.lang (key = value), daftar: /lang/list.json
(function (root) {
  const STORE = 'rhpanel_lang';
  const FALLBACK = 'en_US';
  const DEFAULT = 'id_ID';
  let dict = {};
  let base = {};
  let current = DEFAULT;
  let list = {};
  const warned = new Set();
  const listeners = [];

  function parseLang(text) {
    const out = {};
    String(text).replace(/^\uFEFF/, '').split(/\r?\n/).forEach(raw => {
      const line = raw.trim();
      if (!line || line.startsWith('#')) return;
      const eq = line.indexOf('=');
      if (eq <= 0) return;
      const key = line.slice(0, eq).trim();
      if (!/^[A-Za-z0-9_.-]+$/.test(key)) return;
      out[key] = line.slice(eq + 1).trim().replace(/\\n/g, '\n');
    });
    return out;
  }

  function format(text, params) {
    if (!params) return text;
    return text.replace(/\{(\w+)\}/g, (match, name) => (name in params ? String(params[name]) : match));
  }

  function lookup(key) {
    if (Object.prototype.hasOwnProperty.call(dict, key)) return dict[key];
    if (Object.prototype.hasOwnProperty.call(base, key)) return base[key];
    return undefined;
  }

  // terjemahan; key hilang dicatat sekali di console lalu mengembalikan key mentah
  function tr(key, params) {
    const value = lookup(key);
    if (value === undefined) {
      if (!warned.has(key)) { warned.add(key); if (root.console) console.warn('[i18n] key hilang:', key); }
      return key;
    }
    return format(value, params);
  }

  // plural sederhana: key.one / key.other
  function plural(key, n, params) {
    return tr(key + (n === 1 ? '.one' : '.other'), Object.assign({ n }, params));
  }

  // teks error dari server ({error, code, params}); fallback ke pesan mentah
  function errText(err) {
    if (err && err.code) {
      const value = lookup(err.code);
      if (value !== undefined) return format(value, err.params);
    }
    return (err && err.message) || tr('err.generic');
  }

  async function fetchLang(code) {
    const response = await fetch('/lang/' + encodeURIComponent(code) + '.lang', { cache: 'no-cache' });
    if (!response.ok) throw new Error('lang ' + code + ' ' + response.status);
    return parseLang(await response.text());
  }

  function apply(scope) {
    const rootNode = scope || root.document;
    if (!rootNode || !rootNode.querySelectorAll) return;
    rootNode.querySelectorAll('[data-i18n]').forEach(node => { node.textContent = tr(node.getAttribute('data-i18n')); });
    [['placeholder', 'data-i18n-placeholder'], ['title', 'data-i18n-title'], ['aria-label', 'data-i18n-aria']].forEach(pair => {
      rootNode.querySelectorAll('[' + pair[1] + ']').forEach(node => node.setAttribute(pair[0], tr(node.getAttribute(pair[1]))));
    });
  }

  function detect() {
    try { const saved = root.localStorage.getItem(STORE); if (saved) return saved; } catch (e) { /* abaikan */ }
    const nav = String((root.navigator && root.navigator.language) || '').toLowerCase();
    if (nav.startsWith('en')) return 'en_US';
    return DEFAULT;
  }

  async function setLanguage(code, persist) {
    let next = {};
    try { next = await fetchLang(code); }
    catch (e) { if (code !== DEFAULT) return setLanguage(DEFAULT, false); }
    dict = next;
    current = code;
    if (persist) { try { root.localStorage.setItem(STORE, code); } catch (e) { /* abaikan */ } }
    if (root.document) {
      root.document.documentElement.lang = code.split('_')[0];
      apply();
    }
    listeners.forEach(fn => { try { fn(code); } catch (e) { /* abaikan */ } });
    return code;
  }

  async function init() {
    try { base = await fetchLang(FALLBACK); } catch (e) { base = {}; }
    try { list = await (await fetch('/lang/list.json', { cache: 'no-cache' })).json(); } catch (e) { list = {}; }
    const wanted = detect();
    await setLanguage(Object.keys(list).some(f => f === wanted + '.lang') || !Object.keys(list).length ? wanted : DEFAULT, false);
  }

  const api = {
    tr, plural, errText, apply, init, parseLang, format,
    setLanguage: code => setLanguage(code, true),
    current: () => current,
    list: () => Object.keys(list).map(file => ({ code: file.replace(/\.lang$/, ''), name: list[file] })),
    onChange: fn => listeners.push(fn),
    ready: null
  };
  root.I18N = api;
  root.tr = tr;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
