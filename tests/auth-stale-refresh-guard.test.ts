/**
 * Two pages of one origin, one session, and one of them asleep (incident
 * 2026-12-20, see apps/web/src/auth/refresh-guard.ts).
 *
 * The real session library talks to a fake auth server that rotates refresh
 * tokens and, like the real one, revokes the whole session when a spent token
 * comes back outside the reuse interval. Each page sees the shared storage
 * through its own view, and a page that has been asleep sees it as it stood
 * when it went to sleep until the view catches up.
 */
import { GoTrueClient } from '@supabase/auth-js';
import { createClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';
import { createRefreshGuard, SETTLE_MS } from '../apps/web/src/auth/refresh-guard';
import { authStorageKey } from '../apps/web/src/lib/supabase';

const AUTH_URL = 'http://auth.test/auth/v1';
const STORAGE_KEY = 'sb-auth-auth-token';
const USER_ID = 'e1690000-0000-4000-8000-0000000000aa';
const REUSE_INTERVAL_MS = 10_000;

function base64url(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

/** Rotation with reuse detection, the way the hosted auth server does it. */
function authServer() {
  type Token = { session: string; revokedAt: number | null; child: string | null };
  const tokens = new Map<string, Token>();
  const abuse: string[] = [];
  let minted = 0;
  const mint = (session: string) => {
    const token = `rt-${++minted}`;
    tokens.set(token, { session, revokedAt: null, child: null });
    return token;
  };
  const sessionFor = (refreshToken: string, expiresIn = 3_600) => {
    const exp = Math.floor(Date.now() / 1000) + expiresIn;
    return {
      access_token: `${base64url({ alg: 'none' })}.${base64url({ sub: USER_ID, exp })}.sig`,
      token_type: 'bearer',
      expires_in: expiresIn,
      expires_at: exp,
      refresh_token: refreshToken,
      user: { id: USER_ID, aud: 'authenticated', app_metadata: {}, user_metadata: {} }
    };
  };
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' }
    });

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (!url.pathname.endsWith('/token') || url.searchParams.get('grant_type') !== 'refresh_token')
      return json(404, { error_code: 'not_found', msg: 'not found' });
    const presented = (JSON.parse(String(init?.body)) as { refresh_token: string }).refresh_token;
    const token = tokens.get(presented);
    if (!token) return json(400, { error_code: 'refresh_token_not_found', msg: 'not found' });
    if (token.revokedAt !== null) {
      const child = token.child ? tokens.get(token.child) : undefined;
      if (child && child.revokedAt === null && Date.now() - token.revokedAt < REUSE_INTERVAL_MS)
        return json(200, sessionFor(token.child!));
      for (const other of tokens.values())
        if (other.session === token.session && other.revokedAt === null)
          other.revokedAt = Date.now();
      abuse.push(presented);
      return json(400, {
        error_code: 'refresh_token_already_used',
        msg: `Invalid Refresh Token: Already Used`
      });
    }
    const next = mint(token.session);
    token.revokedAt = Date.now();
    token.child = next;
    return json(200, sessionFor(next));
  };

  return {
    fetch: vi.fn(fetch),
    abuse,
    revoked: (refreshToken: string) => tokens.get(refreshToken)?.revokedAt !== null,
    /** A signed-in session whose access token has already run out. */
    signIn: () => sessionFor(mint('session-1'), -10)
  };
}

/** One page's view of the shared localStorage: live, or frozen as it stood. */
function pageView(shared: Map<string, string>) {
  let frozen: Map<string, string> | null = null;
  const read = () => frozen ?? shared;
  return {
    storage: {
      getItem: (key: string) => read().get(key) ?? null,
      setItem: (key: string, value: string) => {
        shared.set(key, value);
        frozen?.set(key, value);
      },
      removeItem: (key: string) => {
        shared.delete(key);
        frozen?.delete(key);
      }
    },
    sleep: () => {
      frozen = new Map(shared);
    },
    catchUp: () => {
      frozen = null;
    }
  };
}

function page(
  server: ReturnType<typeof authServer>,
  view: ReturnType<typeof pageView>,
  guarded: boolean
) {
  const guard = createRefreshGuard(server.fetch, {
    storageKey: STORAGE_KEY,
    storage: view.storage,
    // The wait after waking is when the view catches up with the other pages.
    sleep: async () => view.catchUp()
  });
  const auth = new GoTrueClient({
    url: AUTH_URL,
    storageKey: STORAGE_KEY,
    storage: view.storage,
    autoRefreshToken: false,
    persistSession: true,
    detectSessionInUrl: false,
    fetch: guarded ? guard.fetch : server.fetch
  });
  return { auth, guard };
}

async function twoPagesOneAsleep(guarded: boolean) {
  const server = authServer();
  const shared = new Map<string, string>();
  shared.set(STORAGE_KEY, JSON.stringify(server.signIn()));
  const viewA = pageView(shared);
  const viewB = pageView(shared);
  const a = page(server, viewA, guarded);
  const b = page(server, viewB, guarded);
  await a.auth.initialize();
  await b.auth.initialize();

  // B goes to the background; A renews the session twice meanwhile.
  viewB.sleep();
  expect((await a.auth.refreshSession()).error).toBeNull();
  expect((await a.auth.refreshSession()).error).toBeNull();

  const tokenOf = () =>
    (JSON.parse(shared.get(STORAGE_KEY)!) as { refresh_token: string }).refresh_token;
  // What A holds now; B still remembers rt-1.
  const current = tokenOf();
  expect(current).not.toBe('rt-1');

  // B comes back and renews with what it last saw.
  b.guard.noteResume();
  const woke = await b.auth.getSession();

  // A renews later, as it would when its access token runs out.
  const later = await a.auth.refreshSession();
  return { server, shared, woke, later, a, b, current };
}

