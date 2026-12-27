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
/**
 * What a request is called in a diagnostic: the function or table it addresses, never its address
 * or its query (those can carry an id). A request outside the product's own API has no name.
 */
export function requestLabel(input: unknown): string | null {
  let url: string;
  try {
    url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : typeof input === 'object' && input !== null && 'url' in input
            ? String((input as { url: unknown }).url)
            : '';
  } catch {
    return null;
  }
  const match = /\/(rest|functions)\/v1\/(?:rpc\/)?([a-z0-9_-]{1,60})(?:[/?#]|$)/iu.exec(url);
  if (!match) return null;
  const kind = /\/rpc\//iu.test(url) ? 'rpc' : match[1] === 'functions' ? 'fn' : 'rest';
  return `${kind}:${match[2]}`.toLowerCase();
}

/** A named request, kept for a short while after its answer so a hung read can tell which phase. */
export interface NamedFlight {
  label: string;
  startedAt: number;
  /** When the response head arrived; its body may still be unread. */
  answeredAt: number | null;
  /** The connection failed or was cut. */
  failed: boolean;
}
const NAMED_KEEP_MS = 120_000;
const NAMED_KEEP_MAX = 64;
let named: NamedFlight[] = [];
let installed = false;
let lastWriteDone = -Infinity;
type WriteListener = (method: string, url: string, body: unknown) => void;
const writeListeners = new Set<WriteListener>();

/** Told when a request that is not a GET starts and again when it answers (092: space reads). */
export function onPageWrite(listener: WriteListener): () => void {
  writeListeners.add(listener);
  return () => writeListeners.delete(listener);
}
function tellWrite(method: string, input: unknown, body: unknown) {
  if (writeListeners.size === 0) return;
  const url =
    typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.href
        : typeof input === 'object' && input !== null && 'url' in input
          ? String((input as { url: unknown }).url)
          : '';
  for (const listener of writeListeners)
    try {
      listener(method, url, body);
    } catch {
      /* An observer never changes a request. */
    }
}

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
    if (flight.write) tellWrite(method, input, init?.body);
    const label = requestLabel(input);
    const mark: NamedFlight | null = label
      ? { label, startedAt: flight.startedAt, answeredAt: null, failed: false }
      : null;
    if (mark) {
      const cutoff = flight.startedAt - NAMED_KEEP_MS;
      named = [...named.filter(item => item.startedAt >= cutoff), mark].slice(-NAMED_KEEP_MAX);
    }
    const done = () => {
      flights.delete(flight);
      if (!flight.write) return;
      lastWriteDone = now();
      tellWrite(method, input, init?.body);
    };
    const response = original(...args);
    response.then(
      () => {
        if (mark) mark.answeredAt = now();
        done();
      },
      () => {
        if (mark) mark.failed = true;
        done();
      }
    );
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

/** Named requests begun at or after `since`, oldest first (a diagnostic; never changes a request). */
export function namedFlightsSince(since: number): readonly NamedFlight[] {
  return named.filter(item => item.startedAt >= since);
}

/** Requests of the page not yet answered, named or not (uploads and saves included). */
export function pendingFetchCount(): number {
  return flights.size;
}

/** For tests: forget every request seen. */
export function resetFetchActivity(): void {
  flights.clear();
  named = [];
}
