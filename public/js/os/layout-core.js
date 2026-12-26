'use strict';

// logika murni layout homescreen (tanpa DOM). layout:
// { cols, pages: [ { items: [ {t:'app', id} | {t:'folder', id, name, apps:[ids]} ] } ], dock: [ids] }
(function (root) {
  const MAX_FOLDER = 50;
  const clone = layout => {
    const copy = JSON.parse(JSON.stringify(layout));
    if (!Array.isArray(copy.hidden)) copy.hidden = [];
    return copy;
  };

  function emptyLayout(cols) { return { cols: cols || 4, pages: [{ items: [] }], dock: [], hidden: [] }; }

  function allIds(layout) {
    const out = [];
    layout.dock.forEach(id => out.push(id));
    layout.pages.forEach(page => page.items.forEach(item => {
      if (item.t === 'app') out.push(item.id);
      else item.apps.forEach(id => out.push(id));
    }));
    return out;
  }

  // lokasi sebuah app: {where:'page',page,index} | {where:'folder',page,index,folderId,fi} | {where:'dock',index}
  function locate(layout, id) {
    const dockIndex = layout.dock.indexOf(id);
    if (dockIndex >= 0) return { where: 'dock', index: dockIndex };
    for (let p = 0; p < layout.pages.length; p++) {
      const items = layout.pages[p].items;
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item.t === 'app' && item.id === id) return { where: 'page', page: p, index: i };
        if (item.t === 'folder') {
          const fi = item.apps.indexOf(id);
          if (fi >= 0) return { where: 'folder', page: p, index: i, folderId: item.id, fi };
        }
      }
    }
    return null;
  }

  function locateItem(layout, itemId) {
    for (let p = 0; p < layout.pages.length; p++) {
      const index = layout.pages[p].items.findIndex(item => item.id === itemId);
      if (index >= 0) return { page: p, index };
    }
    return null;
  }

  // folder berisi 1 app dilebur jadi app biasa, folder kosong dibuang, page kosong dibuang (sisakan satu)
  function cleanup(layout) {
    layout.pages.forEach(page => {
      const next = [];
      page.items.forEach(item => {
        if (item.t !== 'folder') { next.push(item); return; }
        if (item.apps.length === 1) next.push({ t: 'app', id: item.apps[0] });
        else if (item.apps.length > 1) next.push(item);
      });
      page.items = next;
    });
    layout.pages = layout.pages.filter(page => page.items.length > 0);
    if (!layout.pages.length) layout.pages = [{ items: [] }];
    return layout;
  }

  function removeRaw(layout, id) {
    const loc = locate(layout, id);
    if (!loc) return;
    if (loc.where === 'dock') layout.dock.splice(loc.index, 1);
    else if (loc.where === 'page') layout.pages[loc.page].items.splice(loc.index, 1);
    else layout.pages[loc.page].items[loc.index].apps.splice(loc.fi, 1);
  }

  function removeApp(layout, id) {
    const next = clone(layout);
    removeRaw(next, id);
    return cleanup(next);
  }

  // target.index = posisi celah (0..panjang) pada daftar SEBELUM app dipindah. null = ditolak
  function moveApp(layout, id, target, opts) {
    const dockSlots = (opts && opts.dockSlots) || 4;
    const from = locate(layout, id);
    if (!from) return null;
    const next = clone(layout);
    let index = target.index;
    const sameList = (from.where === target.where) && (
      (from.where === 'dock') ||
      (from.where === 'page' && from.page === target.page) ||
      (from.where === 'folder' && from.folderId === target.folderId));
    const fromIndex = from.where === 'folder' ? from.fi : from.index;
    if (sameList && fromIndex < index) index -= 1;
    if (target.where === 'dock' && from.where !== 'dock' && next.dock.length >= dockSlots) return null;
    // folder asal dihitung ulang setelah penghapusan (bisa melebur), jadi simpan id folder tujuan
    removeRaw(next, id);
    if (target.where === 'dock') {
      next.dock.splice(Math.min(index, next.dock.length), 0, id);
    } else if (target.where === 'page') {
      while (next.pages.length <= target.page) next.pages.push({ items: [] });
      const items = next.pages[target.page].items;
      items.splice(Math.min(index, items.length), 0, { t: 'app', id });
    } else if (target.where === 'folder') {
      const loc = locateItem(next, target.folderId);
      if (!loc) return null;
      const folder = next.pages[loc.page].items[loc.index];
      if (folder.apps.length >= MAX_FOLDER) return null;
      folder.apps.splice(Math.min(index, folder.apps.length), 0, id);
    }
    return cleanup(next);
  }

  // jatuhkan app di atas app lain (buat folder) atau di atas folder (masuk folder)
  function dropOnto(layout, dragId, targetId, newFolderId) {
    if (dragId === targetId) return null;
    const dragLoc = locate(layout, dragId);
    const targetLoc = locate(layout, targetId);
    const targetFolder = locateItem(layout, targetId);
    if (!dragLoc || dragLoc.where === 'dock') return null;
    if (targetLoc && targetLoc.where === 'dock') return null;
    if (dragLoc.where === 'folder' && dragLoc.folderId === targetId) return null;
    const next = clone(layout);
    removeRaw(next, dragId);
    cleanup(next);
    const loc = locateItem(next, targetId) || (targetLoc && targetLoc.where === 'page' ? null : null);
    if (loc) {
      const item = next.pages[loc.page].items[loc.index];
      if (item.t === 'folder') {
        if (item.apps.length >= MAX_FOLDER) return null;
        item.apps.push(dragId);
        return next;
      }
    }
    const appLoc = locate(next, targetId);
    if (!appLoc || appLoc.where !== 'page') return null;
    next.pages[appLoc.page].items[appLoc.index] = { t: 'folder', id: newFolderId, name: '', apps: [targetId, dragId] };
    return next;
  }

  // sembunyikan dari home (tetap ada di drawer) / pasang kembali di home
  function hideApp(layout, id) {
    const next = removeApp(layout, id);
    if (!next.hidden.includes(id)) next.hidden.push(id);
    return next;
  }
  function showApp(layout, id, opts) {
    const perPage = (opts && opts.perPage) || 20;
    const next = clone(layout);
    next.hidden = next.hidden.filter(x => x !== id);
    if (locate(next, id)) return next;
    let last = next.pages[next.pages.length - 1];
    if (last.items.length >= perPage) { last = { items: [] }; next.pages.push(last); }
    last.items.push({ t: 'app', id });
    return next;
  }

  // pindahkan folder (seluruh isinya) ke celah lain di level page
  function moveFolder(layout, folderId, target) {
    const from = locateItem(layout, folderId);
    if (!from) return null;
    const next = clone(layout);
    const [item] = next.pages[from.page].items.splice(from.index, 1);
    let index = target.index;
    if (from.page === target.page && from.index < index) index -= 1;
    while (next.pages.length <= target.page) next.pages.push({ items: [] });
    const items = next.pages[target.page].items;
    items.splice(Math.min(index, items.length), 0, item);
    return cleanup(next);
  }

  // folder dibubarkan: isinya jadi app biasa di posisi folder
  function dissolveFolder(layout, folderId) {
    const loc = locateItem(layout, folderId);
    if (!loc) return layout;
    const next = clone(layout);
    const folder = next.pages[loc.page].items[loc.index];
    next.pages[loc.page].items.splice(loc.index, 1, ...folder.apps.map(id => ({ t: 'app', id })));
    return next;
  }

  function renameFolder(layout, folderId, name) {
    const next = clone(layout);
    const loc = locateItem(next, folderId);
    if (!loc) return layout;
    next.pages[loc.page].items[loc.index].name = String(name || '').trim().slice(0, 40);
    return next;
  }

  function defaultLayout(ids, opts) {
    const o = opts || {};
    const perPage = o.perPage || 20;
    const dockSlots = o.dockSlots || 4;
    const preferred = o.preferredDock || ['files', 'terminal', 'processes', 'packages'];
    const dock = preferred.filter(id => ids.includes(id)).slice(0, dockSlots);
    const rest = ids.filter(id => !dock.includes(id));
    const pages = [];
    for (let i = 0; i < rest.length; i += perPage) pages.push({ items: rest.slice(i, i + perPage).map(id => ({ t: 'app', id })) });
    return { cols: o.cols || 4, pages: pages.length ? pages : [{ items: [] }], dock, hidden: [] };
  }

  // samakan dengan daftar app yang ada: buang yang sudah hilang/ganda, tambahkan app baru di akhir
  function reconcile(layout, ids, opts) {
    const o = opts || {};
    const perPage = o.perPage || 20;
    const dockSlots = o.dockSlots || 4;
    if (!layout || !Array.isArray(layout.pages) || !Array.isArray(layout.dock)) return defaultLayout(ids, o);
    const valid = new Set(ids);
    const seen = new Set();
    const take = id => {
      if (typeof id !== 'string' || !valid.has(id) || seen.has(id)) return false;
      seen.add(id);
      return true;
    };
    const next = { cols: o.cols || layout.cols || 4, pages: [], dock: [], hidden: [] };
    const overflow = [];
    layout.dock.forEach(id => { if (take(id)) { if (next.dock.length < dockSlots) next.dock.push(id); else overflow.push(id); } });
    layout.pages.forEach(page => {
      const items = [];
      page.items.forEach(item => {
        if (item.t === 'app') { if (take(item.id)) items.push({ t: 'app', id: item.id }); }
        else if (item.t === 'folder') {
          const apps = (item.apps || []).filter(take);
          if (apps.length) items.push({ t: 'folder', id: item.id, name: item.name || '', apps });
        }
      });
      next.pages.push({ items });
    });
    cleanup(next);
    (layout.hidden || []).forEach(id => { if (typeof id === 'string' && valid.has(id) && !seen.has(id) && !next.hidden.includes(id)) next.hidden.push(id); });
    const pending = overflow.concat(ids.filter(id => !seen.has(id) && !next.hidden.includes(id)));
    pending.forEach(id => {
      let last = next.pages[next.pages.length - 1];
      if (last.items.length >= perPage) { last = { items: [] }; next.pages.push(last); }
      last.items.push({ t: 'app', id });
    });
    return next;
  }

  const api = { MAX_FOLDER, emptyLayout, allIds, locate, locateItem, cleanup, removeApp, moveApp, moveFolder, dissolveFolder, hideApp, showApp, dropOnto, renameFolder, defaultLayout, reconcile };
  root.LayoutCore = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
