'use strict';

// validasi murni untuk settings.json dan layout.json (tanpa I/O supaya mudah dites)
const APP_ID = /^[a-z0-9][a-z0-9._-]{0,62}$/;
const LANG_ID = /^[a-z]{2,3}_[A-Za-z0-9]{2,8}$/;
const HEX = /^#[0-9a-fA-F]{6}$/;
const { isSystemWallpaperId } = require('./system-wallpapers');

const DEFAULT_SETTINGS = Object.freeze({
  theme: 'auto',
  accent: '#3478f6',
  fontScale: 1,
  reduceMotion: false,
  iconShape: 'squircle',
  language: 'id_ID',
  wallpaper: { id: null, dim: 20, blur: 0, parallax: true },
  home: { cols: 4, dockSlots: 4, labels: true },
  apps: { maxLive: 0 },
  files: { showHidden: false, sort: 'name', startPath: '' },
  terminal: { fontSize: 14, scrollback: 5000, shell: '/bin/bash' },
  editor: { tabSize: 2, wrap: false },
  security: { autoLockMinutes: 0 }
});

const bool = (v, d) => (typeof v === 'boolean' ? v : d);
const num = (v, d, min, max) => (Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : d);
const int = (v, d, min, max) => (Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : d);
const oneOf = (v, list, d) => (list.includes(v) ? v : d);
const obj = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

function normalizeSettings(input) {
  const D = DEFAULT_SETTINGS;
  const i = obj(input);
  const wp = obj(i.wallpaper); const home = obj(i.home); const apps = obj(i.apps);
  const files = obj(i.files); const term = obj(i.terminal); const ed = obj(i.editor); const sec = obj(i.security);
  return {
    theme: oneOf(i.theme, ['auto', 'light', 'dark'], D.theme),
    accent: typeof i.accent === 'string' && HEX.test(i.accent) ? i.accent.toLowerCase() : D.accent,
    fontScale: num(i.fontScale, D.fontScale, 0.85, 1.3),
    reduceMotion: bool(i.reduceMotion, D.reduceMotion),
    iconShape: oneOf(i.iconShape, ['squircle', 'circle', 'square'], D.iconShape),
    language: typeof i.language === 'string' && LANG_ID.test(i.language) ? i.language : D.language,
    wallpaper: {
      id: typeof wp.id === 'string' &&
        (/^[a-f0-9]{16}\.(png|jpg|webp|avif)$/.test(wp.id) || isSystemWallpaperId(wp.id)) ? wp.id : null,
      dim: int(wp.dim, D.wallpaper.dim, 0, 80),
      blur: int(wp.blur, D.wallpaper.blur, 0, 24),
      parallax: bool(wp.parallax, D.wallpaper.parallax)
    },
    home: {
      cols: int(home.cols, D.home.cols, 3, 6),
      dockSlots: int(home.dockSlots, D.home.dockSlots, 3, 6),
      labels: bool(home.labels, D.home.labels)
    },
    apps: { maxLive: int(apps.maxLive, D.apps.maxLive, 0, 16) },
    files: {
      showHidden: bool(files.showHidden, D.files.showHidden),
      sort: oneOf(files.sort, ['name', 'size', 'mtime'], D.files.sort),
      startPath: typeof files.startPath === 'string' && files.startPath.length <= 1024 && !files.startPath.includes('\0') ? files.startPath : ''
    },
    terminal: {
      fontSize: int(term.fontSize, D.terminal.fontSize, 10, 24),
      scrollback: int(term.scrollback, D.terminal.scrollback, 500, 50000),
      shell: typeof term.shell === 'string' && /^\/[A-Za-z0-9._\/-]{1,120}$/.test(term.shell) ? term.shell : D.terminal.shell
    },
    editor: { tabSize: int(ed.tabSize, D.editor.tabSize, 2, 8), wrap: bool(ed.wrap, D.editor.wrap) },
    security: { autoLockMinutes: int(sec.autoLockMinutes, D.security.autoLockMinutes, 0, 240) }
  };
}

const LIMITS = { pages: 10, perPage: 100, folderApps: 50, dock: 6, folders: 60, nameLen: 40 };

// hasil: layout bersih (id ganda dibuang, item rusak diabaikan). cols dibatasi 3..6.
function normalizeLayout(input) {
  const i = obj(input);
  const seen = new Set();
  const takeApp = id => {
    if (typeof id !== 'string' || !APP_ID.test(id) || seen.has(id)) return null;
    seen.add(id);
    return id;
  };
  let folders = 0;
  const pages = (Array.isArray(i.pages) ? i.pages : []).slice(0, LIMITS.pages).map(page => {
    const items = [];
    for (const item of (Array.isArray(obj(page).items) ? page.items : []).slice(0, LIMITS.perPage)) {
      const it = obj(item);
      if (it.t === 'app') {
        const id = takeApp(it.id);
        if (id) items.push({ t: 'app', id });
      } else if (it.t === 'folder' && typeof it.id === 'string' && APP_ID.test(it.id) && folders < LIMITS.folders) {
        const apps = (Array.isArray(it.apps) ? it.apps : []).slice(0, LIMITS.folderApps).map(takeApp).filter(Boolean);
        if (!apps.length) continue;
        folders++;
        const name = typeof it.name === 'string' ? it.name.trim().slice(0, LIMITS.nameLen) : '';
        items.push({ t: 'folder', id: it.id, name, apps });
      }
    }
    return { items };
  });
  const dock = (Array.isArray(i.dock) ? i.dock : []).slice(0, LIMITS.dock).map(takeApp).filter(Boolean);
  const hidden = (Array.isArray(i.hidden) ? i.hidden : []).slice(0, 200).map(takeApp).filter(Boolean);
  return { cols: int(i.cols, 4, 3, 6), pages: pages.length ? pages : [{ items: [] }], dock, hidden };
}

module.exports = { normalizeSettings, normalizeLayout, DEFAULT_SETTINGS, APP_ID, LANG_ID };
