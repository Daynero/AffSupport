// Starts a detached watcher that refuses the system's authorization prompt when it appears.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const child = spawn(
  process.execPath,
  [fileURLToPath(new URL('./refuse-os-dialog-worker.mjs', import.meta.url))],
  { detached: true, stdio: 'ignore', env: process.env }
);
child.unref();
console.log(JSON.stringify({ watcher: 'spawned', pid: child.pid }));
