/*
 * One permission setup at a time per space, across every tab of this origin (CORE.md, #5): the app
 * hands all of them the same ticket, so they wait for each other instead of racing on it.
 * `navigator.locks` where it exists; a leased localStorage entry where it does not.
 */
const PREFIX = 'soty.recovery.lock.v1:';
/** A holder's steps are each bounded, so a longer wait than this means something is stuck. */
export const RECOVERY_LOCK_WAIT_MS = 90_000;
const LEASE_MS = 60_000;
const RENEW_MS = 15_000;
const POLL_MS = 250;

export async function withRecoveryLock<T>(
  teamId: string,
  signal: AbortSignal | undefined,
  run: () => Promise<T>
): Promise<T> {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  const name = PREFIX + teamId;
  if (!locks) return withLease(name, signal, run);
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal?.addEventListener('abort', cancel, { once: true });
  if (signal?.aborted) cancel();
  // Bounds the waiting only, never the work of whoever already holds the lock.
  const timer = setTimeout(cancel, RECOVERY_LOCK_WAIT_MS);
  let held = false;
  try {
    return await locks.request(name, { mode: 'exclusive', signal: controller.signal }, () => {
      held = true;
      clearTimeout(timer);
      return run();
    });
  } catch (error) {
    if (!held && controller.signal.aborted) throw waitFailure(signal, error);
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}

function waitFailure(signal: AbortSignal | undefined, cause?: unknown) {
  return new Error(signal?.aborted ? 'ENTITLEMENT_SIGNIN_REQUIRED' : 'WORKSPACE_READ_TIMEOUT', {
    cause
  });
}

function held(name: string): { owner?: string; until?: number } | null {
  try {
    const raw = window.localStorage.getItem(name);
    return raw ? (JSON.parse(raw) as { owner?: string; until?: number }) : null;
  } catch {
    return null;
  }
}

/** False when storage is unavailable: then this tab works on its own. */
function write(name: string, owner: string): boolean {
  try {
    window.localStorage.setItem(name, JSON.stringify({ owner, until: Date.now() + LEASE_MS }));
    return true;
  } catch {
    return false;
  }
}

async function withLease<T>(
  name: string,
  signal: AbortSignal | undefined,
  run: () => Promise<T>
): Promise<T> {
  const owner = crypto.randomUUID();
  const deadline = Date.now() + RECOVERY_LOCK_WAIT_MS;
  for (;;) {
    if (signal?.aborted) throw waitFailure(signal);
    const current = held(name);
    if (!current || typeof current.until !== 'number' || current.until <= Date.now()) {
      if (!write(name, owner)) return run();
      if (held(name)?.owner === owner) break;
    }
    if (Date.now() >= deadline) throw waitFailure(signal);
    await new Promise(resolve => setTimeout(resolve, POLL_MS));
  }
  const renewal = setInterval(() => write(name, owner), RENEW_MS);
  try {
    return await run();
  } finally {
    clearInterval(renewal);
    try {
      if (held(name)?.owner === owner) window.localStorage.removeItem(name);
    } catch {
      // The lease runs out by itself.
    }
  }
}
