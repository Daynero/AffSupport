/**
 * The connection link and Facebook's answer both arrive in the URL fragment of
 * `/meta/connect`. They are read once, before the first render, and the
 * address is cleaned at once, so neither the code nor the token stays in the
 * address bar, the history or anything that reads `location` later.
 *
 * No imports on purpose: the entry chunk calls this.
 */
export const META_CONNECT_PATH = '/meta/connect';

export type ConnectArrival =
  | { kind: 'link'; code: string }
  | { kind: 'token'; token: string; state: string }
  | { kind: 'cancelled' }
  | { kind: 'none' };

let arrival: ConnectArrival = { kind: 'none' };

export function consumeMetaConnectFragment(target: Location = location) {
  if (target.pathname !== META_CONNECT_PATH) return;
  const hash = target.hash.slice(1);
  const query = new URLSearchParams(target.search);
  if (!hash && !query.size) return;
  history.replaceState(history.state, '', META_CONNECT_PATH);
  const params = new URLSearchParams(hash);
  const token = params.get('access_token');
  if (token) arrival = { kind: 'token', token, state: params.get('state') ?? '' };
  else if (query.has('error') || params.has('error')) arrival = { kind: 'cancelled' };
  else if (/^[\da-f]{64}$/.test(hash)) arrival = { kind: 'link', code: hash };
}

/** What arrived with this page load. Read as often as needed; it never changes. */
export function metaConnectArrival() {
  return arrival;
}
