/**
 * Asking the server whether the session this page holds still exists.
 *
 * A page can look signed in for up to an hour after its session is gone. The
 * access token is a signed statement with its own expiry, and everything that
 * only checks the signature — the profile read, every table, every RPC — keeps
 * answering. What stops is anything that looks the session up: the entitlement
 * exchange for the local app, and every Edge Function that resolves the caller.
 *
 * That is how a sign-out in the Agent's copy of the app (which holds a copy of
 * the website's session, see session-handoff) left the website's tab showing
 * files and tasks under a chip that read "account check needed", with no way
 * out: the same dead session was handed back to the app on every attempt to
 * reconnect, and installing it failed with "we could not finish signing you in"
 * (incident 2026-12-03).
 *
 * The session library already knows what to do with the server's answer: on
 * `session_not_found` it drops the stored session and announces a sign-out,
 * which the auth context turns into the sign-in screen. Nothing here decides
 * that a session is dead — only the server's explicit word does. A network
 * failure, a timeout or any other refusal is `unknown`, and `unknown` changes
 * nothing.
 *
 * This module reads; it never signs anyone out itself. Every session change the
 * page makes goes through the shared session lane (session-mutations), and the
 * library's own removal of a session the server has disowned is not one of
 * those: it happens under the library's lock, for the very session it asked
 * about. A deleted account needs no case of its own — its sessions are deleted
 * with it, so the server's answer is the same `session_not_found`.
 */
import { isAuthSessionMissingError, type Session } from '@supabase/supabase-js';
import { getSupabaseClient } from '../lib/supabase';

export type SessionLiveness =
  { state: 'alive'; session: Session } | { state: 'gone' } | { state: 'unknown' };

/** A page that comes back to the front asks at most this often. */
export const SESSION_LIVENESS_ACTIVATION_MS = 60_000;

let running: Promise<SessionLiveness> | null = null;
let confirmedAt: number | null = null;
let confirmedToken: string | null = null;

async function ask(): Promise<SessionLiveness> {
  try {
    const supabase = getSupabaseClient();
    if (!supabase) return { state: 'unknown' };
    const { error } = await supabase.auth.getUser();
    if (error) {
      // The library has already removed the session and told its subscribers.
      if (isAuthSessionMissingError(error)) return { state: 'gone' };
      return { state: 'unknown' };
    }
    // Read after the check: it may have refreshed an expired access token, and
    // the caller must not act on the pair it held before.
    const { data } = await supabase.auth.getSession();
    if (!data.session) return { state: 'gone' };
    confirmedAt = Date.now();
    confirmedToken = data.session.access_token;
    return { state: 'alive', session: data.session };
  } catch {
    return { state: 'unknown' };
  }
}

/**
 * One question at a time, however many callers ask.
 *
 * `maxAgeMs` lets a caller that asks often — a tab returning to the front —
 * accept a recent "alive" for the same access token instead of a new request.
 * A caller that has just been refused by the server passes nothing and always
 * asks.
 */
export function confirmSessionAlive(maxAgeMs = 0): Promise<SessionLiveness> {
  if (running) return running;
  const attempt = (async (): Promise<SessionLiveness> => {
    if (maxAgeMs > 0 && confirmedAt !== null && confirmedToken !== null) {
      const age = Date.now() - confirmedAt;
      if (age >= 0 && age < maxAgeMs) {
        try {
          const supabase = getSupabaseClient();
          const held = supabase ? (await supabase.auth.getSession()).data.session : null;
          if (held && held.access_token === confirmedToken)
            return { state: 'alive', session: held };
        } catch {
          /* fall through and ask */
        }
      }
    }
    return ask();
  })().finally(() => {
    if (running === attempt) running = null;
  });
  running = attempt;
  return attempt;
}

/** Tests start from a page that has asked nothing. */
export function forgetSessionLiveness(): void {
  running = null;
  confirmedAt = null;
  confirmedToken = null;
}
