'use strict';

// Task manager ala Android: app custom (.rpk) tetap hidup di background (iframe disembunyikan, bukan dihancurkan)
// sampai di-swipe dari recent, atau di-evict LRU saat melewati batas instance.
const taskInstances = new Map();
const TASK_FRAME_SANDBOX = 'allow-scripts allow-forms';

function taskSettings() {
  return (window.RH_SETTINGS && window.RH_SETTINGS.apps) || {};
}
function taskHeapRatio() {
  const memory = performance && performance.memory;
  return memory && memory.jsHeapSizeLimit ? memory.usedJSHeapSize / memory.jsHeapSizeLimit : 0;
}
function taskLiveLimit() {
  return TasksCore.computeLimit({
    override: taskSettings().maxLive || 0,
    deviceMemory: navigator.deviceMemory,
    heapRatio: taskHeapRatio()
  });
}
// builtin selalu "hidup" (view persisten di DOM); custom hidup bila iframe-nya masih ada
function taskIsLive(id) {
  const app = osAppById(id);
  if (!app) return false;
  return app.view ? true : taskInstances.has(id);
}
function postLifecycle(instance, name) {
  try { instance.frame.contentWindow.postMessage({ channel: 'rhpanel:event', name }, '*'); } catch (error) { /* frame belum siap */ }
}
function destroyInstance(id) {
  const instance = taskInstances.get(id);
  if (!instance) return;
  taskInstances.delete(id);
  try { instance.frame.src = 'about:blank'; } catch (error) { /* abaikan */ }
  instance.wrap.remove();
}
function killAllInstances() {
  [...taskInstances.keys()].forEach(destroyInstance);
  activeCustomApp = null;
}
function enforceLiveLimit(protectedId) {
  const list = [...taskInstances.values()].map(item => ({ id: item.id, live: true, lastActive: item.lastActive }));
  TasksCore.pickEvictions(list, taskLiveLimit(), protectedId).forEach(destroyInstance);
  if (typeof renderRecentApps === 'function') renderRecentApps();
}
// buang instance yang sudah tidak ada di daftar recent
function pruneInstances() {
  [...taskInstances.keys()].forEach(id => { if (!recentOSApps.includes(id)) destroyInstance(id); });
}
function suspendActiveCustom() {
  if (!activeCustomApp) return;
  const instance = taskInstances.get(activeCustomApp.id);
  if (instance) {
    instance.wrap.classList.add('bg');
    postLifecycle(instance, 'pause');
  }
  activeCustomApp = null;
}
function killOSApp(id) {
  const wasActive = activeCustomApp && activeCustomApp.id === id;
  destroyInstance(id);
  if (wasActive) goOSHome();
}

async function launchCustomApp(app) {
  const existing = taskInstances.get(app.id);
  if (existing) {
    taskInstances.forEach(item => { if (item !== existing) item.wrap.classList.add('bg'); });
    existing.lastActive = Date.now();
    existing.wrap.classList.remove('bg');
    activeCustomApp = { ...app, bridgeKey: existing.bridgeKey };
    S.view = 'custom';
    chrome();
    postLifecycle(existing, 'resume');
    return;
  }
  taskInstances.forEach(item => item.wrap.classList.add('bg'));
  const wrap = h('div', 'custom-app-instance');
  const loading = h('div', 'custom-app-loading');
  loading.append(ic('hourglass_top'), h('span', null, tr('ui.menyiapkan_aplikasi')));
  const frame = document.createElement('iframe');
  frame.title = app.name;
  frame.setAttribute('sandbox', TASK_FRAME_SANDBOX);
  frame.setAttribute('referrerpolicy', 'no-referrer');
  wrap.append(frame, loading);
  $('#customAppHost').append(wrap);
  const instance = { id: app.id, app, wrap, frame, loading, bridgeKey: null, lastActive: Date.now() };
  taskInstances.set(app.id, instance);
  activeCustomApp = app;
  S.view = 'custom';
  chrome();
  const response = await run(() => api('POST', '/apps/' + encodeURIComponent(app.id) + '/launch', {}));
  if (taskInstances.get(app.id) !== instance) return; // di-kill selama loading
  if (!response) {
    destroyInstance(app.id);
    if (activeCustomApp && activeCustomApp.id === app.id) goOSHome();
    return;
  }
  instance.bridgeKey = response.bridgeKey;
  if (activeCustomApp && activeCustomApp.id === app.id) activeCustomApp = { ...app, bridgeKey: response.bridgeKey };
  frame.onload = () => loading.classList.add('hidden');
  frame.src = response.url;
  enforceLiveLimit(app.id);
  chrome();
}

const RPC_FIELDS = ['action', 'method', 'path', 'body', 'content', 'offset', 'value'];

window.addEventListener('message', async event => {
  const instance = [...taskInstances.values()].find(item => item.frame.contentWindow && item.frame.contentWindow === event.source);
  if (!instance) return;
  const message = event.data;
  if (!message || message.channel !== 'rhpanel' || !Number.isSafeInteger(message.id) ||
      message.appId !== instance.id || !instance.bridgeKey || message.key !== instance.bridgeKey) return;
  if (typeof bumpLock === 'function') bumpLock();
  const payload = {};
  RPC_FIELDS.forEach(name => { if (message[name] !== undefined) payload[name] = message[name]; });
  if (typeof message.skey === 'string') payload.key = message.skey;
  const reply = { channel: 'rhpanel:result', id: message.id };
  try {
    reply.result = await api('POST', '/apps/' + encodeURIComponent(instance.id) + '/rpc', payload);
  } catch (error) {
    reply.error = error.message || tr('os.request_failed');
  }
  if (taskInstances.get(instance.id) === instance && instance.frame.contentWindow === event.source) {
    event.source.postMessage(reply, '*');
  }
});

// tab browser disembunyikan: app yang sedang tampil ikut di-pause
document.addEventListener('visibilitychange', () => {
  if (!activeCustomApp) return;
  const instance = taskInstances.get(activeCustomApp.id);
  if (instance) postLifecycle(instance, document.hidden ? 'pause' : 'resume');
});

// tekanan memori: cek berkala, evict instance LRU bila perlu
setInterval(() => { if (taskInstances.size > 1) enforceLiveLimit(activeCustomApp && activeCustomApp.id); }, 30000);

// icon app (PNG) diambil dengan Authorization lalu dijadikan blob: URL; cache per versi icon
const iconBlobCache = new Map();
function hydrateAppIcon(img, app) {
  const cacheKey = app.id + '@' + (app.iconVersion || '');
  const cached = iconBlobCache.get(cacheKey);
  if (cached) { cached.then(url => { if (url) img.src = url; }); return; }
  const promise = fetch(app.iconUrl, { headers: { Authorization: 'Bearer ' + S.token } })
    .then(response => (response.ok ? response.blob() : null))
    .then(blob => (blob ? URL.createObjectURL(blob) : null))
    .catch(() => null);
  iconBlobCache.set(cacheKey, promise);
  promise.then(url => { if (url) img.src = url; });
}
