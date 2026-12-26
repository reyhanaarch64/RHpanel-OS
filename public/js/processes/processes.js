'use strict';

function processDetail(p) {
  const ram = fmtSize(p.rss);
  sheet(tr('proc.sheet_title', { pid: p.pid }), [
    { kv: [tr('common.nama'), p.name] }, { kv: [tr('proc.pemilik'), tr('proc.owner_uid', { user: p.user, uid: p.uid })] },
    { kv: [tr('common.status'), p.state] }, { kv: [tr('proc.parent_pid'), String(p.ppid)] },
    { kv: [tr('proc.cpu'), p.cpu.toFixed(1) + '%'] }, { kv: [tr('proc.ram_rss'), ram + ' (' + (Number(p.rssPct) || 0).toFixed(2) + '%)'] },
    { kv: [tr('proc.asal'), tr(p.source === 'terminal' ? 'proc.src_terminal' : 'proc.src_global')] },
    { kv: [tr('proc.executable'), p.executable || tr('proc.unavailable')] },
    { kv: [tr('proc.command'), p.command || p.name] },
    ...(p.protected ? [{ kv: [tr('proc.aksi'), tr('proc.protected_note')] }] : [
      { label: tr('proc.hentikan_sigterm'), icon: 'stop_circle', red: true, fn: () => signalProcess(p, 'TERM') },
      { label: tr('proc.paksa_hentikan_sigkill'), icon: 'delete_forever', red: true, fn: () => signalProcess(p, 'KILL') }
    ])
  ]);
}
async function signalProcess(p, signal) {
  const label = signal === 'KILL' ? 'SIGKILL' : 'SIGTERM';
  const yes = await confirmD(tr('proc.confirm_title', { label, pid: p.pid }), tr('proc.confirm_msg', { cmd: p.command || p.name }), tr('proc.stop'), true);
  if (!yes) return;
  const result = await run(() => api('POST', '/processes/' + p.pid + '/signal', { signal, startTime: p.startTime }));
  if (result) { toast(tr('proc.signal_sent', { label, pid: p.pid })); setTimeout(refreshProcesses, 800); }
}

async function refreshProcesses() {
  if (processLoading || S.view !== 'processes') return;
  processLoading = true;
  try {
    processSnapshot = await api('GET', '/processes');
    processData = processSnapshot.processes || [];
    renderProcesses();
    $('#procUpdated').textContent = tr('proc.updated', { time: new Date(processSnapshot.sampledAt).toLocaleTimeString(I18N.current().replace('_', '-')) });
  } catch (e) {
    if (e.status !== 401) $('#procUpdated').textContent = tr('proc.load_failed', { msg: e.message });
  } finally { processLoading = false; }
}
function renderProcesses() {
  if (processSnapshot) {
    $('#procCpu').textContent = processSnapshot.cpu.toFixed(1) + '%';
    $('#procRam').textContent = fmtSize(processSnapshot.mem.used) + ' / ' + fmtSize(processSnapshot.mem.total);
    $('#procCount').textContent = String(processSnapshot.count);
  }
  const q = $('#procSearch').value.trim().toLowerCase();
  const sort = $('#procSort').value;
  let rows = processData.filter(p => processFilter === 'all' || p.source === processFilter);
  if (q) rows = rows.filter(p => String(p.pid).includes(q) || p.name.toLowerCase().includes(q) || p.command.toLowerCase().includes(q) || p.user.toLowerCase().includes(q));
  rows.sort((a, b) => sort === 'ram' ? b.rss - a.rss : sort === 'pid' ? a.pid - b.pid : sort === 'name' ? a.name.localeCompare(b.name) : b.cpu - a.cpu);
  const list = $('#procList');
  list.textContent = '';
  if (!rows.length) { list.append(h('div', 'proc-empty', tr('proc.tidak_ada_proses_cocok'))); return; }
  const frag = document.createDocumentFragment();
  rows.forEach(p => {
    const row = h('button', 'proc-row');
    row.type = 'button';
    row.dataset.processPid = String(p.pid);
    const top = h('div', 'proc-rowtop');
    const name = h('strong', 'proc-name', p.name);
    const pid = h('span', 'proc-pid', 'PID ' + p.pid);
    const source = h('span', 'proc-origin ' + (p.source === 'terminal' ? 'terminal' : ''), tr(p.source === 'terminal' ? 'proc.src_terminal_short' : 'proc.src_global_short'));
    top.append(name, pid, source);
    const cmd = h('div', 'proc-command', p.command || p.name);
    const meta = h('div', 'proc-meta');
    meta.append(h('span', null, p.user + ' · ' + p.state), h('span', null, 'CPU ' + p.cpu.toFixed(1) + '%'), h('span', null, 'RAM ' + fmtSize(p.rss) + ' · ' + (Number(p.rssPct) || 0).toFixed(1) + '%'));
    row.append(top, cmd, meta);
    frag.append(row);
  });
  list.append(frag);
}
