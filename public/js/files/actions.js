'use strict';

function failText(f) {
  return I18N.errText({ code: f.code, params: f.params, message: f.error });
}
function report(r, key) {
  const msg = tr(key, { n: r.ok.length });
  if (r.failed && r.failed.length) toast(tr('files.done_with_failures', { msg, failed: r.failed.length, reason: failText(r.failed[0]) }), 'err');
  else toast(msg);
}

function openItem(it) {
  const k = kindOf(it);
  if (it.type === 'dir') go(full(it.name));
  else if (k.k === 'rpk') itemMenu(it);
  else if (k.k === 'img' || k.k === 'video' || k.k === 'audio') openPreview(it);
  else if (isShell(it)) itemMenu(it);
  else if (k.k === 'text') openEditor(it.name).then(ok => { if (ok === false) itemMenu(it); });
  else itemMenu(it);
}

function itemMenu(it) {
  const k = kindOf(it);
  const items = [];
  if (k.k === 'rpk') items.push({ label: tr('files.install_app'), icon: 'install_mobile', fn: () => installRpk(it.name) });
  if (isShell(it)) items.push({ label: tr('files.jalankan'), icon: 'play_arrow', fn: () => opRunScript(it.name) });
  if (it.type === 'dir') items.push({ label: tr('common.buka'), icon: 'folder_open', fn: () => go(full(it.name)) });
  else if (k.k === 'text') items.push({ label: tr('files.edit'), icon: 'edit', fn: () => openEditor(it.name) });
  else if (k.k === 'img' || k.k === 'video' || k.k === 'audio') items.push({ label: tr('files.lihat'), icon: 'visibility', fn: () => openPreview(it) });
  items.push(
    { label: tr('files.ubah_nama'), icon: 'drive_file_rename_outline', fn: () => opRename(it.name) },
    { label: tr('files.salin'), icon: 'content_copy', fn: () => opClip('copy', [it.name]) },
    { label: tr('files.pindahkan'), icon: 'drive_file_move', fn: () => opClip('move', [it.name]) }
  );
  if (it.type !== 'dir') items.push({ label: tr('files.unduh'), icon: 'download', fn: () => opDownload(it.name) });
  // satu tombol aja, berubah sesuai status publikasi (file dan folder)
  if (it.pub === 'active') {
    items.push({ label: tr('files.link_publik'), icon: 'link', fn: () => opPublicLink(it.name) });
    if (it.type === 'dir') items.push({ label: tr('files.pengaturan_folder_publik'), icon: 'tune', fn: () => opFolderSettings(it.name) });
  } else if (it.pub === 'inactive') items.push({ label: tr('files.aktifkan_publikasi'), icon: 'public', fn: () => opPublish(it.name) });
  else if (it.pub === 'legacy') items.push({ label: tr('files.publikasi_ulang'), icon: 'public', fn: () => opPublish(it.name) });
  else items.push({ label: tr('files.publikasikan'), icon: 'public', fn: () => opPublish(it.name) });
  items.push({ label: tr('files.zip'), icon: 'folder_zip', fn: () => opZip([it.name]) });
  if (k.k === 'zip') items.push({ label: tr('files.ekstrak'), icon: 'unarchive', fn: () => opUnzip([it.name]) });
  items.push(
    { label: tr('files.izin_akses'), icon: 'lock', fn: () => opChmod([it.name]) },
    { label: tr('files.info'), icon: 'info', fn: () => opInfo(it.name) },
    { label: tr('files.hapus'), icon: 'delete', red: true, fn: () => opDelete([it.name]) }
  );
  sheet(it.name, items);
}

// salin teks ke clipboard
function copyText(t) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(t).then(() => toast(tr('files.link_disalin'))).catch(() => toast(t));
  } else toast(t);
}

// update status publikasi file di daftar yang lagi tampil
function setPubState(name, st) {
  const cur = S.items.find(x => x.name === name);
  if (cur) cur.pub = st;
}

async function showPublicLink(title, url) {
  const v = await dialog({
    title: title,
    msg: url,
    col: true,
    cancelVal: null,
    buttons: [
      { label: tr('files.salin_link'), val: 'copy', cls: 'b' },
      { label: tr('common.tutup'), val: 'ok' }
    ]
  });
  if (v === 'copy') copyText(url);
}

