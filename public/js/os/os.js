'use strict';

const builtinApps = [
  { id: 'files', get name() { return tr('app.files'); }, icon: 'folder', color: '#3478f6', view: 'files' },
  { id: 'terminal', get name() { return tr('app.terminal'); }, icon: 'terminal', color: '#292e3b', view: 'terminal' },
  { id: 'processes', get name() { return tr('app.processes'); }, icon: 'monitor_heart', color: '#ff453a', view: 'processes' },
  { id: 'packages', get name() { return tr('app.packages'); }, icon: 'inventory_2', color: '#9457eb', view: 'packages' },
  { id: 'apps', get name() { return tr('app.apps'); }, icon: 'apps', color: '#14a889', view: 'apps' },
  { id: 'public', get name() { return tr('app.public'); }, icon: 'public', color: '#0a84ff', view: 'public' },
  { id: 'rcleaner', get name() { return tr('app.rcleaner'); }, icon: 'cleaning_services', color: '#5e7ce2', view: 'rcleaner' },
  { id: 'settings', get name() { return tr('app.settings'); }, icon: 'settings', color: '#636366', view: 'settings' }
];
let installedOSApps = [];
let recentOSApps = [];
let osAppStack = [];
let activeCustomApp = null;
function osAppById(id) {
  return builtinApps.find(app => app.id === id) || installedOSApps.find(app => app.id === id && !app.invalid) || null;
}
function osViewLabel(view) {
  if (view === 'custom' && activeCustomApp) return activeCustomApp.name;
  if (view === 'settings') return settingsTitle();
  if (view === 'files' && S.path) return baseOf(S.path);
  const app = builtinApps.find(item => item.view === view);
  return app ? app.name : ({ home: 'RHpanel', recent: tr('os.recent_apps') }[view] || 'RHpanel');
}
function updateOsClock() {
  const now = new Date();
  $('#osClock').textContent = now.toLocaleTimeString(I18N.current().replace('_', '-'), { hour: '2-digit', minute: '2-digit', hour12: false });
  $('#osDate').textContent = now.toLocaleDateString(I18N.current().replace('_', '-'), { weekday: 'long', day: 'numeric', month: 'long' });
}
function osChrome() {
  const home = S.view === 'home';
  const recent = S.view === 'recent';
  const appManager = S.view === 'apps';
  const custom = S.view === 'custom';
  $('#osHome').classList.toggle('hidden', !home);
  $('#osRecentView').classList.toggle('hidden', !recent);
  $('#osAppsView').classList.toggle('hidden', !appManager);
  $('#osSettingsView').classList.toggle('hidden', S.view !== 'settings');
  $('#osPublicView').classList.toggle('hidden', S.view !== 'public');
  $('#osRcleanerView').classList.toggle('hidden', S.view !== 'rcleaner');
  $('#customAppView').classList.toggle('hidden', !custom);
  $('#osNavigation').classList.toggle('hidden', false);
  $('#osNavigation').classList.toggle('os-home-navigation', home);
  $('#osNavigation').classList.toggle('os-selection', S.selecting && S.view === 'files');
  $('#app').classList.toggle('os-mode', home);
  $('#app').classList.toggle('os-app-mode', !home);
  $('#app').classList.toggle('os-file-mode', S.view === 'files');
  $('#app').classList.toggle('os-selection', S.selecting && S.view === 'files');
  if (!(S.selecting && S.view === 'files')) $('#navTitle').textContent = osViewLabel(S.view);
  $('#nav').classList.toggle('scrolled', true);
}
function rememberOSApp(app) {
  if (!app) return;
  recentOSApps = TasksCore.pushRecent(recentOSApps, app.id);
  pruneInstances();
  saveRecentOSApps();
  renderRecentApps();
}
function saveRecentOSApps() {
  try { LS.set('rhpanel_recent_apps', JSON.stringify(recentOSApps)); } catch (error) { /* ignore */ }
}
function removeRecentOSApp(id, card) {
  if (card) card.classList.add('removing');
  setTimeout(() => {
    recentOSApps = TasksCore.dropRecent(recentOSApps, id);
    osAppStack = osAppStack.filter(item => item.id !== id);
    killOSApp(id);
    saveRecentOSApps();
    renderRecentApps();
  }, card ? 200 : 0);
}
function clearRecentOSApps() {
  recentOSApps = [];
  osAppStack = [];
  killAllInstances();
  saveRecentOSApps();
  renderRecentApps();
}
function currentOSApp() {
  if (S.view === 'custom') return activeCustomApp;
  return builtinApps.find(app => app.view === S.view) || null;
}
function openOSApp(app, restore = false, options = {}) {
  if (!app) return;
  const previous = currentOSApp();
  if (!restore && previous && previous.id !== app.id) osAppStack.push({ id: previous.id });
  rememberOSApp(app);
  if (app.view) {
    if (S.view === 'custom') suspendActiveCustom();
    setView(app.view, options);
    if (app.view === 'files' && !S.path) load(S.home);
  } else if (activeCustomApp && activeCustomApp.id === app.id) {
    S.view = 'custom';
    chrome();
  } else {
    suspendActiveCustom();
    launchCustomApp(app);
  }
}
function goOSHome() {
  closeDrawer();
  closeFolder();
  if (ovs.length) {
    if (ovs.some(entry => entry.dirty && entry.dirty())) {
      osBack();
      return;
    }
    closeAllOv();
  }
  if (S.selecting) { S.selecting = false; S.sel.clear(); }
  osAppStack = [];
  suspendActiveCustom();
  setView('home');
  renderLauncher();
}
function openRecentApps() {
  suspendActiveCustom();
  setView('recent');
  renderRecentApps();
}
function osBack() {
  if (ovs.length) { closeOv(); return; }
  if (drawerOpen) { closeDrawer(); return; }
  if (S.view === 'settings' && popSettings()) return;
  if (folderOpenId) { closeFolder(); return; }
  if (S.selecting) { exitSelect(); return; }
  if (S.view === 'files' && S.parent) { go(S.parent); return; }
  const prev = osAppStack.pop();
  if (prev) {
    const app = osAppById(prev.id);
    if (app) { openOSApp(app, true); return; }
  }
  goOSHome();
}
function appIcon(app, className) {
  const icon = h('span', className);
  icon.style.background = app.color || '#6172d8';
  if (app.iconUrl) {
    const img = h('img', 'os-app-image');
    img.alt = '';
    icon.style.background = app.iconBackground || 'transparent';
    icon.append(img);
    hydrateAppIcon(img, app);
  } else icon.append(ic(app.icon || 'apps'));
  return icon;
}
function recentAppPreview(app) {
  return appIcon(app, 'os-recent-icon');
}
function renderRecentApps() {
  const list = $('#osRecentList');
  if (!list) return;
  list.textContent = '';
  const apps = recentOSApps.map(osAppById).filter(Boolean);
  $('#osClearRecent').classList.toggle('hidden', !apps.length);
  if (!apps.length) {
    const empty = h('div', 'os-empty');
    empty.append(ic('apps'), h('div', null, tr('os.aplikasi_dibuka_akan_muncul_sini')));
    list.append(empty);
    return;
  }
  apps.forEach(app => {
    const row = h('article', 'os-recent-card');
    row.dataset.appId = app.id;
    row.tabIndex = 0;
    row.setAttribute('role', 'button');
    row.setAttribute('aria-label', tr('os.open_app', { name: app.name }));
    row.title = app.name;
    row.append(recentAppPreview(app));
    const badge = h('span', 'os-recent-badge' + (taskIsLive(app.id) ? ' live' : ''));
    badge.title = tr(taskIsLive(app.id) ? 'os.task_live' : 'os.task_cold');
    row.append(badge);
    let gesture = null;
    let moved = false;
    row.addEventListener('pointerdown', event => {
      if (event.target.closest('button')) return;
      gesture = { x: event.clientX, y: event.clientY };
      moved = false;
    }, { passive: true });
    row.addEventListener('pointerup', event => {
      if (!gesture) return;
      const dx = event.clientX - gesture.x;
      const dy = event.clientY - gesture.y;
      gesture = null;
      if (Math.abs(dx) > 16 || Math.abs(dy) > 16) moved = true;
      if (dy < -80 && Math.abs(dy) > Math.abs(dx) * 1.2) removeRecentOSApp(app.id, row);
      if (moved) setTimeout(() => { moved = false; }, 350);
    }, { passive: true });
    row.addEventListener('pointercancel', () => { gesture = null; }, { passive: true });
    row.onclick = () => { if (moved) return; openOSApp(app); };
    row.onkeydown = event => {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openOSApp(app); }
    };
    list.append(row);
  });
}
async function loadInstalledOSApps() {
  const result = await run(() => api('GET', '/apps'));
  if (!result) return;
  installedOSApps = result.apps || [];
  await ensureHomePrefs();
  renderLauncher();
  renderRecentApps();
  if (S.view === 'apps') renderAppManager();
}
function initRHpanelOS() {
  const stored = LS.get('rhpanel_recent_apps', '[]');
  try {
    const parsed = JSON.parse(stored);
    if (Array.isArray(parsed)) recentOSApps = parsed.filter(id => typeof id === 'string').slice(0, 8);
  } catch (error) { recentOSApps = []; }
  updateOsClock();
  setInterval(updateOsClock, 30000);
  $('#osBack').onclick = osBack;
  $('#osHomeButton').onclick = goOSHome;
  $('#osRecentButton').onclick = openRecentApps;
  $('#osClearRecent').onclick = clearRecentOSApps;
  let touchStart = null;
  $('#app').addEventListener('pointerdown', event => {
    if (event.pointerType !== 'touch' || event.target.closest('button,input,textarea,select,iframe,.ov,.scroll,.term-xterm')) return;
    touchStart = { x: event.clientX, y: event.clientY, at: Date.now() };
  }, { passive: true });
  $('#app').addEventListener('pointerup', event => {
    if (!touchStart || Date.now() - touchStart.at > 700) { touchStart = null; return; }
    const dx = event.clientX - touchStart.x;
    const dy = event.clientY - touchStart.y;
    if (touchStart.x < 22 && dx > 85 && Math.abs(dy) < 65) osBack();
    else if (touchStart.y > window.innerHeight - 28 && dy < -100 && Math.abs(dx) < 70) goOSHome();
    touchStart = null;
  }, { passive: true });
  $('#app').addEventListener('pointercancel', () => { touchStart = null; }, { passive: true });
  initLauncher();
  renderLauncher();
  renderRecentApps();
}
