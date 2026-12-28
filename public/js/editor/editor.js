'use strict';

const MODES = {
  sh: 'shell', bash: 'shell', zsh: 'shell', ksh: 'shell', py: 'python', js: 'javascript', mjs: 'javascript', cjs: 'javascript',
  jsx: 'javascript', json: { name: 'javascript', json: true }, ts: 'text/typescript', tsx: 'text/typescript',
  php: 'application/x-httpd-php', go: 'go', html: 'htmlmixed', htm: 'htmlmixed', css: 'css', xml: 'xml', svg: 'xml',
  md: 'markdown', markdown: 'markdown', yml: 'yaml', yaml: 'yaml', sql: 'sql', c: 'text/x-csrc', h: 'text/x-csrc',
  cpp: 'text/x-c++src', cc: 'text/x-c++src', hpp: 'text/x-c++src', java: 'text/x-java', kt: 'text/x-kotlin',
  rs: 'rust', lua: 'lua', rb: 'ruby', pl: 'perl', ini: 'properties', conf: 'properties', env: 'properties',
  properties: 'properties', service: 'properties', toml: 'toml', diff: 'diff', patch: 'diff', cs: 'text/x-csharp',
  scss: 'text/x-scss', less: 'text/x-less'
};
function modeFor(name, text) {
  const n = name.toLowerCase();
  const ext = n.includes('.') ? n.split('.').pop() : '';
  if (n === 'dockerfile') return 'dockerfile';
  if (n === 'nginx.conf') return 'nginx';
  if (/^(\.?bashrc|\.?profile|\.zshrc|\.bash_\w+|makefile)$/.test(n)) return 'shell';
  if (MODES[ext]) return MODES[ext];
  const first = (text || '').slice(0, 80).split('\n')[0];
  if (/^#!.*\b(ba|z|k)?sh\b/.test(first)) return 'shell';
  if (/^#!.*python/.test(first)) return 'python';
  if (/^#!.*node/.test(first)) return 'javascript';
  if (/^<\?php/.test(first)) return 'application/x-httpd-php';
  return null;
}

async function copyEditorContent(editor) {
  const content = editor.get();
  try {
    if (navigator.clipboard && navigator.clipboard.writeText && window.isSecureContext) {
      await navigator.clipboard.writeText(content);
    } else {
      const field = document.createElement('textarea');
      field.value = content;
      field.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
      document.body.append(field);
      field.focus();
      field.select();
      let copied = false;
      try { copied = document.execCommand('copy'); } finally { field.remove(); }
      if (!copied) throw new Error('clipboard unavailable');
    }
    toast(tr('editor.content_copied'));
    return true;
  } catch (error) {
    toast(tr('editor.copy_failed'), 'err');
    return false;
  }
}

async function openEditor(name) {
  const fp = full(name);
  const d = await run(() => api('GET', '/read?path=' + enc(fp)));
  if (!d) return false;
  const ext = name.includes('.') ? name.split('.').pop().toUpperCase() : tr('editor.text_ext');
  const pg = h('div', 'page');
  pg.style.setProperty('--fs', LS.get('vpsacc_fs', '14') + 'px');
  const head = h('div', 'page-head');
  const row = h('div', 'page-row');
  const bClose = ib('close');
  const title = h('div', 'page-title');
  const tb = h('b', null, name);
  const ts = h('small', null, ext);
  title.append(tb, ts);
  const bFind = ib('search');
  const bSet = ib('tune');
  const isMd = /\.(md|markdown)$/i.test(name);
  const bMd = isMd ? ib('visibility') : null;
  const bCopy = ib('content_copy');
  bCopy.title = tr('editor.copy_all');
  bCopy.setAttribute('aria-label', tr('editor.copy_all'));
  const bSave = h('button', 'savebtn', tr('editor.simpan'));
  bSave.type = 'button';
  if (bMd) row.append(bClose, title, bMd, bFind, bSet, bCopy, bSave);
  else row.append(bClose, title, bFind, bSet, bCopy, bSave);
  head.append(row);
  const find = h('div', 'findbar hidden');
  const fi = h('input');
  fi.placeholder = tr('editor.cari_file');
  fi.autocapitalize = 'off';
  fi.autocomplete = 'off';
  const fUp = ib('keyboard_arrow_up');
  const fDn = ib('keyboard_arrow_down');
  const fX = ib('close');
  find.append(fi, fUp, fDn, fX);
  const wrap = h('div', 'cmwrap');
  const preview = isMd ? h('div', 'md-preview hidden') : null;
  const keys = h('div', 'keys');
  if (preview) pg.append(head, find, wrap, preview, keys);
  else pg.append(head, find, wrap, keys);

  const edTab = (window.RH_SETTINGS && window.RH_SETTINGS.editor && window.RH_SETTINGS.editor.tabSize) || 2;
  let wrapOn = LS.get('vpsacc_wrap', (window.RH_SETTINGS && window.RH_SETTINGS.editor && window.RH_SETTINGS.editor.wrap) ? '1' : '0') === '1';
  let ed;
  const cmMode = modeFor(name, d.content);
  if (window.CodeMirror) await cmEnsureMode(cmMode);
  if (window.CodeMirror) {
    const cm = window.CodeMirror(wrap, {
      value: d.content, mode: cmMode, theme: 'ios', lineNumbers: true, lineWrapping: wrapOn,
      tabSize: edTab, indentUnit: edTab, indentWithTabs: false, matchBrackets: true, autoCloseBrackets: true, styleActiveLine: true,
      extraKeys: {
        Tab: c => (c.somethingSelected() ? c.indentSelection('add') : c.execCommand('insertSoftTab')),
        'Shift-Tab': c => c.indentSelection('subtract'),
        'Ctrl-S': () => save(), 'Cmd-S': () => save()
      }
    });
    ed = {
      get: () => cm.getValue(), focus: () => cm.focus(), insert: t => cm.replaceSelection(t, 'end'),
      set: t => cm.setValue(t), append: t => cm.replaceRange(t, cm.posFromIndex(cm.getValue().length)),
      clear: () => cm.setValue(''),
      undo: () => cm.undo(), redo: () => cm.redo(), left: () => cm.execCommand('goCharLeft'), right: () => cm.execCommand('goCharRight'),
      tab: () => (cm.somethingSelected() ? cm.indentSelection('add') : cm.execCommand('insertSoftTab')),
      mark: () => cm.changeGeneration(), clean: g => cm.isClean(g),
      onChange: f => cm.on('change', f), onCursor: f => cm.on('cursorActivity', f),
      cursor: () => cm.getCursor(), refresh: () => cm.refresh(), wrap: on => cm.setOption('lineWrapping', on),
      selected: () => cm.getSelection(),
      find: (q, back) => {
        const opts = { caseFold: true };
        const last = cm.lastLine();
        let cur = cm.getSearchCursor(q, back ? cm.getCursor('from') : cm.getCursor('to'), opts);
        let hit = back ? cur.findPrevious() : cur.findNext();
        if (!hit) {
          cur = cm.getSearchCursor(q, back ? { line: last, ch: cm.getLine(last).length } : { line: 0, ch: 0 }, opts);
          hit = back ? cur.findPrevious() : cur.findNext();
        }
        if (!hit) return false;
        cm.setSelection(cur.from(), cur.to());
        cm.scrollIntoView({ from: cur.from(), to: cur.to() }, 90);
        return true;
      }
    };
  } else {
    const ta = h('textarea', 'fb');
    ta.value = d.content;
    ta.spellcheck = false;
    ta.style.whiteSpace = wrapOn ? 'pre-wrap' : 'pre';
    wrap.append(ta);
    ed = {
      get: () => ta.value, focus: () => ta.focus(),
      insert: t => { ta.setRangeText(t, ta.selectionStart, ta.selectionEnd, 'end'); ta.dispatchEvent(new Event('input')); },
      set: t => { ta.value = t; ta.dispatchEvent(new Event('input')); },
      append: t => { ta.setRangeText(t, ta.value.length, ta.value.length, 'end'); ta.dispatchEvent(new Event('input')); },
      clear: () => { ta.value = ''; ta.dispatchEvent(new Event('input')); },
      undo: () => document.execCommand('undo'), redo: () => document.execCommand('redo'),
      left: () => { ta.selectionStart = ta.selectionEnd = Math.max(0, ta.selectionStart - 1); },
      right: () => { ta.selectionStart = ta.selectionEnd = ta.selectionEnd + 1; },
      tab: () => ed.insert('  '), mark: () => ta.value, clean: g => ta.value === g,
      onChange: f => ta.addEventListener('input', f), onCursor: f => ta.addEventListener('keyup', f),
      cursor: () => { const v = ta.value.slice(0, ta.selectionStart).split('\n'); return { line: v.length - 1, ch: v[v.length - 1].length }; },
      refresh: () => {}, wrap: on => { ta.style.whiteSpace = on ? 'pre-wrap' : 'pre'; },
      selected: () => ta.value.slice(ta.selectionStart, ta.selectionEnd),
      find: (q, back) => {
        const v = ta.value.toLowerCase();
        const qq = q.toLowerCase();
        let i = back ? v.lastIndexOf(qq, ta.selectionStart - 1) : v.indexOf(qq, ta.selectionEnd);
        if (i < 0) i = back ? v.lastIndexOf(qq) : v.indexOf(qq);
        if (i < 0) return false;
        ta.focus();
        ta.setSelectionRange(i, i + q.length);
        return true;
      }
    };
  }

  let base = ed.mark();
  let dirty = false;
  let discard = false;
  let saving = false;
  const upd = () => {
    const nd = !ed.clean(base);
    if (nd !== dirty) {
      dirty = nd;
      bSave.classList.toggle('on', dirty);
      tb.textContent = (dirty ? '• ' : '') + name;
    }
  };
  const info = () => { const c = ed.cursor(); ts.textContent = ext + ' • ' + tr('editor.cursor_pos', { line: c.line + 1, col: c.ch + 1 }); };
  ed.onChange(upd);
  ed.onCursor(info);
  async function save() {
    if (saving || !dirty) return true;
    saving = true;
    const g = ed.mark();
    const content = ed.get();
    const r = await run(() => api('PUT', '/write', { path: fp, content }));
    saving = false;
    if (!r) return false;
    base = g;
    upd();
    const it = getItem(name);
    if (it) {
      it.size = typeof r.size === 'number' ? r.size : new TextEncoder().encode(content).length;
      it.mtime = Date.now();
      render();
    }
    toast(tr('editor.tersimpan'));
    return true;
  }
  bSave.onclick = save;
  bCopy.onclick = () => copyEditorContent(ed);
  bClose.onclick = () => closeOv();

  // markdown preview (marked.js)
  let mdPreview = false;
  const renderMd = () => {
    if (!preview) return;
    const src = ed.get();
    let html = '';
    try {
      if (window.marked && typeof window.marked.parse === 'function') html = window.marked.parse(src, { async: false });
      else if (window.marked) html = window.marked(src);
      else html = '<pre>' + escHtml(src) + '</pre>';
    } catch (e) {
      html = '<pre>' + escHtml(src) + '</pre>';
    }
    preview.innerHTML = html;
  };
  const setMdMode = (previewOn) => {
    if (!isMd || !preview || !bMd) return;
    mdPreview = !!previewOn;
    wrap.classList.toggle('hidden', mdPreview);
    preview.classList.toggle('hidden', !mdPreview);
    keys.classList.toggle('hidden', mdPreview);
    find.classList.add('hidden');
    bSave.classList.toggle('hidden', mdPreview);
    bFind.classList.toggle('hidden', mdPreview);
    bSet.classList.toggle('hidden', mdPreview);
    bMd.firstChild.textContent = mdPreview ? 'edit' : 'visibility';
    bMd.title = mdPreview ? tr('editor.edit_text') : tr('editor.preview_markdown');
    ts.textContent = mdPreview ? tr('editor.preview_label') : ext;
    if (mdPreview) renderMd();
    else {
      try { ed.refresh(); ed.focus(); } catch (e) {}
      info();
    }
  };
  if (bMd) {
    bMd.title = tr('editor.preview_markdown');
    bMd.onclick = () => setMdMode(!mdPreview);
    // default preview buat file .md
    setTimeout(() => setMdMode(true), 0);
  }

  const doFind = back => {
    const q = fi.value;
    if (!q) return;
    if (!ed.find(q, back)) toast(tr('editor.tidak_ditemukan'), 'err');
  };
  bFind.onclick = () => {
    find.classList.toggle('hidden');
    if (!find.classList.contains('hidden')) {
      const s = ed.selected();
      if (s && s.length < 80 && s.indexOf('\n') < 0) fi.value = s;
      fi.focus();
      fi.select();
    }
  };
  fX.onclick = () => find.classList.add('hidden');
  fUp.onclick = () => doFind(true);
  fDn.onclick = () => doFind(false);
  fi.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); doFind(false); } });

  bSet.onclick = () => {
    let fs = +LS.get('vpsacc_fs', '14');
    const fsrow = h('div', 'fsrow');
    fsrow.append(h('span', null, tr('editor.ukuran_huruf')));
    const st = h('div', 'stepper');
    const mi = h('button', null, 'A−');
    const pl = h('button', null, 'A+');
    const val = h('b', null, String(fs));
    mi.type = pl.type = 'button';
    const apply = n => {
      fs = Math.max(10, Math.min(28, n));
      val.textContent = String(fs);
      LS.set('vpsacc_fs', String(fs));
      pg.style.setProperty('--fs', fs + 'px');
      ed.refresh();
    };
    mi.onclick = () => apply(fs - 1);
    pl.onclick = () => apply(fs + 1);
    st.append(mi, val, pl);
    fsrow.append(st);
    const wrow = h('div', 'fsrow');
    wrow.append(h('span', null, tr('editor.bungkus_baris')));
    const sw = h('button', 'sw' + (wrapOn ? ' on' : ''));
    sw.type = 'button';
    sw.onclick = () => {
      wrapOn = !wrapOn;
      sw.classList.toggle('on', wrapOn);
      LS.set('vpsacc_wrap', wrapOn ? '1' : '0');
      ed.wrap(wrapOn);
    };
    wrow.append(sw);
    sheet(tr('editor.pengaturan_editor'), [{ node: fsrow }, { node: wrow }]);
  };

  const addKey = (label, fn, cls) => {
    const b = h('button', 'key' + (cls ? ' ' + cls : ''));
    b.type = 'button';
    if (label.indexOf('#') === 0) b.append(ic(label.slice(1)));
    else b.textContent = label;
    b.addEventListener('mousedown', e => e.preventDefault());
    b.addEventListener('click', fn);
    keys.append(b);
  };
  addKey('#keyboard_tab', () => ed.tab());
  addKey('#keyboard_arrow_left', () => ed.left());
  addKey('#keyboard_arrow_right', () => ed.right());
  addKey('#undo', () => ed.undo());
  addKey('#redo', () => ed.redo());
  '{}()[]<>;:="\'/\\|&$#!?~_-+*%.,@'.split('').forEach((c, i) => addKey(c, () => ed.insert(c), i === 0 ? 'gap' : ''));

  const vv = window.visualViewport;
  const fit = () => {
    if (window.innerHeight - vv.height > 120) {
      pg.style.height = vv.height + 'px';
      pg.style.top = vv.offsetTop + 'px';
    } else {
      pg.style.removeProperty('height');
      pg.style.removeProperty('top');
    }
    ed.refresh();
  };
  if (vv) vv.addEventListener('resize', fit);

  const ask = async () => {
    const c = await dialog({
      title: tr('editor.simpan_perubahan'), msg: name, col: true, cancelVal: 'stay',
      buttons: [{ label: tr('editor.simpan'), val: 'save', cls: 'b' }, { label: tr('editor.buang_perubahan'), val: 'drop', cls: 'red' }, { label: tr('editor.lanjut_edit'), val: 'stay' }]
    });
    if (c === 'drop') { discard = true; closeOv(); }
    else if (c === 'save') { if (await save()) closeOv(); }
  };
  openOv(pg, {
    dirty: () => dirty && !discard,
    ask,
    onhide: () => {
      if (vv) vv.removeEventListener('resize', fit);
    }
  });
  setTimeout(() => ed.refresh(), 320);
  return true;
}

async function openPreview(it) {
  const t = await run(() => api('POST', '/ticket', { path: full(it.name), inline: true }));
  if (!t) return;
  const k = kindOf(it).k;
  const pg = h('div', 'page dark');
  const head = h('div', 'page-head');
  const row = h('div', 'page-row');
  const bClose = ib('close');
  const title = h('div', 'page-title');
  title.append(h('b', null, it.name), h('small', null, fmtSize(it.size)));
  const bDl = ib('download');
  bClose.onclick = () => closeOv();
  bDl.onclick = () => opDownload(it.name);
  row.append(bClose, title, bDl);
  head.append(row);
  const body = h('div', 'pv');
  let m;
  if (k === 'img') { m = h('img'); m.alt = it.name; }
  else if (k === 'video') { m = h('video'); m.controls = true; m.playsInline = true; }
  else { m = h('audio'); m.controls = true; }
  m.src = t.url;
  body.append(m);
  pg.append(head, body);
  openOv(pg, { onhide: () => { if (m.pause) m.pause(); } });
}