async function readPublicThumbnail(file) {
  if (file.size > 5 * 1024 * 1024) throw new Error(tr('files.thumbnail_kebesaran'));
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== 'string') return reject(new Error(tr('common.failed')));
      const comma = reader.result.indexOf(',');
      if (comma < 0) return reject(new Error(tr('common.failed')));
      resolve(reader.result.slice(comma + 1));
    };
    reader.onerror = () => reject(reader.error || new Error(tr('common.failed')));
    reader.readAsDataURL(file);
  });
}

async function publicDetailsDialog(existing) {
  const box = h('div', 'public-details-form');
  const titleLabel = h('div', 'dlg-lbl', tr('files.nama_publik'));
  const titleCount = h('small', 'public-field-count');
  titleLabel.append(titleCount);
  const title = h('input', 'dlg-input');
  title.type = 'text';
  title.maxLength = 240;
  title.value = existing && existing.title || '';
  title.placeholder = tr('files.nama_publik');
  const descriptionLabel = h('div', 'dlg-lbl', tr('files.deskripsi_publik'));
  const descriptionCount = h('small', 'public-field-count');
  descriptionLabel.append(descriptionCount);
  const description = h('textarea', 'dlg-area');
  description.maxLength = 1000;
  description.value = existing && existing.description || '';
  description.placeholder = tr('files.deskripsi_publik');
  const updateCount = (input, counter, max) => {
    let chars = Array.from(input.value);
    if (chars.length > max) {
      input.value = chars.slice(0, max).join('');
      chars = Array.from(input.value);
    }
    counter.textContent = chars.length + '/' + max;
  };
  title.addEventListener('input', () => updateCount(title, titleCount, 120));
  description.addEventListener('input', () => updateCount(description, descriptionCount, 500));
  updateCount(title, titleCount, 120);
  updateCount(description, descriptionCount, 500);
  const fileInput = h('input', 'hidden');
  fileInput.type = 'file';
  fileInput.accept = 'image/png,image/jpeg,image/webp,image/avif';
  const status = h('small', 'public-thumbnail-status', existing && existing.thumbnail ? tr('files.thumbnail_terpasang') : tr('files.thumbnail_opsional'));
  const choose = h('button', 'dlg-btn', tr('files.pilih_thumbnail'));
  choose.type = 'button';
  choose.onclick = () => fileInput.click();
  let thumbnailData = null;
  let removeThumbnail = false;
  fileInput.onchange = async () => {
    const file = fileInput.files && fileInput.files[0];
    if (!file) return;
    try {
      thumbnailData = await readPublicThumbnail(file);
      removeThumbnail = false;
      status.textContent = file.name;
    } catch (error) {
      toast(error.message || tr('common.failed'), 'err');
      fileInput.value = '';
    }
  };
  box.append(titleLabel, title, descriptionLabel, description, choose, fileInput, status);
  if (existing && existing.thumbnail) {
    const remove = h('button', 'dlg-btn', tr('files.hapus_thumbnail'));
    remove.type = 'button';
    remove.onclick = () => {
      removeThumbnail = !removeThumbnail;
      if (removeThumbnail) thumbnailData = null;
      status.textContent = tr(removeThumbnail ? 'files.thumbnail_akan_dihapus' : 'files.thumbnail_terpasang');
    };
    box.append(remove);
  }
  const result = await dialog({
    title: tr(existing ? 'files.publikasi_ulang' : 'files.publikasikan'),
    msg: tr('files.deskripsi_publik_bantuan'),
    extra: box,
    cancelVal: null,
    buttons: [
      { label: tr('common.batal'), val: null },
      { label: tr('files.lanjutkan'), val: OK, cls: 'b' }
    ]
  });
  if (result !== OK) return null;
  const publicTitle = title.value.trim();
  if (!publicTitle) { toast(tr('err.public_title_required'), 'err'); return null; }
  if (Array.from(publicTitle).length > 120) { toast(tr('err.public_title_length'), 'err'); return null; }
  if (Array.from(description.value).length > 500) { toast(tr('err.public_description_length'), 'err'); return null; }
  return { title: publicTitle, description: description.value, thumbnailData, removeThumbnail };
}

