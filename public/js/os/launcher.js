'use strict';

// Homescreen: page, dock, folder, drag dengan long-press, app drawer.
// Logika layout murni ada di layout-core.js; file ini hanya render + gesture.
const HOME_ROWS = 5;
const LONG_PRESS_MS = 380;
const EDGE_PX = 28;
const homeState = { layout: null, appsLoaded: false, prefsLoaded: false, saveTimer: null, pendingRender: false };
let dragState = null;
let folderOpenId = null;
let drawerOpen = false;
let suppressClickUntil = 0;

function homePrefs() {
  const home = (window.RH_SETTINGS && window.RH_SETTINGS.home) || {};
  return { cols: home.cols || 4, dockSlots: home.dockSlots || 4, labels: home.labels !== false };
}
function allAppIds() {
  return [...builtinApps, ...installedOSApps.filter(app => !app.invalid)].map(app => app.id);
}
function newFolderId() {
  return 'f' + Math.random().toString(36).slice(2, 9);
}
function reconcileOpts() {
  const prefs = homePrefs();
  return { cols: prefs.cols, perPage: prefs.cols * HOME_ROWS, dockSlots: prefs.dockSlots, preferredDock: ['files', 'terminal', 'processes', 'settings'] };
}
// sebelum daftar app dimuat dari server, tampilan dihitung tapi TIDAK disimpan (supaya posisi tidak hilang)
function currentLayout() {
  const next = LayoutCore.reconcile(homeState.layout, allAppIds(), reconcileOpts());
  if (!homeState.appsLoaded) return next;
  if (JSON.stringify(next) !== JSON.stringify(homeState.layout)) {
    homeState.layout = next;
    saveLayoutSoon();
  }
  return homeState.layout;
}
function saveLayoutSoon() {
  try { LS.set('rhpanel_layout', JSON.stringify(homeState.layout)); } catch (error) { /* ignore */ }
  clearTimeout(homeState.saveTimer);
  homeState.saveTimer = setTimeout(() => {
    api('PUT', '/layout', homeState.layout, { quiet: true }).catch(() => {});
  }, 700);
}
function setLayout(next) {
  homeState.layout = next;
  saveLayoutSoon();
  renderLauncher();
  if (folderOpenId) renderFolder();
}
async function ensureHomePrefs() {
  homeState.appsLoaded = true;
  if (homeState.prefsLoaded) return;
  homeState.prefsLoaded = true;
  const [settings, layoutResult] = await Promise.all([
    api('GET', '/settings', undefined, { quiet: true }).catch(() => null),
    api('GET', '/layout', undefined, { quiet: true }).catch(() => null)
  ]);
  if (settings) {
    window.RH_SETTINGS = settings;
    if (settings.language && settings.language !== I18N.current() && I18N.list().some(l => l.code === settings.language)) await I18N.setLanguage(settings.language);
    applySettings();
  }
  if (layoutResult && layoutResult.layout) homeState.layout = layoutResult.layout;
}
function initHomeCache() {
  try {
    const cached = JSON.parse(LS.get('rhpanel_layout', 'null'));
    if (cached && Array.isArray(cached.pages)) homeState.layout = cached;
  } catch (error) { /* ignore */ }
}

// ---------- tile ----------
function folderIcon(item) {
  const box = h('span', 'os-app-icon os-folder-icon');
  item.apps.slice(0, 4).forEach(id => {
    const app = osAppById(id);
    if (app) box.append(appIcon(app, 'os-mini-icon'));
  });
  return box;
}
function makeTile(app, ctx, opts) {
  const o = opts || {};
  const button = h('button', 'os-app-tile');
  button.type = 'button';
  button.dataset.appId = app.id;
  button.append(appIcon(app, 'os-app-icon'));
  if (o.label !== false && (o.forceLabel || homePrefs().labels)) button.append(h('span', 'os-app-name', app.name));
  if (o.bind !== false) bindTile(button, { kind: 'app', id: app.id, ctx });
  return button;
}
function makeFolderTile(item, page, index) {
  const button = h('button', 'os-app-tile os-folder-tile');
  button.type = 'button';
  button.dataset.itemId = item.id;
  button.append(folderIcon(item));
  if (homePrefs().labels) button.append(h('span', 'os-app-name', item.name || tr('os.folder')));
  bindTile(button, { kind: 'folder', id: item.id, ctx: { where: 'page', page, index } });
  return button;
}

