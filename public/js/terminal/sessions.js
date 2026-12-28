'use strict';

// Terminal emulator xterm.js dengan satu PTY dan satu WebSocket per session.
const webTerminals = [];
let activeWebTerminalId = null;
let terminalSequence = 0;
let termModifiers = { ctrl: false, alt: false };
let processData = [];
let processSnapshot = null;
let processFilter = 'all';
let processPollTimer = null;
let processLoading = false;

function activeWebTerminal() {
  return webTerminals.find(t => t.localId === activeWebTerminalId) || null;
}
function terminalStatus(text) { $('#termStatus').textContent = text; }
function updateTerminalTabs() {
  const box = $('#termSessions');
  box.textContent = '';
  webTerminals.forEach(t => {
    const b = h('button', 'term-session' + (t.localId === activeWebTerminalId ? ' active' : ''), t.label);
    b.type = 'button';
    b.title = t.status;
    b.onclick = () => activateWebTerminal(t.localId);
    box.append(b);
  });
  const current = activeWebTerminal();
  $('#termClose').disabled = !current;
  if (!current) terminalStatus(tr('term.no_session'));
}
let termFontSize = Math.max(8, Math.min(28, parseInt(LS.get('vpsacc_term_fs', '13'), 10) || 13));
function setTerminalFontSize(size, announce) {
  size = Math.round(Math.max(8, Math.min(28, Number(size) || 13)));
  const changed = size !== termFontSize;
  termFontSize = size;
  LS.set('vpsacc_term_fs', String(size));
  webTerminals.forEach(t => {
    try { t.term.options.fontSize = size; } catch (e) {}
  });
  fitActiveWebTerminal();
  if (announce) {
    const t = activeWebTerminal();
    if (t) {
      const cols = t.term ? t.term.cols : '?';
      const rows = t.term ? t.term.rows : '?';
      terminalStatus(size + 'px · grid ' + cols + '×' + rows);
      clearTimeout(setTerminalFontSize._tm);
      setTerminalFontSize._tm = setTimeout(() => {
        if (activeWebTerminal() === t) terminalStatus(t.status);
      }, 1400);
    }
  }
  return changed;
}
function bindTerminalZoom() {
  const el = $('#termXterm');
  if (!el || el._zoomBound) return;
  el._zoomBound = true;
  let pinching = false;
  let startDist = 0;
  let startSize = termFontSize;
  const distOf = touches => {
    const dx = touches[0].clientX - touches[1].clientX;
    const dy = touches[0].clientY - touches[1].clientY;
    return Math.hypot(dx, dy) || 1;
  };
  el.addEventListener('touchstart', e => {
    if (e.touches.length === 2) {
      pinching = true;
      startDist = distOf(e.touches);
      startSize = termFontSize;
    }
  }, { passive: true });
  el.addEventListener('touchmove', e => {
    if (!pinching || e.touches.length !== 2) return;
    e.preventDefault();
    const scale = distOf(e.touches) / startDist;
    // step 0.5-ish via round; rasio sel berubah lewat fontSize + fit
    const next = Math.round(startSize * scale);
    if (next !== termFontSize) setTerminalFontSize(next, true);
  }, { passive: false });
  const endPinch = e => {
    if (e.touches.length < 2) pinching = false;
  };
  el.addEventListener('touchend', endPinch);
  el.addEventListener('touchcancel', endPinch);
  // desktop: ctrl + scroll
  el.addEventListener('wheel', e => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    setTerminalFontSize(termFontSize + (e.deltaY < 0 ? 1 : -1), true);
  }, { passive: false });
}
function fitActiveWebTerminal() {
  const t = activeWebTerminal();
  if (!t || S.view !== 'terminal') return;
  requestAnimationFrame(() => {
    try {
      t.fit.fit();
      if (t.ws && t.ws.readyState === WebSocket.OPEN && t.term) {
        const cols = t.term.cols;
        const rows = t.term.rows;
        if (cols > 0 && rows > 0 && (t._lastCols !== cols || t._lastRows !== rows)) {
          t._lastCols = cols;
          t._lastRows = rows;
          try { t.ws.send(JSON.stringify({ type: 'resize', cols, rows })); } catch (e) {}
        }
      }
    } catch (e) { /* terminal belum memiliki ukuran */ }
  });
}
function activateWebTerminal(localId) {
  activeWebTerminalId = localId;
  termModifiers = { ctrl: false, alt: false };
  document.querySelectorAll('.term-key.modifier').forEach(b => b.classList.remove('on'));
  const active = activeWebTerminal();
  webTerminals.forEach(t => { t.host.classList.toggle('active', t === active); });
  updateTerminalTabs();
  if (active) terminalStatus(active.status);
  updateTerminalSelectionBar(active);
  fitActiveWebTerminal();
}
function setTerminalStatus(t, text) {
  t.status = text;
  if (t.localId === activeWebTerminalId) terminalStatus(text);
  updateTerminalTabs();
}
function sendTerminalInput(data, applyModifiers = true) {
  const t = activeWebTerminal();
  if (!t || !t.ws || t.ws.readyState !== WebSocket.OPEN || !t.ready) return;
  if (typeof data !== 'string' || !data.length) return;
  let payload = data;
  if (applyModifiers && (termModifiers.ctrl || termModifiers.alt)) {
    const first = data.charAt(0);
    let out = '';
    if (termModifiers.alt) out += String.fromCharCode(27);
    if (termModifiers.ctrl) {
      const lower = first.toLowerCase().charCodeAt(0);
      let code = first.charCodeAt(0);
      if (lower >= 97 && lower <= 122) code = lower - 96;
      else if (first === ' ' || first === '@') code = 0;
      else if (first === '[' || first === '{') code = 27;
      else if (first === '\\' || first === '|') code = 28;
      else if (first === ']' || first === '}') code = 29;
      else if (first === '^' || first === '~') code = 30;
      else if (first === '_') code = 31;
      else if (first === '?') code = 127;
      out += String.fromCharCode(code);
      if (data.length > 1) out += data.slice(1);
    } else {
      out += data;
    }
    payload = out;
    termModifiers.ctrl = false;
    termModifiers.alt = false;
    document.querySelectorAll('.term-key.modifier').forEach(b => b.classList.remove('on'));
  }
  try {
    for (let i = 0; i < payload.length; i += 4096) t.ws.send(JSON.stringify({ type: 'input', data: payload.slice(i, i + 4096) }));
  } catch (e) { /* koneksi putus */ }
}
function terminalKey(key) {
  if (key === 'CTRL' || key === 'ALT') {
    const k = key.toLowerCase();
    termModifiers[k] = !termModifiers[k];
    const b = $('#termKeys').querySelector('[data-key="' + key + '"]');
    if (b) b.classList.toggle('on', termModifiers[k]);
    const t = activeWebTerminal();
    if (t) try { t.term.focus(); } catch (e) {}
    return;
  }
  const ESC = String.fromCharCode(27);
  const keys = {
    ESC: ESC,
    TAB: String.fromCharCode(9),
    HOME: ESC + '[H',
    END: ESC + '[F',
    PGUP: ESC + '[5~',
    PGDN: ESC + '[6~',
    UP: ESC + '[A',
    DOWN: ESC + '[B',
    RIGHT: ESC + '[C',
    LEFT: ESC + '[D',
    'C-X': String.fromCharCode(24),
    'C-O': String.fromCharCode(15),
    'C-W': String.fromCharCode(23),
    'C-G': String.fromCharCode(7),
    'C-C': String.fromCharCode(3),
    'C-D': String.fromCharCode(4),
    'C-Z': String.fromCharCode(26),
    'C-L': String.fromCharCode(12),
    'C-R': String.fromCharCode(18),
    'C-U': String.fromCharCode(21),
    'C-K': String.fromCharCode(11),
    'C-Y': String.fromCharCode(25),
    F1: ESC + 'OP', F2: ESC + 'OQ', F3: ESC + 'OR', F4: ESC + 'OS',
    F5: ESC + '[15~', F6: ESC + '[17~', F7: ESC + '[18~', F8: ESC + '[19~',
    F9: ESC + '[20~', F10: ESC + '[21~', F11: ESC + '[23~', F12: ESC + '[24~'
  };
  if (keys[key] !== undefined) sendTerminalInput(keys[key]);
  const t = activeWebTerminal();
  if (t) try { t.term.focus(); } catch (e) {}
}

