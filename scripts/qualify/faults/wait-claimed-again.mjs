// Keeps the capture open until the witness has seen the updated app finish work it
// claimed itself, and has written down what the backend shows of it.
import { CLAIM_AGAIN } from '../claimed-work.mjs';
import { awaitMarker } from './_state.mjs';

console.log(JSON.stringify({ claimedWorkAgain: await awaitMarker(CLAIM_AGAIN, 6 * 60_000) }));
