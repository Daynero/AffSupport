// Holds the scripted consent until the page witness has signed in and shows the page.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { sleep, state } from './_state.mjs';

const marker = path.join(state, '.ui-signed-in');
const started = Date.now();
while (!existsSync(marker) && Date.now() - started < 120_000) await sleep(200);
console.log(
  JSON.stringify({
    uiSignedIn: existsSync(marker),
    waitedMs: Date.now() - started,
    at: existsSync(marker) ? Number(readFileSync(marker, 'utf8')) : null
  })
);
