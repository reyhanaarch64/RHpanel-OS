'use strict';

// App Settings bawaan + penerapan pengaturan ke UI. data tersimpan di server (settings.json).
const SETTINGS_DEFAULTS = {
  theme: 'auto', accent: '#3478f6', fontScale: 1, reduceMotion: false, iconShape: 'squircle', language: 'id_ID',
  wallpaper: { id: null, dim: 20, blur: 0, parallax: true },
  home: { cols: 4, dockSlots: 4, labels: true }, apps: { maxLive: 0 },
  files: { showHidden: false, sort: 'name', startPath: '' },
  terminal: { fontSize: 14, scrollback: 5000, shell: '/bin/bash' },
  editor: { tabSize: 2, wrap: false }, security: { autoLockMinutes: 0 }
};
const ACCENTS = ['#3478f6', '#14a889', '#9457eb', '#ff453a', '#ff9f0a', '#e0457b'];
const settingsStack = [];
let settingsSaveTimer = null;
let lockTimer = null;
let developerTapCount = 0;
let developerTapStarted = 0;
let developerTapTimer = null;
let diagnosticsRefreshTimer = null;

function cfg() {
  if (!window.RH_SETTINGS) window.RH_SETTINGS = JSON.parse(JSON.stringify(SETTINGS_DEFAULTS));
  return window.RH_SETTINGS;
}
function setSetting(path, value) {
  const keys = path.split('.');
  let node = cfg();
  keys.slice(0, -1).forEach(key => { node = node[key]; });
  node[keys[keys.length - 1]] = value;
  applySettings();
  clearTimeout(settingsSaveTimer);
  settingsSaveTimer = setTimeout(() => {
    api('PUT', '/settings', cfg(), { quiet: true }).then(saved => { if (saved) window.RH_SETTINGS = saved; }).catch(() => {});
  }, 600);
}

// ---------- penerapan ----------
function applySettings() {
  const s = cfg();
  const root = document.documentElement;
  if (s.accent && s.accent.toLowerCase() !== SETTINGS_DEFAULTS.accent) root.style.setProperty('--tint', s.accent);
  else root.style.removeProperty('--tint');
  root.style.zoom = s.fontScale && s.fontScale !== 1 ? String(s.fontScale) : '';
  root.classList.toggle('reduce-motion', !!s.reduceMotion);
  root.dataset.iconShape = s.iconShape || 'squircle';
  if (window.vpsTheme && window.vpsTheme.get() !== s.theme) window.vpsTheme.set(s.theme);
  if (typeof S !== 'undefined') {
    S.hidden = !!s.files.showHidden;
    LS.set('vpsacc_hidden', S.hidden ? '1' : '0');
  }
  if (typeof termFontSize !== 'undefined' && s.terminal.fontSize) {
    termFontSize = Math.max(8, Math.min(28, s.terminal.fontSize));
    LS.set('vpsacc_term_fs', String(termFontSize));
  }
  applyWallpaper();
  bumpLock();
}
function bumpLock() {
  clearTimeout(lockTimer);
  const minutes = cfg().security.autoLockMinutes;
  if (!minutes || typeof S === 'undefined' || !S.session) return;
  lockTimer = setTimeout(() => doLogout(tr('settings.locked')), minutes * 60000);
}
['pointerdown', 'keydown'].forEach(type => document.addEventListener(type, bumpLock, { passive: true, capture: true }));

// ---------- wallpaper ----------
const wallpaperCache = new Map();
function wallpaperUrl(id) {
  if (!wallpaperCache.has(id)) {
    wallpaperCache.set(id, fetch('/api/wallpapers/' + id, { credentials: 'same-origin' })
      .then(response => (response.ok ? response.blob() : null))
      .then(blob => (blob ? URL.createObjectURL(blob) : null))
      .catch(() => null));
  }
  return wallpaperCache.get(id);
}
async function applyWallpaper() {
  const layer = $('#osWallpaper');
  const dim = $('#osWallpaperDim');
  if (!layer || !dim) return;
  const w = cfg().wallpaper;
  if (!w.id || !S.session) { layer.style.backgroundImage = ''; layer.classList.remove('on'); dim.style.opacity = '0'; return; }
  const url = await wallpaperUrl(w.id);
  if (!url) { layer.classList.remove('on'); return; }
  layer.style.backgroundImage = 'url("' + url + '")';
  layer.style.filter = w.blur ? 'blur(' + w.blur + 'px)' : '';
  layer.classList.add('on');
  dim.style.opacity = String(w.dim / 100);
}
async function imageToPayload(file) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1920 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  let blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/webp', 0.86));
  if (!blob || blob.type !== 'image/webp') blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.88));
  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
  return dataUrl.slice(dataUrl.indexOf(',') + 1);
}
function pickLocalFile(accept) {
  return new Promise(resolve => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.onchange = () => resolve(input.files && input.files[0] ? input.files[0] : null);
    input.click();
  });
}
async function uploadWallpaperFromDevice() {
  const file = await pickLocalFile('image/*');
  if (!file) return;
  const data = await run(() => imageToPayload(file));
  if (!data) return;
  const result = await run(() => api('POST', '/wallpapers', { data }));
  if (result) { setSetting('wallpaper.id', result.id); renderSettings(); }
}
// penjelajah folder sederhana untuk memilih gambar di disk server (dalam scope panel)
function pickDiskImage(startPath) {
  return new Promise(resolve => {
    const browse = async dir => {
      const listing = await run(() => api('GET', '/list?path=' + enc(dir)));
      if (!listing) { resolve(null); return; }
      const rows = [];
      if (listing.parent) rows.push({ label: '..', icon: 'arrow_upward', fn: () => browse(listing.parent) });
      const items = listing.items.filter(it => it.type === 'dir' || /\.(png|jpe?g|webp|avif)$/i.test(it.name)).slice(0, 250);
      items.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : (a.type === 'dir' ? -1 : 1)));
      items.forEach(it => {
        const next = listing.path.replace(/\/$/, '') + '/' + it.name;
        rows.push(it.type === 'dir'
          ? { label: it.name, icon: 'folder', fn: () => browse(next) }
          : { label: it.name, icon: 'image', sub: fmtSize(it.size), fn: () => resolve(next) });
      });
      if (!items.length) rows.push({ label: tr('settings.no_images_here'), icon: 'info', dim: true, fn: null });
      sheet(listing.path, rows, { onclose: () => {} });
    };
    browse(startPath);
  });
}
async function pickWallpaperFromDisk() {
  const path = await pickDiskImage((S.sys && S.sys.home) || S.home || '/');
  if (!path) return;
  const result = await run(() => api('POST', '/wallpapers', { path }));
  if (result) { setSetting('wallpaper.id', result.id); renderSettings(); }
}

// ---------- komponen UI ----------
function stGroup(title) {
  const box = h('div', 'st-group');
  if (title) box.append(h('div', 'st-group-title', title));
  const card = h('div', 'st-card');
  box.append(card);
  box.card = card;
  return box;
}
function stRow(o) {
  const row = h('button', 'st-row' + (o.danger ? ' danger' : ''));
  row.type = 'button';
  if (o.icon) {
    const icon = h('span', 'st-icon');
    icon.style.background = o.color || 'var(--tint)';
    icon.append(ic(o.icon));
    row.append(icon);
  }
  const main = h('span', 'st-main');
  main.append(h('span', 'st-label', o.label));
  if (o.sub) main.append(h('span', 'st-sub', o.sub));
  row.append(main);
  if (o.value !== undefined) row.append(h('span', 'st-value', String(o.value)));
  if (o.check) row.append(ic('check'));
  else if (o.chevron) row.append(ic('chevron_right'));
  if (o.fn) row.onclick = o.fn; else row.disabled = true;
  return row;
}
function stToggle(label, value, onChange, sub) {
  const row = h('div', 'st-row static');
  const main = h('span', 'st-main');
  main.append(h('span', 'st-label', label));
  if (sub) main.append(h('span', 'st-sub', sub));
  const sw = h('button', 'st-switch' + (value ? ' on' : ''));
  sw.type = 'button';
  sw.setAttribute('role', 'switch');
  sw.setAttribute('aria-checked', value ? 'true' : 'false');
  sw.onclick = () => {
    const next = !sw.classList.contains('on');
    sw.classList.toggle('on', next);
    sw.setAttribute('aria-checked', next ? 'true' : 'false');
    onChange(next);
  };
  row.append(main, sw);
  return row;
}
function stSlider(label, min, max, step, value, fmt, onChange) {
  const row = h('div', 'st-row static col');
  const head = h('div', 'st-slider-head');
  const val = h('span', 'st-value', fmt(value));
  head.append(h('span', 'st-label', label), val);
  const input = document.createElement('input');
  input.type = 'range';
  input.min = String(min);
  input.max = String(max);
  input.step = String(step);
  input.value = String(value);
  input.className = 'st-range';
  input.oninput = () => { val.textContent = fmt(Number(input.value)); };
  input.onchange = () => onChange(Number(input.value));
  row.append(head, input);
  return row;
}
function stStepper(label, min, max, value, onChange, fmt) {
  const row = h('div', 'st-row static');
  row.append(h('span', 'st-main', label));
  const box = h('span', 'st-stepper');
  const val = h('span', 'st-value', fmt ? fmt(value) : String(value));
  let current = value;
  const make = (icon, delta) => {
    const b = h('button', null);
    b.type = 'button';
    b.append(ic(icon));
    b.onclick = () => {
      const next = Math.max(min, Math.min(max, current + delta));
      if (next === current) return;
      current = next;
      val.textContent = fmt ? fmt(current) : String(current);
      onChange(current);
    };
    return b;
  };
  box.append(make('remove', -1), val, make('add', 1));
  row.append(box);
  return row;
}
function stSeg(options, value, onChange) {
  const seg = h('div', 'st-seg');
  options.forEach(([val, label]) => {
    const b = h('button', val === value ? 'on' : '', label);
    b.type = 'button';
    b.onclick = () => { onChange(val); seg.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b)); };
    seg.append(b);
  });
  const row = h('div', 'st-row static');
  row.append(seg);
  return row;
}
function stNote(text) { return h('div', 'st-note', text); }
function formatBytes(n) {
  if (n < 1024) return n + ' B';
  if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
  if (n < 1073741824) return (n / 1048576).toFixed(1) + ' MB';
  return (n / 1073741824).toFixed(2) + ' GB';
}

// ---------- navigasi halaman ----------
const SETTINGS_PAGES = {};
function openSettings() {
  resetDeveloperTaps();
  settingsStack.length = 0;
  settingsStack.push({ id: 'root' });
  renderSettings();
}
function pushSettings(id, params) { resetDeveloperTaps(); settingsStack.push({ id, params }); renderSettings(); }
function popSettings() {
  if (settingsStack.length > 1) { resetDeveloperTaps(); settingsStack.pop(); renderSettings(); return true; }
  return false;
}
function resetDeveloperTaps() {
  developerTapCount = 0;
  developerTapStarted = 0;
  clearTimeout(developerTapTimer);
}
function tapDeveloperHostname() {
  const now = Date.now();
  if (!developerTapStarted || now - developerTapStarted > 3000) {
    developerTapStarted = now;
    developerTapCount = 0;
  }
  developerTapCount++;
  clearTimeout(developerTapTimer);
  developerTapTimer = setTimeout(resetDeveloperTaps, Math.max(0, 3000 - (now - developerTapStarted)));
  if (developerTapCount < 7) return;
  resetDeveloperTaps();
  activateDeveloperOptions();
}
async function activateDeveloperOptions() {
  const status = await run(() => api('GET', '/developer/status'));
  if (!status) return;
  const hasRoot = status.privilege.euid === 0 || status.privilege.status === 'root';
  if (!hasRoot && status.privilege.status === 'non_root') { toast(tr('settings.dev_root_required'), 'err'); return; }
  if (!hasRoot) { toast(tr('settings.dev_restricted'), 'err'); return; }
  const saved = await run(() => api('PUT', '/developer/status', { enabled: true }));
  if (!saved) return;
  toast(tr('settings.dev_enabled'));
  renderSettings();
}
function settingsTitle() {
  const top = settingsStack[settingsStack.length - 1];
  const page = top && SETTINGS_PAGES[top.id];
  return page ? page.title(top.params) : tr('app.settings');
}
function renderSettings() {
  if (diagnosticsRefreshTimer) {
    clearInterval(diagnosticsRefreshTimer);
    diagnosticsRefreshTimer = null;
  }
  const body = $('#osSettingsBody');
  if (!body) return;
  const top = settingsStack[settingsStack.length - 1] || { id: 'root' };
  const page = SETTINGS_PAGES[top.id];
  body.textContent = '';
  body.append(h('div', 'os-screen-title', page.title(top.params)));
  page.render(body, top.params);
  $('#navTitle').textContent = page.title(top.params);
  $('#osSettingsView').scrollTop = 0;
}
const goto = id => () => pushSettings(id);

SETTINGS_PAGES.root = {
  title: () => tr('app.settings'),
  async render(body) {
    const developer = await api('GET', '/developer/status').catch(() => null);
    const g1 = stGroup();
    g1.card.append(
      stRow({ icon: 'palette', color: '#ff9f0a', label: tr('settings.appearance'), chevron: true, fn: goto('appearance') }),
      stRow({ icon: 'language', color: '#0a84ff', label: tr('settings.language'), value: (I18N.list().find(l => l.code === I18N.current()) || {}).name || '', chevron: true, fn: goto('language') }),
      stRow({ icon: 'home', color: '#5e5ce6', label: tr('settings.home'), chevron: true, fn: goto('home') }),
      stRow({ icon: 'apps', color: '#14a889', label: tr('settings.apps'), chevron: true, fn: goto('apps') })
    );
    const g2 = stGroup();
    g2.card.append(
      stRow({ icon: 'terminal', color: '#292e3b', label: tr('settings.terminal_files'), chevron: true, fn: goto('tools') }),
      stRow({ icon: 'shield', color: '#ff453a', label: tr('settings.security'), chevron: true, fn: goto('security') })
    );
    const g3 = stGroup();
    g3.card.append(
      stRow({ icon: 'dns', color: '#636366', label: tr('settings.system'), chevron: true, fn: goto('system') }),
      stRow({ icon: 'backup', color: '#30b0c7', label: tr('settings.backup'), chevron: true, fn: goto('backup') }),
      stRow({ icon: 'info', color: '#8e8e93', label: tr('settings.about'), chevron: true, fn: goto('about') })
    );
    const g4 = stGroup();
    g4.card.append(stRow({ icon: 'logout', color: '#ff453a', label: tr('files.keluar'), danger: true, fn: () => doLogout() }));
    body.append(g1, g2, g3);
    if (developer && developer.enabled) {
      const dev = stGroup();
      dev.card.append(stRow({ icon: 'developer_mode', color: '#ff9f0a', label: tr('settings.dev_options'), chevron: true, fn: goto('developer') }));
      body.append(dev);
    }
    body.append(g4);
  }
};

