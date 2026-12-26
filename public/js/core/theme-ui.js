'use strict';

// tema terang/gelap
function themeName() {
  const m = window.vpsTheme ? window.vpsTheme.get() : 'auto';
  return m === 'light' ? tr('theme.terang') : (m === 'dark' ? tr('theme.gelap') : tr('theme.otomatis'));
}
function themeIcon() {
  const m = window.vpsTheme ? window.vpsTheme.get() : 'auto';
  return m === 'light' ? 'light_mode' : (m === 'dark' ? 'dark_mode' : 'brightness_auto');
}
function themeSheet() {
  if (!window.vpsTheme) return;
  const cur = window.vpsTheme.get();
  const pick = m => () => window.vpsTheme.set(m);
  sheet(tr('theme.tampilan'), [
    { label: tr('theme.otomatis'), sub: tr('theme.ikut_pengaturan_hp'), icon: 'brightness_auto', tick: cur === 'auto', fn: pick('auto') },
    { label: tr('theme.terang'), icon: 'light_mode', tick: cur === 'light', fn: pick('light') },
    { label: tr('theme.gelap'), icon: 'dark_mode', tick: cur === 'dark', fn: pick('dark') }
  ]);
}