async function publishPublicPath(realPath, currentItem) {
  const data = await run(() => api('GET', '/public'));
  if (!data) return;
  const existing = (data.items || []).find(item => item.path === realPath) || null;
  const details = await publicDetailsDialog(existing);
  if (!details) return;
  const type = currentItem && currentItem.type || existing && existing.type;
  const body = {
    path: realPath,
    title: details.title,
    description: details.description,
    removeThumbnail: details.removeThumbnail
  };
  if (details.thumbnailData) body.thumbnailData = details.thumbnailData;
  if (type === 'dir') {
    const options = await folderOptDialog(
      tr('files.publikasikan_folder'),
      existing || { recursive: false, exclude: [] },
      tr('files.publikasikan')
    );
    if (!options) return;
    body.recursive = options.recursive;
    body.exclude = options.exclude;
  }
  const r = await run(() => api('POST', '/public/publish', body));
  if (!r) return;
  if (currentItem && currentItem.name && full(currentItem.name) === realPath) setPubState(currentItem.name, 'active');
  await showPublicLink(type === 'dir' ? tr('files.pub_folder_done') : tr('files.pub_file_done'), r.url);
  if (S.view === 'public') openPublicFiles();
}

async function opPublish(name) {
  await publishPublicPath(full(name), getItem(name));
}

// dialog opsi publikasi folder: ikut sub folder atau nggak + daftar pengecualian
async function folderOptDialog(title, cur, okLabel) {
  const state = { recursive: !!cur.recursive };
  const box = h('div');
  const row = h('div', 'dlg-opt');
  const lbl = h('div');
  lbl.append(document.createTextNode(tr('files.sertakan_sub_folder')));
  lbl.append(h('small', null, tr('files.mati_cuma_isi_folder_bisa')));
  const sw = h('button', 'sw' + (state.recursive ? ' on' : ''));
  sw.type = 'button';
  sw.onclick = () => { state.recursive = !state.recursive; sw.classList.toggle('on', state.recursive); };
  row.append(lbl, sw);
  const cap = h('div', 'dlg-lbl', tr('files.dikecualikan_satu_per_baris'));
  const area = h('textarea', 'dlg-area');
  area.value = (cur.exclude || []).join('\n');
  area.placeholder = '.git\n*.log\nnode_modules\nsub/cache';
  area.autocapitalize = 'off';
  area.autocomplete = 'off';
  area.spellcheck = false;
  box.append(row, cap, area);
  const ok = await dialog({
    title, msg: tr('files.isi_folder_tampil_live_sesuai'), extra: box, cancelVal: null,
    buttons: [{ label: tr('common.batal'), val: null }, { label: okLabel || tr('common.simpan'), val: OK, cls: 'b' }]
  });
  if (!ok) return null;
  return { recursive: state.recursive, exclude: area.value };
}

// simpan pengaturan folder yang sudah dipublikasikan
async function folderSettings(it) {
  const o = await folderOptDialog(tr('files.pengaturan_folder_publik'), it, tr('common.simpan'));
  if (!o) return false;
  const r = await run(() => api('POST', '/public/settings', { path: it.path, recursive: o.recursive, exclude: o.exclude }));
  if (r) toast(tr('files.pengaturan_disimpan'));
  return !!r;
}

async function opFolderSettings(name) {
  const d = await run(() => api('GET', '/public'));
  if (!d) return;
  const p = full(name);
  const it = (d.items || []).find(x => x.path === p);
  if (!it) {
    setPubState(name, null);
    toast(tr('files.data_publikasi_tidak_ditemukan'), 'err');
    return;
  }
  await folderSettings(it);
}

async function opPublicLink(name) {
  const d = await run(() => api('GET', '/public'));
  if (!d) return;
  const p = full(name);
  const it = (d.items || []).find(x => x.path === p);
  if (!it) {
    setPubState(name, null);
    toast(tr('files.data_publikasi_tidak_ditemukan'), 'err');
    return;
  }
  await showPublicLink(tr('files.link_publik'), it.url);
}

// judul pemisah bagian di dalam sheet
const pubSection = text => ({ node: h('div', 'sh-sec', text) });
const publicDashboardUrl = () => (window.location && window.location.origin || '') + '/publics';