SETTINGS_PAGES.appearance = {
  title: () => tr('settings.appearance'),
  render(body) {
    const s = cfg();
    const theme = stGroup(tr('settings.theme'));
    theme.card.append(stSeg([['auto', tr('theme.otomatis')], ['light', tr('theme.terang')], ['dark', tr('theme.gelap')]], s.theme, v => setSetting('theme', v)));
    const accent = stGroup(tr('settings.accent'));
    const sw = h('div', 'st-row static st-swatches');
    ACCENTS.forEach(color => {
      const b = h('button', 'st-swatch' + (color === s.accent ? ' on' : ''));
      b.type = 'button';
      b.style.background = color;
      b.onclick = () => { setSetting('accent', color); sw.querySelectorAll('.st-swatch').forEach(x => x.classList.toggle('on', x === b)); };
      sw.append(b);
    });
    accent.card.append(sw);
    const look = stGroup(tr('settings.display'));
    look.card.append(
      stSlider(tr('settings.ui_scale'), 0.85, 1.3, 0.05, s.fontScale, v => Math.round(v * 100) + '%', v => setSetting('fontScale', v)),
      stToggle(tr('settings.reduce_motion'), s.reduceMotion, v => setSetting('reduceMotion', v)),
      stSeg([['squircle', tr('settings.shape_squircle')], ['circle', tr('settings.shape_circle')], ['square', tr('settings.shape_square')]], s.iconShape, v => setSetting('iconShape', v))
    );
    const wall = stGroup();
    wall.card.append(stRow({ icon: 'wallpaper', color: '#bf5af2', label: tr('settings.wallpaper'), chevron: true, fn: goto('wallpaper') }));
    body.append(theme, accent, look, wall);
  }
};

SETTINGS_PAGES.wallpaper = {
  title: () => tr('settings.wallpaper'),
  async render(body) {
    const w = cfg().wallpaper;
    const actions = stGroup();
    actions.card.append(
      stRow({ icon: 'upload', label: tr('settings.wp_upload'), fn: uploadWallpaperFromDevice }),
      stRow({ icon: 'folder_open', label: tr('settings.wp_disk'), fn: pickWallpaperFromDisk }),
      stRow({ icon: 'hide_image', label: tr('settings.wp_none'), check: !w.id, fn: () => { setSetting('wallpaper.id', null); renderSettings(); } })
    );
    const adjust = stGroup(tr('settings.wp_adjust'));
    adjust.card.append(
      stSlider(tr('settings.wp_dim'), 0, 80, 5, w.dim, v => v + '%', v => setSetting('wallpaper.dim', v)),
      stSlider(tr('settings.wp_blur'), 0, 24, 1, w.blur, v => v + ' px', v => setSetting('wallpaper.blur', v))
    );
    const system = stGroup(tr('settings.wp_system'));
    const systemGrid = h('div', 'st-thumbs');
    system.card.append(systemGrid);
    const library = stGroup(tr('settings.wp_library'));
    const grid = h('div', 'st-thumbs');
    library.card.append(grid);
    body.append(actions, adjust, system, library);
    const data = await api('GET', '/wallpapers').catch(() => ({ items: [] }));
    (data.system || []).forEach(item => {
      const label = tr('settings.' + item.name);
      const b = h('button', 'st-thumb st-thumb-system' + (item.id === w.id ? ' on' : ''));
      b.type = 'button';
      b.setAttribute('aria-label', label);
      b.append(h('span', 'st-thumb-label', label));
      wallpaperUrl(item.id).then(url => { if (url) b.style.backgroundImage = 'url("' + url + '")'; });
      b.onclick = () => { setSetting('wallpaper.id', item.id); renderSettings(); };
      systemGrid.append(b);
    });
    if (!data.items.length) grid.append(h('div', 'st-note', tr('settings.wp_empty')));
    data.items.forEach(item => {
      const b = h('button', 'st-thumb' + (item.id === w.id ? ' on' : ''));
      b.type = 'button';
      wallpaperUrl(item.id).then(url => { if (url) b.style.backgroundImage = 'url("' + url + '")'; });
      b.onclick = () => { setSetting('wallpaper.id', item.id); renderSettings(); };
      let timer = null;
      b.addEventListener('pointerdown', () => { timer = setTimeout(async () => {
        timer = null;
        if (await confirmD(tr('settings.wp_delete_q'), '', tr('files.hapus'), true)) {
          await run(() => api('DELETE', '/wallpapers/' + item.id));
          if (cfg().wallpaper.id === item.id) setSetting('wallpaper.id', null);
          renderSettings();
        }
      }, 600); });
      ['pointerup', 'pointerleave', 'pointercancel'].forEach(type => b.addEventListener(type, () => clearTimeout(timer)));
      grid.append(b);
    });
    body.append(stNote(tr('settings.wp_hint')));
  }
};

SETTINGS_PAGES.language = {
  title: () => tr('settings.language'),
  render(body) {
    const g = stGroup();
    I18N.list().forEach(lang => {
      g.card.append(stRow({
        label: lang.name, sub: lang.code, check: lang.code === I18N.current(),
        fn: async () => {
          await I18N.setLanguage(lang.code);
          setSetting('language', lang.code);
          renderSettings();
          toast(tr('settings.lang_applied'));
        }
      }));
    });
    body.append(g, stNote(tr('settings.lang_note')));
  }
};

SETTINGS_PAGES.home = {
  title: () => tr('settings.home'),
  render(body) {
    const h0 = cfg().home;
    const g = stGroup();
    g.card.append(
      stStepper(tr('settings.cols'), 3, 6, h0.cols, v => { setSetting('home.cols', v); renderLauncher(); }),
      stStepper(tr('settings.dock_slots'), 3, 6, h0.dockSlots, v => { setSetting('home.dockSlots', v); renderLauncher(); }),
      stToggle(tr('settings.labels'), h0.labels, v => { setSetting('home.labels', v); renderLauncher(); })
    );
    const reset = stGroup();
    reset.card.append(stRow({ icon: 'restart_alt', color: '#ff453a', label: tr('os.reset_layout'), danger: true, fn: resetLayout }));
    body.append(g, reset);
  }
};

SETTINGS_PAGES.apps = {
  title: () => tr('settings.apps'),
  async render(body) {
    const live = cfg().apps.maxLive;
    const g = stGroup(tr('settings.background'));
    const opts = [0, 1, 2, 3, 4, 6, 8, 12, 16];
    g.card.append(stRow({
      icon: 'memory', color: '#14a889', label: tr('settings.max_live'), sub: tr('settings.max_live_sub'),
      value: live ? String(live) : tr('settings.auto'), chevron: true,
      fn: () => sheet(tr('settings.max_live'), opts.map(n => ({
        label: n ? String(n) : tr('settings.auto'), tick: n === live,
        fn: () => { setSetting('apps.maxLive', n); renderSettings(); }
      })))
    }));
    body.append(g);
    const list = stGroup(tr('settings.installed_apps'));
    body.append(list);
    const data = await api('GET', '/apps?usage=1').catch(() => ({ apps: [] }));
    const apps = (data.apps || []).filter(a => !a.invalid);
    if (!apps.length) { list.card.append(h('div', 'st-note', tr('os.belum_ada_aplikasi_tambahan_buka'))); return; }
    apps.forEach(a => {
      const perms = appPermissionsLabel(a);
      list.card.append(stRow({
        label: a.name, sub: formatBytes(a.dataSize || 0) + ' / ' + a.quotaMB + ' MB · ' + perms, chevron: true,
        fn: () => sheet(a.name, [
          { kv: [tr('common.versi'), a.version] },
          { kv: [tr('settings.storage'), formatBytes(a.dataSize || 0) + ' / ' + a.quotaMB + ' MB'] },
          { kv: [tr('os.permission'), perms] },
          ...(a.native ? [{ kv: [tr('settings.native'), a.native.arch.join(', ')] }] : []),
          { label: tr('os.uninstall'), icon: 'delete', red: true, fn: async () => { await uninstallOSApp(a); renderSettings(); } }
        ])
      }));
    });
  }
};

const TERMINAL_KEYBAR_KEYS = [
  'ESC', 'TAB', 'CTRL', 'ALT', 'HOME', 'END', 'PGUP', 'PGDN',
  'UP', 'DOWN', 'LEFT', 'RIGHT',
  'C-X', 'C-O', 'C-W', 'C-G', 'C-C', 'C-D', 'C-Z', 'C-L', 'C-R', 'C-U', 'C-K', 'C-Y',
  ...Array.from({ length: 12 }, (_, index) => 'F' + (index + 1))
];
let terminalKeybarEditorMode = 'gui';
let terminalKeybarEditorLoading = false;
function copyTerminalKeybarConfig() {
  const config = terminalExtraKeysConfig || TERMINAL_KEYBAR_FALLBACK;
  return JSON.parse(JSON.stringify(config));
}
function terminalKeybarButton(config, ref) {
  if (!ref.startsWith('@')) return {
    id: null, label: TERMINAL_KEY_LABELS[ref] || ref.toLowerCase(), action: 'key', value: ref
  };
  const id = ref.slice(1);
  const button = config.buttons[id];
  return {
    ...button, id,
    value: button.action === 'macro' ? config.macros[button.macro] : button.value
  };
}
function newTerminalButtonId(config, label) {
  const base = String(label).toLowerCase().replace(/[^a-z0-9_-]+/g, '_').replace(/^[^a-z]+/, '').slice(0, 24) || 'button';
  let id = base;
  let suffix = 2;
  while (Object.hasOwn(config.buttons, id)) id = base.slice(0, 28 - String(suffix).length) + '_' + suffix++;
  return id;
}
function removeTerminalButtonIfUnused(config, ref) {
  if (!ref.startsWith('@')) return;
  const id = ref.slice(1);
  if (config.rows.some(row => row.includes(ref))) return;
  const button = config.buttons[id];
  if (button && button.action === 'macro') {
    const stillUsed = Object.values(config.buttons).some(item => item !== button && item.action === 'macro' && item.macro === button.macro);
    if (!stillUsed) delete config.macros[button.macro];
  }
  delete config.buttons[id];
}
async function saveTerminalKeybarConfig(config) {
  try {
    await saveTerminalExtraKeys({ config });
    renderSettings();
  } catch (error) {
    toast(error.message || tr('settings.terminal_keybar_invalid'), 'err');
  }
}
async function changeTerminalKeybarButton(rowIndex, index) {
  const config = copyTerminalKeybarConfig();
  const ref = config.rows[rowIndex] && config.rows[rowIndex][index];
  if (!ref) return;
  const button = terminalKeybarButton(config, ref);
  const label = await promptD(
    tr('settings.terminal_keybar_label'), tr('settings.terminal_keybar_label_hint'),
    button.label, tr('common.lanjut'), false, { maxLength: 12 }
  );
  if (label == null) return;
  let value = button.value;
  if (button.action === 'key') {
    value = await chooseDialog(tr('settings.terminal_keybar_choose_key'),
      TERMINAL_KEYBAR_KEYS.map(key => [key, key]));
    if (!value) return;
  } else if (button.action === 'text' || button.action === 'macro') {
    value = await promptD(
      button.action === 'macro'
        ? tr('settings.terminal_keybar_command_value')
        : tr('settings.terminal_keybar_text_value'),
      button.action === 'macro'
        ? tr('settings.terminal_keybar_command_warning')
        : tr('settings.terminal_keybar_text_hint'),
      button.action === 'macro' ? String(button.value || '').replace(/\r+$/, '') : button.value,
      tr('common.simpan'), false, { maxLength: 256 }
    );
    if (value == null) return;
  }
  const cleanLabel = label.trim();
  const cleanValue = button.action === 'macro' ? value.trim() : value;
  if (!cleanLabel || cleanLabel.length > 12 || /[\0\r\n]/.test(cleanLabel) ||
      ((button.action === 'key' || button.action === 'text' || button.action === 'macro') &&
        (!cleanValue.length || cleanValue.length > 256 || cleanValue.includes('\0'))) ||
      (button.action === 'macro' && /[\r\n]/.test(cleanValue))) {
    toast(tr('settings.terminal_keybar_invalid'), 'err');
    return;
  }
  const id = button.id || newTerminalButtonId(config, cleanLabel);
  if (!button.id) config.rows[rowIndex][index] = '@' + id;
  if (button.action === 'key' || button.action === 'text') {
    config.buttons[id] = { label: cleanLabel, action: button.action, value: cleanValue };
  } else if (button.action === 'macro') {
    config.buttons[id] = { label: cleanLabel, action: 'macro', macro: button.macro || id };
    config.macros[button.macro || id] = cleanValue + '\r';
  } else {
    config.buttons[id] = { label: cleanLabel, action: button.action };
  }
  await saveTerminalKeybarConfig(config);
}
function editTerminalKeybarButton(rowIndex, index) {
  const config = copyTerminalKeybarConfig();
  const ref = config.rows[rowIndex] && config.rows[rowIndex][index];
  if (!ref) return;
  const button = terminalKeybarButton(config, ref);
  const otherRow = rowIndex === 0 ? 1 : 0;
  sheet(button.label, [
    {
      label: tr('settings.terminal_keybar_edit'), icon: 'edit',
      fn: () => changeTerminalKeybarButton(rowIndex, index)
    },
    ...(index > 0 ? [{
      label: tr('settings.terminal_keybar_move_up'), icon: 'keyboard_arrow_up',
      fn: () => {
        [config.rows[rowIndex][index - 1], config.rows[rowIndex][index]] =
          [config.rows[rowIndex][index], config.rows[rowIndex][index - 1]];
        saveTerminalKeybarConfig(config);
      }
    }] : []),
    ...(index < config.rows[rowIndex].length - 1 ? [{
      label: tr('settings.terminal_keybar_move_down'), icon: 'keyboard_arrow_down',
      fn: () => {
        [config.rows[rowIndex][index + 1], config.rows[rowIndex][index]] =
          [config.rows[rowIndex][index], config.rows[rowIndex][index + 1]];
        saveTerminalKeybarConfig(config);
      }
    }] : []),
    ...(config.rows[otherRow].length < 12 ? [{
      label: tr('settings.terminal_keybar_move_other'), icon: 'swap_horiz',
      fn: () => {
        const [moved] = config.rows[rowIndex].splice(index, 1);
        config.rows[otherRow].push(moved);
        saveTerminalKeybarConfig(config);
      }
    }] : []),
    {
      label: tr('settings.terminal_keybar_remove'), icon: 'delete', red: true,
      fn: () => {
        config.rows[rowIndex].splice(index, 1);
        removeTerminalButtonIfUnused(config, ref);
        saveTerminalKeybarConfig(config);
      }
    }
  ]);
}
async function addTerminalKeybarButton(rowIndex) {
  const config = copyTerminalKeybarConfig();
  if (config.rows.flat().length >= 24 || config.rows[rowIndex].length >= 12) {
    toast(tr('settings.terminal_keybar_max'), 'err');
    return;
  }
  const type = await chooseDialog(tr('settings.terminal_keybar_add'), [
    [tr('settings.terminal_keybar_key'), 'key'],
    [tr('settings.terminal_keybar_text'), 'text'],
    [tr('settings.terminal_keybar_command'), 'command'],
    [tr('settings.terminal_keybar_copy'), 'copy'],
    [tr('settings.terminal_keybar_paste'), 'paste']
  ]);
  if (!type) return;
  let value = '';
  if (type === 'key') {
    value = await chooseDialog(tr('settings.terminal_keybar_choose_key'),
      TERMINAL_KEYBAR_KEYS.map(key => [key, key]));
    if (!value) return;
  }
  const defaultLabel = type === 'key' ? value.toLowerCase() : '';
  const label = await promptD(
    tr('settings.terminal_keybar_label'),
    tr('settings.terminal_keybar_label_hint'),
    defaultLabel, tr('common.lanjut'), false, { maxLength: 12 }
  );
  if (label == null) return;
  if (type === 'text' || type === 'command') {
    value = await promptD(
      type === 'command'
        ? tr('settings.terminal_keybar_command_value')
        : tr('settings.terminal_keybar_text_value'),
      type === 'command'
        ? tr('settings.terminal_keybar_command_warning')
        : tr('settings.terminal_keybar_text_hint'),
      '', tr('common.simpan'), false, { maxLength: 256 }
    );
    if (value == null) return;
  }
  const cleanLabel = label.trim();
  const cleanValue = type === 'command' ? value.trim() : value;
  if (!cleanLabel || cleanLabel.length > 12 || /[\0\r\n]/.test(cleanLabel) ||
      ((type === 'text' || type === 'command') && (!cleanValue.length || cleanValue.length > 256 || cleanValue.includes('\0'))) ||
      (type === 'command' && /[\r\n]/.test(cleanValue))) {
    toast(tr('settings.terminal_keybar_invalid'), 'err');
    return;
  }
  const id = newTerminalButtonId(config, cleanLabel);
  if (type === 'key') config.buttons[id] = { label: cleanLabel, action: 'key', value: cleanValue };
  else if (type === 'text') config.buttons[id] = { label: cleanLabel, action: 'text', value: cleanValue };
  else if (type === 'command') {
    config.macros[id] = cleanValue + '\r';
    config.buttons[id] = { label: cleanLabel, action: 'macro', macro: id };
  } else config.buttons[id] = { label: cleanLabel, action: type };
  config.rows[rowIndex].push('@' + id);
  await saveTerminalKeybarConfig(config);
}
function resetTerminalKeybar() {
  confirmD(
    tr('settings.terminal_keybar_reset'),
    tr('settings.terminal_keybar_reset_confirm'),
    tr('settings.terminal_keybar_reset'), false
  ).then(confirmed => {
    if (confirmed) saveTerminalKeybarConfig(JSON.parse(JSON.stringify(TERMINAL_KEYBAR_FALLBACK)));
  });
}

