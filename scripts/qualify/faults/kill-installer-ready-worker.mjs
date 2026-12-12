import { readFileSync } from 'node:fs';
import path from 'node:path';
import { app, ownedProcesses, sleep, support, trace } from './_state.mjs';

const log = trace('kill-installer-ready.ndjson');
const receipt = path.join(support, 'Updates/beta/native.json');
const started = Date.now();
let last = null;
log({ event: 'watching' });
while (Date.now() - started < 240_000) {
  let stage = null;
  let ready = false;
  try {
    const value = JSON.parse(readFileSync(receipt, 'utf8'));
    stage = value.stage;
    ready = value.installerReady === true && stage === 'install_committed';
  } catch {
    // Not written yet, or mid-write.
  }
  if (stage !== last) {
    log({ event: 'receipt', stage });
    last = stage;
  }
  if (ready) {
    const installers = await ownedProcesses(`${app}/Contents/Frameworks/Sparkle.framework/`);
    for (const [pid, command] of installers) {
      try {
        process.kill(pid, 'SIGKILL');
        log({ event: 'killed', pid, name: command.split('/').pop(), atStage: stage });
      } catch (error) {
        log({
          event: 'kill-failed',
          pid,
          error: /** @type {NodeJS.ErrnoException} */ (error).code
        });
      }
    }
    if (!installers.length) log({ event: 'no-installer-alive', atStage: stage });
    process.exit(0);
  }
  await sleep(5);
}
log({ event: 'timeout' });