const TERMINAL_KEY_LABELS = {
  ESC: 'esc', TAB: 'tab', CTRL: 'ctrl', ALT: 'alt', HOME: 'home', END: 'end',
  PGUP: 'pgup', PGDN: 'pgdn', UP: '↑', DOWN: '↓', LEFT: '←', RIGHT: '→'
};
const TERMINAL_KEYBAR_FALLBACK = {
  rows: [
    ['ESC', '@slash', '@minus', 'HOME', 'UP', 'END', 'PGUP'],
    ['TAB', 'CTRL', 'ALT', 'LEFT', 'DOWN', 'RIGHT', 'PGDN']
  ],
  buttons: {
    slash: { label: '/', action: 'text', value: '/' },
    minus: { label: '-', action: 'text', value: '-' }
  },
  macros: {}
};
let terminalExtraKeysConfig = null;
let terminalExtraKeysText = '';
let terminalExtraKeysLoadError = '';
let terminalExtraKeysLoaded = false;
let terminalExtraKeysLoading = null;
let terminalExtraKeysErrorShown = false;

async function loadTerminalExtraKeys(force = false) {
  if (!force && terminalExtraKeysLoaded) return terminalExtraKeysConfig;
  if (!force && terminalExtraKeysLoading) return terminalExtraKeysLoading;
  terminalExtraKeysLoading = (async () => {
    try {
      const result = await api('GET', '/terminal/config', undefined, { quiet: true });
      terminalExtraKeysText = typeof result.text === 'string' ? result.text : '';
      terminalExtraKeysLoadError = result.error || '';
      terminalExtraKeysConfig = result.config || null;
    } catch (error) {
      terminalExtraKeysText = '';
      terminalExtraKeysLoadError = error.message || tr('common.failed');
      terminalExtraKeysConfig = null;
    }
    terminalExtraKeysLoaded = true;
    renderTerminalKeybar();
    return terminalExtraKeysConfig;
  })();
  try { return await terminalExtraKeysLoading; }
  finally { terminalExtraKeysLoading = null; }
}

