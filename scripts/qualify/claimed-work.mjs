/**
 * The names the parts of the claimed-work run (`recovery-claim`) share.
 *
 * Three processes take part and none starts another: the witness that signs in and asks
 * for the work, the capture's wait steps, and the runner that collects. They meet in the
 * stand's state directory, at these names.
 */

/** The space on the beta backend the case works in; the runbook says how it is made. */
export const CLAIM_SPACE = 'Кваліфікація';
/** What the witness saw, one timed line per event. Evidence. */
export const CLAIM_TRACE = 'claimed-work-trace.ndjson';
/** Claimed work is running: consent may be given now. */
export const CLAIM_RUNNING = '.claimed-work-running';
/** The witness has nothing more to see: the capture may end. */
export const CLAIM_AGAIN = '.claimed-work-again';
