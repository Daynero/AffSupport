const FAILED = 'vite:preloadError';

/**
 * Imports a chunk nobody has asked for. The recovery in `main.tsx` reloads the page over any chunk
 * that did not load; that is right for a screen a person is waiting for and wrong for one that was
 * being fetched behind their back. Here the import rejects, and the page stays as it was.
 */
export async function quietImport<T>(load: () => Promise<T>): Promise<T> {
  const held: unknown[] = [];
  const hold = (event: Event) => {
    event.stopImmediatePropagation();
    held.push((event as Event & { payload?: unknown }).payload);
  };
  // Captured: at the window itself the capturing listeners run before the page's recovery.
  window.addEventListener(FAILED, hold, true);
  let own: unknown;
  try {
    return await load();
  } catch (error) {
    own = error;
    throw error;
  } finally {
    window.removeEventListener(FAILED, hold, true);
    // Someone else's chunk failed meanwhile: that one still gets its recovery.
    for (const payload of held)
      if (payload !== own)
        window.dispatchEvent(Object.assign(new Event(FAILED, { cancelable: true }), { payload }));
  }
}
