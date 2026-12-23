/**
 * A write whose answer was lost is asked again as the same write.
 *
 * "Failed to fetch" does not say whether the server made the row. A request with an id of its own
 * may be repeated: the server answers with what the first one made. So a lost answer is asked for
 * again here, and when that fails too, the id is kept — the person who presses the button again
 * repeats the same request and does not make a second row.
 */

/** Pauses before asking again. Short: somebody is looking at a busy button. */
export const WRITE_ONCE_PAUSES_MS = [1_000, 3_000] as const;
/** How long the next identical request still counts as that one asked again. */
export const WRITE_ONCE_KEEP_MS = 10 * 60_000;

const unanswered = new Map<string, { id: string; at: number }>();

/**
 * @param what everything the request asks for; the same text is the same request
 * @param lost whether this failure leaves the outcome unknown
 */
export async function writeOnce<T>(
  what: string,
  send: (requestId: string) => Promise<T>,
  lost: (cause: unknown) => boolean
): Promise<T> {
  const now = Date.now();
  for (const [key, kept] of unanswered)
    if (now - kept.at > WRITE_ONCE_KEEP_MS) unanswered.delete(key);
  const id = unanswered.get(what)?.id ?? crypto.randomUUID();
  // Taken while it is being asked: an identical request made meanwhile is a wish of its own.
  unanswered.delete(what);
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await send(id);
    } catch (cause) {
      if (!lost(cause)) throw cause;
      const pause = navigator.onLine === false ? undefined : WRITE_ONCE_PAUSES_MS[attempt];
      if (pause === undefined) {
        unanswered.set(what, { id, at: Date.now() });
        throw cause;
      }
      await new Promise(resolve => setTimeout(resolve, pause));
    }
  }
}