function bindTile(el, desc) {
  let timer = null;
  let startX = 0;
  let startY = 0;
  let fired = false;
  const cancel = () => { clearTimeout(timer); timer = null; };
  el.addEventListener('pointerdown', event => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    startX = event.clientX;
    startY = event.clientY;
    fired = false;
    cancel();
    timer = setTimeout(() => {
      fired = true;
      beginDrag(el, desc, startX, startY);
    }, LONG_PRESS_MS);
  });
  el.addEventListener('pointermove', event => {
    if (timer && Math.hypot(event.clientX - startX, event.clientY - startY) > 10) cancel();
  });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach(type => el.addEventListener(type, cancel));
  el.addEventListener('click', event => {
    if (fired || Date.now() < suppressClickUntil) { event.preventDefault(); fired = false; return; }
    if (desc.kind === 'folder') { openFolder(desc.id); return; }
    closeDrawer();
    closeFolder();
    openOSApp(osAppById(desc.id));
  });
  el.addEventListener('contextmenu', event => {
    event.preventDefault();
    if (!dragState && Date.now() >= suppressClickUntil) showHomeItemActions(desc);
  });
}

// ---------- render ----------
function renderLauncher() {
  const pagesEl = $('#osPages');
  if (!pagesEl) return;
  if (dragState) { homeState.pendingRender = true; return; }
  const layout = currentLayout();
  const prefs = homePrefs();
  const keepPage = Math.round(pagesEl.scrollLeft / Math.max(1, pagesEl.clientWidth));
  pagesEl.textContent = '';
  layout.pages.forEach((page, p) => {
    const pageEl = h('div', 'os-page');
    pageEl.dataset.page = String(p);
    const grid = h('div', 'os-app-grid');
    grid.style.gridTemplateColumns = 'repeat(' + prefs.cols + ', minmax(0, 1fr))';
    page.items.forEach((item, i) => {
      if (item.t === 'folder') { grid.append(makeFolderTile(item, p, i)); return; }
      const app = osAppById(item.id);
      if (app) grid.append(makeTile(app, { where: 'page', page: p, index: i }));
    });
    pageEl.append(grid);
    pagesEl.append(pageEl);
  });
  const dock = $('#osDock');
  dock.textContent = '';
  dock.style.setProperty('--dock-slots', String(prefs.dockSlots));
  layout.dock.forEach((id, i) => {
    const app = osAppById(id);
    if (!app) return;
    const tile = makeTile(app, { where: 'dock', index: i }, { label: false });
    tile.dataset.dockIndex = String(i);
    dock.append(tile);
  });
  requestAnimationFrame(() => {
    pagesEl.scrollLeft = Math.min(keepPage, layout.pages.length - 1) * pagesEl.clientWidth;
    updateDots();
  });
  updateDots();
}
function updateDots() {
  const pagesEl = $('#osPages');
  const dots = $('#osDots');
  if (!pagesEl || !dots) return;
  const count = pagesEl.children.length;
  const active = Math.min(count - 1, Math.round(pagesEl.scrollLeft / Math.max(1, pagesEl.clientWidth)));
  dots.textContent = '';
  dots.classList.toggle('hidden', count < 2);
  for (let i = 0; i < count; i++) dots.append(h('span', 'os-dot' + (i === active ? ' on' : '')));
}

// ---------- drag ----------
const rectHas = (r, x, y) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;

function gapIndexAmong(tiles, x, y) {
  if (!tiles.length) return 0;
  let best = 0;
  let bestDist = Infinity;
  tiles.forEach((tile, i) => {
    const r = tile.getBoundingClientRect();
    const dist = Math.hypot(r.left + r.width / 2 - x, r.top + r.height / 2 - y);
    if (dist < bestDist) { bestDist = dist; best = i; }
  });
  const r = tiles[best].getBoundingClientRect();
  return x < r.left + r.width / 2 ? best : best + 1;
}
function currentPageIndex() {
  const pagesEl = $('#osPages');
  return Math.round(pagesEl.scrollLeft / Math.max(1, pagesEl.clientWidth));
}

