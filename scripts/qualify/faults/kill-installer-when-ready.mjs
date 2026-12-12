// Starts a detached watcher that SIGKILLs Sparkle's installer -- running from inside the
// owned bundle -- the moment the host's receipt says the installer is ready.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const child = spawn(
  process.execPath,
  [fileURLToPath(new URL('./kill-installer-ready-worker.mjs', import.meta.url))],
  { detached: true, stdio: 'ignore', env: process.env }
);
child.unref();
console.log(JSON.stringify({ watcher: 'spawned', pid: child.pid }));
