// Tells the stand-in old runtime to let go of the port.
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { sleep, state } from './_state.mjs';

writeFileSync(path.join(state, '.stop-stub'), String(Date.now()));
await sleep(1500);
console.log(JSON.stringify({ stubStopRequested: true }));
