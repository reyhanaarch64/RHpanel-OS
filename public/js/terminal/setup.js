'use strict';

let installEv = null;
bindTerminalZoom();
function syncTerminalKeybarViewport() {
  const viewport = window.visualViewport;
  let keyboardInset = 0;
  if (viewport && viewport.height > 0) {
    const layoutHeight = window.innerHeight || document.documentElement.clientHeight;
    const visibleBottom = viewport.offsetTop + viewport.height;
    keyboardInset = Math.max(0, Math.round(layoutHeight - visibleBottom));
    document.documentElement.style.setProperty('--terminal-keybar-inset', keyboardInset + 'px');
  }
  document.documentElement.classList.toggle('terminal-keyboard-visible', keyboardInset > 120);
}
window.addEventListener('resize', () => {
  syncTerminalKeybarViewport();
  fitActiveWebTerminal();
});
if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', syncTerminalKeybarViewport);
  window.visualViewport.addEventListener('scroll', syncTerminalKeybarViewport);
}
syncTerminalKeybarViewport();