function renderTerminalKeybarSettings(group) {
  const card = group.card;
  const modes = h('div', 'terminal-config-modes');
  [
    ['gui', tr('settings.terminal_config_gui')],
    ['raw', tr('settings.terminal_config_raw')]
  ].forEach(([mode, label]) => {
    const button = h('button', terminalKeybarEditorMode === mode ? 'active' : '', label);
    button.type = 'button';
    button.onclick = () => { terminalKeybarEditorMode = mode; renderSettings(); };
    modes.append(button);
  });
  card.append(modes, stNote(tr('settings.terminal_keybar_hint')));

  if (!terminalExtraKeysLoaded) {
    card.append(stNote(tr('settings.terminal_config_loading')));
    if (!terminalKeybarEditorLoading) {
      terminalKeybarEditorLoading = true;
      loadTerminalExtraKeys().then(() => {
        terminalKeybarEditorLoading = false;
        if (S.view === 'settings') renderSettings();
      });
    }
    return;
  }

  if (terminalKeybarEditorMode === 'raw') {
    if (terminalExtraKeysLoadError) card.append(stNote(tr('settings.terminal_config_load_error', { error: terminalExtraKeysLoadError })));
    const area = h('textarea', 'terminal-properties-editor');
    area.value = terminalExtraKeysText;
    area.spellcheck = false;
    area.autocapitalize = 'off';
    area.autocomplete = 'off';
    area.setAttribute('aria-label', tr('settings.terminal_config_raw'));
    card.append(area);
    card.append(stRow({
      icon: 'save', label: tr('settings.terminal_config_save'),
      fn: async () => {
        try {
          await saveTerminalExtraKeys({ text: area.value });
          toast(tr('settings.terminal_config_saved'));
          renderSettings();
        } catch (error) {
          toast(error.message || tr('settings.terminal_keybar_invalid'), 'err');
        }
      }
    }));
    card.append(stRow({
      icon: 'refresh', label: tr('settings.terminal_config_reload'),
      fn: async () => {
        terminalExtraKeysLoaded = false;
        await loadTerminalExtraKeys(true);
        renderSettings();
      }
    }));
    return;
  }

  if (terminalExtraKeysLoadError || !terminalExtraKeysConfig) {
    card.append(stNote(tr('settings.terminal_config_gui_unavailable')));
    card.append(stRow({
      icon: 'refresh', label: tr('settings.terminal_config_reload'),
      fn: async () => {
        terminalExtraKeysLoaded = false;
        await loadTerminalExtraKeys(true);
        renderSettings();
      }
    }));
    return;
  }

  const config = terminalExtraKeysConfig;
  config.rows.forEach((row, rowIndex) => {
    card.append(stNote(tr('settings.terminal_keybar_row', { n: rowIndex + 1 })));
    row.forEach((ref, index) => {
      const button = terminalKeybarButton(config, ref);
      const type = button.action === 'macro' ? 'command' : button.action;
      const value = button.action === 'macro' ? String(button.value || '').replace(/\r+$/, '') :
        button.value || '';
      card.append(stRow({
        icon: ['command', 'macro'].includes(type) ? 'terminal' : type === 'text' ? 'text_fields' : 'keyboard',
        label: button.label,
        sub: ['copy', 'paste'].includes(type) ? tr('settings.terminal_keybar_type_action', { value: type.toUpperCase() }) :
          tr('settings.terminal_keybar_type_' + type, { value }),
        chevron: true,
        fn: () => editTerminalKeybarButton(rowIndex, index)
      }));
    });
    card.append(stRow({
      icon: 'add', label: tr('settings.terminal_keybar_add'),
      fn: () => addTerminalKeybarButton(rowIndex)
    }));
  });
  card.append(stRow({
    icon: 'restart_alt', label: tr('settings.terminal_keybar_reset'),
    fn: resetTerminalKeybar
  }));
}

SETTINGS_PAGES.tools = {
  title: () => tr('settings.terminal_files'),
  render(body) {
    const s = cfg();
    const term = stGroup(tr('app.terminal'));
    term.card.append(
      stStepper(tr('settings.font_size'), 10, 24, s.terminal.fontSize, v => setSetting('terminal.fontSize', v)),
      stSlider(tr('settings.scrollback'), 500, 50000, 500, s.terminal.scrollback, v => String(v), v => setSetting('terminal.scrollback', v)),
      stRow({
        label: tr('settings.shell'), value: s.terminal.shell, chevron: true,
        fn: async () => {
          const v = await promptD(tr('settings.shell'), tr('settings.shell_hint'), s.terminal.shell, tr('common.simpan'));
          if (v && /^\/[A-Za-z0-9._\/-]{1,120}$/.test(v.trim())) { setSetting('terminal.shell', v.trim()); renderSettings(); }
        }
      })
    );
    const keybar = stGroup(tr('settings.terminal_keybar'));
    renderTerminalKeybarSettings(keybar);
    const files = stGroup(tr('app.files'));
    files.card.append(stToggle(tr('settings.show_hidden'), s.files.showHidden, v => setSetting('files.showHidden', v)));
    const editor = stGroup(tr('settings.editor'));
    editor.card.append(
      stStepper(tr('settings.tab_size'), 2, 8, s.editor.tabSize, v => setSetting('editor.tabSize', v)),
      stToggle(tr('editor.bungkus_baris'), s.editor.wrap, v => { setSetting('editor.wrap', v); LS.set('vpsacc_wrap', v ? '1' : '0'); })
    );
    body.append(term, keybar, files, editor, stNote(tr('settings.tools_note')));
  }
};

SETTINGS_PAGES.security = {
  title: () => tr('settings.security'),
  async render(body) {
    const g = stGroup();
    const lockOpts = [0, 1, 5, 15, 30, 60, 120];
    const cur = cfg().security.autoLockMinutes;
    g.card.append(
      stRow({
        icon: 'lock_clock', color: '#5e5ce6', label: tr('settings.auto_lock'), sub: tr('settings.auto_lock_sub'),
        value: cur ? tr('settings.minutes', { n: cur }) : tr('settings.off'), chevron: true,
        fn: () => sheet(tr('settings.auto_lock'), lockOpts.map(n => ({
          label: n ? tr('settings.minutes', { n }) : tr('settings.off'), tick: n === cur,
          fn: () => { setSetting('security.autoLockMinutes', n); renderSettings(); }
        })))
      })
    );
    body.append(g);
    const info = await api('GET', '/security').catch(() => null);
    if (!info) return;
    const authMode = ['token', 'pattern', 'pin'].includes(info.authMode) ? info.authMode : 'token';
    const method = stGroup(tr('settings.login_method'));
    method.card.append(stRow({
      icon: 'lock', color: '#30d158', label: tr('settings.login_method'),
      value: tr('auth.method_' + authMode), chevron: true, fn: changeAuthMethod
    }), stNote(tr('settings.auth_weak_note')));
    if (authMode === 'token') method.card.append(stRow({
      icon: 'key', color: '#ff9f0a', label: tr('settings.change_token'), chevron: true, fn: changeToken
    }));
    body.append(method);
    const lim = stGroup(tr('settings.limits'));
    lim.card.append(
      stRow({ label: tr('settings.max_failures'), value: info.limits.maxAuthFailures }),
      stRow({ label: tr('settings.ban_minutes'), value: info.limits.banMinutes }),
      stRow({ label: tr('settings.trust_proxy'), value: info.limits.trustProxy }),
      stRow({ label: tr('settings.active_terminals'), value: info.sessions.terminals })
    );
    const bans = stGroup(tr('settings.bans'));
    if (!info.bans.length) bans.card.append(h('div', 'st-note', tr('settings.no_bans')));
    info.bans.forEach(ban => bans.card.append(stRow({
      label: ban.ip, sub: ban.bannedUntil ? tr('settings.banned_until', { time: new Date(ban.bannedUntil).toLocaleTimeString(I18N.current().replace('_', '-')) }) : tr('settings.attempts', { n: ban.attempts }),
      value: tr('settings.unban'),
      fn: async () => { await run(() => api('POST', '/security/unban', { ip: ban.ip })); renderSettings(); }
    })));
    const audit = stGroup(tr('settings.audit'));
    if (!info.audit.length) audit.card.append(h('div', 'st-note', tr('settings.no_audit')));
    info.audit.slice(0, 30).forEach(ev => audit.card.append(stRow({
      label: tr('settings.ev_' + ev.type.replace('.', '_')), sub: new Date(ev.at).toLocaleString(I18N.current().replace('_', '-')) + (ev.ip ? ' · ' + ev.ip : '')
    })));
    body.append(lim, bans, audit);
  }
};
async function changeAuthMethod() {
  const info = await api('GET', '/security').catch(() => null);
  if (!info) return;
  const currentMethod = ['token', 'pattern', 'pin'].includes(info.authMode) ? info.authMode : 'token';
  const method = await dialog({
    title: tr('settings.login_method'),
    cancelVal: null,
    buttons: [
      { label: tr('auth.method_token'), val: 'token' },
      { label: tr('auth.method_pattern'), val: 'pattern' },
      { label: tr('auth.method_pin'), val: 'pin' },
      { label: tr('common.batal'), val: null }
    ]
  });
  if (!method || method === currentMethod) return;

  const current = await credentialPrompt(currentMethod, tr('settings.verify_current'), tr('auth.prompt_' + currentMethod));
  if (current === null) return;
  let credential;
  if (method === 'token') {
    credential = await promptD(tr('settings.token_new'), tr('settings.token_new_hint'), '', tr('common.lanjut'), false, { inputType: 'password', maxLength: 256 });
    if (credential === null) return;
    if (credential.length < 12 || credential.length > 256 || /\s/.test(credential)) { toast(tr('settings.token_weak'), 'err'); return; }
    const again = await promptD(tr('settings.token_again'), tr('settings.token_new_hint'), '', tr('common.simpan'), false, { inputType: 'password', maxLength: 256 });
    if (again !== credential) { toast(tr('settings.token_mismatch'), 'err'); return; }
  } else {
    credential = await credentialPrompt(method, tr('settings.login_method'), tr('auth.setup_' + method));
    if (credential === null) return;
    const valid = method === 'pin' ? /^\d{6,12}$/.test(credential) : /^[1-9]{5,9}$/.test(credential) && new Set(credential).size === credential.length;
    if (!valid) { toast(tr('settings.auth_credential_invalid'), 'err'); return; }
    const again = await credentialPrompt(method, tr('settings.verify_new'), tr('auth.setup_' + method));
    if (again !== credential) { toast(tr('settings.auth_mismatch'), 'err'); return; }
  }
  const result = await run(() => api('POST', '/security/auth-method', { current, method, credential }));
  if (result) {
    renderSettings();
    toast(tr('settings.auth_method_changed', { method: tr('auth.method_' + method) }));
  }
}
async function changeToken() {
  const current = await promptD(tr('settings.change_token'), tr('settings.token_current'), '', tr('common.lanjut'), false, { inputType: 'password', maxLength: 256 });
  if (!current) return;
  const next = await promptD(tr('settings.change_token'), tr('settings.token_new'), '', tr('common.lanjut'), false, { inputType: 'password', maxLength: 256 });
  if (!next) return;
  const again = await promptD(tr('settings.change_token'), tr('settings.token_again'), '', tr('common.simpan'), false, { inputType: 'password', maxLength: 256 });
  if (again !== next) { toast(tr('settings.token_mismatch'), 'err'); return; }
  const result = await run(() => api('POST', '/security/token', { current: current.trim(), next: next.trim() }));
  if (!result) return;
  toast(tr('settings.token_changed'));
}

