import type { WidgetSnapshot } from './model';

/**
 * The widget's whole conversation with the agent (Finder widget): one reading and seven actions on
 * `/api/native-activity`, the session-authorised mirror of the native hosts' `/native/activity`.
 *
 * The page is served by the agent itself (`/local/widget`), so every path is same-origin and
 * the session token is the one `/local` handed over in the fragment. Kept apart from
 * `api/client.ts` on purpose: that client carries the whole application's reconnection and
 * repair machinery, and the widget has to open fast inside a menu-bar window.
 */

export interface ActivityClient {
  read(signal?: AbortSignal): Promise<WidgetSnapshot>;
  cancelAll(): Promise<WidgetSnapshot | null>;
  finishAfterCurrent(): Promise<WidgetSnapshot | null>;
  clear(): Promise<WidgetSnapshot | null>;
  cancel(id: string): Promise<WidgetSnapshot | null>;
  retry(id: string): Promise<WidgetSnapshot | null>;
  reveal(id: string): Promise<WidgetSnapshot | null>;
  revealAll(): Promise<WidgetSnapshot | null>;
}

const BASE = '/api/native-activity';

export function isWidgetSnapshot(value: unknown): value is WidgetSnapshot {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as { items?: unknown; summary?: unknown };
  return (
    Array.isArray(candidate.items) && !!candidate.summary && typeof candidate.summary === 'object'
  );
}

export function createActivityClient(
  token: () => string,
  fetcher: typeof fetch = (input, init) => fetch(input, init),
  onUnauthorized: () => void = () => {}
): ActivityClient {
  async function call(method: 'GET' | 'POST', path: string, signal?: AbortSignal) {
    // No body and no content type on a POST: the agent's JSON parser refuses an empty JSON body.
    const response = await fetcher(`${BASE}${path}`, {
      method,
      headers: { 'x-session-token': token() },
      cache: 'no-store',
      signal
    });
    if (response.status === 401) onUnauthorized();
    if (!response.ok) throw new Error(`NATIVE_ACTIVITY_${response.status}`);
    return (await response.json()) as unknown;
  }
  /** Every action answers with the new snapshot; one that does not is simply read next poll. */
  async function act(path: string) {
    const value = await call('POST', path);
    return isWidgetSnapshot(value) ? value : null;
  }
  const item = (id: string, action: string) => `/items/${encodeURIComponent(id)}/${action}`;
  return {
    async read(signal) {
      const value = await call('GET', '', signal);
      if (!isWidgetSnapshot(value)) throw new Error('NATIVE_ACTIVITY_INVALID');
      return value;
    },
    cancelAll: () => act('/cancel-all'),
    finishAfterCurrent: () => act('/finish-after-current'),
    clear: () => act('/clear'),
    cancel: id => act(item(id, 'cancel')),
    retry: id => act(item(id, 'retry')),
    reveal: id => act(item(id, 'reveal')),
    revealAll: () => act('/reveal')
  };
}