async function saveTerminalExtraKeys(payload) {
  const result = await api('PUT', '/terminal/config', payload);
  terminalExtraKeysText = result.text;
  terminalExtraKeysConfig = result.config;
  terminalExtraKeysLoadError = '';
  terminalExtraKeysLoaded = true;
  terminalExtraKeysErrorShown = false;
  renderTerminalKeybar();
  return result;
}

function terminalKeybarItems(config) {
  return config.rows.map(row => row.map(ref => {
    if (ref.startsWith('@')) {
      const id = ref.slice(1);
      const button = config.buttons[id];
      return {
        ...button, id, value: button.action === 'macro' ? config.macros[button.macro] : button.value,
        type: button.action === 'key' ? 'key' : button.action === 'text' ? 'text' :
          button.action === 'macro' ? 'macro' : button.action
      };
    }
    return { label: TERMINAL_KEY_LABELS[ref] || ref.toLowerCase(), type: 'key', value: ref };
  }));
}

function renderTerminalKeybar() {
  const box = $('#termKeys');
  if (!box) return;
  box.setAttribute('aria-label', tr('settings.terminal_keybar'));
  box.textContent = '';
  if (!terminalExtraKeysLoaded && !terminalExtraKeysLoading) loadTerminalExtraKeys();
  if (terminalExtraKeysLoadError && !terminalExtraKeysErrorShown && S.view === 'terminal') {
    terminalExtraKeysErrorShown = true;
    toast(tr('settings.terminal_config_load_error', { error: terminalExtraKeysLoadError }), 'err');
  }
  const rows = terminalKeybarItems(terminalExtraKeysConfig || TERMINAL_KEYBAR_FALLBACK);
  rows.slice(0, 2).forEach((items, index) => {
    const row = h('div', 'term-key-row');
    row.dataset.row = String(index);
    (Array.isArray(items) ? items : []).forEach(item => {
      if (!item || typeof item.label !== 'string') return;
      const button = h('button', 'term-key' + (item.type === 'key' && ['CTRL', 'ALT'].includes(item.value) ? ' modifier' : ''), item.label);
      button.type = 'button';
      button.dataset.action = item.type;
      if (item.value !== undefined) button.dataset.value = item.value;
      if (item.id) button.dataset.id = item.id;
      button.setAttribute('aria-label', item.type === 'command' || item.type === 'macro'
        ? tr('term.command_macro', { command: item.value })
        : item.label);
      if (item.type === 'key') button.dataset.key = item.value;
      row.append(button);
    });
    box.append(row);
  });
}