SETTINGS_PAGES.system = {
  title: () => tr('settings.system'),
  async render(body) {
    const sys = await api('GET', '/system').catch(() => null);
    if (!sys) return;
    const host = await api('GET', '/system/info').catch(() => null);
    const developer = await api('GET', '/developer/status').catch(() => null);
    const info = stGroup(tr('settings.server'));
    const kv = (k, v) => stRow({ label: k, value: v });
    info.card.append(
      kv(tr('settings.version'), sys.version),
      stRow({ label: tr('files.hostname'), value: (host && host.hostname) || sys.hostname || tr('settings.not_available'), fn: tapDeveloperHostname }),
      kv(tr('settings.user'), sys.user.name + ' (uid ' + sys.user.uid + ')'),
      kv(tr('settings.scope_mode'), sys.mode + (sys.isFull ? '' : ' · ' + sys.scope)), kv(tr('files.node'), sys.node), kv(tr('files.sistem'), sys.platform + ' ' + sys.arch),
      kv(tr('files.uptime'), tr('files.uptime_days', { d: Math.floor(sys.uptime / 86400), h: Math.floor((sys.uptime % 86400) / 3600) })),
      kv('panel.conf', sys.confPath || tr('settings.default_conf')), kv(tr('settings.data_dir'), sys.dataDir), kv(tr('settings.data_size'), formatBytes(sys.dataBytes))
    );
    if (host) {
      info.card.append(
        kv(tr('settings.os_release'), host.platform || tr('settings.not_available')),
        kv(tr('settings.kernel'), host.kernel || tr('settings.not_available')),
        kv(tr('settings.architecture'), host.architecture || tr('settings.not_available')),
        kv(tr('settings.privilege'), tr('settings.privilege_' + ((host.privilege && host.privilege.status) || 'unknown')))
      );
    }
    body.append(info);
    if (sys.warnings.length) {
      const warn = stGroup(tr('settings.warnings'));
      sys.warnings.forEach(text => warn.card.append(h('div', 'st-note', text)));
      body.append(warn);
    }
    const limits = stGroup(tr('settings.editable_limits'));
    sys.editable.forEach(key => limits.card.append(stRow({
      label: key, value: sys.conf[key] === undefined ? '' : sys.conf[key], chevron: true,
      fn: async () => {
        const v = await promptD(key, tr('settings.restart_needed'), String(sys.conf[key] === undefined ? '' : sys.conf[key]), tr('common.simpan'));
        if (v === null || v === undefined || v === '') return;
        const r = await run(() => api('PUT', '/system/conf', { [key]: Number(v) }));
        if (r) { toast(tr('settings.saved_restart')); renderSettings(); }
      }
    })));
    body.append(limits, stNote(tr('settings.restart_needed')));
    if (developer) {
      const dev = stGroup(tr('settings.dev_options'));
      if (developer.enabled) {
        dev.card.append(stToggle(tr('settings.dev_enabled'), true, async enabled => {
          const result = await run(() => api('PUT', '/developer/status', { enabled }));
          if (result) renderSettings();
          else renderSettings();
        }));
        dev.card.append(stRow({
          icon: 'security', label: tr('settings.network_security'), sub: tr('settings.firewall'),
          chevron: true, fn: goto('developer')
        }));
      } else if (developer.requested) {
        dev.card.append(stRow({
          label: tr('settings.dev_unavailable'), sub: tr('settings.dev_disable_note'),
          value: tr('settings.dev_disable'), fn: async () => {
            const result = await run(() => api('PUT', '/developer/status', { enabled: false }));
            if (result) renderSettings();
          }
        }));
      } else {
        dev.card.append(stNote(tr('settings.dev_tap_hint')));
      }
      body.append(dev);
    }
    if (typeof installEv !== 'undefined' && installEv) {
      const pwa = stGroup();
      pwa.card.append(stRow({ icon: 'install_mobile', label: tr('files.pasang_aplikasi'), fn: doInstall }));
      body.append(pwa);
    }
  }
};

SETTINGS_PAGES.developer = {
  title: () => tr('settings.dev_options'),
  async render(body) {
    const status = await api('GET', '/developer/status').catch(() => null);
    if (!status || !status.enabled) {
      body.append(stNote(tr('settings.dev_unavailable')));
      return;
    }
    const firewall = status.features.firewall;
    const group = stGroup(tr('settings.network_security'));
    group.card.append(stRow({
      icon: 'security', color: '#ff453a', label: tr('settings.firewall'),
      sub: firewall.available ? tr('settings.firewall_provider', { provider: firewall.provider }) : tr('settings.firewall_unavailable', { reason: tr('settings.firewall_reason_' + (firewall.reason || 'unavailable')) }),
      value: firewall.available ? '' : tr('settings.unavailable'),
      chevron: firewall.available, fn: firewall.available ? goto('firewall') : null
    }));
    const services = stGroup(tr('settings.developer_system'));
    services.card.append(stRow({
      icon: 'settings_applications', color: '#5856d6', label: tr('settings.system_services'),
      sub: tr('settings.system_services_sub'), chevron: true, fn: goto('system-services')
    }), stRow({
      icon: 'monitor_heart', color: '#30b0c7', label: tr('settings.system_diagnostics'),
      sub: tr('settings.system_diagnostics_sub'), chevron: true, fn: goto('system-diagnostics')
    }), stRow({
      icon: 'tune', color: '#ff9f0a', label: tr('settings.system_configuration'),
      sub: tr('settings.system_configuration_sub'), chevron: true, fn: goto('system-configuration')
    }), stRow({
      icon: 'schedule', color: '#30b0c7', label: tr('settings.runtime_tasks'),
      sub: tr('settings.runtime_tasks_sub'), chevron: true, fn: goto('runtime-tasks')
    }), stRow({
      icon: 'folder_open', color: '#34c759', label: tr('settings.filesystem_access'),
      sub: tr('settings.filesystem_access_sub'), chevron: true, fn: goto('filesystem-access')
    }));
    body.append(group, services, stNote(tr('settings.firewall_coexistence')));
  }
};

SETTINGS_PAGES['system-services'] = {
  title: () => tr('settings.system_services'),
  async render(body) {
    const status = await api('GET', '/developer/services/status').catch(() => null);
    if (!status || !status.available) {
      const reason = status ? tr('settings.system_services_reason_' + status.reason) : tr('settings.system_services_load_failed');
      body.append(stNote(tr('settings.system_services_unavailable', { reason })));
      return;
    }
    const statusGroup = stGroup(tr('settings.system_services_status'));
    statusGroup.card.append(stRow({
      label: tr('settings.system_services_manager'),
      value: 'systemd ' + status.systemdVersion
    }));
    const actions = stGroup();
    actions.card.append(
      stRow({
        icon: 'add', color: '#30b0c7', label: tr('settings.system_service_custom'),
        sub: tr('settings.system_service_custom_sub'), chevron: true,
        fn: () => createNodeSystemService(status.nodePath)
      }),
      stRow({
        icon: 'refresh', label: tr('settings.system_services_reload'),
        fn: async () => {
          if (!await confirmD(
            tr('settings.system_services_reload'),
            tr('settings.system_services_reload_confirm'),
            tr('settings.system_services_reload'), true
          )) return;
          const result = await run(() => api('POST', '/developer/services/daemon-reload'));
          if (result) { toast(tr('settings.system_services_reloaded')); renderSettings(); }
        }
      })
    );
    const list = await api('GET', '/developer/services').catch(() => null);
    const services = stGroup(tr('settings.system_services_list'));
    if (!list) {
      services.card.append(stNote(tr('settings.system_services_load_failed')));
    } else if (!list.items.length) {
      services.card.append(stNote(tr('settings.system_services_empty')));
    } else {
      list.items.forEach(item => {
        const bootKey = item.unitFileState === 'enabled-runtime' ? 'enabled_runtime' :
          (['enabled', 'disabled', 'static', 'masked'].includes(item.unitFileState) ? item.unitFileState : 'unknown');
        services.card.append(stRow({
          label: item.unit,
          sub: [item.description, tr('settings.system_services_boot_' + bootKey)].filter(Boolean).join(' · '),
          value: tr('settings.system_services_state_' + item.state),
          chevron: true, fn: () => pushSettings('system-service', { unit: item.unit })
        }));
      });
      if (list.truncated) services.card.append(stNote(tr('settings.system_services_truncated')));
    }
    body.append(statusGroup, actions, services);
  }
};

SETTINGS_PAGES['system-service'] = {
  title: params => params && params.unit ? params.unit : tr('settings.system_services'),
  async render(body, params) {
    const unit = params && params.unit;
    if (!unit) { body.append(stNote(tr('settings.system_services_load_failed'))); return; }
    const detail = await api('GET', '/developer/services/' + encodeURIComponent(unit)).catch(() => null);
    if (!detail) { body.append(stNote(tr('settings.system_services_load_failed'))); return; }

    const bootKey = detail.unitFileState === 'enabled-runtime' ? 'enabled_runtime' :
      (['enabled', 'disabled', 'static', 'masked'].includes(detail.unitFileState) ? detail.unitFileState : 'unknown');
    const info = stGroup(tr('settings.system_service_details'));
    info.card.append(
      stRow({ label: tr('settings.system_service_description'), value: detail.description }),
      stRow({ label: tr('settings.system_services_state'), value: tr('settings.system_services_state_' + detail.state) }),
      stRow({ label: tr('settings.system_services_boot'), value: tr('settings.system_services_boot_' + bootKey) }),
      stRow({ label: tr('settings.system_service_type'), value: detail.type || '—' }),
      stRow({ label: tr('settings.system_service_pid'), value: detail.mainPid ? detail.mainPid : '—' })
    );
    if (detail.fragmentPath) info.card.append(stRow({
      label: tr('settings.system_service_unit_file'), value: detail.fragmentPath
    }));
    const groups = [info];
    if (detail.protected) groups.push(stNote(tr('settings.system_service_protected_note', { unit })));

    const dependencyKeys = [
      ['requires', 'settings.system_service_requires'],
      ['wants', 'settings.system_service_wants'],
      ['after', 'settings.system_service_after'],
      ['before', 'settings.system_service_before'],
      ['conflicts', 'settings.system_service_conflicts'],
      ['requisite', 'settings.system_service_requisite'],
      ['partOf', 'settings.system_service_part_of']
    ];
    const dependencies = stGroup(tr('settings.system_service_dependencies'));
    dependencyKeys.forEach(([key, label]) => {
      const values = detail.dependencies[key];
      if (values && values.length) dependencies.card.append(stRow({ label: tr(label), value: values.join(', ') }));
    });
    if (dependencies.card.children.length) groups.push(dependencies);

    const controls = stGroup(tr('settings.system_service_actions'));
    const runAction = async action => {
      const destructive = ['stop', 'restart', 'disable'].includes(action);
      let confirmation;
      if (detail.protected && destructive) {
        confirmation = await promptD(
          tr('settings.system_service_critical_title'),
          tr('settings.system_service_critical_prompt', { unit }),
          '', tr('common.lanjut')
        );
        if (confirmation !== unit) return;
      } else if (destructive && !await confirmD(
        tr('settings.system_service_confirm_title'),
        tr('settings.system_service_confirm', { action: tr('settings.system_service_action_' + action), unit }),
        tr('settings.system_service_action_' + action), true
      )) return;
      const result = await run(() => api(
        'POST', '/developer/services/' + encodeURIComponent(unit) + '/action',
        { action, confirmation }
      ));
      if (result) { toast(tr('settings.system_service_action_done', { action: tr('settings.system_service_action_' + action) })); renderSettings(); }
    };
    if (detail.state !== 'active') controls.card.append(stRow({
      icon: 'play_arrow', label: tr('settings.system_service_action_start'), fn: () => runAction('start')
    }));
    if (detail.state === 'active' || detail.state === 'failed') controls.card.append(stRow({
      icon: 'stop', label: tr('settings.system_service_action_stop'), danger: true, fn: () => runAction('stop')
    }));
    controls.card.append(stRow({
      icon: 'restart_alt', label: tr('settings.system_service_action_restart'),
      danger: detail.protected, fn: () => runAction('restart')
    }));
    if (detail.unitFileState === 'enabled' || detail.unitFileState === 'enabled-runtime') {
      controls.card.append(stRow({
        icon: 'toggle_off', label: tr('settings.system_service_action_disable'),
        danger: true, fn: () => runAction('disable')
      }));
    } else if (detail.unitFileState === 'disabled') {
      controls.card.append(stRow({
        icon: 'toggle_on', label: tr('settings.system_service_action_enable'), fn: () => runAction('enable')
      }));
    }
    controls.card.append(stRow({
      icon: 'article', label: tr('settings.system_service_logs'), fn: async () => {
        const result = await run(() => api('GET', '/developer/services/' + encodeURIComponent(unit) + '/logs?lines=100'));
        if (!result) return;
        const logs = stGroup(tr('settings.system_service_logs'));
        const output = h('pre', 'st-note', result.output || tr('settings.system_service_logs_empty'));
        output.style.maxHeight = '45dvh';
        output.style.overflow = 'auto';
        output.style.whiteSpace = 'pre-wrap';
        output.style.wordBreak = 'break-word';
        output.style.fontFamily = 'var(--mono)';
        logs.card.append(output);
        body.append(logs);
      }
    }));
    groups.push(controls);
    body.append(...groups);
  }
};

