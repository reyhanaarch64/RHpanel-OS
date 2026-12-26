// service worker: precache aset /vendor dan shell UI supaya panel bisa dibuka offline.
// API (/api, /ws, /app-content) tidak pernah di-cache.
const CACHE = 'rhpanel-shell-v1';
const SHELL = ['/', '/css/core/fonts.css'];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())
  );
});
self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (/^\/(api|ws|app-content)\b/.test(url.pathname)) return;
  const staticAsset = /^\/(vendor|css|js|icons|lang)\//.test(url.pathname) || url.pathname === '/' || url.pathname === '/app.js';
  if (!staticAsset) return;
  // network-first supaya update kode langsung terpakai; cache dipakai saat offline
  event.respondWith(
    fetch(request).then(response => {
      if (response.ok) { const copy = response.clone(); caches.open(CACHE).then(cache => cache.put(request, copy)); }
      return response;
    }).catch(() => caches.match(request))
  );
});
