/**
 * Keeping a page that has been asleep from spending a refresh token another
 * page of the same origin has already spent.
 *
 * Every Soty page of one origin shares one session through localStorage, and
 * every renewal of it spends the refresh token it holds and stores the next one.
 * The server keeps only the newest: a token presented again outside a ten-second
 * grace is read as theft, and the server revokes the whole session for every
 * page at once. Nothing tells the pages. Each keeps working on its access token
 * until that runs out, up to an hour later, and only then lands on the sign-in
 * screen, with the cause long gone.
 *
 * That is how the owner was signed out three times in three days (incident
 * 2026-12-20). Two tabs of the app stood open. Tab B slept for four hours. In
 * that time tab A renewed the session twice: 18454 → 18472 → 18508. B woke at
 * 13:51:50 and renewed with 18454, the token it had written itself before it
 * slept. It never saw A's two writes. The server answered "Possible abuse
 * attempt: 18454" and revoked the family. A was refused at 14:36, 14:37 and
 * 14:38 and was signed out when its access token expired.
 *
 * The session library holds no session in memory. It reads storage before each
 * renewal, so B read the stale value from storage itself: a page just back from
 * the background can briefly see localStorage as it stood when it went to
 * sleep. B's next read, 50 ms later, already saw 18508. The library's own
 * cross-tab lock (`lock`, see lib/supabase) orders renewals between awake pages.
 * It cannot help here, because under the lock B reads the same stale value.
 *
 * So, as the last step before a renewal leaves the page:
 *   - a page that has just come back first gives its storage a moment to catch
 *     up (`SETTLE_MS`);
 *   - then it reads the session again. If storage now holds a different refresh
 *     token, the one in hand is spent. It is not sent. The renewal it asked for
 *     has already happened in another page, so the page is answered with that
 *     result: the session the other page stored.
 *
 * Why not fail the request instead: a network-style failure makes the library
 * retry for up to 25 seconds, holding its lock the whole time, and a refusal
 * makes it delete the shared session whenever the access token has run out —
 * the very sign-out this module exists to prevent.
 *
 * A token handed over on purpose (the Agent's copy adopting a website pair) may
 * differ from what is stored by design. `trustRefreshToken` lets it through.
 */
import type { AuthRefreshGuardCode } from '@video-compressor/shared';

/** How long a page that has just come back waits for its storage to catch up. */
export const SETTLE_MS = 1_500;
/** A gap this long between heartbeats means the page was frozen or asleep. */
const ASLEEP_GAP_MS = 5_000;
const HEARTBEAT_MS = 1_000;
const TRUSTED_LIMIT = 8;

export const SUPERSEDED_REFRESH_TOKEN: AuthRefreshGuardCode = 'AUTH_REFRESH_TOKEN_SUPERSEDED';

type Fetch = typeof fetch;

export interface RefreshGuardOptions {
  /** The library's storage key: `sb-<project ref>-auth-token`. */
  storageKey: string;
  storage?: Pick<Storage, 'getItem'> | null;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Told once per withheld renewal; never given the token. */
  onWithheld?: () => void;
}

export interface RefreshGuard {
  fetch: Fetch;
  /** The page has just come back (visible, focused, unfrozen, shown, online). */
  noteResume: () => void;
  /** A token this page received on purpose and may renew although storage holds another. */
  trust: (refreshToken: string) => void;
  /** Starts listening to the page's own wake-up signals. Returns the undo. */
  watchPage: (target?: Window) => () => void;
}

