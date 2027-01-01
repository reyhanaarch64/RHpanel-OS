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
  if (active) updateTerminalSelectionHandles(active);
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

function clearTerminalSelection(t = activeWebTerminal()) {
  if (!t) return;
  t.selectionHoldY = null;
  t.selectedText = '';
  t.selectionAnchor = null;
  t.selectionFocus = null;
  try {
    t.term.clearSelection();
    t.term.scrollToBottom();
    t.term.focus();
  } catch (e) {}
  if (t.selectionHandles) t.selectionHandles.classList.add('hidden');
}

async function copyTerminalSelection(t = activeWebTerminal()) {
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

function updateTerminalSelectionHandles(terminal) {
  const layer = terminal.selectionHandles;
  const anchor = terminal.selectionAnchor;
  const focus = terminal.selectionFocus;
  if (!layer || terminal.selectionHoldY === null || !anchor || !focus) {
    if (layer) layer.classList.add('hidden');
    return;
  }
  const screen = terminal.host.querySelector('.xterm-screen');
  const screenRect = screen && screen.getBoundingClientRect();
  const hostRect = terminal.host.getBoundingClientRect();
  const term = terminal.term;
  if (!screenRect || !screenRect.width || !screenRect.height || !term.cols || !term.rows) {
    layer.classList.add('hidden');
    return;
  }
  const offset = point => point.line * term.cols + point.col;
  const first = Math.min(offset(anchor), offset(focus));
  const last = Math.max(offset(anchor), offset(focus));
  const firstLine = Math.floor(first / term.cols);
  const lastLine = Math.floor(last / term.cols);
  const viewportY = term.buffer.active.viewportY;
  const firstRow = firstLine - viewportY;
  const lastRow = lastLine - viewportY;
  if (firstRow < 0 || lastRow >= term.rows) {
    layer.classList.add('hidden');
    return;
  }
  const cellWidth = screenRect.width / term.cols;
  const cellHeight = screenRect.height / term.rows;
  const place = (handle, line, col, trailing) => {
    handle.style.left = (screenRect.left - hostRect.left + (col + (trailing ? 1 : 0)) * cellWidth) + 'px';
    handle.style.top = (screenRect.top - hostRect.top + (line - viewportY + 1) * cellHeight) + 'px';
  };
  place(terminal.selectionStartHandle, firstLine, first % term.cols, false);
  place(terminal.selectionEndHandle, lastLine, last % term.cols, true);
  const startX = screenRect.left - hostRect.left + (first % term.cols) * cellWidth;
  const endX = screenRect.left - hostRect.left + (last % term.cols) * cellWidth;
  const copyLeft = Math.max(4, Math.min((startX + endX) / 2 - 36, hostRect.width - 76));
  const copyTop = Math.max(4, screenRect.top - hostRect.top + firstRow * cellHeight - 38);
  terminal.selectionCopyButton.style.left = copyLeft + 'px';
  terminal.selectionCopyButton.style.top = copyTop + 'px';
  layer.classList.remove('hidden');
}

function applyTerminalSelection(terminal) {
  const { selectionAnchor: anchor, selectionFocus: focus, term } = terminal;
  if (!anchor || !focus || !term.cols) return;
  const offset = point => point.line * term.cols + point.col;
  const first = Math.min(offset(anchor), offset(focus));
  const last = Math.max(offset(anchor), offset(focus));
  const firstLine = Math.floor(first / term.cols);
  const row = firstLine - term.buffer.active.viewportY;
  if (row < 0) return;
  term.select(first % term.cols, row, last - first + 1);
  terminal.selectedText = term.getSelection();
  updateTerminalSelectionHandles(terminal);
}

function retainTerminalSelection(terminal) {
  if (!terminal || terminal.selectionHoldY === null) return;
  const buffer = terminal.term.buffer.active;
  const target = Math.min(terminal.selectionHoldY, buffer.baseY);
  if (buffer.viewportY !== target) terminal.term.scrollToLine(target);
  if (terminal.selectionAnchor && terminal.selectionFocus && !terminal.term.hasSelection()) {
    applyTerminalSelection(terminal);
  } else {
    updateTerminalSelectionHandles(terminal);
  }
}

function bindTerminalTouchSelection(host, term, terminal) {
  let timer = null;
  let touchStart = null;
  let selecting = false;
  let handleDrag = null;
  const cancel = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  const handles = document.createElement('div');
  handles.classList.add('term-selection-handles');
  handles.classList.add('hidden');
  const startHandle = document.createElement('div');
  const endHandle = document.createElement('div');
  const copyButton = document.createElement('button');
  copyButton.type = 'button';
  copyButton.classList.add('term-selection-copy');
  copyButton.textContent = tr('term.copy_selection');
  copyButton.setAttribute('aria-label', tr('term.copy_selection'));
  copyButton.addEventListener('click', e => {
    e.stopPropagation();
    return copyTerminalSelection(terminal);
  });
  startHandle.classList.add('term-selection-handle');
  endHandle.classList.add('term-selection-handle');
  startHandle.setAttribute('role', 'slider');
  endHandle.setAttribute('role', 'slider');
  startHandle.setAttribute('aria-label', tr('term.selection_start_handle'));
  endHandle.setAttribute('aria-label', tr('term.selection_end_handle'));
  startHandle.setAttribute('tabindex', '0');
  endHandle.setAttribute('tabindex', '0');
  handles.append(startHandle, endHandle, copyButton);
  host.append(handles);
  terminal.selectionHandles = handles;
  terminal.selectionStartHandle = startHandle;
  terminal.selectionEndHandle = endHandle;
  terminal.selectionCopyButton = copyButton;
  const isSelectionHandle = target => !!(target && target.closest && target.closest('.term-selection-handle'));
  const getCell = touch => {
    const screen = host.querySelector('.xterm-screen');
    const rect = screen && screen.getBoundingClientRect();
    if (!rect || !term.cols || !term.rows || !rect.width || !rect.height) return null;
    const col = Math.min(term.cols - 1, Math.max(0, Math.floor((touch.clientX - rect.left) / (rect.width / term.cols))));
    const row = Math.min(term.rows - 1, Math.max(0, Math.floor((touch.clientY - rect.top) / (rect.height / term.rows))));
    return { col, row, line: term.buffer.active.viewportY + row };
  };
  const updateSelection = point => {
    if (!point) return;
    terminal.selectionFocus = point;
    applyTerminalSelection(terminal);
  };
  const beginHandleDrag = (which, e) => {
    if (e.touches.length !== 1) return;
    e.preventDefault();
    e.stopPropagation();
    cancel();
    touchStart = null;
    handleDrag = which;
    selecting = true;
  };
  startHandle.addEventListener('touchstart', e => beginHandleDrag('start', e), { passive: false });
  endHandle.addEventListener('touchstart', e => beginHandleDrag('end', e), { passive: false });
  host.addEventListener('touchstart', e => {
    cancel();
    touchStart = null;
    selecting = false;
    handleDrag = null;
    if (isSelectionHandle(e.target)) return;
    if (e.touches.length !== 1 || !e.target.closest('.xterm-screen')) return;
    const touch = e.touches[0];
    const point = getCell(touch);
    if (!point) return;
    touchStart = { x: touch.clientX, y: touch.clientY, point };
    timer = setTimeout(() => {
      timer = null;
      if (!touchStart) return;
      selecting = true;
      terminal.selectionAnchor = touchStart.point;
      terminal.selectionFocus = touchStart.point;
      terminal.selectionHoldY = term.buffer.active.viewportY;
      applyTerminalSelection(terminal);
    }, 400);
  }, { passive: true });
  host.addEventListener('touchmove', e => {
    const touch = e.touches[0];
    if (e.touches.length !== 1 || !touch) {
      cancel();
      touchStart = null;
      selecting = false;
      handleDrag = null;
      return;
    }
    if (handleDrag) {
      e.preventDefault();
      const point = getCell(touch);
      if (handleDrag === 'start') terminal.selectionAnchor = point;
      else terminal.selectionFocus = point;
      applyTerminalSelection(terminal);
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
    const tappedSelection = !!touchStart && !selecting && terminal.selectionHoldY !== null;
    cancel();
    touchStart = null;
    selecting = false;
    if (handleDrag) {
      handleDrag = null;
      return;
    }
    if (tappedSelection) clearTerminalSelection(terminal);
  }, { passive: true });
  host.addEventListener('touchcancel', () => {
    cancel();
    touchStart = null;
    selecting = false;
    handleDrag = null;
  }, { passive: true });
  host.addEventListener('pointerdown', e => {
    if (e.pointerType !== 'touch' && terminal.selectionHoldY !== null && !isSelectionHandle(e.target)) {
      clearTerminalSelection(terminal);
    }
  });
  term.onSelectionChange(() => {
    if (term.hasSelection()) {
      if (terminal.selectionHoldY === null) terminal.selectionHoldY = term.buffer.active.viewportY;
      terminal.selectedText = term.getSelection();
    } else if (!selecting && terminal.selectionHoldY === null) {
      terminal.selectedText = '';
      terminal.selectionAnchor = null;
      terminal.selectionFocus = null;
    }
    updateTerminalSelectionHandles(terminal);
  });
  term.onScroll(() => {
    retainTerminalSelection(terminal);
  });
}

let creatingTerminal = false;
let creatingTerminalHasSession = false;
let terminalCreationToken = 0;
const pendingTerminalCreations = [];
function terminalCdCommand(path) {
  if (typeof path !== 'string' || !path.length) throw new TypeError('Terminal path must be a non-empty string');
  return "cd -- '" + path.replace(/'/g, "'\\''") + "'\r";
}

function finishTerminalCreation(token) {
  if (token !== terminalCreationToken) return;
  creatingTerminal = false;
  creatingTerminalHasSession = false;
  if (pendingTerminalCreations.length) {
    const next = pendingTerminalCreations.shift();
    void createWebTerminalSession(next.initialCmd, true);
  }
}

async function createWebTerminalSession(initialCmd, queueWhenCreating = false) {
  if (creatingTerminal) {
    if (queueWhenCreating) {
      const reserved = creatingTerminalHasSession ? 0 : 1;
      if (webTerminals.length + pendingTerminalCreations.length + reserved >= 8) {
        toast(tr('term.maksimal_8_terminal_aktif'), 'err');
      } else pendingTerminalCreations.push({ initialCmd });
    }
    return;
  }
  if (!window.Terminal || !window.FitAddon || !window.FitAddon.FitAddon) {
    toast(tr('term.xterm_js_gagal_dimuat_cdn'), 'err');
    return;
  }
  if (webTerminals.length >= 8) { toast(tr('term.maksimal_8_terminal_aktif'), 'err'); return; }
  creatingTerminal = true;
  creatingTerminalHasSession = false;
  const creationToken = ++terminalCreationToken;
  if (!terminalExtraKeysLoaded) await loadTerminalExtraKeys();
  const ticket = await run(() => api('POST', '/terminal-ticket', {}));
  if (!ticket) { finishTerminalCreation(creationToken); return; }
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
  const t = { localId, label: tr('term.label', { n: terminalSequence }), host, term, fit, ws: null, status: tr('term.connecting'), ready: false, id: null, initialCmd: initialCmd || null, _lastCols: 0, _lastRows: 0, ro: null, selectionHoldY: null, selectedText: '', selectionAnchor: null, selectionFocus: null };
  bindTerminalTouchSelection(host, term, t);
  webTerminals.push(t);
  creatingTerminalHasSession = true;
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
    finishTerminalCreation(creationToken);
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
        retainTerminalSelection(t);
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
    finishTerminalCreation(creationToken);
    setTerminalStatus(t, tr('term.ws_failed'));
    term.writeln('\r\n\x1b[31mWebSocket error\x1b[0m');
  };
  ws.onclose = event => {
    finishTerminalCreation(creationToken);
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
