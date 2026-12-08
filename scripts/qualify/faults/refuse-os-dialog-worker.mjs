import { execFileSync, spawn } from 'node:child_process';
import { openSync } from 'node:fs';
import path from 'node:path';
import { ownedProcesses, sleep, state, trace } from './_state.mjs';

const log = trace('os-dialog-trace.ndjson');
const osa = script => {
  try {
    return execFileSync('/usr/bin/osascript', ['-e', script], {
      encoding: 'utf8',
      timeout: 10_000
    }).trim();
  } catch (error) {
    const failed = /** @type {{stderr?: string, message?: string}} */ (error);
    return `error: ${String(failed.stderr ?? failed.message)
      .trim()
      .slice(0, 200)}`;
  }
};
const owned = async () => (await ownedProcesses()).map(([pid, command]) => `${pid} ${command}`);
const prompt = 'tell application "System Events" to tell process "SecurityAgent"';
const started = Date.now();
while (Date.now() - started < 240_000) {
  const dialog = osa(`${prompt} to get value of every static text of window 1`);
  if (!dialog.startsWith('error')) {
    log({ event: 'dialog', text: dialog, owned: await owned() });
    const out = openSync(path.join(state, 'os-dialog-trace.log'), 'w');
    const stream = spawn(
      '/usr/bin/log',
      [
        'stream',
        '--style',
        'compact',
        '--level',
        'debug',
        '--predicate',
        'process == "SotyBetaAgent" OR process == "Autoupdate" OR process == "Updater" OR subsystem == "org.sparkle-project.Sparkle"'
      ],
      { stdio: ['ignore', out, out] }
    );
    await sleep(2500);
    // The button carries the system language's word; the refusal is the same act in both.
    let result = 'error: no cancel button';
    for (const label of ['Скасувати', 'Cancel']) {
      result = osa(`${prompt} to click button "${label}" of window 1`);
      if (!result.startsWith('error')) break;
    }
    log({ event: result.startsWith('error') ? 'cancel-failed' : 'cancel', result });
    for (let second = 1; second <= 15; second++) {
      await sleep(1000);
      log({ event: 'after', s: second, owned: await owned() });
    }
    stream.kill('SIGTERM');
    process.exit(0);
  }
  await sleep(500);
}
log({ event: 'no-dialog' });
