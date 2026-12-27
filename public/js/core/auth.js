'use strict';

let LOGIN_METHOD = 'token';
let LOGIN_PATTERN = null;
let LOGIN_READY = false;
let LOGIN_LOADING = null;

function createPatternPad(parent) {
  const root = h('div', 'auth-pattern');
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 300 300');
  const line = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
  svg.append(line);
  const grid = h('div', 'auth-pattern-grid');
  const buttons = new Map();
  const selected = [];
  let drawing = false;
  const value = () => selected.join('');
  const clear = () => {
    selected.length = 0;
    buttons.forEach(button => button.classList.remove('selected'));
    line.setAttribute('points', '');
  };
  const addOne = key => {
    if (selected.includes(key)) return;
    selected.push(key);
    buttons.get(key).classList.add('selected');
  };
  const add = n => {
    const key = String(n);
    const prev = selected.length ? Number(selected[selected.length - 1]) - 1 : -1;
    const next = Number(key) - 1;
    if (prev >= 0) {
      const dr = Math.floor(next / 3) - Math.floor(prev / 3);
      const dc = next % 3 - prev % 3;
      const gcd = (a, b) => b ? gcd(b, a % b) : Math.abs(a);
      const steps = gcd(Math.abs(dr), Math.abs(dc));
      if (steps > 1) for (let i = 1; i < steps; i++) {
        const intermediate = (Math.floor(prev / 3) + dr / steps * i) * 3 + prev % 3 + dc / steps * i;
        addOne(String(intermediate + 1));
      }
    }
    addOne(key);
    const points = selected.map(v => {
      const i = Number(v) - 1;
      return (i % 3 * 100 + 50) + ',' + (Math.floor(i / 3) * 100 + 50);
    }).join(' ');
    line.setAttribute('points', points);
  };
  for (let n = 1; n <= 9; n++) {
    const button = h('button', 'auth-pattern-dot');
    button.type = 'button';
    button.dataset.node = String(n);
    button.setAttribute('aria-label', String(n));
    button.addEventListener('pointerdown', event => event.preventDefault());
    button.addEventListener('click', event => { if (event.detail === 0) add(n); });
    buttons.set(String(n), button);
    grid.append(button);
  }
  root.addEventListener('pointerdown', event => {
    const target = document.elementFromPoint(event.clientX, event.clientY);
    const button = target && target.closest('[data-node]');
    if (!button || !root.contains(button)) return;
    clear();
    drawing = true;
    add(button.dataset.node);
    event.preventDefault();
  });
  root.addEventListener('pointermove', event => {
    if (!drawing) return;
    const target = document.elementFromPoint(event.clientX, event.clientY);
    const button = target && target.closest('[data-node]');
    if (button && root.contains(button)) add(button.dataset.node);
  });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach(type => root.addEventListener(type, () => { drawing = false; }));
  root.append(svg, grid);
  if (parent) parent.replaceChildren(root);
  return { root, value, clear };
}

function patternPrompt(title, msg, okLabel) {
  const pad = createPatternPad();
  return dialog({
    title, msg, extra: pad.root, getValue: pad.value, cancelVal: null,
    buttons: [
      { label: tr('common.batal'), val: null },
      { label: okLabel || tr('common.lanjut'), val: OK, cls: 'b' }
    ]
  });
}

function credentialPrompt(method, title, msg, okLabel) {
  if (method === 'pattern') return patternPrompt(title, msg, okLabel);
  return promptD(title, msg, '', okLabel || tr('common.lanjut'), false, {
    inputType: 'password',
    inputMode: method === 'pin' ? 'numeric' : 'text',
    maxLength: method === 'pin' ? 12 : 256
  });
}

