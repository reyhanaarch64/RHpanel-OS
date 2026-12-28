'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

test('terminal viewport sync computes only the keybar offset for a virtual keyboard', () => {
  const styles = {};
  const events = {};
  const viewportEvents = {};
  const viewport = {
    height: 520,
    offsetTop: 18,
    addEventListener: (name, fn) => { viewportEvents[name] = fn; }
  };
  const classes = new Set();
  const context = {
    window: {
      innerHeight: 800,
      visualViewport: viewport,
      addEventListener: (name, fn) => { events[name] = fn; }
    },
    document: { documentElement: {
      style: { setProperty: (key, value) => { styles[key] = value; } },
      classList: { toggle: (name, enabled) => { enabled ? classes.add(name) : classes.delete(name); } }
    } },
    bindTerminalZoom() {},
    fitActiveWebTerminal() {}
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'setup.js'), 'utf8'), context);
  assert.equal(styles['--terminal-keybar-inset'], '262px');
  assert.equal(classes.has('terminal-keyboard-visible'), true);
  assert.equal(typeof viewportEvents.resize, 'function');
  assert.equal(typeof viewportEvents.scroll, 'function');

  viewport.height = 280;
  viewport.offsetTop = 0;
  viewportEvents.resize();
  assert.equal(styles['--terminal-keybar-inset'], '520px');
  assert.equal(classes.has('terminal-keyboard-visible'), true);
  viewport.height = 760;
  viewportEvents.resize();
  assert.equal(styles['--terminal-keybar-inset'], '40px');
  assert.equal(classes.has('terminal-keyboard-visible'), false);
  assert.equal(typeof events.resize, 'function');
});
