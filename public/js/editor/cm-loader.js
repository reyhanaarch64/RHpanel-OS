'use strict';

// CodeMirror: mode bahasa dimuat sesuai kebutuhan (lazy) dari /vendor/codemirror/mode/<nama>.js
const CM_DEPS = {
  htmlmixed: ['xml', 'javascript', 'css', 'htmlmixed'],
  php: ['xml', 'javascript', 'css', 'htmlmixed', 'clike', 'php'],
  markdown: ['xml', 'markdown'],
  dockerfile: ['dockerfile'], toml: ['toml'], rust: ['rust']
};
const CM_MIME_FILE = {
  'text/x-csrc': 'clike', 'text/x-c++src': 'clike', 'text/x-java': 'clike', 'text/x-kotlin': 'clike', 'text/x-csharp': 'clike',
  'text/typescript': 'javascript', 'text/x-scss': 'css', 'text/x-less': 'css', 'application/x-httpd-php': 'php'
};
const cmLoaded = new Map();

function cmLoadScript(name) {
  if (cmLoaded.has(name)) return cmLoaded.get(name);
  const promise = new Promise(resolve => {
    const script = document.createElement('script');
    script.src = '/vendor/codemirror/mode/' + name + '.js';
    script.onload = () => resolve(true);
    script.onerror = () => resolve(false);
    document.head.append(script);
  });
  cmLoaded.set(name, promise);
  return promise;
}

// memuat mode (dan dependensinya) berurutan; gagal dimuat = editor jalan tanpa highlight
async function cmEnsureMode(mode) {
  if (!mode) return;
  const id = typeof mode === 'string' ? mode : mode.name;
  const base = CM_MIME_FILE[id] || id;
  for (const name of CM_DEPS[base] || [base]) await cmLoadScript(name);
}