function computeDropTarget(x, y) {
  const d = dragState;
  const zone = [...$('#osDragZones').children].find(z => !z.disabled && rectHas(z.getBoundingClientRect(), x, y));
  if (zone) return { kind: 'zone', zone: zone.dataset.zone, el: zone };
  if (folderOpenId) {
    const card = $('#osFolderCard');
    if (rectHas(card.getBoundingClientRect(), x, y)) {
      const tiles = [...$('#osFolderGrid').children];
      return { kind: 'folder-gap', folderId: folderOpenId, index: gapIndexAmong(tiles, x, y), tiles };
    }
    return { kind: 'outside' };
  }
  if (d.desc.kind === 'app' && rectHas($('#osDock').getBoundingClientRect(), x, y)) {
    const tiles = [...$('#osDock').children];
    return { kind: 'dock', index: gapIndexAmong(tiles, x, y), tiles };
  }
  const pagesEl = $('#osPages');
  const p = currentPageIndex();
  const pageEl = pagesEl.children[p];
  const tiles = pageEl ? [...pageEl.querySelectorAll('.os-app-grid > .os-app-tile')] : [];
  for (let i = 0; i < tiles.length; i++) {
    const tile = tiles[i];
    if (tile === d.el) continue;
    const r = tile.getBoundingClientRect();
    if (!rectHas(r, x, y)) continue;
    const inner = { left: r.left + r.width * 0.22, right: r.right - r.width * 0.22, top: r.top + r.height * 0.15, bottom: r.bottom - r.height * 0.15 };
    if (d.desc.kind === 'app' && rectHas(inner, x, y)) return { kind: 'onto', targetId: tile.dataset.appId || tile.dataset.itemId, el: tile };
  }
  return { kind: 'page', page: p, index: gapIndexAmong(tiles, x, y), tiles };
}

function clearDropMarks() {
  document.querySelectorAll('.drop-onto, .drop-before, .drop-after, .drop-hot').forEach(el => el.classList.remove('drop-onto', 'drop-before', 'drop-after', 'drop-hot'));
}
function markDropTarget(target) {
  clearDropMarks();
  if (!target) return;
  if (target.kind === 'zone') target.el.classList.add('drop-hot');
  else if (target.kind === 'onto') target.el.classList.add('drop-onto');
  else if (target.tiles && target.tiles.length) {
    if (target.index < target.tiles.length) target.tiles[target.index].classList.add('drop-before');
    else target.tiles[target.tiles.length - 1].classList.add('drop-after');
  }
}

