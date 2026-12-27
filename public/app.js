'use strict';

// Bootstrap runs after the categorized classic-script modules have initialized.
async function boot() {
  const legacyToken = LS.get('vpsacc_token', '');
  LS.del('vpsacc_token');
  await I18N.init();
  I18N.onChange(() => { try { if (window.dayjs) window.dayjs.locale(I18N.current().split('_')[0]); } catch (e) { /* abaikan */ } renderLauncher(); renderRecentApps(); });
  const fr = () => document.documentElement.classList.add('fr');
  if (document.fonts && document.fonts.load) {
    document.fonts.load('24px "Material Symbols Rounded"', 'folder').then(fr, fr);
    setTimeout(fr, 3000);
  } else fr();
  try {
    if (window.dayjs) {
      if (window.dayjs_plugin_relativeTime) window.dayjs.extend(window.dayjs_plugin_relativeTime);
      window.dayjs.locale(I18N.current().split('_')[0]);
    }
  } catch (e) { /* tanpa dayjs */ }
  $('#lgTitle').textContent = tr('app.rhpanel');
  $('#panelBrand').textContent = tr('app.rhpanel');
  document.title = tr('app.rhpanel');
  wire();
  initRHpanelOS();
  if ('serviceWorker' in navigator && window.isSecureContext) navigator.serviceWorker.register('/sw.js').catch(() => {});
  api('GET', '/ping', undefined, { quiet: true }).then(d => {
    S.session = 'active';
    S.sys = d;
    S.scope = d.scope;
    S.home = d.home || d.scope;
    showApp();
    startAt(hashDec() || S.scope);
    loadInstalledOSApps();
  }).catch(async e => {
    await initLoginScreen();
    if (legacyToken && LOGIN_METHOD === 'token') {
      $('#lgToken').value = legacyToken;
      await doLogin(legacyToken);
      return;
    }
    showLogin(e.status === 401 ? tr('auth.session_expired') : e.message);
  });
}

boot().catch(e => console.error('[boot]', e));
