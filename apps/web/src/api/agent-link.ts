/**
 * The moment this page's link to Soty is established: health read with a token Soty accepts,
 * the account check passed, the snapshot in hand (`AgentProvider`).
 *
 * For work that was waiting for Soty with a wait of its own — the passes over an R2 creation's
 * variations. They look for Soty every few seconds, and a look that falls between Soty's
 * restart and the page's re-pairing finds an agent that answers 401: not there yet, as far as
 * the pass can tell. Told here, it starts at once instead of at its next look.
 *
 * No DOM and no token is read here.
 */
const listeners = new Set<() => void>();

export function onAgentLinked(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function reportAgentLinked() {
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
      /* A listener's failure is not the link's. */
    }
  }
}
