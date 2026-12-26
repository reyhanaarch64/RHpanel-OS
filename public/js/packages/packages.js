'use strict';

// package manager (apt)
const PK = { data: null, q: '', filter: 'all', results: null, searching: false, seq: 0, timer: null, shown: 150 };
let pkgJob = null;

async function loadPackages() {
  const d = await run(() => api('GET', '/pkg/overview'));
  if (!d) return;
  PK.data = d;
  // lanjut pantau kalau ada job yang masih jalan (misal habis refresh halaman)
  if (d.job && d.job.status === 'running' && (!pkgJob || pkgJob.id !== d.job.id)) pkgStartWatch(d.job);
  renderPackages();
}

function pkgSec(text) { return h('div', 'pkg-sec', text); }

function pkgRow(p, installed) {
  const row = h('div', 'pkg-row' + (installed ? ' tap' : ''));
  const main = h('div', 'pkg-main');
  const top = h('div', 'pkg-top');
  top.append(h('span', 'pkg-name', p.name));
  if (installed && p.version) top.append(h('span', 'pkg-ver', p.version));
  main.append(top, h('div', 'pkg-desc', p.desc || ''));
  if (installed) main.append(h('div', 'pkg-meta', fmtSize(p.size || 0) + (p.manual ? ' · ' + tr('pkg.manual_installed') : ' · ' + tr('pkg.dependency'))));
  row.append(main);
  if (installed) {
    row.onclick = () => pkgInfoSheet(p);
  } else {
    const b = h('button', 'pkg-get' + (PK.data && PK.data.full ? '' : ' off'), tr('pkg.pasang'));
    b.type = 'button';
    b.onclick = () => pkgInstall(p);
    row.append(b);
  }
  return row;
}

function renderPackages() {
  const list = $('#pkgList');
  const d = PK.data;
  list.textContent = '';
  if (!d) {
    list.append(h('div', 'proc-empty', tr('pkg.memuat_daftar_package')));
    return;
  }
  $('#pkgNote').classList.toggle('hidden', !!d.full);
  const j = pkgJob;
  if (j && (j.status === 'running' || j.status === 'failed')) {
    const what = j.kind === 'update' ? tr('pkg.job_update') : tr('pkg.job_install', { name: j.name });
    const b = h('button', 'pkg-running', tr(j.status === 'running' ? 'pkg.running_what' : 'pkg.failed_what', { what }));
    b.type = 'button';
    b.onclick = pkgLogSheet;
    list.append(b);
  }
  const q = PK.q.trim().toLowerCase();
  let inst = d.packages;
  if (PK.filter === 'manual') inst = inst.filter(p => p.manual);
  if (q) inst = inst.filter(p => p.name.toLowerCase().includes(q) || (p.desc || '').toLowerCase().includes(q));
  list.append(pkgSec(tr('pkg.sec_installed', { n: inst.length })));
  if (!inst.length) list.append(h('div', 'proc-empty', tr('pkg.tidak_ada_package_terpasang_cocok')));
  inst.slice(0, PK.shown).forEach(p => list.append(pkgRow(p, true)));
  if (inst.length > PK.shown) {
    const m = h('button', 'morerow', tr('common.show_more', { n: inst.length - PK.shown }));
    m.type = 'button';
    m.onclick = () => { PK.shown += 150; renderPackages(); };
    list.append(m);
  }
  if (q) {
    const res = PK.results || [];
    list.append(pkgSec(PK.results ? tr('pkg.sec_search_n', { n: res.length }) : tr('pkg.sec_search')));
    if (PK.searching) list.append(h('div', 'proc-empty', tr('pkg.mencari')));
    else if (q.length < 2) list.append(h('div', 'proc-empty', tr('pkg.ketik_minimal_2_huruf_buat')));
    else if (!res.length) list.append(h('div', 'proc-empty', tr('pkg.tidak_ada_package_lain_cocok')));
    res.forEach(p => list.append(pkgRow(p, false)));
  } else {
    const rec = d.recommended || [];
    list.append(pkgSec(tr('pkg.sec_recommended', { n: rec.length })));
    if (!rec.length) list.append(h('div', 'proc-empty', tr('pkg.semua_rekomendasi_sudah_terpasang')));
    rec.forEach(p => list.append(pkgRow(p, false)));
  }
}

function pkgInfoSheet(p) {
  sheet(p.name, [
    { kv: [tr('common.versi'), p.version || '-'] },
    { kv: [tr('common.ukuran'), fmtSize(p.size || 0)] },
    { kv: [tr('pkg.dipasang'), tr(p.manual ? 'pkg.manual' : 'pkg.auto_dep')] },
    { kv: [tr('common.deskripsi'), p.desc || '-'] }
  ]);
}

