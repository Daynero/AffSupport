// Holds the scripted consent until the witness sees claimed background work running.
import { CLAIM_RUNNING } from '../claimed-work.mjs';
import { awaitMarker } from './_state.mjs';

console.log(JSON.stringify({ claimedWorkRunning: await awaitMarker(CLAIM_RUNNING, 10 * 60_000) }));