SETTINGS_PAGES['system-configuration'] = {
  title: () => tr('settings.system_configuration'),
  async render(body) {
    const status = await api('GET', '/developer/configuration/status').catch(() => null);
    if (!status || !status.available) {
      body.append(stNote(tr('settings.system_configuration_unavailable', {
        reason: tr('settings.system_configuration_reason_' + ((status && status.reason) || 'source_unavailable'))
      })));
      return;
    }
    const data = await api('GET', '/developer/configuration').catch(() => null);
    if (!data || !data.available) {
      body.append(stNote(tr('settings.system_configuration_load_failed')));
      return;
    }
    const mutate = async (type, input, label) => {
      const preview = await run(() => api('POST', '/developer/configuration/' + type + '/preview', input));
      if (!preview) return;
      const lines = [label];
      if (preview.before !== undefined || preview.after !== undefined) {
        lines.push(tr('settings.system_configuration_change', {
          before: preview.before == null ? tr('settings.not_available') : preview.before,
          after: preview.after == null ? tr('settings.not_available') : preview.after
        }));
      }
      if (preview.content) lines.push(preview.content);
      (preview.warnings || []).forEach(key => lines.push(tr('settings.system_configuration_warning_' + key)));
      const danger = preview.risk === 'high' || preview.risk === 'critical';
      if (!await confirmD(
        tr('settings.system_configuration_preview'),
        lines.join('\n\n'), tr('settings.system_configuration_apply'), danger
      )) return;
      const result = await run(() => api('POST', '/developer/configuration/' + type, {
        previewId: preview.previewId
      }));
      if (result) {
        toast(tr('settings.system_configuration_applied'));
        renderSettings();
      }
    };
    const kernel = stGroup(tr('settings.system_configuration_kernel'));
    const kernelInfo = data.sections.kernel;
    if (kernelInfo.available) {
      kernel.card.append(
        stRow({ label: tr('settings.system_configuration_kernel_type'), value: kernelInfo.type }),
        stRow({ label: tr('settings.system_configuration_kernel_release'), value: kernelInfo.release }),
        stRow({ label: tr('settings.system_configuration_architecture'), value: kernelInfo.architecture })
      );
    } else kernel.card.append(stNote(tr('settings.system_configuration_section_unavailable', {
      reason: tr('settings.system_configuration_reason_' + kernelInfo.reason)
    })));

    const sysctl = stGroup(tr('settings.system_configuration_sysctl'));
    const sysctlInfo = data.sections.sysctl;
    if (!sysctlInfo.available) {
      sysctl.card.append(stNote(tr('settings.system_configuration_section_unavailable', {
        reason: tr('settings.system_configuration_reason_' + sysctlInfo.reason)
      })));
    } else {
      sysctlInfo.items.forEach(item => sysctl.card.append(stRow({
        label: item.key,
        value: item.available ? String(item.activeValue) : tr('settings.unavailable'),
        sub: item.available
          ? tr('settings.system_configuration_persistent', {
            value: item.persistentValue == null ? tr('settings.system_configuration_not_managed') : item.persistentValue
          }) + ' · ' + tr('settings.system_configuration_range', { min: item.min, max: item.max })
          : tr('settings.system_configuration_reason_source_unavailable'),
        fn: status.writable && item.available ? async () => {
          const value = await promptD(
            item.key, tr('settings.system_configuration_enter_value', { min: item.min, max: item.max }),
            String(item.activeValue), tr('common.simpan'), false,
            { inputType: 'number', inputMode: 'numeric' }
          );
          if (value == null || value === '') return;
          await mutate('sysctl', { key: item.key, value: String(value) }, item.key);
        } : null
      })));
    }

    const host = stGroup(tr('settings.system_configuration_host'));
    const hostInfo = data.sections.host;
    if (hostInfo.available) {
      host.card.append(stRow({
        icon: 'edit', label: tr('settings.system_configuration_hostname'),
        value: hostInfo.active, sub: tr('settings.system_configuration_persistent', {
          value: hostInfo.configured || tr('settings.not_available')
        }),
        fn: status.writable ? async () => {
          const hostname = await promptD(
            tr('settings.system_configuration_hostname'), tr('settings.system_configuration_hostname_hint'),
            hostInfo.active, tr('common.simpan')
          );
          if (hostname == null || hostname === '') return;
          await mutate('hostname', { hostname }, tr('settings.system_configuration_hostname'));
        } : null
      }));
    } else host.card.append(stNote(tr('settings.system_configuration_section_unavailable', {
      reason: tr('settings.system_configuration_reason_' + hostInfo.reason)
    })));

    const time = stGroup(tr('settings.system_configuration_time'));
    const timeInfo = data.sections.time;
    if (timeInfo.available) {
      time.card.append(stRow({
        icon: 'schedule', label: tr('settings.system_configuration_timezone'),
        value: timeInfo.timezone || tr('settings.not_available'),
        sub: tr('settings.system_configuration_time_sync', {
          ntp: timeInfo.ntp == null ? tr('settings.not_available') : tr(timeInfo.ntp ? 'settings.system_configuration_enabled' : 'settings.system_configuration_disabled'),
          synchronized: timeInfo.ntpSynchronized == null
            ? tr('settings.not_available')
            : tr(timeInfo.ntpSynchronized ? 'settings.system_configuration_yes' : 'settings.system_configuration_no')
        }),
        fn: status.writable ? async () => {
          const timezone = await promptD(
            tr('settings.system_configuration_timezone'), tr('settings.system_configuration_timezone_hint'),
            timeInfo.timezone, tr('common.simpan')
          );
          if (timezone == null || timezone === '') return;
          await mutate('timezone', { timezone }, tr('settings.system_configuration_timezone'));
        } : null
      }));
    } else time.card.append(stNote(tr('settings.system_configuration_section_unavailable', {
      reason: tr('settings.system_configuration_reason_' + timeInfo.reason)
    })));

    const limits = stGroup(tr('settings.system_configuration_limits'));
    const limitsInfo = data.sections.limits;
    if (!limitsInfo.available) {
      limits.card.append(stNote(tr('settings.system_configuration_section_unavailable', {
        reason: tr('settings.system_configuration_reason_' + limitsInfo.reason)
      })));
    } else {
      limits.card.append(stNote(tr('settings.system_configuration_limits_note', {
        file: limitsInfo.managedFile
      })));
      limitsInfo.process.slice(0, 12).forEach(item => limits.card.append(stRow({
        label: item.name, value: item.soft + ' / ' + item.hard,
        sub: item.units
      })));
      limitsInfo.managed.forEach(item => limits.card.append(stRow({
        label: item.user + ' · ' + item.resource + ' · ' + item.kind,
        value: item.value
      })));
      if (status.writable) {
        const managedPairs = [...new Map(limitsInfo.managed.map(item => [
          item.user + '\0' + item.resource, { user: item.user, resource: item.resource }
        ])).values()];
        managedPairs.forEach(item => limits.card.append(stRow({
          icon: 'delete', danger: true,
          label: tr('settings.system_configuration_limit_remove', item),
          fn: () => mutate('limits', { ...item, remove: true }, tr('settings.system_configuration_limits'))
        })));
      }
      if (status.writable) limits.card.append(stRow({
        icon: 'add', label: tr('settings.system_configuration_limit_add'),
        sub: tr('settings.system_configuration_limit_add_sub'),
        fn: async () => {
          const user = await promptD(tr('settings.system_configuration_limit_user'), tr('settings.system_configuration_limit_user_hint'), '', tr('common.lanjut'));
          if (user == null || user === '') return;
          const resource = await promptD(
            tr('settings.system_configuration_limit_resource'),
            tr('settings.system_configuration_limit_resource_hint'), 'nofile', tr('common.lanjut')
          );
          if (resource == null || resource === '') return;
          const soft = await promptD(tr('settings.system_configuration_limit_soft'), '', '1024', tr('common.lanjut'));
          if (soft == null || soft === '') return;
          const hard = await promptD(tr('settings.system_configuration_limit_hard'), '', '4096', tr('common.simpan'));
          if (hard == null || hard === '') return;
          await mutate('limits', { user, resource, soft, hard }, tr('settings.system_configuration_limits'));
        }
      }));
    }

    const swap = stGroup(tr('settings.system_configuration_swap'));
    const swapInfo = data.sections.swap;
    if (!swapInfo.available) {
      swap.card.append(stNote(tr('settings.system_configuration_section_unavailable', {
        reason: tr('settings.system_configuration_reason_' + swapInfo.reason)
      })));
    } else {
      swap.card.append(stNote(tr('settings.system_configuration_swap_memory', {
        used: formatBytes(swapInfo.totalBytes - swapInfo.freeBytes),
        total: formatBytes(swapInfo.totalBytes),
        available: swapInfo.availableMemoryBytes == null ? tr('settings.not_available') : formatBytes(swapInfo.availableMemoryBytes)
      })));
      swapInfo.items.forEach(item => swap.card.append(stRow({
        label: item.source,
        value: item.active ? tr('settings.system_configuration_enabled') : tr('settings.system_configuration_disabled'),
        sub: item.active
          ? tr('settings.system_configuration_swap_usage', {
            used: formatBytes(item.usedBytes), total: formatBytes(item.sizeBytes)
          })
          : tr('settings.system_configuration_swap_runtime_note'),
        fn: status.writable && (item.active || item.configured) ? () => mutate('swap', {
          action: item.active ? 'disable' : 'enable', source: item.source
        }, item.source) : null
      })));
      if (!swapInfo.items.length) swap.card.append(stNote(tr('settings.system_configuration_swap_empty')));
    }

    const modules = stGroup(tr('settings.system_configuration_modules'));
    const moduleInfo = data.sections.modules;
    if (!moduleInfo.available) {
      modules.card.append(stNote(tr('settings.system_configuration_section_unavailable', {
        reason: tr('settings.system_configuration_reason_' + moduleInfo.reason)
      })));
    } else {
      moduleInfo.items.slice(0, 30).forEach(item => modules.card.append(stRow({
        label: item.name,
        value: tr('settings.system_configuration_module_users', { count: item.useCount }),
        sub: tr('settings.system_configuration_module_size', { size: formatBytes(item.sizeBytes) })
      })));
      if (moduleInfo.truncated || moduleInfo.items.length > 30) {
        modules.card.append(stNote(tr('settings.system_configuration_module_limit', { count: 30 })));
      }
      modules.card.append(stNote(tr('settings.system_configuration_modules_readonly')));
    }

    const groups = [kernel, sysctl, host, time, limits, swap, modules];
    if (data.backups.length) {
      const backups = stGroup(tr('settings.system_configuration_backups'));
      data.backups.forEach(item => backups.card.append(stRow({
        icon: 'undo', label: tr('settings.system_configuration_backup_' + item.type),
        sub: [item.description, new Date(item.createdAt).toLocaleString(I18N.current().replace('_', '-'))].filter(Boolean).join(' · '),
        danger: true,
        fn: status.writable ? async () => {
          if (!await confirmD(
            tr('settings.system_configuration_rollback'),
            tr('settings.system_configuration_rollback_confirm', { description: item.description }),
            tr('settings.system_configuration_rollback'), true
          )) return;
          const result = await run(() => api('POST', '/developer/configuration/rollback', { backupId: item.id }));
          if (result) { toast(tr('settings.system_configuration_rolled_back')); renderSettings(); }
        } : null
      })));
      groups.push(backups);
    }
    if (!status.writable) groups.push(stNote(tr('settings.system_configuration_readonly')));
    body.append(...groups);
  }
};