function updateTerminalSelectionBar(t = activeWebTerminal()) {
  const bar = $('#termSelectionBar');
  if (!bar) return;
  const selected = !!t && t.localId === activeWebTerminalId &&
    t.selectionHoldY !== null && t.selectionHoldY !== undefined;
  bar.classList.toggle('hidden', !selected);
}

function clearTerminalSelection(t = activeWebTerminal()) {
  if (!t) return;
  t.selectionHoldY = null;
  t.selectedText = '';
  try {
    t.term.clearSelection();
    t.term.scrollToBottom();
    t.term.focus();
  } catch (e) {}
  updateTerminalSelectionBar(t);
}

async function copyTerminalSelection() {
  const t = activeWebTerminal();
  if (!t) return;
  const text = t.term.getSelection() || t.selectedText || '';
  if (!text) {
    toast(tr('term.no_selection_to_copy'), 'err');
    return;
  }
  try {
    if (navigator.clipboard && navigator.clipboard.writeText && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
    } else {
      const field = document.createElement('textarea');
      field.value = text;
      field.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
      document.body.append(field);
      field.focus();
      field.select();
      const copied = document.execCommand('copy');
      field.remove();
      if (!copied) throw new Error('clipboard unavailable');
    }
    toast(tr('term.teks_terminal_disalin'));
  } catch (error) {
    toast(tr('term.copy_failed'), 'err');
  }
}

function sendTerminalKeybarButton(button) {
  const action = button.dataset.action;
  let value = button.dataset.value || '';
  if (action === 'macro' && terminalExtraKeysConfig) {
    const def = terminalExtraKeysConfig.buttons[button.dataset.id];
    value = def && terminalExtraKeysConfig.macros[def.macro] || '';
  }
  if (action === 'key') terminalKey(value);
  else if (action === 'text') sendTerminalInput(value);
  else if (action === 'macro') sendTerminalInput(value, false);
  else if (action === 'copy') copyTerminalSelection();
  else if (action === 'paste') pasteTerminalClipboard();
}

async function pasteTerminalClipboard() {
  try {
    if (!navigator.clipboard || !navigator.clipboard.readText) throw new Error('clipboard unavailable');
    const text = await navigator.clipboard.readText();
    if (text) sendTerminalInput(text, false);
  } catch (error) {
    toast(tr('term.paste_failed'), 'err');
  }
}

