'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, 'editor.js'), 'utf8');

test('editor copy copies the complete current content', async () => {
  const copied = [];
  const notifications = [];
  const context = {
    navigator: { clipboard: { writeText: async text => copied.push(text) } },
    window: { isSecureContext: true },
    toast: (...args) => notifications.push(args),
    tr: key => key
  };
  vm.createContext(context);
  vm.runInContext(source, context);

  const content = 'first line\nselected line\nlast line';
  const result = await vm.runInContext(
    `copyEditorContent({ get: () => ${JSON.stringify(content)} })`,
    context
  );

  assert.equal(result, true);
  assert.deepEqual(copied, [content]);
  assert.deepEqual(notifications, [['editor.content_copied']]);
});

test('editor copy reports clipboard failures', async () => {
  const notifications = [];
  const context = {
    navigator: { clipboard: { writeText: async () => { throw new Error('denied'); } } },
    window: { isSecureContext: true },
    toast: (...args) => notifications.push(args),
    tr: key => key
  };
  vm.createContext(context);
  vm.runInContext(source, context);

  const result = await vm.runInContext(
    `copyEditorContent({ get: () => 'file contents' })`,
    context
  );

  assert.equal(result, false);
  assert.deepEqual(notifications, [['editor.copy_failed', 'err']]);
});

test('editor copy falls back to the browser copy command without clipboard API', async () => {
  const notifications = [];
  const fields = [];
  const context = {
    navigator: {},
    window: { isSecureContext: false },
    document: {
      body: { append: field => fields.push(field) },
      createElement: tag => ({
        tagName: tag,
        style: {},
        focus() {},
        select() {},
        remove() { this.removed = true; }
      }),
      execCommand: command => command === 'copy'
    },
    toast: (...args) => notifications.push(args),
    tr: key => key
  };
  vm.createContext(context);
  vm.runInContext(source, context);

  const result = await vm.runInContext(
    `copyEditorContent({ get: () => 'complete file\\ncontents' })`,
    context
  );

  assert.equal(result, true);
  assert.equal(fields[0].value, 'complete file\ncontents');
  assert.equal(fields[0].removed, true);
  assert.deepEqual(notifications, [['editor.content_copied']]);
});