SETTINGS_PAGES['system-diagnostics'] = {
  title: () => tr('settings.system_diagnostics'),
  async render(body) {
    const current = () => {
      const top = settingsStack[settingsStack.length - 1];
      return S.view === 'settings' && top && top.id === 'system-diagnostics' && $('#osSettingsBody') === body;
    };
    const status = await api('GET', '/developer/diagnostics/status').catch(() => null);
    if (!current()) return;
    if (!status || !status.available) {
      const reason = status
        ? tr('settings.system_diagnostics_reason_' + status.reason)
        : tr('settings.system_diagnostics_load_failed');
      body.append(stNote(tr('settings.system_diagnostics_unavailable', { reason })));
      return;
    }

    let logSource = 'events';
    let refreshing = false;
    const statusText = h('div', 'st-note', tr('settings.system_diagnostics_loading'));
    const dashboard = h('div', '');
    const logStatus = h('div', 'st-note', tr('settings.system_diagnostics_loading'));
    const logOutput = h('pre', 'st-note');
    logOutput.style.maxHeight = '40dvh';
    logOutput.style.overflow = 'auto';
    logOutput.style.whiteSpace = 'pre-wrap';
    logOutput.style.wordBreak = 'break-word';
    logOutput.style.fontFamily = 'var(--mono)';
    const refresh = stGroup();
    refresh.card.append(stRow({
      icon: 'refresh', label: tr('settings.system_diagnostics_refresh'),
      sub: tr('settings.system_diagnostics_snapshot_note', { seconds: status.refreshIntervalSeconds || 15 }),
      fn: loadSnapshot
    }));
    const logs = stGroup(tr('settings.system_diagnostics_logs'));
    logs.card.append(
      stSeg([
        ['kernel', tr('settings.system_diagnostics_log_kernel')],
        ['boot', tr('settings.system_diagnostics_log_boot')],
        ['events', tr('settings.system_diagnostics_log_events')]
      ], logSource, value => {
        logSource = value;
        loadLogs();
      }),
      stRow({
        icon: 'refresh', label: tr('settings.system_diagnostics_log_refresh'), fn: loadLogs
      }),
      logStatus,
      logOutput
    );
    body.append(refresh, statusText, dashboard, logs);

    function unavailableText(section) {
      return tr('settings.system_diagnostics_section_unavailable', {
        reason: tr('settings.system_diagnostics_reason_' + (section.reason || 'source_unavailable'))
      });
    }
    function rate(value) {
      return value == null ? tr('settings.system_diagnostics_waiting_sample') : formatBytes(value) + '/s';
    }
    function percent(value) {
      return value == null ? tr('settings.not_available') : Number(value).toFixed(1) + '%';
    }
    function appendUnavailable(group, section) {
      group.card.append(stNote(unavailableText(section)));
    }
    function appendRows(group, section, renderItems, emptyKey) {
      if (!section || !section.available) { appendUnavailable(group, section || {}); return; }
      if (section.source) group.card.append(stNote(tr('settings.system_diagnostics_source', { source: section.source })));
      if (!section.items.length) { group.card.append(stNote(tr(emptyKey))); return; }
      renderItems(section.items, group);
      if (section.truncated) {
        group.card.append(stNote(tr('settings.system_diagnostics_limited', {
          count: section.items.length
        })));
      }
      if (section.unavailableMounts) group.card.append(stNote(tr(
        'settings.system_diagnostics_mounts_unavailable', { count: section.unavailableMounts }
      )));
    }
    function addSourceRow(group, key, value, source) {
      group.card.append(stRow({ label: tr(key), value, sub: source || '' }));
    }
    function renderOverview(data) {
      dashboard.textContent = '';
      const sections = data.sections;
      const health = stGroup(tr('settings.system_diagnostics_health'));
      health.card.append(stRow({
        label: tr('settings.system_diagnostics_health_state'),
        value: tr('settings.system_diagnostics_health_' + data.health.state),
        sub: data.health.issues.map(issue => tr(
          'settings.system_diagnostics_issue_' + issue.key,
          issue.count ? { count: issue.count } : {}
        )).join(' · ') || tr('settings.system_diagnostics_no_alerts')
      }));
      health.card.append(stNote(tr('settings.system_diagnostics_health_note')));
      dashboard.append(health);

      const metrics = stGroup(tr('settings.system_diagnostics_metrics'));
      if (sections.cpu.available) {
        addSourceRow(metrics, 'settings.system_diagnostics_cpu', percent(sections.cpu.usagePercent), sections.cpu.source);
        metrics.card.append(stRow({
          label: tr('settings.system_diagnostics_cpu_cores'),
          value: String(sections.cpu.cores)
        }));
      } else appendUnavailable(metrics, sections.cpu);
      if (sections.memory.available) {
        addSourceRow(metrics, 'settings.system_diagnostics_memory', percent(sections.memory.usedPercent), sections.memory.source);
        metrics.card.append(stRow({
          label: tr('settings.system_diagnostics_memory_used'),
          value: formatBytes(sections.memory.usedBytes) + ' / ' + formatBytes(sections.memory.totalBytes),
          sub: tr('settings.system_diagnostics_memory_available', { value: formatBytes(sections.memory.availableBytes) })
        }));
      } else appendUnavailable(metrics, sections.memory);
      if (sections.swap.available) {
        metrics.card.append(stRow({
          label: tr('settings.system_diagnostics_swap'),
          value: sections.swap.totalBytes ? percent(sections.swap.usedPercent) : tr('settings.system_diagnostics_swap_none'),
          sub: sections.swap.totalBytes
            ? formatBytes(sections.swap.usedBytes) + ' / ' + formatBytes(sections.swap.totalBytes) + ' · ' + sections.swap.source
            : sections.swap.source
        }));
      } else appendUnavailable(metrics, sections.swap);
      if (sections.loadAverage.available) {
        addSourceRow(metrics, 'settings.system_diagnostics_load', [
          sections.loadAverage.one, sections.loadAverage.five, sections.loadAverage.fifteen
        ].map(value => Number(value).toFixed(2)).join(' / '), sections.loadAverage.source);
      } else appendUnavailable(metrics, sections.loadAverage);
      dashboard.append(metrics);

      const storage = stGroup(tr('settings.system_diagnostics_storage'));
      appendRows(storage, sections.storage, (items, group) => items.slice(0, 16).forEach(item => {
        group.card.append(stRow({
          label: item.mountPoint,
          value: percent(item.usedPercent),
          sub: tr('settings.system_diagnostics_storage_detail', {
            used: formatBytes(item.usedBytes), total: formatBytes(item.totalBytes),
            inode: item.inodeUsedPercent == null ? tr('settings.not_available') : percent(item.inodeUsedPercent)
          })
        }));
      }), 'settings.system_diagnostics_no_storage');
      if (sections.storage.available && sections.storage.items.length > 16) {
        storage.card.append(stNote(tr('settings.system_diagnostics_limited', { count: 16 })));
      }
      dashboard.append(storage);

      const diskIo = stGroup(tr('settings.system_diagnostics_disk_io'));
      appendRows(diskIo, sections.diskIo, (items, group) => items.slice(0, 16).forEach(item => {
        group.card.append(stRow({
          label: item.device,
          value: tr('settings.system_diagnostics_io_rates', {
            read: rate(item.readBytesPerSecond), written: rate(item.writtenBytesPerSecond)
          }),
          sub: tr('settings.system_diagnostics_io_totals', {
            read: formatBytes(item.readBytes), written: formatBytes(item.writtenBytes)
          })
        }));
      }), 'settings.system_diagnostics_no_disk_io');
      dashboard.append(diskIo);

      const network = stGroup(tr('settings.system_diagnostics_network'));
      appendRows(network, sections.network, (items, group) => items.forEach(item => {
        group.card.append(stRow({
          label: item.name,
          value: tr('settings.system_diagnostics_network_rates', {
            rx: rate(item.rxBytesPerSecond), tx: rate(item.txBytesPerSecond)
          }),
          sub: tr('settings.system_diagnostics_network_totals', {
            rx: formatBytes(item.rxBytes), tx: formatBytes(item.txBytes),
            errors: item.rxErrors + item.txErrors, drops: item.rxDrops + item.txDrops
          })
        }));
      }), 'settings.system_diagnostics_no_network');
      dashboard.append(network);

      const ports = stGroup(tr('settings.system_diagnostics_ports'));
      appendRows(ports, sections.listeningPorts, (items, group) => {
        const visible = items.slice(0, 100);
        const text = visible.map(item => item.protocol.toUpperCase() + ' ' + item.family + ' ' + item.address + ':' + item.port).join('\n');
        const output = h('pre', 'st-note', text);
        output.style.maxHeight = '35dvh';
        output.style.overflow = 'auto';
        output.style.whiteSpace = 'pre-wrap';
        group.card.append(output);
        if (items.length > visible.length) group.card.append(stNote(tr('settings.system_diagnostics_limited', { count: visible.length })));
      }, 'settings.system_diagnostics_no_ports');
      dashboard.append(ports);

      const failed = stGroup(tr('settings.system_diagnostics_failed_services'));
      appendRows(failed, data.failedServices, (items, group) => items.forEach(item => group.card.append(stRow({
        label: item.unit, value: item.subState, sub: item.description
      }))), 'settings.system_diagnostics_no_failed_services');
      dashboard.append(failed);
      statusText.textContent = tr('settings.system_diagnostics_sampled_at', {
        time: new Date(data.sampledAt).toLocaleString(I18N.current().replace('_', '-')),
        mode: tr('settings.system_diagnostics_mode_snapshot')
      });
    }
    async function loadSnapshot() {
      if (refreshing || !current()) return;
      refreshing = true;
      try {
        const data = await api('GET', '/developer/diagnostics').catch(() => null);
        if (!current()) return;
        if (!data || !data.available) {
          statusText.textContent = tr('settings.system_diagnostics_load_failed');
          return;
        }
        renderOverview(data);
      } finally {
        refreshing = false;
      }
    }
    async function loadLogs() {
      if (!current()) return;
      const result = await api('GET', '/developer/diagnostics/logs?source=' + encodeURIComponent(logSource) + '&lines=100').catch(() => null);
      if (!current()) return;
      if (!result || !result.available) {
        logStatus.textContent = tr('settings.system_diagnostics_log_unavailable', {
          reason: tr('settings.system_diagnostics_reason_' + ((result && result.reason) || 'journal_unavailable'))
        });
        logOutput.textContent = '';
        return;
      }
      logStatus.textContent = tr('settings.system_diagnostics_log_sampled_at', {
        time: new Date(result.sampledAt).toLocaleString(I18N.current().replace('_', '-')),
        range: tr('settings.system_diagnostics_log_range_' + result.range),
        mode: tr('settings.system_diagnostics_mode_snapshot'),
        source: 'journalctl (' + result.source + ')'
      });
      logOutput.textContent = result.items.length
        ? result.items.map(item => [item.timestamp, item.unit, item.message].filter(Boolean).join(' ')).join('\n')
        : tr('settings.system_diagnostics_log_empty');
    }
    await loadSnapshot();
    if (current()) {
      await loadLogs();
      diagnosticsRefreshTimer = setInterval(() => {
        if (!current()) {
          clearInterval(diagnosticsRefreshTimer);
          diagnosticsRefreshTimer = null;
          return;
        }
        loadSnapshot().then(() => logSource === 'events' ? loadLogs() : null).catch(() => {
          if (current()) statusText.textContent = tr('settings.system_diagnostics_load_failed');
        });
      }, (status.refreshIntervalSeconds || 15) * 1000);
    }
  }
};

SETTINGS_PAGES['filesystem-access'] = {
  title: () => tr('settings.filesystem_access'),
  async render(body) {
    const status = await api('GET', '/developer/filesystem/status').catch(() => null);
    if (!status || !status.available) {
      body.append(stNote(tr('settings.filesystem_unavailable', {
        reason: tr('settings.filesystem_reason_' + ((status && status.reason) || 'source_unavailable'))
      })));
      return;
    }
    const data = await api('GET', '/developer/filesystem').catch(() => null);
    if (!data || !data.available) {
      body.append(stNote(tr('settings.filesystem_load_failed')));
      return;
    }
    body.append(stRow({
      icon: 'refresh', label: tr('settings.filesystem_refresh'),
      fn: () => renderSettings()
    }));

    async function runMountAction(item) {
      const action = item.mounted ? 'unmount' : 'mount';
      const preview = await run(() => api('POST', '/developer/filesystem/mount/preview', {
        action, target: item.target
      }));
      if (!preview) return;
      if (!await confirmD(
        tr('settings.filesystem_mount_preview'),
        tr('settings.filesystem_mount_change', {
          action: tr('settings.filesystem_action_' + action),
          target: preview.target, source: preview.source, filesystem: preview.filesystem
        }) + '\n\n' + tr('settings.filesystem_mount_warning'),
        tr('settings.filesystem_action_' + action), true
      )) return;
      const confirmation = await promptD(
        tr('settings.filesystem_mount_confirm'),
        tr('settings.filesystem_mount_confirm_hint', { target: preview.target }),
        '', tr('common.lanjut')
      );
      if (confirmation !== preview.target) {
        if (confirmation != null) toast(tr('settings.filesystem_confirmation_mismatch'));
        return;
      }
      const result = await run(() => api('POST', '/developer/filesystem/mount/apply', {
        previewId: preview.previewId, confirmation
      }));
      if (result) {
        toast(tr('settings.filesystem_mount_applied'));
        renderSettings();
      }
    }

    async function editAcl(target, existing = null) {
      let action = 'set';
      let kind = existing ? existing.kind : null;
      let id = existing && existing.qualifier;
      let permissions = null;
      if (!existing) {
        const selected = await chooseDialog(tr('settings.filesystem_acl_add'), [
          [tr('settings.filesystem_acl_user'), 'user'],
          [tr('settings.filesystem_acl_group'), 'group']
        ]);
        if (!selected) return;
        kind = selected;
        id = await promptD(
          tr('settings.filesystem_acl_id'),
          tr('settings.filesystem_acl_id_hint'), '', tr('common.lanjut'),
          false, { inputType: 'number', inputMode: 'numeric' }
        );
        if (id == null || id === '') return;
        permissions = await promptD(
          tr('settings.filesystem_acl_permissions'),
          tr('settings.filesystem_acl_permissions_hint'), 'r--', tr('common.lanjut')
        );
        if (permissions == null || permissions === '') return;
      } else {
        action = await chooseDialog(tr('settings.filesystem_acl_edit'), [
          [tr('settings.filesystem_acl_edit'), 'set'],
          [tr('settings.filesystem_acl_remove'), 'remove']
        ]);
        if (!action) return;
        id = existing.qualifier;
        if (action === 'set') {
          permissions = await promptD(
            tr('settings.filesystem_acl_permissions'),
            tr('settings.filesystem_acl_permissions_hint'),
            existing.permissions, tr('common.lanjut')
          );
          if (permissions == null || permissions === '') return;
        }
      }
      const preview = await run(() => api('POST', '/developer/filesystem/acl/preview', {
        action, path: target, kind, id: Number(id), permissions
      }));
      if (!preview) return;
      const summary = [
        tr('settings.filesystem_acl_change', {
        target: preview.target, kind: tr('settings.filesystem_acl_' + preview.kind),
        id: preview.id,
        before: preview.before || tr('settings.filesystem_none'),
        after: preview.after || tr('settings.filesystem_none')
        }),
        ...(preview.changes || []).map(change => tr('settings.filesystem_acl_change_line', {
          entry: change.entry,
          before: change.before || tr('settings.filesystem_none'),
          after: change.after || tr('settings.filesystem_none')
        })),
        preview.affectedEntries > 1
          ? tr('settings.filesystem_acl_affected', { count: preview.affectedEntries })
          : null,
        tr('settings.filesystem_acl_warning')
      ].filter(Boolean).join('\n\n');
      if (!await confirmD(
        tr('settings.filesystem_acl_preview'), summary,
        tr('settings.filesystem_acl_apply'), true
      )) return;
      const confirmation = await promptD(
        tr('settings.filesystem_acl_confirm'),
        tr('settings.filesystem_acl_confirm_hint', { target: preview.target }),
        '', tr('common.lanjut')
      );
      if (confirmation !== preview.target) {
        if (confirmation != null) toast(tr('settings.filesystem_confirmation_mismatch'));
        return;
      }
      const result = await run(() => api('POST', '/developer/filesystem/acl/apply', {
        previewId: preview.previewId, confirmation
      }));
      if (result) {
        toast(tr('settings.filesystem_acl_applied'));
        await showPermissions(target);
      }
    }

    async function showPermissions(target) {
      const info = await api('GET', '/developer/filesystem/permissions?path=' + encodeURIComponent(target)).catch(() => null);
      if (!info) {
        toast(tr('settings.filesystem_permission_load_failed'));
        return;
      }
      const group = stGroup(tr('settings.filesystem_permissions'));
      group.card.append(
        stRow({ label: tr('settings.filesystem_path'), value: info.path }),
        stRow({ label: tr('settings.filesystem_type'), value: tr('settings.filesystem_kind_' + info.kind) }),
        stRow({ label: tr('settings.filesystem_owner'), value: info.user + ' (' + info.uid + ')' }),
        stRow({ label: tr('settings.filesystem_group'), value: info.group + ' (' + info.gid + ')' }),
        stRow({ label: tr('settings.filesystem_mode'), value: info.mode, sub: info.symbolicMode }),
        stRow({ label: tr('settings.filesystem_size'), value: formatBytes(info.sizeBytes) })
      );
      if (info.acl.available) {
        group.card.append(stNote(tr('settings.filesystem_acl_note')));
        info.acl.items.forEach(entry => {
          const label = entry.default ? tr('settings.filesystem_acl_default') : '';
          const qualifier = entry.qualifier ? ' ' + entry.qualifier : '';
          const row = stRow({
            label: [label, tr('settings.filesystem_acl_' + entry.kind) + qualifier].filter(Boolean).join(' '),
            value: entry.permissions + (entry.effective
              ? ' (' + tr('settings.filesystem_acl_effective') + ' ' + entry.effective + ')'
              : ''),
            fn: status.writable && status.features.acl && !entry.default && entry.qualifier &&
              ['user', 'group'].includes(entry.kind)
              ? () => editAcl(info.path, entry) : null
          });
          group.card.append(row);
        });
        if (status.writable && status.features.acl && info.kind !== 'symlink') group.card.append(stRow({
          icon: 'add', label: tr('settings.filesystem_acl_add'),
          sub: tr('settings.filesystem_acl_single_path'),
          fn: () => editAcl(info.path)
        }));
      } else {
        group.card.append(stNote(tr('settings.filesystem_acl_unavailable', {
          reason: tr('settings.filesystem_reason_' + info.acl.reason)
        })));
      }
      body.append(group);
    }

    async function restoreBackup(item) {
      if (!['acl', 'mount'].includes(item.type)) return;
      const base = '/developer/filesystem/' + item.type + '/rollback';
      const preview = await run(() => api('POST', base + '/preview', { backupId: item.id }));
      if (!preview) return;
      const description = item.type === 'mount'
        ? tr('settings.filesystem_mount_change', {
          action: tr('settings.filesystem_action_' + preview.action),
          target: preview.target, source: preview.source, filesystem: preview.filesystem
        })
        : tr('settings.filesystem_acl_restore_change', {
          target: preview.target, before: preview.before, after: preview.after
        });
      if (!await confirmD(
        tr('settings.filesystem_restore_preview'),
        description + '\n\n' + tr('settings.filesystem_restore_warning'),
        tr('settings.filesystem_restore_apply'), true
      )) return;
      const confirmation = await promptD(
        tr('settings.filesystem_restore_confirm'),
        tr('settings.filesystem_mount_confirm_hint', { target: preview.target }),
        '', tr('common.lanjut')
      );
      if (confirmation !== preview.target) {
        if (confirmation != null) toast(tr('settings.filesystem_confirmation_mismatch'));
        return;
      }
      const result = await run(() => api('POST', '/developer/filesystem/' + item.type + '/apply', {
        previewId: preview.previewId, confirmation
      }));
      if (result) {
        toast(tr('settings.filesystem_restore_applied'));
        renderSettings();
      }
    }

    const mountsInfo = data.sections.mounts;
    const mounts = stGroup(tr('settings.filesystem_mounts'));
    if (!mountsInfo.available) {
      mounts.card.append(stNote(tr('settings.filesystem_section_unavailable', {
        reason: tr('settings.filesystem_reason_' + mountsInfo.reason)
      })));
    } else {
      mounts.card.append(stNote(tr('settings.filesystem_mount_note')));
      mountsInfo.items.forEach(item => {
        const capacity = item.capacity
          ? tr('settings.filesystem_capacity', {
            used: formatBytes(item.capacity.usedBytes), total: formatBytes(item.capacity.totalBytes)
          }) : tr('settings.filesystem_capacity_unavailable');
        const inode = item.inodes
          ? tr('settings.filesystem_inodes', {
            used: item.inodes.used, total: item.inodes.total,
            percent: item.inodes.usedPercent == null ? '-' : item.inodes.usedPercent
          }) : '';
        mounts.card.append(stRow({
          icon: item.mounted ? 'storage' : 'folder',
          label: item.target,
          value: tr(item.mounted ? 'settings.filesystem_mounted' : 'settings.filesystem_unmounted'),
          sub: [item.source, item.type, capacity, inode].filter(Boolean).join(' · ')
        }));
        if (status.writable && status.features.mount && item.manageable) mounts.card.append(stRow({
          icon: item.mounted ? 'link_off' : 'link',
          label: tr('settings.filesystem_action_' + (item.mounted ? 'unmount' : 'mount')),
          sub: item.target,
          danger: item.mounted,
          fn: () => runMountAction(item)
        }));
      });
      if (mountsInfo.truncated) mounts.card.append(stNote(tr('settings.filesystem_limited', { count: mountsInfo.items.length })));
    }

    const accountsInfo = data.sections.accounts;
    const accounts = stGroup(tr('settings.filesystem_accounts'));
    if (!accountsInfo.available) {
      accounts.card.append(stNote(tr('settings.filesystem_section_unavailable', {
        reason: tr('settings.filesystem_reason_' + accountsInfo.reason)
      })));
    } else {
      accounts.card.append(stNote(tr('settings.filesystem_accounts_readonly')));
      accountsInfo.users.slice(0, 100).forEach(item => accounts.card.append(stRow({
        label: item.name, value: 'UID ' + item.uid,
        sub: tr('settings.filesystem_user_detail', { gid: item.gid, home: item.home, shell: item.shell })
      })));
      if (accountsInfo.usersTruncated || accountsInfo.usersTotal > 100) {
        accounts.card.append(stNote(tr('settings.filesystem_limited', { count: 100 })));
      }
      accounts.card.append(stNote(tr('settings.filesystem_groups')));
      accountsInfo.groups.slice(0, 100).forEach(item => accounts.card.append(stRow({
        label: item.name, value: 'GID ' + item.gid,
        sub: item.members.join(', ') || tr('settings.filesystem_group_empty')
      })));
      if (accountsInfo.groupsTruncated || accountsInfo.groupsTotal > 100) {
        accounts.card.append(stNote(tr('settings.filesystem_limited', { count: 100 })));
      }
    }

    const quotasInfo = data.sections.quotas;
    const quotas = stGroup(tr('settings.filesystem_quotas'));
    if (!quotasInfo.available) {
      quotas.card.append(stNote(tr('settings.filesystem_section_unavailable', {
        reason: tr('settings.filesystem_reason_' + quotasInfo.reason)
      })));
    } else if (!quotasInfo.items.length) {
      quotas.card.append(stNote(tr('settings.filesystem_quota_empty', { user: quotasInfo.user })));
    } else {
      quotas.card.append(stNote(tr('settings.filesystem_quota_user', { user: quotasInfo.user })));
      quotasInfo.items.forEach(item => quotas.card.append(stRow({
        label: item.filesystem,
        value: tr('settings.filesystem_quota_blocks', {
          used: item.usedKiB, soft: item.softLimitKiB, hard: item.hardLimitKiB
        }),
        sub: tr('settings.filesystem_quota_files', {
          used: item.filesUsed, soft: item.filesSoftLimit, hard: item.filesHardLimit
        })
      })));
    }

    const permissions = stGroup(tr('settings.filesystem_permissions'));
    permissions.card.append(stNote(tr('settings.filesystem_permission_note')));
    permissions.card.append(stRow({
      icon: 'search', label: tr('settings.filesystem_permission_inspect'),
      fn: async () => {
        const target = await promptD(
          tr('settings.filesystem_permission_inspect'),
          tr('settings.filesystem_permission_path_hint'), '', tr('common.lanjut')
        );
        if (target) await showPermissions(target);
      }
    }));

    const backups = await api('GET', '/developer/filesystem/backups').catch(() => null);
    const groups = [mounts, accounts, quotas, permissions];
    if (backups && backups.items.length) {
      const backupGroup = stGroup(tr('settings.filesystem_backups'));
      backups.items.forEach(item => backupGroup.card.append(stRow({
        label: tr('settings.filesystem_backup_' + item.type),
        value: item.target,
        sub: new Date(item.createdAt).toLocaleString(I18N.current().replace('_', '-')),
        chevron: status.writable && item.restorable,
        fn: status.writable && item.restorable ? () => restoreBackup(item) : null
      })));
      groups.push(backupGroup);
    }
    if (!status.writable) groups.push(stNote(tr('settings.filesystem_readonly')));
    body.append(...groups);
  }
};