function bindTerminalTouchSelection(host, term, terminal) {
  let timer = null;
  let touchStart = null;
  let anchor = null;
  let selecting = false;
  const cancel = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  const getCell = touch => {
    const screen = host.querySelector('.xterm-screen');
    const rect = screen && screen.getBoundingClientRect();
    if (!rect || !term.cols || !term.rows || !rect.width || !rect.height) return null;
    const col = Math.min(term.cols - 1, Math.max(0, Math.floor((touch.clientX - rect.left) / (rect.width / term.cols))));
    const row = Math.min(term.rows - 1, Math.max(0, Math.floor((touch.clientY - rect.top) / (rect.height / term.rows))));
    return { col, row, line: term.buffer.active.viewportY + row };
  };
  const updateSelection = point => {
    if (!anchor || !point) return;
    const first = Math.min(anchor.line * term.cols + anchor.col, point.line * term.cols + point.col);
    const last = Math.max(anchor.line * term.cols + anchor.col, point.line * term.cols + point.col);
    const firstLine = Math.floor(first / term.cols);
    const row = firstLine - term.buffer.active.viewportY;
    if (row < 0) return;
    term.select(first % term.cols, row, last - first + 1);
    terminal.selectedText = term.getSelection();
  };
  host.addEventListener('touchstart', e => {
    cancel();
    touchStart = null;
    selecting = false;
    anchor = null;
    if (e.touches.length !== 1 || !e.target.closest('.xterm-screen')) return;
    const touch = e.touches[0];
    const point = getCell(touch);
    if (!point) return;
    touchStart = { x: touch.clientX, y: touch.clientY, point };
    timer = setTimeout(() => {
      timer = null;
      if (!touchStart) return;
      selecting = true;
      anchor = touchStart.point;
      terminal.selectionHoldY = term.buffer.active.viewportY;
      updateSelection(anchor);
      updateTerminalSelectionBar(terminal);
    }, 400);
  }, { passive: true });
  host.addEventListener('touchmove', e => {
    const touch = e.touches[0];
    if (e.touches.length !== 1 || !touch) {
      cancel();
      touchStart = null;
      selecting = false;
      return;
    }
    if (!selecting && touchStart && Math.hypot(touch.clientX - touchStart.x, touch.clientY - touchStart.y) > 10) {
      cancel();
      touchStart = null;
      return;
    }
    if (selecting) {
      e.preventDefault();
      updateSelection(getCell(touch));
    }
  }, { passive: false });
  host.addEventListener('contextmenu', e => {
    if (terminal.selectionHoldY !== null) e.preventDefault();
  });
  host.addEventListener('touchend', () => {
    cancel();
    touchStart = null;
    selecting = false;
  }, { passive: true });
  host.addEventListener('touchcancel', () => {
    cancel();
    touchStart = null;
    selecting = false;
  }, { passive: true });
  term.onSelectionChange(() => {
    if (term.hasSelection()) {
      if (terminal.selectionHoldY === null) terminal.selectionHoldY = term.buffer.active.viewportY;
      terminal.selectedText = term.getSelection();
    } else if (!selecting) {
      terminal.selectionHoldY = null;
      terminal.selectedText = '';
    }
    updateTerminalSelectionBar(terminal);
  });
  term.onScroll(() => {
    if (terminal.selectionHoldY === null) return;
    const buffer = term.buffer.active;
    const target = Math.min(terminal.selectionHoldY, buffer.baseY);
    if (buffer.viewportY !== target) term.scrollToLine(target);
  });
}

