/**
 * A sign-in of its own for the Agent's copy of the app.
 *
 * The app is served on loopback and cannot see the website's session, so the
 * website used to hand it a copy: the same access token, the same refresh
 * token. Two pages on two origins then renewed one refresh-token family, each
 * on its own clock. Whichever had been closed for two renewals came back with
 * a token the server had retired twice over, the server read that as theft and
 * revoked the whole family, and both pages were signed out. Signing out in one
 * ended the other the same way (incident 2026-12-03).
 *
 * So the website no longer lends its session. It asks here for a ticket — a
 * one-time token the app exchanges for a session of its own, with its own
 * refresh tokens and its own end.
 *
 * The ticket is minted for the caller and nobody else: the caller is whoever
 * the auth server says the presented session belongs to, and the minted ticket
 * is discarded unless it names that same user.
 */

export type HandoffCaller = { id: string; email: string | null };

export type HandoffDependencies = {
  /** Who the auth server says this access token belongs to; null when it says nobody. */
  caller: (accessToken: string) => Promise<HandoffCaller | null>;
  /** A one-time sign-in token for the account with this email, and whose it is. */
  mint: (email: string) => Promise<{ ticket: string; userId: string } | null>;
};

export type HandoffAnswer =
  | { status: 200; body: { ok: true; value: { ticket: string } } }
  | {
      status: 401 | 409 | 503;
      body: { ok: false; error: { code: 'AUTH_REQUIRED' | 'WRONG_STATE' | 'UNAVAILABLE' } };
    };

const TICKET = /^[A-Za-z0-9_-]{16,256}$/u;

function refusal(
  status: 401 | 409 | 503,
  code: 'AUTH_REQUIRED' | 'WRONG_STATE' | 'UNAVAILABLE'
): HandoffAnswer {
  return { status, body: { ok: false, error: { code } } };
}

export function bearerToken(authorization: string | null): string | null {
  const match = /^Bearer ([A-Za-z0-9._~+/=-]{16,16384})$/u.exec(authorization ?? '');
  return match ? match[1]! : null;
}

export async function issueHandoffTicket(
  authorization: string | null,
  dependencies: HandoffDependencies
): Promise<HandoffAnswer> {
  const accessToken = bearerToken(authorization);
  if (!accessToken) return refusal(401, 'AUTH_REQUIRED');
  let caller: HandoffCaller | null;
  try {
    caller = await dependencies.caller(accessToken);
  } catch {
    return refusal(503, 'UNAVAILABLE');
  }
  if (!caller) return refusal(401, 'AUTH_REQUIRED');
  // An account without an email has no ticket to be minted for; the website
  // falls back to what it did before.
  if (!caller.email) return refusal(409, 'WRONG_STATE');
  let minted: { ticket: string; userId: string } | null;
  try {
    minted = await dependencies.mint(caller.email);
  } catch {
    return refusal(503, 'UNAVAILABLE');
  }
  if (!minted) return refusal(503, 'UNAVAILABLE');
  // The mint is keyed by email; the caller is known by id. They must agree, or
  // this would sign one person in as another.
  if (minted.userId !== caller.id || !TICKET.test(minted.ticket)) {
    return refusal(409, 'WRONG_STATE');
  }
  return { status: 200, body: { ok: true, value: { ticket: minted.ticket } } };
}