SETTINGS_PAGES['runtime-tasks'] = {
  title: () => tr('settings.runtime_tasks'),
  async render(body) {
    const data = await api('GET', '/developer/runtime').catch(() => null);
    if (!data || !data.available) {
      const reason = data
        ? tr('settings.runtime_reason_' + data.reason)
        : tr('settings.runtime_load_failed');
      body.append(stNote(tr('settings.runtime_unavailable', { reason })));
      return;
    }

    function appendInventory(group, items, emptyKey, searchText, renderItem) {
      if (!items.length) {
        group.card.append(stNote(tr(emptyKey)));
        return;
      }
      const search = document.createElement('input');
      search.type = 'search';
      search.className = 'st-filter';
      search.placeholder = tr('settings.runtime_search');
      search.setAttribute('aria-label', search.placeholder);
      const list = h('div');
      function renderMatches() {
        const query = search.value.trim().toLocaleLowerCase();
        const matches = items.filter(item => searchText(item).toLocaleLowerCase().includes(query));
        list.textContent = '';
        if (!matches.length) {
          list.append(stNote(tr('settings.runtime_search_empty')));
          return;
        }
        const visible = matches.slice(0, 100);
        visible.forEach(item => list.append(renderItem(item)));
        if (matches.length > visible.length) {
          list.append(stNote(tr('settings.runtime_limited', { count: visible.length })));
        }
      }
      search.oninput = renderMatches;
      group.card.append(search, list);
      renderMatches();
    }

    const environment = stGroup(tr('settings.runtime_environment'));
    environment.card.append(stNote(tr('settings.runtime_environment_note')));
    const envItems = data.environment && Array.isArray(data.environment.items) ? data.environment.items : [];
    appendInventory(
      environment, envItems, 'settings.runtime_environment_empty',
      item => item.name + ' ' + item.value,
      item => stRow({ label: item.name, sub: item.value })
    );
    if (data.environment && data.environment.truncated) {
      environment.card.append(stNote(tr('settings.runtime_limited', { count: envItems.length })));
    }

    const searchPath = stGroup(tr('settings.runtime_path'));
    const pathItems = data.path && Array.isArray(data.path.items) ? data.path.items : [];
    appendInventory(
      searchPath, pathItems, 'settings.runtime_path_empty',
      item => item.path,
      item => stRow({
        label: item.path,
        value: tr(item.directory ? 'settings.runtime_available' : 'settings.runtime_missing')
      })
    );
    if (data.path && data.path.total > pathItems.length) {
      searchPath.card.append(stNote(tr('settings.runtime_limited', { count: pathItems.length })));
    }

    const runtimes = stGroup(tr('settings.runtime_inventory'));
    (data.runtimes || []).forEach(item => {
      runtimes.card.append(stRow({
        label: tr('settings.runtime_tool_' + item.name),
        value: item.available ? tr('settings.runtime_available') : tr('settings.runtime_missing'),
        sub: item.available ? item.version : tr('settings.runtime_reason_' + (item.reason || 'probe_failed'))
      }));
    });

    const libraries = stGroup(tr('settings.runtime_libraries'));
    if (!data.libraries || !data.libraries.available) {
      libraries.card.append(stNote(tr('settings.runtime_libraries_unavailable', {
        reason: tr('settings.runtime_reason_' + ((data.libraries && data.libraries.reason) || 'source_unavailable'))
      })));
    } else {
      const libraryItems = Array.isArray(data.libraries.items) ? data.libraries.items : [];
      appendInventory(
        libraries, libraryItems, 'settings.runtime_libraries_empty',
        item => item.name + ' ' + item.abi + ' ' + item.path,
        item => stRow({ label: item.name, value: item.abi, sub: item.path })
      );
      if (data.libraries.truncated) {
        libraries.card.append(stNote(tr('settings.runtime_limited', { count: libraryItems.length })));
      }
    }

    const scheduled = data.scheduledTasks || {};
    const cron = scheduled.cron;
    const cronGroup = stGroup(tr('settings.runtime_cron'));
    if (!cron || !cron.available) {
      cronGroup.card.append(stNote(tr('settings.runtime_cron_unavailable', {
        reason: tr('settings.runtime_reason_' + ((cron && cron.reason) || 'crontab_missing'))
      })));
    } else {
      cronGroup.card.append(stNote(tr('settings.runtime_cron_scope', { user: cron.user })));
      cronGroup.card.append(stRow({
        icon: 'add', label: tr('settings.runtime_cron_add'),
        fn: () => editRuntimeCronJob(null)
      }));
      if (!cron.items.length) cronGroup.card.append(stNote(tr('settings.runtime_cron_empty')));
      cron.items.forEach(item => cronGroup.card.append(stRow({
        icon: 'schedule',
        label: item.schedule + ' · ' + item.user,
        sub: item.command,
        value: item.valid ? '' : tr('settings.runtime_cron_invalid_existing'),
        chevron: true,
        fn: () => chooseRuntimeCronAction(item)
      })));
      if (cron.unparsedCount) {
        cronGroup.card.append(stNote(tr('settings.runtime_cron_unparsed', { count: cron.unparsedCount })));
      }
    }

    const timers = scheduled.systemdTimers;
    const timerGroup = stGroup(tr('settings.runtime_systemd_timers'));
    if (!timers || !timers.available) {
      timerGroup.card.append(stNote(tr('settings.runtime_systemd_unavailable', {
        reason: tr('settings.runtime_reason_' + ((timers && timers.reason) || 'systemd_unavailable'))
      })));
    } else if (!timers.items.length) {
      timerGroup.card.append(stNote(tr('settings.runtime_systemd_empty')));
    } else {
      timers.items.forEach(item => timerGroup.card.append(stRow({
        label: item.unit, value: item.activates, sub: item.timeInfo
      })));
      if (timers.truncated) {
        timerGroup.card.append(stNote(tr('settings.runtime_limited', { count: timers.items.length })));
      }
    }
    body.append(environment, searchPath, runtimes, libraries, cronGroup, timerGroup);
  }
};

SETTINGS_PAGES.firewall = {
  title: () => tr('settings.firewall'),
  async render(body, params) {
    const status = await api('GET', '/developer/firewall/status').catch(() => null);
    if (!status || !status.available) {
      body.append(stNote(tr('settings.firewall_unavailable', {
        reason: tr('settings.firewall_reason_' + ((status && status.reason) || 'unavailable'))
      })));
      return;
    }
    const statusGroup = stGroup(tr('settings.firewall_status'));
    statusGroup.card.append(
      stRow({ label: tr('settings.provider'), value: status.version || status.provider }),
      stRow({ label: tr('settings.firewall_active'), value: tr(status.enabled ? 'common.ya' : 'settings.off') })
    );
    const guideButton = stRow({
      icon: 'info', color: '#0a84ff', label: tr('settings.firewall_guide_button'),
      sub: tr('settings.firewall_guide_button_sub'), chevron: true, fn: goto('firewall-guide')
    });
    body.append(statusGroup, stNote(tr('settings.firewall_coexistence')), guideButton);
    const currentPage = settingsStack[settingsStack.length - 1];
    const tab = { direction: params && params.direction === 'outbound' ? 'outbound' : 'inbound' };
    const rulesGroup = stGroup(tr('settings.firewall_rules'));
    const ruleList = h('div');
    const add = stRow({ icon: 'add', color: '#30b0c7', label: tr('settings.firewall_add'), fn: () => editFirewallRule(tab.direction) });
    rulesGroup.card.append(add, ruleList);
    let ruleRequestId = 0;
    async function loadRules(direction) {
      const requestId = ++ruleRequestId;
      const list = await api('GET', '/developer/firewall/rules?direction=' + direction).catch(() => null);
      if (requestId !== ruleRequestId) return;
      ruleList.textContent = '';
      if (!list) {
        ruleList.append(h('div', 'st-note', tr('settings.firewall_load_failed')));
      } else if (!list.rules.length) {
        ruleList.append(h('div', 'st-note', tr('settings.firewall_empty')));
      } else {
        list.rules.forEach(rule => {
          const address = rule.direction === 'inbound' ? rule.source : rule.destination;
          const ports = rule.destinationPorts.length
            ? ' · ' + rule.destinationPorts.map(range => range.from === range.to ? range.from : range.from + '-' + range.to).join(', ')
            : '';
          ruleList.append(stRow({
            label: rule.description || tr('settings.firewall_rule_title', { action: tr('settings.action_' + rule.action), address }),
            sub: address + ' · ' + rule.protocol + ports,
            value: tr(rule.enabled ? 'settings.firewall_enabled' : 'settings.firewall_disabled'),
            fn: () => showFirewallRuleActions(rule)
          }));
        });
      }
    }
    const tabs = stGroup();
    tabs.card.append(stSeg([
      ['inbound', tr('settings.inbound')],
      ['outbound', tr('settings.outbound')]
    ], tab.direction, direction => {
      tab.direction = direction;
      currentPage.params = { direction };
      loadRules(direction);
    }));
    body.append(tabs, rulesGroup);
    await loadRules(tab.direction);
    const auditGroup = stGroup(tr('settings.firewall_history'));
    const audit = await api('GET', '/developer/firewall/audit').catch(() => null);
    if (!audit || !audit.items.length) auditGroup.card.append(h('div', 'st-note', tr('settings.firewall_history_empty')));
    else audit.items.slice(0, 20).forEach(item => {
      auditGroup.card.append(stRow({
        label: tr('settings.firewall_result_' + item.result),
        sub: new Date(item.at).toLocaleString(I18N.current().replace('_', '-')) + ' · ' + (item.direction || ''),
        value: tr('settings.risk_' + item.risk)
      }));
    });
    body.append(auditGroup);
  }
};