function pkgSearchInput() {
  PK.q = $('#pkgSearch').value;
  clearTimeout(PK.timer);
  PK.results = null;
  const q = PK.q.trim().toLowerCase();
  const my = ++PK.seq;
  if (q.length < 2) {
    PK.searching = false;
    renderPackages();
    return;
  }
  PK.searching = true;
  renderPackages();
  PK.timer = setTimeout(async () => {
    let r = [];
    // karakter aneh nggak dikirim ke server, hasilnya kosong aja
    if (/^[a-z0-9][a-z0-9+._ \-]*$/.test(q)) {
      try {
        const d = await api('GET', '/pkg/search?q=' + enc(q));
        r = d.results || [];
      } catch (e) {
        if (e && e.name !== 'AbortError') toast((e && e.message) || tr('pkg.search_failed'), 'err');
      }
    }
    if (my !== PK.seq) return;
    PK.results = r;
    PK.searching = false;
    renderPackages();
  }, 350);
}

async function pkgInstall(p) {
  if (!PK.data || !PK.data.full) {
    toast(tr('pkg.pasang_package_dimatikan_scope_ter'), 'err');
    return;
  }
  const ok = await confirmD(tr('pkg.confirm_install', { name: p.name }), tr('pkg.confirm_install_msg'), tr('pkg.pasang'));
  if (!ok) return;
  const r = await run(() => api('POST', '/pkg/install', { name: p.name }));
  if (!r) return;
  pkgStartWatch(r.job);
  pkgLogSheet();
}

async function pkgUpdate() {
  if (!PK.data || !PK.data.full) {
    toast(tr('pkg.perbarui_daftar_dimatikan_scope_te'), 'err');
    return;
  }
  const r = await run(() => api('POST', '/pkg/update'));
  if (!r) return;
  pkgStartWatch(r.job);
  pkgLogSheet();
}

function pkgStartWatch(job) {
  if (pkgJob && pkgJob.tick) clearInterval(pkgJob.tick);
  const j = { id: job.id, kind: job.kind, name: job.name, status: 'running', code: null, log: '', next: 0, busy: false, tick: null, view: null };
  pkgJob = j;
  j.tick = setInterval(() => pkgPollJob(j), 1000);
  pkgPollJob(j);
  if (S.view === 'packages') renderPackages();
}

async function pkgPollJob(j) {
  if (j.busy) return;
  j.busy = true;
  try {
    const d = await api('GET', '/pkg/job/' + j.id + '?from=' + j.next, undefined, { quiet: true });
    j.log += d.log;
    j.next = d.next;
    j.status = d.status;
    j.code = d.code;
    if (j.view) j.view();
    if (d.status !== 'running') {
      clearInterval(j.tick);
      j.tick = null;
      const what = j.kind === 'update' ? tr('pkg.list_label') : '"' + j.name + '"';
      if (d.status === 'done') toast(j.kind === 'update' ? tr('pkg.list_updated') : tr('pkg.installed_ok', { what }));
      else toast(tr('pkg.failed_toast', { what: j.kind === 'update' ? tr('pkg.job_update') : tr('pkg.job_install', { name: j.name }) }), 'err');
      if (S.view === 'packages') loadPackages();
    }
  } catch (e) {
    // job hilang (server restart), berhenti pantau
    if (e && e.status === 404) {
      clearInterval(j.tick);
      j.tick = null;
      j.status = 'failed';
      j.log += '\n' + tr('pkg.job_missing_log') + '\n';
      if (j.view) j.view();
      if (S.view === 'packages') renderPackages();
    }
  } finally {
    j.busy = false;
  }
}

function pkgLogSheet() {
  const j = pkgJob;
  if (!j) return;
  const st = h('div', 'pkg-logstat');
  const pre = h('pre', 'pkg-log');
  const box = h('div');
  box.append(st, pre);
  const draw = first => {
    // sheet sudah ditutup, lepas dari job
    if (!first && !pre.isConnected) { if (j.view === draw) j.view = null; return; }
    const stick = first || pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 30;
    pre.textContent = j.log || tr('pkg.waiting_output');
    if (stick) pre.scrollTop = pre.scrollHeight;
    const name = j.kind === 'update' ? tr('pkg.title_update') : tr('pkg.title_install', { name: j.name });
    st.className = 'pkg-logstat' + (j.status === 'done' ? ' ok' : (j.status === 'failed' ? ' bad' : ''));
    st.textContent = j.status === 'running' ? tr('pkg.stat_running', { name }) : (j.status === 'done' ? tr('pkg.stat_done', { name }) : (j.code != null ? tr('pkg.stat_failed_code', { name, code: j.code }) : tr('pkg.stat_failed', { name })));
  };
  j.view = draw;
  sheet(null, [{ node: box }]);
  draw(true);
}

function initPackages() {
  $('#pkgSearch').addEventListener('input', pkgSearchInput);
  $('#pkgRefresh').onclick = () => loadPackages();
  $('#pkgUpdate').onclick = pkgUpdate;
  document.querySelectorAll('[data-pkgfilter]').forEach(b => {
    b.onclick = () => {
      PK.filter = b.dataset.pkgfilter;
      PK.shown = 150;
      document.querySelectorAll('[data-pkgfilter]').forEach(x => x.classList.toggle('active', x === b));
      renderPackages();
    };
  });
}