let creatingTerminal = false;
async function createWebTerminalSession(initialCmd) {
  if (creatingTerminal) return;
  if (!window.Terminal || !window.FitAddon || !window.FitAddon.FitAddon) {
    toast(tr('term.xterm_js_gagal_dimuat_cdn'), 'err');
    return;
  }
  if (webTerminals.length >= 8) { toast(tr('term.maksimal_8_terminal_aktif'), 'err'); return; }
  creatingTerminal = true;
  if (!terminalExtraKeysLoaded) await loadTerminalExtraKeys();
  const ticket = await run(() => api('POST', '/terminal-ticket', {}));
  if (!ticket) { creatingTerminal = false; return; }
  const localId = 'local-' + (++terminalSequence);
  const host = h('div', 'term-instance');
  $('#termXterm').append(host);
  renderTerminalKeybar();
  // lineHeight 1 biar hitungan baris TUI (nano/htop/vim) pas sama tinggi sel
  const term = new window.Terminal({
    cursorBlink: true, convertEol: false, scrollback: (window.RH_SETTINGS && window.RH_SETTINGS.terminal && window.RH_SETTINGS.terminal.scrollback) || 5000, allowProposedApi: true,
    fontFamily: "'JetBrains Mono', ui-monospace, Menlo, Consolas, monospace",
    fontSize: termFontSize, lineHeight: 1.0, letterSpacing: 0, theme: {
      background: '#080a0f', foreground: '#e6edf3', cursor: '#f0f6fc', cursorAccent: '#080a0f',
      selectionBackground: '#264f78', black: '#0d1117', red: '#ff7b72', green: '#3fb950',
      yellow: '#d29922', blue: '#58a6ff', magenta: '#bc8cff', cyan: '#39c5cf', white: '#b1bac4',
      brightBlack: '#6e7681', brightRed: '#ffa198', brightGreen: '#56d364', brightYellow: '#e3b341',
      brightBlue: '#79c0ff', brightMagenta: '#d2a8ff', brightCyan: '#56d4dd', brightWhite: '#f0f6fc'
    }
  });
  const fit = new window.FitAddon.FitAddon();
  term.loadAddon(fit);
  term.open(host);
  // tampilkan dulu biar fit dapat ukuran nyata
  const t = { localId, label: tr('term.label', { n: terminalSequence }), host, term, fit, ws: null, status: tr('term.connecting'), ready: false, id: null, initialCmd: initialCmd || null, _lastCols: 0, _lastRows: 0, ro: null, selectionHoldY: null, selectedText: '' };
  bindTerminalTouchSelection(host, term, t);
  webTerminals.push(t);
  activateWebTerminal(localId);
  // tunggu layout 2 frame, lalu ukur
  await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  let cols = 80, rows = 24;
  try {
    fit.fit();
    cols = Math.max(20, term.cols || 80);
    rows = Math.max(8, term.rows || 24);
  } catch (e) {}
  t._lastCols = cols;
  t._lastRows = rows;
  const wsScheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(wsScheme + '//' + location.host + '/ws/terminal?ticket=' + encodeURIComponent(ticket.ticket) + '&cols=' + cols + '&rows=' + rows);
  t.ws = ws;
  term.writeln('\x1b[90m' + tr('term.connecting_vps', { cols, rows }) + '\x1b[0m');
  term.onData(data => sendTerminalInput(data));
  term.onResize(size => {
    if (ws.readyState === WebSocket.OPEN) {
      if (t._lastCols !== size.cols || t._lastRows !== size.rows) {
        t._lastCols = size.cols;
        t._lastRows = size.rows;
        try { ws.send(JSON.stringify({ type: 'resize', cols: size.cols, rows: size.rows })); } catch (e) {}
      }
    }
  });
  host.addEventListener('pointerdown', () => { try { term.focus(); } catch (e) {} });
  // pantau perubahan ukuran container (keyboard mobile, rotate, dll)
  if (window.ResizeObserver) {
    t.ro = new ResizeObserver(() => fitActiveWebTerminal());
    t.ro.observe($('#termXterm'));
  }
  // timeout biar user tau kalau stuck
  t.connectTimer = setTimeout(() => {
    if (!t.ready && ws.readyState !== WebSocket.OPEN) {
      setTerminalStatus(t, tr('term.timeout_status'));
      term.writeln('\r\n\x1b[31m' + tr('term.timeout_msg') + '\x1b[0m');
      try { ws.close(); } catch (e) {}
    } else if (!t.ready) {
      setTerminalStatus(t, tr('term.waiting_shell'));
      term.writeln('\r\n\x1b[33m' + tr('term.still_waiting') + '\x1b[0m');
    }
  }, 8000);
  ws.onopen = () => {
    creatingTerminal = false;
    setTerminalStatus(t, tr('term.connected_prep'));
    term.writeln('\x1b[90m' + tr('term.ws_open_waiting') + '\x1b[0m');
    try { fit.fit(); } catch (e) {}
    // kirim resize awal
    try {
      const d = { cols: term.cols, rows: term.rows };
      ws.send(JSON.stringify({ type: 'resize', cols: d.cols, rows: d.rows }));
    } catch (e) {}
  };
  ws.onmessage = event => {
    let message;
    try { message = JSON.parse(event.data); } catch (e) { return; }
    if (message.type === 'ready') {
      if (t.connectTimer) { clearTimeout(t.connectTimer); t.connectTimer = null; }
      t.id = message.id;
      t.ready = true;
      setTerminalStatus(t, tr('term.with_pid', { mode: tr(message.sandbox ? 'term.scope_user' : 'term.scope_full'), pid: message.pid }));
      const syncSize = () => {
        try { fit.fit(); } catch (e) {}
        const cols = term.cols, rows = term.rows;
        if (cols > 0 && rows > 0) {
          t._lastCols = cols; t._lastRows = rows;
          try { ws.send(JSON.stringify({ type: 'resize', cols, rows })); } catch (e) {}
        }
      };
      syncSize();
      setTimeout(syncSize, 50);
      setTimeout(syncSize, 200);
      setTimeout(syncSize, 500);
      try { term.focus(); } catch (e) {}
      if (t.initialCmd) {
        setTimeout(() => {
          try { t.ws.send(JSON.stringify({ type: 'input', data: t.initialCmd })); } catch (e) {}
          t.initialCmd = null;
        }, 250);
      }
    } else if (message.type === 'data') {
      term.write(message.data, () => {
        if (t.selectionHoldY !== null) {
          const target = Math.min(t.selectionHoldY, term.buffer.active.baseY);
          if (term.buffer.active.viewportY !== target) term.scrollToLine(target);
        }
      });
    } else if (message.type === 'exit') {
      t.ready = false;
      t.ended = true;
      setTerminalStatus(t, message.signal ? tr('term.shell_exit_sig', { code: message.code, signal: message.signal }) : tr('term.shell_exit', { code: message.code }));
    } else if (message.type === 'error') {
      if (t.connectTimer) { clearTimeout(t.connectTimer); t.connectTimer = null; }
      t.ready = false;
      term.writeln('\r\n\x1b[31m' + message.message + '\x1b[0m');
      t.ended = true;
      setTerminalStatus(t, tr('term.create_failed'));
      toast(message.message, 'err');
    }
  };
  ws.onerror = () => {
    creatingTerminal = false;
    setTerminalStatus(t, tr('term.ws_failed'));
    term.writeln('\r\n\x1b[31mWebSocket error\x1b[0m');
  };
  ws.onclose = event => {
    creatingTerminal = false;
    t.ready = false;
    if (t.connectTimer) { clearTimeout(t.connectTimer); t.connectTimer = null; }
    if (!t.ended) {
      const why = event.code ? (event.reason ? tr('term.why_code_reason', { code: event.code, reason: event.reason }) : tr('term.why_code', { code: event.code })) : tr('term.why_none');
      setTerminalStatus(t, tr('term.conn_closed', { why }));
      term.writeln('\r\n\x1b[31m' + tr('term.conn_closed_msg', { why }) + '\x1b[0m');
    }
  };
}

function closeActiveWebTerminal() {
  const t = activeWebTerminal();
  if (!t) return;
  if (t.ro) { try { t.ro.disconnect(); } catch (e) {} t.ro = null; }
  if (t.connectTimer) { clearTimeout(t.connectTimer); t.connectTimer = null; }
  try { if (t.ws) t.ws.close(1000, 'session ditutup dari panel'); } catch (e) { /* abaikan */ }
  try { t.term.dispose(); } catch (e) { /* abaikan */ }
  t.host.remove();
  const i = webTerminals.indexOf(t);
  if (i >= 0) webTerminals.splice(i, 1);
  activeWebTerminalId = webTerminals.length ? webTerminals[webTerminals.length - 1].localId : null;
  activateWebTerminal(activeWebTerminalId);
}