export function createRefreshGuard(inner: Fetch, options: RefreshGuardOptions): RefreshGuard {
  const now = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)));
  const storage = (): Pick<Storage, 'getItem'> | null => {
    if (options.storage !== undefined) return options.storage;
    try {
      return globalThis.localStorage ?? null;
    } catch {
      return null;
    }
  };
  let resumedAt = Number.NEGATIVE_INFINITY;
  const trusted: string[] = [];

  /** The stored session, or null when there is none or it cannot be read. */
  const storedSession = (): (Record<string, unknown> & { refresh_token: string }) | null => {
    try {
      const raw = storage()?.getItem(options.storageKey);
      if (raw == null) return null;
      const value = JSON.parse(raw) as Record<string, unknown> | null;
      return value &&
        typeof value.refresh_token === 'string' &&
        typeof value.access_token === 'string' &&
        value.refresh_token
        ? (value as Record<string, unknown> & { refresh_token: string })
        : null;
    } catch {
      // Unreadable storage proves nothing either way: let the server decide.
      return null;
    }
  };

  const guarded: Fetch = async (input, init) => {
    const presented = refreshTokenOf(input, init);
    if (presented === null || trusted.includes(presented)) return inner(input, init);
    const sinceResume = now() - resumedAt;
    if (sinceResume >= 0 && sinceResume < SETTLE_MS) await sleep(SETTLE_MS - sinceResume);
    const stored = storedSession();
    if (!stored || stored.refresh_token === presented) return inner(input, init);
    try {
      options.onWithheld?.();
    } catch {
      /* Diagnostics never decide a renewal. */
    }
    return new Response(JSON.stringify(stored), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    });
  };

  const noteResume = () => {
    resumedAt = now();
  };

  const watchPage = (target: Window = window) => {
    const doc = target.document;
    const onVisibility = () => {
      if (doc.visibilityState === 'visible') noteResume();
    };
    let beat = now();
    const heartbeat = target.setInterval(() => {
      const at = now();
      if (at - beat > ASLEEP_GAP_MS) noteResume();
      beat = at;
    }, HEARTBEAT_MS);
    doc.addEventListener('visibilitychange', onVisibility);
    doc.addEventListener('resume', noteResume);
    target.addEventListener('focus', noteResume);
    target.addEventListener('pageshow', noteResume);
    target.addEventListener('online', noteResume);
    return () => {
      target.clearInterval(heartbeat);
      doc.removeEventListener('visibilitychange', onVisibility);
      doc.removeEventListener('resume', noteResume);
      target.removeEventListener('focus', noteResume);
      target.removeEventListener('pageshow', noteResume);
      target.removeEventListener('online', noteResume);
    };
  };

  const trust = (refreshToken: string) => {
    if (!refreshToken || trusted.includes(refreshToken)) return;
    trusted.push(refreshToken);
    if (trusted.length > TRUSTED_LIMIT) trusted.shift();
  };

  return { fetch: guarded, noteResume, trust, watchPage };
}

/** The refresh token a request would spend, or null when it spends none. */
function refreshTokenOf(input: RequestInfo | URL, init?: RequestInit): string | null {
  if ((init?.method ?? 'GET').toUpperCase() !== 'POST') return null;
  let url: URL;
  try {
    url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
      'http://invalid.local'
    );
  } catch {
    return null;
  }
  if (!url.pathname.endsWith('/auth/v1/token')) return null;
  if (url.searchParams.get('grant_type') !== 'refresh_token') return null;
  if (typeof init?.body !== 'string') return null;
  try {
    const body = JSON.parse(init.body) as { refresh_token?: unknown };
    return typeof body.refresh_token === 'string' ? body.refresh_token : null;
  } catch {
    return null;
  }
}

let pageGuard: RefreshGuard | null = null;

/** The page's one guard, created with the Supabase client (lib/supabase). */
export function installPageRefreshGuard(inner: Fetch, storageKey: string): Fetch {
  pageGuard = createRefreshGuard(inner, {
    storageKey,
    // The analytics service is loaded on demand: it imports lib/supabase, which
    // imports this module, and a static import here closes that cycle (the
    // journal forwarder was then read before it had been initialised).
    onWithheld: () => {
      void import('../analytics/service')
        .then(({ analytics }) =>
          analytics.track('error_occurred', {
            error_category: 'auth_session',
            error_stage: 'library',
            error_code: SUPERSEDED_REFRESH_TOKEN,
            error_fingerprint: `auth:library:${SUPERSEDED_REFRESH_TOKEN}`,
            outcome: 'cancelled',
            recovered: true
          })
        )
        .catch(() => undefined);
    }
  });
  if (typeof window !== 'undefined' && window.document) pageGuard.watchPage(window);
  return pageGuard.fetch;
}

/** See `RefreshGuard.trust`: for a session handed over on purpose. */
export function trustRefreshToken(refreshToken: string): void {
  pageGuard?.trust(refreshToken);
}