function beginDrag(el, desc, x, y) {
  if (dragState || drawerOpen) return;
  const source = el.querySelector('.os-app-icon');
  if (!source) return;
  const ghost = $('#osGhost');
  ghost.textContent = '';
  ghost.append(source.cloneNode(true));
  ghost.classList.remove('hidden');
  dragState = { desc, el, ghost, startX: x, startY: y, moved: false, target: null, edgeTimer: null, edgeDir: 0 };
  moveGhost(x, y);
  el.classList.add('dragging');
  document.body.classList.add('os-dragging');
  if (navigator.vibrate) navigator.vibrate(18);
  const app = desc.kind === 'app' ? osAppById(desc.id) : null;
  const zones = $('#osDragZones');
  zones.classList.remove('hidden');
  zones.querySelector('[data-zone="info"]').disabled = !app;
  zones.querySelector('[data-zone="hide"]').disabled = !app;
  zones.querySelector('[data-zone="uninstall"]').disabled = !(app && !app.view);
  document.addEventListener('pointermove', onDragMove);
  document.addEventListener('pointerup', onDragEnd);
  document.addEventListener('pointercancel', onDragCancel);
}
function moveGhost(x, y) {
  dragState.ghost.style.transform = 'translate(' + (x - 36) + 'px, ' + (y - 48) + 'px) scale(1.12)';
}
function onDragMove(event) {
  const d = dragState;
  if (!d) return;
  moveGhost(event.clientX, event.clientY);
  if (!d.moved && Math.hypot(event.clientX - d.startX, event.clientY - d.startY) > 8) d.moved = true;
  if (!d.moved) return;
  d.target = computeDropTarget(event.clientX, event.clientY);
  markDropTarget(d.target);
  handleEdge(event.clientX);
}
function handleEdge(x) {
  const d = dragState;
  const dir = folderOpenId ? 0 : (x < EDGE_PX ? -1 : (x > window.innerWidth - EDGE_PX ? 1 : 0));
  if (dir === d.edgeDir) return;
  d.edgeDir = dir;
  clearTimeout(d.edgeTimer);
  if (!dir) return;
  d.edgeTimer = setTimeout(() => {
    const pagesEl = $('#osPages');
    const count = pagesEl.children.length;
    const current = currentPageIndex();
    const next = current + dir;
    if (next < 0) return;
    if (next >= count) {
      const lastItems = homeState.layout.pages[count - 1].items.length;
      if (!lastItems) return;
      const temp = h('div', 'os-page temp');
      temp.append(h('div', 'os-app-grid'));
      pagesEl.append(temp);
      updateDots();
    }
    pagesEl.scrollTo({ left: next * pagesEl.clientWidth, behavior: 'smooth' });
    d.edgeDir = 0;
  }, 650);
}
function endDragCommon() {
  const d = dragState;
  document.removeEventListener('pointermove', onDragMove);
  document.removeEventListener('pointerup', onDragEnd);
  document.removeEventListener('pointercancel', onDragCancel);
  clearTimeout(d.edgeTimer);
  clearDropMarks();
  d.ghost.classList.add('hidden');
  d.el.classList.remove('dragging');
  document.body.classList.remove('os-dragging');
  $('#osDragZones').classList.add('hidden');
  suppressClickUntil = Date.now() + 400;
  dragState = null;
  document.querySelectorAll('.os-page.temp').forEach(page => page.remove());
  return d;
}
function onDragCancel() {
  if (!dragState) return;
  endDragCommon();
  renderLauncher();
}
function onDragEnd(event) {
  if (!dragState) return;
  const d = endDragCommon();
  if (!d.moved) { showHomeItemActions(d.desc); renderLauncher(); return; }
  applyDrop(d, d.target);
}
function applyDrop(d, target) {
  const layout = currentLayout();
  const id = d.desc.id;
  const app = d.desc.kind === 'app' ? osAppById(id) : null;
  let next = null;
  if (!target) { renderLauncher(); return; }
  if (target.kind === 'zone') {
    if (target.zone === 'info' && app) showOSAppInfo(app);
    else if (target.zone === 'hide' && app) next = LayoutCore.hideApp(layout, id);
    else if (target.zone === 'uninstall' && app) uninstallOSApp(app);
  } else if (d.desc.kind === 'folder') {
    if (target.kind === 'page') next = LayoutCore.moveFolder(layout, id, { page: target.page, index: target.index });
  } else if (target.kind === 'onto') {
    next = LayoutCore.dropOnto(layout, id, target.targetId, newFolderId());
  } else if (target.kind === 'page') {
    next = LayoutCore.moveApp(layout, id, { where: 'page', page: target.page, index: target.index }, reconcileOpts());
  } else if (target.kind === 'dock') {
    next = LayoutCore.moveApp(layout, id, { where: 'dock', index: target.index }, reconcileOpts());
    if (!next) toast(tr('os.dock_full'), 'err');
  } else if (target.kind === 'folder-gap') {
    next = LayoutCore.moveApp(layout, id, { where: 'folder', folderId: target.folderId, index: target.index }, reconcileOpts());
  } else if (target.kind === 'outside') {
    const page = currentPageIndex();
    next = LayoutCore.moveApp(layout, id, { where: 'page', page, index: (layout.pages[page] || { items: [] }).items.length }, reconcileOpts());
    if (next) closeFolder();
  }
  if (next) setLayout(next);
  else renderLauncher();
}

// cegah halaman ikut ter-scroll saat drag
document.addEventListener('touchmove', event => { if (dragState && event.cancelable) event.preventDefault(); }, { passive: false });

