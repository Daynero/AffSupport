/**
 * Which requests are under way, for transitions that wait for an answer (058).
 *
 * A filter or a sort changes the screen twice — once at the press, and again
 * when the server answers. A transition can hold the old picture across both
 * only if it knows an answer is still coming, and the page's own requests are
 * the one signal every list shares. This wraps `fetch` once, before anything
 * captures it, and remembers what has started and not yet answered. It changes
 * nothing about a request.
 */
interface Flight {
  startedAt: number;
  /** Not a plain read: an upload, a save, a command. */
  write: boolean;
}

const flights = new Set<Flight>();
let installed = false;
let lastWriteDone = -Infinity;

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

export function installFetchActivity() {
  if (installed || typeof window === 'undefined' || typeof window.fetch !== 'function') return;
  installed = true;
  const original = window.fetch.bind(window);
  window.fetch = (...args: Parameters<typeof fetch>) => {
    const [input, init] = args;
    const method =
      init?.method ?? (typeof input === 'object' && 'method' in input ? input.method : 'GET');
    const flight: Flight = { startedAt: now(), write: !/^(get|head|options)$/iu.test(method) };
    flights.add(flight);
    const done = () => {
      flights.delete(flight);
      if (flight.write) lastWriteDone = now();
    };
    const response = original(...args);
    response.then(done, done);
    return response;
  };
}

/** Whether a request that began at or after `since` (a `performance.now()` time) is unanswered. */
export function fetchPendingSince(since: number): boolean {
  for (const flight of flights) if (flight.startedAt >= since) return true;
  return false;
}

/**
 * Whether this page is sending something, or finished sending less than `quietMs` ago. A chunked
 * upload has short gaps between its requests, so «nothing in flight this instant» is not enough.
 */
export function writeActiveWithin(quietMs: number): boolean {
  for (const flight of flights) if (flight.write) return true;
  return now() - lastWriteDone < quietMs;
}