async function initLoginScreen() {
  if (LOGIN_READY) return;
  if (LOGIN_LOADING) return LOGIN_LOADING;
  LOGIN_LOADING = (async () => {
    try {
      const response = await fetch('/api/auth/info', { credentials: 'same-origin' });
      if (response.ok) {
        const info = await response.json();
        if (['token', 'pattern', 'pin'].includes(info.method)) LOGIN_METHOD = info.method;
      }
    } catch (error) { /* tampilkan login token kalau endpoint belum tersedia */ }

    const field = $('#lgSecretField');
    const input = $('#lgToken');
    const patternHost = $('#lgPatternHost');
    $('#lgSub').textContent = tr('auth.prompt_' + LOGIN_METHOD);
    field.classList.toggle('hidden', LOGIN_METHOD === 'pattern');
    patternHost.classList.toggle('hidden', LOGIN_METHOD !== 'pattern');
    input.inputMode = LOGIN_METHOD === 'pin' ? 'numeric' : 'text';
    input.maxLength = LOGIN_METHOD === 'pin' ? 12 : 256;
    input.autocomplete = LOGIN_METHOD === 'token' ? 'current-password' : 'off';
    input.placeholder = LOGIN_METHOD === 'pin' ? tr('auth.pin') : tr('ui.token');
    input.disabled = false;
    $('#lgBtn').disabled = false;
    if (LOGIN_METHOD === 'pattern') LOGIN_PATTERN = createPatternPad(patternHost);
    LOGIN_READY = true;

    try {
      const response = await fetch('/login-wallpaper', { credentials: 'same-origin' });
      if (response.ok) {
        const url = URL.createObjectURL(await response.blob());
        const wallpaper = $('#lgWallpaper');
        wallpaper.style.backgroundImage = 'url("' + url + '")';
        wallpaper.classList.add('on');
      }
    } catch (error) { /* pakai latar polos */ }
  })();
  try { await LOGIN_LOADING; }
  finally { LOGIN_LOADING = null; }
}

function showLogin(msg) {
  $('#app').classList.add('hidden');
  $('#login').classList.remove('hidden');
  $('#lgErr').textContent = msg || '';
  $('#lgToken').value = '';
  if (LOGIN_PATTERN) LOGIN_PATTERN.clear();
  initLoginScreen().catch(error => { $('#lgErr').textContent = error.message; });
}
function showApp() {
  $('#login').classList.add('hidden');
  $('#app').classList.remove('hidden');
}
async function doLogin(credentialOverride) {
  const credential = typeof credentialOverride === 'string'
    ? credentialOverride
    : (LOGIN_METHOD === 'pattern' ? (LOGIN_PATTERN ? LOGIN_PATTERN.value() : '') : $('#lgToken').value.trim());
  if (!credential) return;
  if (LOGIN_METHOD === 'pin' && !/^\d{6,12}$/.test(credential)) {
    $('#lgErr').textContent = tr('auth.setup_pin');
    return;
  }
  if (LOGIN_METHOD === 'pattern' && (!/^[1-9]{5,9}$/.test(credential) || new Set(credential).size !== credential.length)) {
    $('#lgErr').textContent = tr('auth.setup_pattern');
    return;
  }
  $('#lgErr').textContent = '';
  busy(1);
  try {
    const response = await fetch('/api/auth/login', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ method: LOGIN_METHOD, credential })
    });
    let result = {};
    try { result = await response.json(); } catch (error) { /* tampilkan status HTTP */ }
    if (!response.ok) {
      const error = new Error(result.error || tr('common.http_error', { status: response.status }));
      error.status = response.status;
      error.code = result.code;
      error.params = result.params;
      throw error;
    }
    S.session = 'active';
    const d = await api('GET', '/ping', undefined, { quiet: true });
    LS.del('vpsacc_token');
    S.sys = d;
    S.scope = d.scope;
    S.home = d.home || d.scope;
    showApp();
    startAt(S.home);
    loadInstalledOSApps();
  } catch (e) {
    S.session = '';
    if (e.code) $('#lgErr').textContent = I18N.errText(e);
    else $('#lgErr').textContent = e.status === 401 ? tr('err.token_wrong') : e.message;
    if (LOGIN_PATTERN) LOGIN_PATTERN.clear();
    $('#lgToken').value = '';
  } finally {
    busy(-1);
  }
}
async function doLogout(msg) {
  try {
    const response = await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
    if (!response.ok) throw new Error('HTTP ' + response.status);
  } catch (error) {
    toast(tr('auth.logout_failed'), 'err');
    return;
  }
  $('#osNavigation').classList.add('hidden');
  S.session = '';
  LS.del('vpsacc_token');
  S.path = '';
  S.items = [];
  S.clip = null;
  if (processPollTimer) { clearInterval(processPollTimer); processPollTimer = null; }
  webTerminals.forEach(t => {
    try { t.ws.close(1000, 'logout'); } catch (e) { /* abaikan */ }
    try { t.term.dispose(); } catch (e) { /* abaikan */ }
    try { t.host.remove(); } catch (e) { /* abaikan */ }
  });
  webTerminals.length = 0;
  activeWebTerminalId = null;
  termModifiers = { ctrl: false, alt: false };
  closeAllOv();
  killAllInstances();
  showLogin(msg);
}