// ---------- aksi item ----------
function showHomeItemActions(desc) {
  const layout = currentLayout();
  if (desc.kind === 'folder') {
    const loc = LayoutCore.locateItem(layout, desc.id);
    if (!loc) return;
    const folder = layout.pages[loc.page].items[loc.index];
    sheet(folder.name || tr('os.folder'), [
      { label: tr('common.buka'), icon: 'folder_open', fn: () => openFolder(desc.id) },
      { label: tr('os.rename_folder'), icon: 'edit', fn: () => renameFolderDialog(desc.id, folder.name) },
      { label: tr('os.dissolve_folder'), icon: 'folder_off', fn: () => setLayout(LayoutCore.dissolveFolder(currentLayout(), desc.id)) }
    ]);
    return;
  }
  const app = osAppById(desc.id);
  if (!app) return;
  const items = [
    { label: tr('common.buka'), icon: 'open_in_new', fn: () => { closeFolder(); openOSApp(app); } },
    { label: tr('os.info_aplikasi'), icon: 'info', fn: () => showOSAppInfo(app) },
    { label: tr('os.unpin_home'), icon: 'visibility_off', fn: () => setLayout(LayoutCore.hideApp(currentLayout(), app.id)) }
  ];
  if (!app.view && taskIsLive(app.id)) items.push({ label: tr('os.task_stop'), icon: 'stop_circle', fn: () => killOSApp(app.id) });
  if (!app.view) items.push({ label: tr('os.uninstall'), icon: 'delete', red: true, fn: () => uninstallOSApp(app) });
  sheet(app.name, items);
}
async function renameFolderDialog(folderId, current) {
  const name = await promptD(tr('os.rename_folder'), null, current || '', tr('common.simpan'));
  if (name === null || name === undefined) return;
  setLayout(LayoutCore.renameFolder(currentLayout(), folderId, name));
}
function showHomeMenu() {
  sheet(null, [
    { label: tr('os.all_apps'), icon: 'apps', fn: openDrawer },
    { label: tr('app.apps'), icon: 'settings_applications', fn: () => openOSApp(osAppById('apps')) },
    { label: tr('files.appearance_value', { name: themeName() }), icon: themeIcon(), fn: themeSheet },
    { label: tr('os.reset_layout'), icon: 'restart_alt', red: true, fn: resetLayout }
  ]);
}
async function resetLayout() {
  const ok = await confirmD(tr('os.reset_layout'), tr('os.reset_layout_msg'), tr('os.reset'), true);
  if (!ok) return;
  homeState.layout = LayoutCore.defaultLayout(allAppIds(), reconcileOpts());
  saveLayoutSoon();
  renderLauncher();
}

// ---------- folder ----------
function openFolder(id) {
  folderOpenId = id;
  renderFolder();
  $('#osFolderPop').classList.remove('hidden');
}
function closeFolder() {
  folderOpenId = null;
  const pop = $('#osFolderPop');
  if (pop) pop.classList.add('hidden');
}
function renderFolder() {
  const layout = currentLayout();
  const loc = LayoutCore.locateItem(layout, folderOpenId);
  if (!loc) { closeFolder(); return; }
  const folder = layout.pages[loc.page].items[loc.index];
  const title = $('#osFolderName');
  title.value = folder.name || '';
  title.placeholder = tr('os.folder_name');
  const grid = $('#osFolderGrid');
  grid.textContent = '';
  folder.apps.forEach((id, fi) => {
    const app = osAppById(id);
    if (app) grid.append(makeTile(app, { where: 'folder', folderId: folder.id, fi }, { forceLabel: true }));
  });
}

