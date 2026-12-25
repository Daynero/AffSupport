const FAILED = 'vite:preloadError';

let pending = 0;
/** What failed while such fetches were under way, theirs and not. */
const failures = new Set<unknown>();
const hold = (event: Event) => {
  if (pending === 0) return;
  event.stopImmediatePropagation();
  failures.add((event as Event & { payload?: unknown }).payload);
};
// Once, as this module loads, which is before `main.tsx` listens: an event sent to the window itself
// reaches Chromium's listeners in the order they came, capturing or not. Added with the import, this
// one ran second, after the page had begun to reload.
if (typeof window !== 'undefined') window.addEventListener(FAILED, hold, true);

/**
 * Imports a chunk nobody has asked for. The recovery in `main.tsx` reloads the page over any chunk
 * that did not load; that is right for a screen a person is waiting for and wrong for one that was
 * being fetched behind their back. Here the import rejects, and the page stays as it was.
 */
export async function quietImport<T>(load: () => Promise<T>): Promise<T> {
  // Outside a browser no page recovers from anything.
  if (typeof window === 'undefined') return load();
  pending++;
  try {
    return await load();
  } catch (error) {
    failures.delete(error);
    throw error;
  } finally {
    // Only the last of them can tell whose the rest is.
    if (--pending === 0) {
      const others = [...failures];
      failures.clear();
      // Someone else's chunk failed meanwhile: that one still gets its recovery.
      for (const payload of others)
        window.dispatchEvent(Object.assign(new Event(FAILED, { cancelable: true }), { payload }));
    }
  }
}
