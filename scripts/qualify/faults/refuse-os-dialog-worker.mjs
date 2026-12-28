/**
 * Refuses the system's authorization prompt when it appears, and does nothing else to it.
 *
 * The only act this watcher can perform on the prompt is a click on the button that refuses
 * it: the two labels below are the whole list of what it may press. It types nothing, sends
 * no key and never presses a default button -- a prompt it cannot refuse is left for the
 * person at the Mac, and the run says so. A prompt that does not name the app under test is
 * somebody else's and is not touched at all.
 *
 * It has to be quicker than that person. On 08.12.2026 the owner granted the prompt by
 * Touch ID three and a half seconds after it appeared: the case observed an approved update
 * instead of a refused one. System Events takes three seconds to say that the prompt's
 * process is not there, and this watcher asked it in a loop and then waited before it
 * pressed. It now asks `pgrep` (twenty milliseconds) whether the process exists, reads the
 * prompt only then, and presses as soon as it has read it.
 */
import { execFileSync, spawn } from 'node:child_process';
import { openSync } from 'node:fs';
import path from 'node:path';
import { app, ownedProcesses, sleep, state, trace } from './_state.mjs';

/** The refusing button, in the two languages this Mac's system speaks. Nothing else is pressed. */
const REFUSALS = ['Скасувати', 'Cancel'];
/** The prompt of the updater names the app it updates: «Soty Beta wants permission to update». */
const NAME = path.basename(app, '.app');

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
const present = () => {
  try {
    execFileSync('/usr/bin/pgrep', ['-x', 'SecurityAgent'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};
const refuse = () => {
  let result = 'error: no refusing button';
  for (const label of REFUSALS) {
    result = osa(`${prompt} to click button "${label}" of window 1`);
    if (!result.startsWith('error')) break;
    // macOS 27 draws the prompt inside a hosting group and names the button by description.
    result = osa(
      `${prompt} to click (first button of group 1 of window 1 whose description is "${label}")`
    );
    if (!result.startsWith('error')) break;
  }
  return result;
};

const started = Date.now();
// «No prompt» and «not allowed to look» read the same from outside; each answer the system
// gives while there is nothing to read is kept once, with how often it came.
const absent = new Map();
let idle = 0;
let looks = 0;
let failures = 0;
let foreign = '';
let refused = false;
while (Date.now() - started < 240_000) {
  if (!present()) {
    idle++;
    await sleep(100);
    continue;
  }
  looks++;
  let dialog = osa(`${prompt} to get value of every static text of window 1`);
  if (!dialog) dialog = osa(`${prompt} to get value of every static text of group 1 of window 1`);
  if (dialog.startsWith('error')) {
    const said = dialog.replace(/\d+:\d+: /u, '');
    absent.set(said, (absent.get(said) ?? 0) + 1);
    await sleep(100);
    continue;
  }
  if (!dialog.includes(NAME)) {
    if (dialog !== foreign) log({ event: 'foreign-dialog', text: dialog });
    foreign = dialog;
    await sleep(100);
    continue;
  }
  if (!failures) log({ event: 'dialog', text: dialog, looks, owned: await owned() });
  const result = refuse();
  if (result.startsWith('error')) {
    // Read before its buttons were there, or gone already: look again at once.
    if (failures++ % 20 === 0) log({ event: 'cancel-failed', result, failures });
    continue;
  }
  log({ event: 'cancel', result });
  refused = true;
  break;
}
if (!refused) log({ event: 'no-dialog', idle, looks, absent: Object.fromEntries(absent) });
else {
  // What the updater and the app do once they are refused, for whoever reads the run.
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
  for (let second = 1; second <= 15; second++) {
    await sleep(1000);
    log({ event: 'after', s: second, owned: await owned() });
  }
  stream.kill('SIGTERM');
}
process.exit(0);