SETTINGS_PAGES['firewall-guide'] = {
  title: () => tr('settings.firewall_guide'),
  render(body) {
    body.append(stNote(tr('settings.firewall_guide_intro')));
    const sections = [
      ['settings.firewall_guide_network', [
        ['settings.firewall_guide_direction', 'settings.firewall_guide_direction_detail'],
        ['settings.firewall_guide_address', 'settings.firewall_guide_address_detail'],
        ['settings.firewall_guide_scope', 'settings.firewall_guide_scope_detail']
      ]],
      ['settings.firewall_guide_protocols', [
        ['settings.firewall_guide_tcp', 'settings.firewall_guide_tcp_detail'],
        ['settings.firewall_guide_udp', 'settings.firewall_guide_udp_detail'],
        ['settings.firewall_guide_icmp', 'settings.firewall_guide_icmp_detail'],
        ['settings.firewall_guide_icmpv6', 'settings.firewall_guide_icmpv6_detail']
      ]],
      ['settings.firewall_guide_rules', [
        ['settings.firewall_guide_port', 'settings.firewall_guide_port_detail'],
        ['settings.firewall_guide_action', 'settings.firewall_guide_action_detail'],
        ['settings.firewall_guide_order', 'settings.firewall_guide_order_detail']
      ]],
      ['settings.firewall_guide_examples', [
        ['settings.firewall_guide_example_tcp', 'settings.firewall_guide_example_tcp_detail'],
        ['settings.firewall_guide_example_icmpv6', 'settings.firewall_guide_example_icmpv6_detail']
      ]]
    ];
    sections.forEach(([title, entries]) => {
      const group = stGroup(tr(title));
      entries.forEach(([label, detail]) => {
        const row = h('div', 'st-row static');
        const main = h('span', 'st-main');
        main.append(h('span', 'st-label', tr(label)), h('span', 'st-sub', tr(detail)));
        row.append(main);
        group.card.append(row);
      });
      body.append(group);
    });
  }
};

function chooseDialog(title, choices) {
  return dialog({
    title, cancelVal: null,
    buttons: [...choices.map(([label, val]) => ({ label, val })), { label: tr('common.batal'), val: null }]
  });
}

async function createNodeSystemService(defaultNodePath) {
  const name = await promptD(tr('settings.system_service_custom_name'), tr('settings.system_service_custom_name_hint'), '', tr('common.lanjut'));
  if (name === null || name === undefined) return;
  const workingDirectory = await promptD(tr('settings.system_service_working_directory'), tr('settings.system_service_working_directory_hint'), '', tr('common.lanjut'));
  if (workingDirectory === null || workingDirectory === undefined) return;
  const scriptPath = await promptD(tr('settings.system_service_script'), tr('settings.system_service_script_hint'), '', tr('common.lanjut'));
  if (scriptPath === null || scriptPath === undefined) return;
  const user = await promptD(tr('settings.system_service_user'), tr('settings.system_service_user_hint'), '', tr('common.simpan'));
  if (user === null || user === undefined) return;
  const nodePath = await promptD(tr('settings.system_service_node_path'), tr('settings.system_service_node_path_hint'), defaultNodePath || '', tr('common.simpan'));
  if (nodePath === null || nodePath === undefined) return;
  const payload = {
    template: 'node', name: name.trim().toLowerCase(),
    workingDirectory: workingDirectory.trim(), scriptPath: scriptPath.trim(),
    user: user.trim(), nodePath: nodePath.trim()
  };
  const preview = await run(() => api('POST', '/developer/services/custom/preview', payload));
  if (!preview) return;
  const message = [
    preview.unit,
    tr('settings.system_service_preview_explanation'),
    preview.content
  ].join('\n\n');
  if (!await confirmD(
    tr('settings.system_service_preview'),
    message, tr('settings.system_service_create'), true
  )) return;
  const result = await run(() => api('POST', '/developer/services/custom', { previewId: preview.previewId }));
  if (result) {
    toast(tr('settings.system_service_created', { unit: result.unit }));
    pushSettings('system-service', { unit: result.unit });
  }
}

function runtimeCronSummary(preview) {
  const lines = [tr('settings.runtime_cron_user', { user: preview.user })];
  if (preview.before) lines.push(tr('settings.runtime_cron_before', {
    schedule: preview.before.schedule, command: preview.before.command
  }));
  if (preview.after) lines.push(tr('settings.runtime_cron_after', {
    schedule: preview.after.schedule, command: preview.after.command
  }));
  if (preview.unparsedCount) lines.push(tr('settings.runtime_cron_unparsed', { count: preview.unparsedCount }));
  return lines.join('\n\n');
}

async function confirmRuntimeCronPreview(preview) {
  if (!await confirmD(
    tr('settings.runtime_cron_preview'),
    runtimeCronSummary(preview),
    tr('common.lanjut'), true
  )) return;
  const confirmation = await promptD(
    tr('settings.runtime_cron_confirm_title'),
    tr('settings.runtime_cron_confirm_prompt', { user: preview.user }),
    '', tr('common.simpan')
  );
  if (confirmation !== preview.user) {
    toast(tr('settings.runtime_cron_confirmation_mismatch'));
    return;
  }
  const result = await run(() => api('POST', '/developer/runtime/cron/apply', {
    previewId: preview.previewId, confirmation
  }));
  if (result) {
    toast(tr('settings.runtime_cron_applied'));
    renderSettings();
  }
}

async function editRuntimeCronJob(current) {
  const schedule = await promptD(
    tr('settings.runtime_cron_schedule'),
    tr('settings.runtime_cron_schedule_hint'),
    current ? current.schedule : '0 * * * *',
    tr('common.lanjut'), false, { maxLength: 256 }
  );
  if (schedule === null) return;
  const command = await promptD(
    tr('settings.runtime_cron_command'),
    current ? tr('settings.runtime_cron_edit_command_hint') : tr('settings.runtime_cron_command_hint'),
    '', tr('common.lanjut'), false, { maxLength: 4096 }
  );
  if (command === null) return;
  const preview = await run(() => api('POST', '/developer/runtime/cron/preview', {
    action: current ? 'edit' : 'add',
    ...(current ? { id: current.id } : {}),
    schedule, command
  }));
  if (preview) await confirmRuntimeCronPreview(preview);
}

async function deleteRuntimeCronJob(job) {
  const preview = await run(() => api('POST', '/developer/runtime/cron/preview', {
    action: 'delete', id: job.id
  }));
  if (preview) await confirmRuntimeCronPreview(preview);
}

async function chooseRuntimeCronAction(job) {
  const action = await chooseDialog(tr('settings.runtime_cron'), [
    [tr('settings.runtime_cron_edit'), 'edit'],
    [tr('settings.runtime_cron_delete'), 'delete']
  ]);
  if (action === 'edit') await editRuntimeCronJob(job);
  else if (action === 'delete') await deleteRuntimeCronJob(job);
}

async function editFirewallRule(direction, current) {
  const action = current ? 'update' : 'add';
  const rule = current ? { ...current } : {
    direction, action: 'drop', protocol: 'tcp', destinationPorts: [], enabled: true, description: ''
  };
  const actionChoice = await chooseDialog(tr('settings.firewall_action'), [
    [tr('settings.action_allow'), 'allow'], [tr('settings.action_drop'), 'drop']
  ]);
  if (!actionChoice) return;
  rule.action = actionChoice;
  const address = await promptD(tr('settings.firewall_address'), tr('settings.firewall_address_hint'), current ? (direction === 'inbound' ? current.source : current.destination) : '', tr('common.lanjut'));
  if (address === null) return;
  const protocol = await chooseDialog(tr('settings.firewall_protocol'), [
    ['TCP', 'tcp'], ['UDP', 'udp'], ['ICMP', 'icmp'], ['ICMPv6', 'icmpv6']
  ]);
  if (!protocol) return;
  rule.protocol = protocol;
  rule.destinationPorts = [];
  if (protocol === 'tcp' || protocol === 'udp') {
    const existingPorts = current && current.destinationPorts.map(port => port.from === port.to ? port.from : port.from + '-' + port.to).join(', ');
    const ports = await promptD(tr('settings.firewall_ports'), tr('settings.firewall_ports_hint'), existingPorts || '', tr('common.lanjut'));
    if (ports === null) return;
    rule.destinationPorts = ports.trim() ? ports.split(',').map(port => port.trim()) : [];
  }
  const description = await promptD(tr('settings.firewall_description'), tr('settings.firewall_description_hint'), current ? current.description : '', tr('common.simpan'));
  if (description === null) return;
  rule.description = description;
  rule[direction === 'inbound' ? 'source' : 'destination'] = address.trim();
  const payload = { action, ...(current ? { id: current.id } : {}), rule };
  const preview = await run(() => api('POST', '/developer/firewall/rules/preview', payload));
  if (!preview) return;
  const warningText = preview.warnings.map(key => tr('settings.' + key)).join('\n');
  const summary = [
    tr('settings.firewall_preview_rule', {
      action: tr('settings.action_' + preview.change.rule.action),
      direction: tr('settings.' + preview.change.direction),
      address: preview.change.rule[direction === 'inbound' ? 'source' : 'destination'],
      protocol: preview.change.rule.protocol
    }),
    tr('settings.firewall_preview_risk', { risk: tr('settings.risk_' + preview.risk) }),
    warningText
  ].filter(Boolean).join('\n\n');
  if (!await confirmD(tr('settings.firewall_preview'), summary, tr('settings.firewall_apply'), preview.risk === 'high')) return;
  const transaction = await run(() => api('POST', '/developer/firewall/transactions', { ...payload, previewId: preview.previewId }));
  if (!transaction) return;
  await confirmFirewallTransaction(transaction);
  renderSettings();
}

async function confirmFirewallTransaction(transaction) {
  const countdown = h('div', 'st-note');
  const update = () => {
    countdown.textContent = tr('settings.firewall_countdown', {
      seconds: Math.max(0, Math.ceil((transaction.deadline - Date.now()) / 1000))
    });
  };
  update();
  const timer = setInterval(update, 250);
  const keep = await dialog({
    title: tr('settings.firewall_confirm_title'),
    msg: tr('settings.firewall_confirm_message'),
    extra: countdown,
    cancelVal: false,
    buttons: [
      { label: tr('settings.firewall_rollback'), val: false },
      { label: tr('settings.firewall_keep'), val: OK, cls: 'b' }
    ]
  });
  clearInterval(timer);
  if (keep) await run(() => api('POST', '/developer/firewall/transactions/' + transaction.id + '/confirm'));
  else await run(() => api('POST', '/developer/firewall/transactions/' + transaction.id + '/rollback'));
}

function showFirewallRuleActions(rule) {
  const actionLabel = rule.action === 'allow' ? tr('settings.action_allow') : tr('settings.action_drop');
  const address = rule.direction === 'inbound' ? rule.source : rule.destination;
  const opts = [
    { label: tr('settings.firewall_edit'), icon: 'edit', fn: () => editFirewallRule(rule.direction, rule) },
    { label: tr(rule.enabled ? 'settings.firewall_disable' : 'settings.firewall_enable'), icon: rule.enabled ? 'pause' : 'play_arrow', fn: () => editFirewallRule(rule.direction, { ...rule, enabled: !rule.enabled }) },
    { label: tr('settings.firewall_delete'), icon: 'delete', red: true, fn: async () => {
      const payload = { action: 'delete', id: rule.id };
      const preview = await run(() => api('POST', '/developer/firewall/rules/preview', payload));
      if (!preview) return;
      const msg = tr('settings.firewall_delete_preview', { action: actionLabel, address }) + '\n\n' +
        tr('settings.firewall_preview_risk', { risk: tr('settings.risk_' + preview.risk) });
      if (!await confirmD(tr('settings.firewall_preview'), msg, tr('settings.firewall_apply'), true)) return;
      const transaction = await run(() => api('POST', '/developer/firewall/transactions', { ...payload, previewId: preview.previewId }));
      if (transaction) { await confirmFirewallTransaction(transaction); renderSettings(); }
    } }
  ];
  sheet(tr('settings.firewall_rule_title', { action: actionLabel, address }), opts);
}

SETTINGS_PAGES.backup = {
  title: () => tr('settings.backup'),
  render(body) {
    const g = stGroup();
    g.card.append(
      stRow({ icon: 'download', label: tr('settings.export'), fn: async () => {
        const layout = await api('GET', '/layout').catch(() => ({ layout: null }));
        const terminal = await run(() => api('GET', '/terminal/config'));
        if (!terminal) return;
        const blob = new Blob([JSON.stringify({
          app: 'rhpanel', version: S.sys && S.sys.version, exportedAt: new Date().toISOString(),
          settings: cfg(), layout: layout.layout, terminalProperties: terminal.text
        }, null, 2)], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'rhpanel-settings.json';
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 3000);
      } }),
      stRow({ icon: 'upload', label: tr('settings.import'), fn: async () => {
        const file = await pickLocalFile('application/json,.json');
        if (!file) return;
        let data;
        try { data = JSON.parse(await file.text()); } catch (error) { toast(tr('settings.import_invalid'), 'err'); return; }
        if (!data || data.app !== 'rhpanel' || !data.settings) { toast(tr('settings.import_invalid'), 'err'); return; }
        if (Object.hasOwn(data, 'terminalProperties') && typeof data.terminalProperties !== 'string') {
          toast(tr('settings.import_invalid'), 'err');
          return;
        }
        if (typeof data.terminalProperties === 'string') {
          const terminal = await run(() => saveTerminalExtraKeys({ text: data.terminalProperties }));
          if (!terminal) return;
        } else if (Array.isArray(data.settings.terminal && data.settings.terminal.keybar)) {
          const terminal = await run(() => saveTerminalExtraKeys({ legacyKeybar: data.settings.terminal.keybar }));
          if (!terminal) return;
        }
        const saved = await run(() => api('PUT', '/settings', data.settings));
        if (!saved) return;
        window.RH_SETTINGS = saved;
        if (data.layout) { const l = await run(() => api('PUT', '/layout', data.layout)); if (l) homeState.layout = l.layout; }
        applySettings();
        renderLauncher();
        toast(tr('settings.import_done'));
        renderSettings();
      } })
    );
    body.append(g, stNote(tr('settings.backup_note')));
  }
};

SETTINGS_PAGES.about = {
  title: () => tr('settings.about'),
  render(body) {
    const g = stGroup();
    g.card.append(
      stRow({ label: 'RHpanel OS', value: (S.sys && S.sys.version) || '' }),
      stRow({ label: tr('settings.license'), value: 'MIT' }),
      stRow({ icon: 'cleaning_services', label: tr('settings.clear_cache'), fn: async () => {
        if (window.caches) { const keys = await caches.keys(); await Promise.all(keys.map(k => caches.delete(k))); }
        if (navigator.serviceWorker) { const regs = await navigator.serviceWorker.getRegistrations(); await Promise.all(regs.map(r => r.unregister())); }
        toast(tr('settings.cache_cleared'));
        setTimeout(() => location.reload(), 700);
      } })
    );
    body.append(g);
  }
};
