'use strict';

function openSearch() {
  const pg = h('div', 'page');
  const head = h('div', 'page-head');
  const row = h('div', 'page-row');
  const box = h('div', 'sbox');
  const inp = h('input');
  inp.type = 'search';
  inp.placeholder = tr('files.cari_nama_ext_pola');
  inp.autocapitalize = 'off';
  inp.autocomplete = 'off';
  box.append(ic('search'), inp);
  const cancel = h('button', 'nbtn txt', tr('common.batal'));
  cancel.type = 'button';
  cancel.onclick = () => closeOv();
  row.append(box, cancel);
  head.append(row);

  const filters = h('div', 'sfilters');
  const onlyHere = h('label', 'sfilter');
  const onlyHereCb = h('input');
  onlyHereCb.type = 'checkbox';
  onlyHere.append(onlyHereCb, document.createTextNode(' ' + tr('files.hanya_folder')));
  const typeWrap = h('div', 'sfilter-types');
  const typeDefs = [
    ['all', tr('files.f_all')], ['dir', tr('files.f_dir')], ['image', tr('files.f_image')], ['video', tr('files.f_video')],
    ['audio', tr('files.f_audio')], ['archive', tr('files.f_archive')], ['doc', tr('files.f_doc')], ['code', tr('files.f_code')]
  ];
  const typeState = { value: 'all' };
  typeDefs.forEach(([val, lab]) => {
    const b = h('button', 'sfilter-chip' + (val === 'all' ? ' on' : ''), lab);
    b.type = 'button';
    b.onclick = () => {
      typeState.value = val;
      typeWrap.querySelectorAll('.sfilter-chip').forEach(x => x.classList.toggle('on', x === b));
      doSearch();
    };
    typeWrap.append(b);
  });
  filters.append(onlyHere, typeWrap);

  const res = h('div', 'sres');
  const stat = txt => { res.textContent = ''; res.append(h('div', 'sstat', txt)); };
  stat(tr('files.search_hint'));
  pg.append(head, filters, res);

  const showResults = d => {
    res.textContent = '';
    if (!d.items.length) { stat(tr('files.no_results', { q: d.q })); return; }
    const g = h('div', 'group');
    d.items.forEach(it => {
      const k = kindOf(it);
      const r = h('div', 'row');
      const box2 = h('div', 'ico');
      box2.style.background = k.color;
      box2.append(ic(k.icon));
      const main = h('div', 'rmain');
      main.append(h('div', 'rname', it.name), h('div', 'rmeta', it.dir + (it.size != null ? ' · ' + fmtSize(it.size) : '')));
      r.append(box2, main);
      r.onclick = () => {
        closeSilent();
        if (it.type === 'dir') go(it.path);
        else if (it.dir === S.path) { S.flash = it.name; render(); }
        else { S.flash = it.name; go(it.dir); }
      };
      g.append(r);
    });
    res.append(g);
    if (d.truncated) res.append(h('div', 'sstat', tr('files.hasil_dibatasi_persempit_kata_kunc')));
  };

  let timer = null;
  let ctl = null;
  function doSearch() {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const q = inp.value.trim();
      if (ctl) ctl.abort();
      if (!q && typeState.value === 'all') {
        stat(tr('files.search_hint'));
        return;
      }
      ctl = new AbortController();
      stat(tr('pkg.mencari'));
      const params = new URLSearchParams();
      params.set('path', S.path);
      params.set('q', q || '*');
      if (onlyHereCb.checked) params.set('depth', '1');
      if (typeState.value !== 'all') params.set('type', typeState.value);
      try {
        showResults(await api('GET', '/search?' + params.toString(), undefined, { signal: ctl.signal }));
      } catch (e) {
        if (e.name !== 'AbortError') stat(e.message);
      }
    }, 320);
  }
  inp.addEventListener('input', doSearch);
  onlyHereCb.addEventListener('change', doSearch);
  openOv(pg, { onhide: () => { if (ctl) ctl.abort(); } });
  setTimeout(() => inp.focus(), 330);
}

function sortSheet() {
  const set = v => () => { S.sort = v; LS.set('vpsacc_sort', v); render(); };
  sheet(tr('files.urutkan_berdasarkan'), [
    { label: tr('common.nama'), icon: 'sort_by_alpha', tick: S.sort === 'name', fn: set('name') },
    { label: tr('files.terbaru_diubah'), icon: 'schedule', tick: S.sort === 'date', fn: set('date') },
    { label: tr('files.ukuran_terbesar'), icon: 'data_usage', tick: S.sort === 'size', fn: set('size') }
  ]);
}
function menuSheet() {
  sheet(null, [
    { label: tr('files.urutkan'), icon: 'sort', fn: sortSheet },
    {
      label: tr(S.hidden ? 'files.hide_hidden' : 'files.show_hidden'), icon: S.hidden ? 'visibility_off' : 'visibility',
      fn: () => { S.hidden = !S.hidden; LS.set('vpsacc_hidden', S.hidden ? '1' : '0'); setSetting('files.showHidden', S.hidden); render(); }
    },
    { label: tr('files.segarkan'), icon: 'refresh', fn: () => reload() }
  ]);
}
function addSheet() {
  sheet(tr('files.create_in', { name: baseOf(S.path) }), [
    { label: tr('files.folder_baru'), icon: 'create_new_folder', fn: opNewFolder },
    { label: tr('files.file_baru'), icon: 'note_add', fn: opNewFile },
    { label: tr('files.unggah_file'), icon: 'upload_file', fn: pickUpload }
  ]);
}