async function openPublicFiles() {
  const d = await run(() => api('GET', '/public'));
  if (!d) return;
  const items = d.items || [];
  if (S.view === 'public') { renderPublicApp(items); return; }
  if (!items.length) {
    sheet(tr('files.file_publik'), [
      { label: tr('files.dashboard_publik'), icon: 'open_in_new', fn: () => showPublicLink(tr('files.dashboard_publik'), publicDashboardUrl()) },
      { label: tr('files.belum_ada_file_folder_pernah'), icon: 'info', fn: null }
    ]);
    return;
  }
  const active = items.filter(x => x.active);
  const off = items.filter(x => !x.active);
  const rows = [
    { label: tr('files.dashboard_publik'), icon: 'open_in_new', fn: () => showPublicLink(tr('files.dashboard_publik'), publicDashboardUrl()) }
  ];
  const addItem = it => {
    const isDir = it.type === 'dir';
    const info = isDir
      ? (it.exists ? tr('files.folder') + ' · ' + tr(it.recursive ? 'files.with_subfolders' : 'files.contents_only') : tr('files.folder_missing'))
      : (it.exists ? fmtSize(it.size || 0) : tr('files.file_missing'));
    rows.push({
      label: it.title || it.name,
      icon: isDir ? (it.active ? 'folder_shared' : 'folder_off') : (it.active ? 'public' : 'public_off'),
      dim: !it.active,
      sub: info + ' · ' + tr('files.opened_n', { n: it.hits || 0 }),
      fn: () => publicFileSheet(it)
    });
  };
  rows.push(pubSection(tr('files.section_active', { n: active.length })));
  if (active.length) active.forEach(addItem);
  else rows.push({ label: tr('files.tidak_ada_aktif'), icon: 'info', dim: true, fn: null });
  rows.push(pubSection(tr('files.section_inactive', { n: off.length })));
  if (off.length) off.forEach(addItem);
  else rows.push({ label: tr('files.tidak_ada_nonaktif'), icon: 'info', dim: true, fn: null });
  sheet(tr('files.file_publik'), rows);
}

// layar app "File publik" (bukan sheet)
function renderPublicApp(items) {
  const body = $('#osPublicBody');
  body.textContent = '';
  body.append(h('div', 'os-screen-title', tr('app.public')));
  const dashboard = stGroup();
  dashboard.card.append(stRow({
    icon: 'open_in_new', color: '#0a84ff', label: tr('files.dashboard_publik'),
    sub: publicDashboardUrl(), chevron: true,
    fn: () => showPublicLink(tr('files.dashboard_publik'), publicDashboardUrl())
  }));
  body.append(dashboard);
  if (!items.length) { body.append(stNote(tr('files.belum_ada_file_folder_pernah'))); return; }
  const build = (title, list, empty) => {
    const g = stGroup(title);
    if (!list.length) g.card.append(h('div', 'st-note', empty));
    list.forEach(it => {
      const isDir = it.type === 'dir';
      const info = isDir
        ? (it.exists ? tr('files.folder') + ' · ' + tr(it.recursive ? 'files.with_subfolders' : 'files.contents_only') : tr('files.folder_missing'))
        : (it.exists ? fmtSize(it.size || 0) : tr('files.file_missing'));
      g.card.append(stRow({
        icon: isDir ? (it.active ? 'folder_shared' : 'folder_off') : (it.active ? 'public' : 'public_off'),
        color: it.active ? '#0a84ff' : '#8e8e93', label: it.title || it.name, sub: info + ' · ' + tr('files.opened_n', { n: it.hits || 0 }),
        chevron: true, fn: () => publicFileSheet(it)
      }));
    });
    return g;
  };
  const active = items.filter(x => x.active);
  const off = items.filter(x => !x.active);
  body.append(build(tr('files.section_active', { n: active.length }), active, tr('files.tidak_ada_aktif')), build(tr('files.section_inactive', { n: off.length }), off, tr('files.tidak_ada_nonaktif')));
}

