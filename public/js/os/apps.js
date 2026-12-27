'use strict';

function backendStatusLabel(status) {
  const known = ['running', 'starting', 'stopped', 'failed'];
  return known.includes(status) ? tr('os.status_' + status) : String(status);
}

function appPermissionsLabel(app) {
  const labels = {
    'filesystem.read': tr('os.perm_fs_read'),
    'filesystem.write': tr('os.perm_fs_write'),
    network: tr('os.perm_network')
  };
  const perms = (app.permissions || []).map(permission => labels[permission] || permission);
  if (app.backend) perms.push(tr('os.perm_backend'));
  if (app.native) perms.push(tr('os.perm_native'));
  return perms.length ? perms.join(', ') : tr('os.perm_none');
}

function showOSAppInfo(app) {
  const rows = [
    { kv: [tr('common.nama'), app.name] },
    { kv: [tr('os.id_aplikasi'), app.id] },
    { kv: [tr('common.jenis'), app.view ? tr('os.kind_builtin') : tr('os.kind_rhpanel')] },
    { kv: [tr('common.versi'), app.version || ('RHpanel OS ' + ((S.sys && S.sys.version) || ''))] }
  ];
  if (app.description) rows.push({ kv: [tr('common.deskripsi'), app.description] });
  if (!app.view) rows.push({ kv: [tr('os.permission'), appPermissionsLabel(app)] });
  if (app.backend) rows.push({ kv: [tr('os.backend'), backendStatusLabel(app.backend.status) + ' · ' + tr(app.backend.autostart ? 'os.auto_start' : 'os.manual')] });
  sheet(tr('os.info_aplikasi'), rows);
}

async function installRpk(name) {
  const source = full(name);
  const preview = await run(() => api('POST', '/apps/inspect', { path: source }));
  if (!preview) return;
  const existing = installedOSApps.find(app => app.id === preview.id);
  const lines = [
    tr('os.name_version', { name: preview.name, version: preview.version }),
    preview.description || tr('os.kind_rhpanel'),
    tr('os.permission_line', { list: appPermissionsLabel(preview) }),
    preview.backend && preview.backend.autostart ? tr('os.backend_auto_note') : '',
    existing ? tr('os.keep_data_note') : '',
    preview.permissions && preview.permissions.includes('network') ? tr('os.network_warning') : ''
  ].filter(Boolean);
  const ok = await confirmD(
    tr(existing ? 'os.replace_q' : 'os.install_q'),
    lines.join('\n') + (existing ? '\n\n' + tr('os.replace_note') : ''),
    tr(existing ? 'os.replace_and_install' : 'os.install'),
    !!(preview.permissions && preview.permissions.includes('network'))
  );
  if (!ok) return;
  const installed = await run(() => api('POST', '/apps/install', { path: source, replace: !!existing }));
  if (!installed) return;
  await loadInstalledOSApps();
  toast(tr('os.installed_ok', { name: installed.app.name }));
  if (installed.backendStatus === 'failed') toast(installed.app.backend.error || tr('os.backend_failed'), 'err');
}

function appActionButton(icon, label, fn, danger = false) {
  const button = h('button', danger ? 'danger' : '');
  button.type = 'button';
  button.title = label;
  button.setAttribute('aria-label', label);
  button.append(ic(icon));
  button.onclick = event => { event.stopPropagation(); fn(); };
  return button;
}

async function appBackendAction(app, action) {
  const result = await run(() => api('POST', '/apps/' + encodeURIComponent(app.id) + '/backend/' + action, {}));
  if (!result) return;
  await loadInstalledOSApps();
  toast(tr(action === 'start' ? 'os.backend_started' : 'os.backend_stopped'));
}

async function uninstallOSApp(app) {
  const ok = await confirmD(tr('os.confirm_uninstall', { name: app.name }), tr('os.confirm_uninstall_msg'), tr('files.hapus'), true);
  if (!ok) return;
  const result = await run(() => api('POST', '/apps/' + encodeURIComponent(app.id) + '/uninstall', {}));
  if (!result) return;
  installedOSApps = installedOSApps.filter(item => item.id !== app.id);
  recentOSApps = recentOSApps.filter(id => id !== app.id);
  saveRecentOSApps();
  osAppStack = osAppStack.filter(item => item.id !== app.id);
  killOSApp(app.id);
  renderLauncher();
  renderRecentApps();
  renderAppManager();
  toast(tr('os.uninstalled', { name: app.name }));
}

function showAppBackendLog(app) {
  const extra = h('div');
  if (app.backend && app.backend.error) extra.append(h('div', 'dlg-msg', app.backend.error));
  extra.append(h('pre', 'pkg-log', app.backend && app.backend.log || tr('os.no_backend_output')));
  dialog({ title: tr('os.backend_log_title', { name: app.name }), extra, buttons: [{ label: tr('common.tutup'), val: true }] });
}

function renderAppManager() {
  const list = $('#osAppsList');
  if (!list) return;
  list.textContent = '';
  if (!installedOSApps.length) {
    const empty = h('div', 'os-empty');
    empty.append(ic('install_mobile'), h('div', null, tr('os.belum_ada_aplikasi_tambahan_buka')));
    list.append(empty);
    return;
  }
  installedOSApps.forEach(app => {
    const row = h('div', 'os-app-card');
    const icon = h('span', 'os-card-icon');
    icon.style.background = app.color || '#6172d8';
    icon.append(ic(app.icon || 'apps'));
    const main = h('div', 'os-card-main');
    const status = app.backend ? tr('os.backend_status', { status: backendStatusLabel(app.backend.status) }) : tr('os.version_n', { v: app.version });
    main.append(h('div', 'os-card-name', app.name), h('div', 'os-card-detail', app.description || status));
    if (app.backend) main.append(h('div', 'os-card-detail', status + ' · ' + tr(app.backend.autostart ? 'os.auto_start' : 'os.manual')));
    const actions = h('div', 'os-card-actions');
    if (!app.invalid) actions.append(appActionButton('open_in_new', tr('common.buka'), () => openOSApp(app)));
    if (app.backend) {
      const running = ['starting', 'running'].includes(app.backend.status);
      actions.append(appActionButton(running ? 'stop' : 'play_arrow', tr(running ? 'os.stop_backend' : 'os.start_backend'), () => appBackendAction(app, running ? 'stop' : 'start')));
      actions.append(appActionButton('terminal', tr('os.view_backend_log'), () => showAppBackendLog(app)));
    }
    actions.append(appActionButton('delete', tr('os.delete_app'), () => uninstallOSApp(app), true));
    row.append(icon, main, actions);
    list.append(row);
  });
}