describe('a page that wakes with a spent refresh token', () => {
  it('without the guard, signs every page out (the incident)', async () => {
    const { server, later, current } = await twoPagesOneAsleep(false);
    expect(server.abuse[0]).toBe('rt-1');
    // The server revoked the token A was holding: A cannot renew any more.
    expect(server.revoked(current)).toBe(true);
    expect(later.error).not.toBeNull();
    expect(later.data.session).toBeNull();
  });

  it('with the guard, keeps both pages signed in and never shows the server a spent token', async () => {
    const { server, woke, later, a, b, current } = await twoPagesOneAsleep(true);
    expect(server.abuse).toEqual([]);
    // B is not told it is signed out; its next read finds A's session.
    expect(woke.error?.code).not.toBe('refresh_token_already_used');
    expect(later.error).toBeNull();
    const renewed = later.data.session?.refresh_token;
    expect(server.revoked(current)).toBe(true);
    expect(renewed && server.revoked(renewed)).toBe(false);
    expect((await a.auth.getSession()).data.session?.refresh_token).toBe(renewed);
    expect((await b.auth.getSession()).data.session?.refresh_token).toBe(renewed);
    // B's renewal never left the page.
    const presented = server.fetch.mock.calls.map(
      ([, init]) => (JSON.parse(String(init?.body)) as { refresh_token: string }).refresh_token
    );
    expect(presented.filter(token => token === 'rt-1')).toHaveLength(1);
    expect(presented.at(-1)).toBe(current);
  });
});

describe('createRefreshGuard', () => {
  const REFRESH = `${AUTH_URL}/token?grant_type=refresh_token`;
  const stored = (refreshToken: string) =>
    new Map([[STORAGE_KEY, JSON.stringify({ access_token: 'a', refresh_token: refreshToken })]]);
  const body = (refreshToken: string) => ({
    method: 'POST',
    body: JSON.stringify({ refresh_token: refreshToken })
  });

  it('sends the renewal storage agrees with, and everything that is not a renewal', async () => {
    const inner = vi.fn(async () => new Response('{}'));
    const map = stored('rt-1');
    const guard = createRefreshGuard(inner, {
      storageKey: STORAGE_KEY,
      storage: { getItem: k => map.get(k) ?? null }
    });
    await guard.fetch(REFRESH, body('rt-1'));
    await guard.fetch(`${AUTH_URL}/token?grant_type=pkce`, body('rt-9'));
    await guard.fetch(`${AUTH_URL}/user`, { method: 'GET' });
    expect(inner).toHaveBeenCalledTimes(3);
  });

  it('lets a token handed over on purpose through, whatever storage holds', async () => {
    const inner = vi.fn(async () => new Response('{}'));
    const map = stored('rt-1');
    const guard = createRefreshGuard(inner, {
      storageKey: STORAGE_KEY,
      storage: { getItem: k => map.get(k) ?? null }
    });
    guard.trust('rt-handed');
    await guard.fetch(REFRESH, body('rt-handed'));
    expect(inner).toHaveBeenCalledOnce();
  });

  it('answers a spent renewal with the stored session and says so once', async () => {
    const inner = vi.fn(async () => new Response('{}'));
    const onWithheld = vi.fn();
    const map = stored('rt-2');
    const guard = createRefreshGuard(inner, {
      storageKey: STORAGE_KEY,
      storage: { getItem: k => map.get(k) ?? null },
      onWithheld
    });
    const response = await guard.fetch(REFRESH, body('rt-1'));
    expect(inner).not.toHaveBeenCalled();
    expect(onWithheld).toHaveBeenCalledOnce();
    expect(await response.json()).toMatchObject({ refresh_token: 'rt-2' });
  });

  it('waits only right after the page comes back, and only for what is left', async () => {
    let clock = 10_000;
    const sleep = vi.fn(async (ms: number) => {
      clock += ms;
    });
    const map = stored('rt-1');
    const guard = createRefreshGuard(async () => new Response('{}'), {
      storageKey: STORAGE_KEY,
      storage: { getItem: k => map.get(k) ?? null },
      now: () => clock,
      sleep
    });
    await guard.fetch(REFRESH, body('rt-1'));
    expect(sleep).not.toHaveBeenCalled();
    guard.noteResume();
    clock += 400;
    await guard.fetch(REFRESH, body('rt-1'));
    expect(sleep).toHaveBeenCalledExactlyOnceWith(SETTLE_MS - 400);
  });

  it('lets the server decide when storage cannot be read', async () => {
    const inner = vi.fn(async () => new Response('{}'));
    const guard = createRefreshGuard(inner, {
      storageKey: STORAGE_KEY,
      storage: {
        getItem: () => {
          throw new Error('denied');
        }
      }
    });
    await guard.fetch(REFRESH, body('rt-1'));
    expect(inner).toHaveBeenCalledOnce();
  });
});

it('guards the key the library actually stores the session under', () => {
  const url = 'https://yvvvignywfmbdgkcxtfk.supabase.co';
  const client = createClient(url, 'sb_publishable_test', {
    auth: { persistSession: false, autoRefreshToken: false }
  });
  expect(authStorageKey(url)).toBe((client.auth as unknown as { storageKey: string }).storageKey);
});
