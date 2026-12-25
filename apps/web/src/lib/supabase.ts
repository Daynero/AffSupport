import { captureAuthSessionOwner, sameAuthSession } from '../auth/session-mutations';
import {
  createClient,
  navigatorLock,
  type Session,
  type SupabaseClient
} from '@supabase/supabase-js';
import { installPageRefreshGuard } from '../auth/refresh-guard';
import { publicConfig } from './config';
import { beginReadProbe } from './read-probe';
import type { Database } from './database.types';

let client: SupabaseClient<Database> | null = null;

/*
 * Development only: the in-memory data layer (021). The import sits inside a compile-time
 * `import.meta.env.DEV` branch, so a production build contains neither the call nor the module
 * (the module has top-level data, which a static import would keep even behind a dead branch).
 */
let createMockSupabaseClient: (() => unknown) | null = null;
if (import.meta.env.DEV) {
  createMockSupabaseClient = (await import('../dev/mock-supabase')).createMockSupabaseClient;
}

export function getSupabaseClient(): SupabaseClient<Database> | null {
  if (!publicConfig.ok) return null;
  /*
   * A development server can answer from memory instead of from a database
   * (021). `import.meta.env.DEV` is a compile-time constant, so this branch —
   * and the module behind it — is dropped from a production build rather than
   * merely unreachable in one.
   */
  if (import.meta.env.DEV && import.meta.env.VITE_MOCK_DATA === 'true') {
    client ??= createMockSupabaseClient?.() as SupabaseClient<Database>;
    return client;
  }
  if (!client) {
    const url = publicConfig.value.supabaseUrl;
    client = createClient<Database>(url, publicConfig.value.supabasePublishableKey, {
      auth: {
        flowType: 'pkce',
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false,
        // One renewal at a time across every page of the origin. Without it
        // the library coordinates only inside one page (incident 2026-12-20,
        // see auth/refresh-guard).
        ...(pageLocksAvailable() ? { lock: navigatorLock } : {})
      },
      // The last check before a renewal leaves the page: never spend a token
      // another page has already replaced.
      global: {
        fetch: installPageRefreshGuard(
          (input, init) => globalThis.fetch(input, init),
          authStorageKey(url)
        )
      }
    });
  }
  return client;
}

/** The library's default storage key: `sb-<first host label>-auth-token`. */
export function authStorageKey(supabaseUrl: string): string {
  return `sb-${new URL(supabaseUrl).hostname.split('.')[0]}-auth-token`;
}

function pageLocksAvailable(): boolean {
  try {
    return typeof globalThis.navigator?.locks?.request === 'function';
  } catch {
    return false;
  }
}

export function requireSupabaseClient(): SupabaseClient<Database> {
  const supabase = getSupabaseClient();
  if (!supabase) throw new Error('SUPABASE_CONFIGURATION_MISSING');
  return supabase;
}

/**
 * Runs one Supabase call and gives a rejected token exactly one second chance.
 *
 * PostgREST refuses an expired or clock-skewed JWT with `PGRST301`/`PGRST303`
 * and, deliberately, **no HTTP status**. Code that only recognised `401` never
 * saw it, so the call failed permanently and the screen said "try again in a
 * minute" — advice that could not work, because nothing was refreshing the
 * token. `AuthContext` learned this for the profile fetch; anything that loads
 * before it, or a tab left open until its token expires, still needs its own
 * answer.
 *
 * Refresh once, retry once. Never a loop: a session that is genuinely gone must
 * surface as a failure rather than spin.
 */
export function isRejectedApiToken(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const { status, code } = error as { status?: unknown; code?: unknown };
  return status === 401 || code === 'PGRST301' || code === 'PGRST303';
}

export async function withFreshSession<T extends { error: unknown }>(
  run: () => PromiseLike<T>,
  options: { signal?: AbortSignal; retryWithToken?: (token: string) => PromiseLike<T> } = {}
): Promise<T> {
  const probe = beginReadProbe();
  try {
    return await withFreshSessionObserved(run, options, probe);
  } finally {
    probe.end();
  }
}

async function withFreshSessionObserved<T extends { error: unknown }>(
  run: () => PromiseLike<T>,
  options: { signal?: AbortSignal; retryWithToken?: (token: string) => PromiseLike<T> },
  probe: ReturnType<typeof beginReadProbe>
): Promise<T> {
  // A rejected old request must never be replayed using a replacement login.
  // The shared intent changes before interactive session commits, including sibling tabs.
  const intent = () => {
    try {
      return publicConfig.ok
        ? captureAuthSessionOwner(publicConfig.value.supabaseUrl, null).intentRevision
        : null;
    } catch {
      return null;
    }
  };
  const owner = intent();
  const stillOwned = () =>
    owner !== null &&
    !owner.startsWith('pending:') &&
    intent() === owner &&
    !options.signal?.aborted;
  const supabase = getSupabaseClient();
  let initialSession: Session | null = null;
  try {
    const snapshot = await supabase?.auth.getSession();
    if (!snapshot?.error) initialSession = snapshot?.data.session ?? null;
  } catch {
    // A first request may still succeed; unknown ownership never authorizes replay.
  }
  if (options.signal?.aborted) throw new DOMException('Read cancelled', 'AbortError');
  probe.step('request');
  const request = run();
  const first = await request;
  if (!isRejectedApiToken(first.error)) return first;
  // An aborted call is the caller's decision, never a reason to refresh.
  if (!stillOwned() || !initialSession) return first;
  // Only the original lazy PostgREST builder can bind replay credentials.
  // An opaque Promise may already own a transport; never invoke its factory again.
  const bindable = request as PromiseLike<T> & {
    setHeader?: (name: string, value: string) => PromiseLike<T>;
  };
  if (typeof bindable.setHeader !== 'function' && !options.retryWithToken) return first;
  probe.step('refresh');
  const refreshed = await supabase?.auth.refreshSession();
  if (
    !refreshed ||
    refreshed.error ||
    !refreshed.data.session ||
    !stillOwned() ||
    !sameAuthSession(initialSession, refreshed.data.session)
  )
    return first;
  const token = refreshed.data.session.access_token;
  probe.step('retry');
  const retried = options.retryWithToken
    ? await options.retryWithToken(token)
    : typeof bindable.setHeader === 'function'
      ? await bindable.setHeader('Authorization', `Bearer ${token}`)
      : first;
  return stillOwned() ? retried : first;
}
