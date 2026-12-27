'use strict';

const { spawn } = require('child_process');

function runProcess(command, args, { input = '', timeoutMs = 5000, maxOutput = 1024 * 1024, spawnProcess = spawn } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawnProcess(command, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    } catch (error) {
      reject(error);
      return;
    }
    let stdout = Buffer.alloc(0);
    let stderr = Buffer.alloc(0);
    let settled = false;
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(result);
    };
    const collect = (target, chunk) => {
      if (target.length + chunk.length > maxOutput) {
        child.kill('SIGKILL');
        finish(Object.assign(new Error('output process melebihi batas'), { code: 'OUTPUT_LIMIT' }));
        return null;
      }
      return Buffer.concat([target, chunk]);
    };
    child.stdout.on('data', chunk => { stdout = collect(stdout, chunk) || stdout; });
    child.stderr.on('data', chunk => { stderr = collect(stderr, chunk) || stderr; });
    child.on('error', error => finish(error));
    child.on('close', (code, signal) => finish(null, {
      code, signal, stdout: stdout.toString('utf8'), stderr: stderr.toString('utf8')
    }));
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(Object.assign(new Error('proses OS melewati batas waktu'), { code: 'TIMEOUT' }));
    }, timeoutMs);
    if (input) child.stdin.end(input);
    else child.stdin.end();
  });
}

module.exports = { runProcess };
