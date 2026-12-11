/**
 * The session of the widget's page.
 *
 * The agent hands its token over in the fragment of the page it opens. The widget keeps it in
 * memory and nowhere else: the page is served by that agent, so there is nothing to prove
 * before using it, and the application's stored pairing is not the widget's to write.
 *
 * A token the agent refuses — it restarted, or the page was reloaded without one — is
 * replaced by opening `/local/widget` again, which is where a fresh one comes from.
 */

const TOKEN_PATTERN = /^[a-f0-9]{64}$/u;
const RENEWED_KEY = 'soty.widget.renewedAt';
/** A page whose fresh token is refused too must not reload itself in a loop. */
export const WIDGET_RENEW_MS = 10_000;

export interface WidgetSession {
  token(): string;
  /** Fetches a new token by loading the page again; at most once per `WIDGET_RENEW_MS`. */
  renew(): void;
}

export interface WidgetPage {
  location: Pick<Location, 'hash' | 'pathname' | 'search' | 'replace'>;
  history: Pick<History, 'replaceState'>;
  sessionStorage: Pick<Storage, 'getItem' | 'setItem'>;
}

export function openWidgetSession(page: WidgetPage = window): WidgetSession {
  const { location, history } = page;
  const value = new URLSearchParams(location.hash.slice(1)).get('agentToken') ?? '';
  // Out of the address bar whatever it holds.
  if (value) history.replaceState(null, '', location.pathname + location.search);
  const token = TOKEN_PATTERN.test(value) ? value : '';
  const mode = new URLSearchParams(location.search).get('mode') === 'pill' ? '?mode=pill' : '';
  return {
    token: () => token,
    renew() {
      const now = Date.now();
      if (now - Number(page.sessionStorage.getItem(RENEWED_KEY)) < WIDGET_RENEW_MS) return;
      page.sessionStorage.setItem(RENEWED_KEY, String(now));
      location.replace(`/local/widget${mode}`);
    }
  };
}
