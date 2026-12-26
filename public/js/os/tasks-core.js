'use strict';

// logika murni task manager (tanpa DOM) supaya bisa dites dengan node:test
(function (root) {
  const MAX_RECENT = 8;

  // batas jumlah app custom yang boleh hidup di background.
  // override > 0 dari Settings; kalau 0 dihitung dari navigator.deviceMemory; tekanan heap menurunkan batas
  function computeLimit(opts) {
    const o = opts || {};
    let base;
    if (o.override > 0) base = Math.floor(o.override);
    else if (!o.deviceMemory) base = 4;
    else if (o.deviceMemory >= 8) base = 8;
    else if (o.deviceMemory >= 4) base = 6;
    else if (o.deviceMemory >= 2) base = 4;
    else base = 2;
    if (o.heapRatio > 0.85) base = Math.floor(base / 2);
    return Math.max(1, Math.min(16, base));
  }

  // instances: [{id, live, lastActive}]. kembalikan id yang harus di-evict (LRU), tidak pernah termasuk protectedId
  function pickEvictions(instances, limit, protectedId) {
    const live = instances.filter(item => item.live);
    if (live.length <= limit) return [];
    const excess = live.length - limit;
    return live
      .filter(item => item.id !== protectedId)
      .sort((a, b) => a.lastActive - b.lastActive)
      .slice(0, excess)
      .map(item => item.id);
  }

  const pushRecent = (list, id, max) => [id].concat(list.filter(x => x !== id)).slice(0, max || MAX_RECENT);
  const dropRecent = (list, id) => list.filter(x => x !== id);

  const api = { computeLimit, pickEvictions, pushRecent, dropRecent, MAX_RECENT };
  root.TasksCore = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