function publicFileSheet(it) {
  const isDir = it.type === 'dir';
  const items = [
    { kv: [tr('common.status'), it.active ? tr('files.aktif') : tr('files.inactive')] },
    { kv: [tr('files.nama_publik'), it.title || tr('files.publikasi_ulang')] },
    { kv: [tr('files.deskripsi_publik'), it.description || '-'] },
    { kv: [tr('files.path'), it.path] }
  ];
  if (isDir) {
    items.push({ kv: [tr('common.jenis'), tr('files.folder')] });
    items.push({ kv: [tr('files.sub_folder'), it.recursive ? tr('files.included') : tr('files.not_included')] });
    items.push({ kv: [tr('files.dikecualikan'), (it.exclude && it.exclude.length) ? it.exclude.join(', ') : '-'] });
  }
  if (it.active) {
    items.push({ label: tr('files.salin_link'), icon: 'link', fn: () => copyText(it.url) });
    items.push({ label: tr('files.cabut_publikasi'), icon: 'public_off', fn: async () => {
      const r = await run(() => api('POST', '/public/unpublish', { path: it.path }));
      if (r) { toast(tr('files.publikasi_dicabut_url_tetap')); openPublicFiles(); }
    }});
  } else if (it.exists) {
    items.push({ label: tr(it.needsRepublish ? 'files.publikasi_ulang' : 'files.aktifkan_publikasi'), icon: 'public', fn: () => publishPublicPath(it.path, it) });
  }
  if (isDir && it.exists && !it.needsRepublish) {
    items.push({ label: tr('files.ubah_pengaturan'), icon: 'tune', fn: async () => {
      if (await folderSettings(it)) openPublicFiles();
    }});
  }
  items.push(pubSection(tr('files.database')));
  items.push({ label: tr('files.hapus_database'), icon: 'delete_forever', red: true, fn: async () => {
    const ok = await confirmD(
      tr('files.confirm_remove_db'),
      tr('files.confirm_remove_db_msg'),
      tr('files.hapus'), true
    );
    if (!ok) return;
    const r = await run(() => api('POST', '/public/remove', { path: it.path }));
    if (r) {
      setPubState(it.name, null);
      toast(tr('files.dihapus_database'));
      openPublicFiles();
    }
  }});
  sheet(it.name, items);
}
async function opDelete(names) {
  const ok = await confirmD(names.length === 1 ? tr('files.confirm_delete_one', { name: names[0] }) : tr('files.confirm_delete_many', { n: names.length }), tr('common.irreversible'), tr('files.hapus'), true);
  if (!ok) return;
  const r = await run(() => api('POST', '/delete', { paths: names.map(full) }));
  if (!r) return;
  report(r, 'files.done_deleted');
  await reload();
}
async function opRename(name) {
  const n = await promptD(tr('files.ubah_nama'), null, name, tr('common.simpan'), true);
  if (!n || n === name) return;
  if (n.includes('/')) { toast(tr('files.nama_tidak_boleh_mengandung'), 'err'); return; }
  const r = await run(() => api('POST', '/rename', { path: full(name), newName: n }));
  if (!r) return;
  report(r, 'files.done_renamed');
  await reload();
}
function opClip(mode, names) {
  S.clip = { mode, from: names.map(full) };
  S.selecting = false;
  S.sel.clear();
  render();
  toast(tr(mode === 'move' ? 'files.cut_hint' : 'files.copy_hint', { n: names.length }));
}
async function opPaste() {
  const c = S.clip;
  if (!c) return;
  if (c.mode === 'unzip') {
    const r = await run(() => api('POST', '/unzip', { paths: c.from, to: S.path, subfolder: true }));
    if (!r) return;
    report(r, 'files.done_extracted');
    const left = c.from.filter(p => r.failed.some(f => f.path === p));
    S.clip = left.length ? { mode: 'unzip', from: left } : null;
    await reload();
    return;
  }
  const r = await run(() => api('POST', c.mode === 'move' ? '/move' : '/copy', { from: c.from, to: S.path }));
  if (!r) return;
  report(r, c.mode === 'move' ? 'files.done_moved' : 'files.done_copied');
  if (c.mode === 'move') {
    const left = c.from.filter(p => r.failed.some(f => f.path === p));
    S.clip = left.length ? { mode: 'move', from: left } : null;
  }
  await reload();
}
async function opNewFolder() {
  const n = await promptD(tr('files.folder_baru'), null, tr('files.folder_baru'), tr('common.create'));
  if (!n) return;
  if (n.includes('/')) { toast(tr('files.nama_tidak_boleh_mengandung'), 'err'); return; }
  const r = await run(() => api('POST', '/mkdir', { path: full(n) }));
  if (!r) return;
  report(r, 'files.done_created');
  await reload();
}
async function opNewFile() {
  const n = await promptD(tr('files.file_baru'), tr('files.example_script'), '', tr('common.create'));
  if (!n) return;
  if (n.includes('/')) { toast(tr('files.nama_tidak_boleh_mengandung'), 'err'); return; }
  if (getItem(n)) { toast(tr('files.nama_sudah_dipakai'), 'err'); return; }
  const r = await run(() => api('PUT', '/write', { path: full(n), content: '' }));
  if (!r) return;
  await reload();
  openEditor(n);
}
async function opZip(names) {
  const n = await promptD(tr('files.make_zip'), tr('files.n_items', { n: names.length }), names.length === 1 ? names[0] + '.zip' : tr('files.default_zip'), tr('common.create'));
  if (!n) return;
  if (n.includes('/')) { toast(tr('files.nama_tidak_boleh_mengandung'), 'err'); return; }
  const r = await run(() => api('POST', '/zip', { paths: names.map(full), out: join(S.path, n) }));
  if (!r) return;
  exitSelect();
  toast(tr('files.zip_created', { name: baseOf(r.path) }));
  await reload();
}
async function opUnzip(names) {
  const choice = await dialog({
    title: tr('files.ekstrak_arsip'),
    msg: tr('files.n_zip_files', { n: names.length }),
    cancelVal: null,
    col: true,
    buttons: [
      { label: tr('files.ekstrak_sini'), val: 'here', cls: 'b' },
      { label: tr('files.ekstrak_folder'), val: 'to' },
      { label: tr('common.batal'), val: null }
    ]
  });
  if (!choice) return;
  if (choice === 'to') {
    S.clip = { mode: 'unzip', from: names.map(full) };
    S.selecting = false;
    S.sel.clear();
    render();
    toast(tr('files.unzip_hint', { n: names.length }));
    return;
  }
  const r = await run(() => api('POST', '/unzip', { paths: names.map(full) }));
  if (!r) return;
  report(r, 'files.done_extracted');
  await reload();
}
async function opDownload(name) {
  const t = await run(() => api('POST', '/ticket', { path: full(name) }));
  if (!t) return;
  const a = document.createElement('a');
  a.href = t.url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
}
async function opInfo(name) {
  const d = await run(() => api('GET', '/info?path=' + enc(full(name))));
  if (!d) return;
  const rows = [{ kv: [tr('common.nama'), d.name] }, { kv: [tr('files.lokasi'), dirOf(d.path)] }, { kv: [tr('common.jenis'), tr(d.type === 'dir' ? 'files.folder' : 'files.file_word') + (d.link ? ' (symlink)' : '')] }];
  if (d.type !== 'dir') rows.push({ kv: [tr('common.ukuran'), tr('files.size_bytes', { size: fmtSize(d.size), bytes: d.size.toLocaleString(I18N.current().replace('_', '-')) })] });
  rows.push({ kv: [tr('files.izin'), d.mode + '  ' + rwx(d.mode)] }, { kv: [tr('files.pemilik_uid_gid'), d.uid + ':' + d.gid] }, { kv: [tr('files.diubah'), fmtDate(d.mtime)] });
  if (d.birth) rows.push({ kv: [tr('files.dibuat'), fmtDate(d.birth)] });
  if (d.target) rows.push({ kv: [tr('files.tujuan_link'), d.target] });
  sheet(tr('files.info'), rows);
}
function opChmod(names) {
  const first = getItem(names[0]);
  let m = parseInt(String(first.mode || '644').slice(-3), 8);
  const hasDir = names.some(n => { const i = getItem(n); return i && i.type === 'dir'; });
  let rec = false;
  const wrap = h('div');
  const oct = h('div', 'octal');
  const grid = h('div');
  const btns = [];
  const refresh = () => {
    const s = m.toString(8).padStart(3, '0');
    oct.textContent = s;
    oct.append(h('small', null, rwx(s)));
    btns.forEach(b => b.el.classList.toggle('on', !!(m & b.bit)));
  };
  [[tr('files.perm_owner'), 6], [tr('files.perm_group'), 3], [tr('files.perm_other'), 0]].forEach(([lab, sh]) => {
    const row = h('div', 'perm');
    row.append(h('span', null, lab));
    [['r', 4], ['w', 2], ['x', 1]].forEach(([t, v]) => {
      const b = h('button', 'pb', t);
      b.type = 'button';
      const bit = v << sh;
      b.onclick = () => { m ^= bit; refresh(); };
      btns.push({ el: b, bit });
      row.append(b);
    });
    grid.append(row);
  });
  wrap.append(oct, grid);
  const items = [{ node: wrap }];
  if (hasDir) {
    const r = h('div', 'fsrow');
    r.append(h('span', null, tr('files.terapkan_isi_folder')));
    const sw = h('button', 'sw');
    sw.type = 'button';
    sw.onclick = () => { rec = !rec; sw.classList.toggle('on', rec); };
    r.append(sw);
    items.push({ node: r });
  }
  const go2 = h('button', 'prim', tr('files.terapkan'));
  go2.type = 'button';
  go2.onclick = async () => {
    closeSilent();
    const res = await run(() => api('POST', '/chmod', { paths: names.map(full), mode: m.toString(8).padStart(3, '0'), recursive: rec }));
    if (!res) return;
    report(res, 'files.done_chmod');
    await reload();
  };
  items.push({ node: go2 });
  refresh();
  sheet(tr('files.izin_akses') + ' • ' + (names.length === 1 ? names[0] : tr('files.n_items', { n: names.length })), items, { cancel: tr('common.batal') });
}

