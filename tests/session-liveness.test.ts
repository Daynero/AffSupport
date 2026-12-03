import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthApiError, AuthSessionMissingError } from '@supabase/supabase-js';

const auth = vi.hoisted(() => ({
  getUser: vi.fn(),
  getSession: vi.fn(),
  signOut: vi.fn()
}));
const client = vi.hoisted(() => ({ present: true }));
vi.mock('../apps/web/src/lib/supabase', () => ({
  getSupabaseClient: () => (client.present ? { auth } : null)
}));

const { confirmSessionAlive, forgetSessionLiveness, SESSION_LIVENESS_ACTIVATION_MS } =
  await import('../apps/web/src/auth/session-liveness');

const session = (token: string) => ({ access_token: token, refresh_token: `${token}-refresh` });

beforeEach(() => {
  forgetSessionLiveness();
  client.present = true;
  auth.getUser.mockReset();
  auth.getSession.mockReset();
  auth.signOut.mockReset();
  auth.getUser.mockResolvedValue({ data: { user: { id: 'actor' } }, error: null });
  auth.getSession.mockResolvedValue({ data: { session: session('first') }, error: null });
  auth.signOut.mockResolvedValue({ error: null });
});

describe('asking the server whether the session still exists', () => {
  it('reports the session the page holds after the check, not before it', async () => {
    // The check itself may refresh an expired access token.
    auth.getSession.mockResolvedValue({ data: { session: session('refreshed') }, error: null });
    await expect(confirmSessionAlive()).resolves.toEqual({
      state: 'alive',
      session: session('refreshed')
    });
  });

  it('calls a session the server no longer has gone, and leaves the removal to the library', async () => {
    auth.getUser.mockResolvedValue({ data: { user: null }, error: new AuthSessionMissingError() });
    await expect(confirmSessionAlive()).resolves.toEqual({ state: 'gone' });
    expect(auth.signOut).not.toHaveBeenCalled();
  });

  it.each([
    [
      'a refusal the library does not treat as a missing session',
      new AuthApiError('User from sub claim in JWT does not exist', 403, 'user_not_found')
    ],
    [
      'a refusal that says nothing about the session',
      new AuthApiError('Too many', 429, 'over_request_rate_limit')
    ],
    ['a server error', new AuthApiError('Internal', 500, 'unexpected_failure')]
  ])('decides nothing on %s', async (_name, error) => {
    auth.getUser.mockResolvedValue({ data: { user: null }, error });
    await expect(confirmSessionAlive()).resolves.toEqual({ state: 'unknown' });
    expect(auth.signOut).not.toHaveBeenCalled();
  });

  it('decides nothing when the request itself fails or there is no client', async () => {
    auth.getUser.mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(confirmSessionAlive()).resolves.toEqual({ state: 'unknown' });
    client.present = false;
    await expect(confirmSessionAlive()).resolves.toEqual({ state: 'unknown' });
    expect(auth.signOut).not.toHaveBeenCalled();
  });

  it('asks once for callers that overlap', async () => {
    let answer!: (value: unknown) => void;
    auth.getUser.mockImplementation(() => new Promise(resolve => (answer = resolve)));
    const first = confirmSessionAlive();
    const second = confirmSessionAlive();
    await vi.waitFor(() => expect(auth.getUser).toHaveBeenCalledOnce());
    answer({ data: { user: { id: 'actor' } }, error: null });
    await expect(Promise.all([first, second])).resolves.toEqual([
      { state: 'alive', session: session('first') },
      { state: 'alive', session: session('first') }
    ]);
    expect(auth.getUser).toHaveBeenCalledOnce();
  });

  it('lets a returning tab reuse a recent yes for the same access token only', async () => {
    await confirmSessionAlive();
    await confirmSessionAlive(SESSION_LIVENESS_ACTIVATION_MS);
    expect(auth.getUser).toHaveBeenCalledOnce();

    // A caller the server has just refused always asks.
    await confirmSessionAlive();
    expect(auth.getUser).toHaveBeenCalledTimes(2);

    // Another session in storage — a sign-in from another tab — is not the one confirmed.
    auth.getSession.mockResolvedValue({ data: { session: session('other') }, error: null });
    await confirmSessionAlive(SESSION_LIVENESS_ACTIVATION_MS);
    expect(auth.getUser).toHaveBeenCalledTimes(3);
  });

  it('asks again once the recent yes is older than the caller accepts', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-03T12:00:00Z'));
      await confirmSessionAlive();
      vi.setSystemTime(new Date('2026-12-03T12:01:01Z'));
      await confirmSessionAlive(SESSION_LIVENESS_ACTIVATION_MS);
      expect(auth.getUser).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
