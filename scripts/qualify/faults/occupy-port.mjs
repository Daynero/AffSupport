// Starts a detached stand-in «old runtime» that takes the agent's port the moment the
// owned old agent lets go of it and answers health as the previous build. It never holds
// the native socket token, so it cannot prove readiness. It stops on its stop file or
// after eight minutes.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const child = spawn(
  process.execPath,
  [fileURLToPath(new URL('./old-runtime-stub.mjs', import.meta.url))],
  { detached: true, stdio: 'ignore', env: process.env }
);
child.unref();
console.log(JSON.stringify({ stub: 'spawned', pid: child.pid }));