function selMore() {
  const names = [...S.sel];
  const its = names.map(getItem).filter(Boolean);
  const items = [];
  if (names.length === 1) items.push({ label: tr('files.ubah_nama'), icon: 'drive_file_rename_outline', fn: () => opRename(names[0]) });
  items.push({ label: tr('files.izin_akses'), icon: 'lock', fn: () => opChmod(names) });
  if (its.length && its.every(i => kindOf(i).k === 'zip')) items.push({ label: tr('files.ekstrak'), icon: 'unarchive', fn: () => opUnzip(names) });
  if (names.length === 1) {
    if (its[0] && kindOf(its[0]).k === 'rpk') items.push({ label: tr('files.install_app'), icon: 'install_mobile', fn: () => installRpk(names[0]) });
    if (its[0].type !== 'dir') items.push({ label: tr('files.unduh'), icon: 'download', fn: () => opDownload(names[0]) });
    items.push({ label: tr('files.info'), icon: 'info', fn: () => opInfo(names[0]) });
  }
  sheet(tr('files.n_selected', { n: names.length }), items);
}

function pickUpload() {
  const inp = $('#fileInp');
  inp.value = '';
  inp.click();
}
function progressDialog(title, onCancel) {
  const bar = h('div', 'prog');
  const fill = h('i');
  bar.append(fill);
  const pct = h('div', 'dlg-msg', '0%');
  const extra = h('div');
  extra.append(bar, pct);
  let done = false;
  dialog({ title, extra, cancelVal: null, buttons: [{ label: tr('common.batal'), val: null, cls: 'red' }] }).then(() => { if (!done) onCancel(); });
  return {
    set(p) { fill.style.width = Math.round(p * 100) + '%'; pct.textContent = Math.round(p * 100) + '%'; },
    close() { if (!done) { done = true; closeOv(); } }
  };
}
async function startUpload(files) {
  const have = new Set(S.items.map(i => i.name));
  const dup = files.filter(f => have.has(f.name));
  let overwrite = false;
  if (dup.length) {
    const c = await dialog({
      title: tr('files.file_sudah_ada'), msg: tr('files.dup_msg', { n: dup.length }), col: true, cancelVal: 'x',
      buttons: [{ label: tr('files.timpa'), val: 'ow', cls: 'red' }, { label: tr('files.lewati_sama'), val: 'skip' }, { label: tr('common.batal'), val: 'x' }]
    });
    if (c === 'x') return;
    if (c === 'ow') overwrite = true;
    else files = files.filter(f => !have.has(f.name));
    if (!files.length) return;
  }
  const xhr = new XMLHttpRequest();
  const ui = progressDialog(tr('files.uploading', { n: files.length }), () => xhr.abort());
  xhr.open('POST', '/api/upload?path=' + enc(S.path) + (overwrite ? '&overwrite=1' : ''));
  xhr.upload.onprogress = e => { if (e.lengthComputable) ui.set(e.loaded / e.total); };
  xhr.onload = () => {
    ui.close();
    let r = null;
    try { r = JSON.parse(xhr.responseText); } catch (e) { /* abaikan */ }
    if (xhr.status === 401) { doLogout(tr('auth.session_expired')); return; }
    if (xhr.status >= 400 || !r) toast(r && r.error ? I18N.errText({ code: r.code, params: r.params, message: r.error }) : tr('files.upload_failed'), 'err');
    else report(r, 'files.done_uploaded');
    setTimeout(reload, 350);
  };
  xhr.onerror = () => { ui.close(); toast(tr('files.upload_gagal_koneksi_putus'), 'err'); };
  const fd = new FormData();
  files.forEach(f => fd.append('files', f, f.name));
  xhr.send(fd);
}