// ---------- drawer ----------
function openDrawer() {
  drawerOpen = true;
  closeFolder();
  $('#osDrawer').classList.remove('hidden');
  $('#osDrawerSearch').value = '';
  renderDrawer('');
}
function closeDrawer() {
  drawerOpen = false;
  const drawer = $('#osDrawer');
  if (drawer) drawer.classList.add('hidden');
}
function renderDrawer(query) {
  const grid = $('#osDrawerGrid');
  grid.textContent = '';
  const q = String(query || '').trim().toLowerCase();
  const apps = [...builtinApps, ...installedOSApps.filter(app => !app.invalid)]
    .filter(app => !q || app.name.toLowerCase().includes(q))
    .sort((a, b) => a.name.localeCompare(b.name, I18N.current().replace('_', '-')));
  if (!apps.length) {
    grid.append(h('div', 'os-empty', tr('os.no_apps_found')));
    return;
  }
  const hidden = currentLayout().hidden;
  apps.forEach(app => {
    const tile = makeTile(app, null, { forceLabel: true, bind: false });
    let timer = null;
    let fired = false;
    const cancel = () => { clearTimeout(timer); timer = null; };
    tile.addEventListener('pointerdown', () => { fired = false; cancel(); timer = setTimeout(() => { fired = true; drawerActions(app); }, LONG_PRESS_MS); });
    ['pointerup', 'pointercancel', 'pointerleave', 'pointermove'].forEach(type => tile.addEventListener(type, cancel));
    tile.addEventListener('click', () => { if (fired) { fired = false; return; } closeDrawer(); openOSApp(app); });
    tile.addEventListener('contextmenu', event => { event.preventDefault(); drawerActions(app); });
    if (!hidden.includes(app.id)) tile.classList.add('placed');
    grid.append(tile);
  });
}
function drawerActions(app) {
  const layout = currentLayout();
  const isHidden = layout.hidden.includes(app.id);
  const items = [
    { label: tr('common.buka'), icon: 'open_in_new', fn: () => { closeDrawer(); openOSApp(app); } },
    { label: tr('os.info_aplikasi'), icon: 'info', fn: () => showOSAppInfo(app) },
    isHidden
      ? { label: tr('os.pin_home'), icon: 'add_to_home_screen', fn: () => setLayout(LayoutCore.showApp(currentLayout(), app.id, reconcileOpts())) }
      : { label: tr('os.unpin_home'), icon: 'visibility_off', fn: () => setLayout(LayoutCore.hideApp(currentLayout(), app.id)) }
  ];
  if (!app.view) items.push({ label: tr('os.uninstall'), icon: 'delete', red: true, fn: () => { closeDrawer(); uninstallOSApp(app); } });
  sheet(app.name, items);
}

// ---------- gesture level home ----------
function initLauncher() {
  initHomeCache();
  const home = $('#osHome');
  let gesture = null;
  let emptyTimer = null;
  home.addEventListener('pointerdown', event => {
    if (dragState || event.pointerType === 'mouse' && event.button !== 0) return;
    gesture = { x: event.clientX, y: event.clientY, at: Date.now(), long: false };
    clearTimeout(emptyTimer);
    if (!event.target.closest('.os-app-tile, .os-dock, .os-drawer-handle, .os-dragzones')) {
      emptyTimer = setTimeout(() => { if (gesture) { gesture.long = true; showHomeMenu(); } }, 550);
    }
  });
  home.addEventListener('pointermove', event => {
    if (gesture && Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) > 12) clearTimeout(emptyTimer);
  });
  const finish = event => {
    clearTimeout(emptyTimer);
    const g = gesture;
    gesture = null;
    if (!g || g.long || dragState) return;
    const dx = event.clientX - g.x;
    const dy = event.clientY - g.y;
    if (dy < -70 && Math.abs(dx) < 60 && Math.abs(dy) > Math.abs(dx) * 1.6 && Date.now() - g.at < 700 && g.y < window.innerHeight - 80) openDrawer();
  };
  home.addEventListener('pointerup', finish);
  home.addEventListener('pointercancel', () => { clearTimeout(emptyTimer); gesture = null; });
  $('#osPages').addEventListener('scroll', updateDots, { passive: true });
  $('#osDrawerHandle').onclick = openDrawer;
  $('#osDrawerClose').onclick = closeDrawer;
  $('#osDrawerSearch').addEventListener('input', event => renderDrawer(event.target.value));
  $('#osFolderPop').addEventListener('click', event => { if (event.target === event.currentTarget) closeFolder(); });
  $('#osFolderName').addEventListener('change', event => {
    if (folderOpenId) setLayout(LayoutCore.renameFolder(currentLayout(), folderOpenId, event.target.value));
  });
  I18N.onChange(() => { renderLauncher(); if (drawerOpen) renderDrawer($('#osDrawerSearch').value); });
}
