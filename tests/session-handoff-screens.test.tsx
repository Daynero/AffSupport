// @vitest-environment jsdom
import React from 'react';
import { interceptCrossOriginNavigation } from './support/navigation';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { AuthContextValue as AuthValue } from '../apps/web/src/auth/AuthContext';

const AGENT_ORIGIN = 'http://127.0.0.1:43120';
const site = { current: 'https://soty.pp.ua' };
const agent = { current: AGENT_ORIGIN };

vi.mock('../apps/web/src/lib/config', () => ({
  publicConfig: { ok: true, errors: [], value: { environment: 'production' } },
  configuredEnvironment: () => 'production',
  configuredSiteUrl: () => site.current,
  configuredAgentOrigin: () => agent.current,
  servedByAgent: (origin: string = location.origin) => origin === agent.current
}));

// The website asks the server before it hands a session over. "unknown" is what a
// page gets when the question cannot be answered, and it changes nothing.
const liveness = vi.hoisted(() => ({ confirm: vi.fn() }));
vi.mock('../apps/web/src/auth/session-liveness', () => ({
  confirmSessionAlive: (...args: unknown[]) => liveness.confirm(...args)
}));

// No ticket unless a test mints one: the website then lends its own session.
const tickets = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../apps/web/src/auth/session-handoff-ticket', () => ({
  requestHandoffTicket: (...args: unknown[]) => tickets.request(...args)
}));

const { AuthContextOverride } = await import('../apps/web/src/auth/AuthContext');
const { AuthHandoffPage } = await import('../apps/web/src/auth/AuthScreens');

function authValue(patch: Partial<AuthValue> = {}): AuthValue {
  return {
    status: 'unauthenticated',
    user: null,
    session: null,
    profile: null,
    isAdmin: false,
    error: null,
    loading: false,
    signInWithGoogle: vi.fn().mockResolvedValue(undefined),
    signInWithBetaFixture: vi.fn().mockResolvedValue(undefined),
    completeOAuthCallback: vi.fn().mockResolvedValue(undefined),
    adoptHandedOverSession: vi.fn().mockResolvedValue(undefined),
    adoptHandoffTicket: vi.fn().mockResolvedValue(undefined),
    signOut: vi.fn().mockResolvedValue(undefined),
    updateProfile: vi.fn(),
    refreshProfile: vi.fn().mockResolvedValue(undefined),
    ...patch
  } as AuthValue;
}

let navigation: ReturnType<typeof interceptCrossOriginNavigation>;

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  history.replaceState(null, '', '/');
  site.current = 'https://soty.pp.ua';
  agent.current = AGENT_ORIGIN;
  navigation = interceptCrossOriginNavigation();
  liveness.confirm.mockReset();
  liveness.confirm.mockResolvedValue({ state: 'unknown' });
  tickets.request.mockReset();
  tickets.request.mockResolvedValue(null);
});

afterEach(() => {
  navigation.restore();
  cleanup();
});

describe('/auth/handoff on the Agent copy of the app', () => {
  beforeEach(() => {
    // Speak as the Agent copy: jsdom cannot change origin, so the config says so.
    agent.current = location.origin;
  });

  it('installs the session the website sent and lands where the user was going', async () => {
    history.replaceState(
      null,
      '',
      '/auth/handoff#access_token=access&refresh_token=refresh&next=/compressor'
    );
    const adoptHandedOverSession = vi.fn().mockResolvedValue(undefined);

    render(
      <AuthContextOverride value={authValue({ adoptHandedOverSession })}>
        <AuthHandoffPage />
      </AuthContextOverride>
    );

    await waitFor(() => expect(adoptHandedOverSession).toHaveBeenCalledWith('access', 'refresh'));
    await waitFor(() => expect(location.pathname).toBe('/compressor'));
    expect(location.hash).toBe('');
  });

  it('exchanges a ticket for a session of its own', async () => {
    const ticket = 'd'.repeat(56);
    history.replaceState(null, '', `/auth/handoff#ticket=${ticket}&next=/compressor`);
    const adoptHandoffTicket = vi.fn().mockResolvedValue(undefined);
    const adoptHandedOverSession = vi.fn().mockResolvedValue(undefined);

    render(
      <AuthContextOverride value={authValue({ adoptHandoffTicket, adoptHandedOverSession })}>
        <AuthHandoffPage />
      </AuthContextOverride>
    );

    await waitFor(() => expect(adoptHandoffTicket).toHaveBeenCalledExactlyOnceWith(ticket));
    await waitFor(() => expect(location.pathname).toBe('/compressor'));
    expect(adoptHandedOverSession).not.toHaveBeenCalled();
    expect(location.hash).toBe('');
  });

  it('shows the sign-in error when the ticket is spent or expired', async () => {
    history.replaceState(null, '', `/auth/handoff#ticket=${'d'.repeat(56)}`);
    const adoptHandoffTicket = vi.fn().mockRejectedValue(new Error('SESSION_HANDOFF_FAILED'));

    render(
      <AuthContextOverride value={authValue({ adoptHandoffTicket })}>
        <AuthHandoffPage />
      </AuthContextOverride>
    );

    await waitFor(() => expect(location.search).toBe('?error=callback'));
    expect(location.pathname).toBe('/login');
  });

  it('falls back to sign-in when the website had no session to give', async () => {
    history.replaceState(null, '', '/auth/handoff');

    render(
      <AuthContextOverride value={authValue()}>
        <AuthHandoffPage />
      </AuthContextOverride>
    );

    await waitFor(() => expect(location.pathname).toBe('/login'));
  });

  it('shows the sign-in error rather than a blank wait when the session will not install', async () => {
    history.replaceState(null, '', '/auth/handoff#access_token=access&refresh_token=stale');
    const adoptHandedOverSession = vi.fn().mockRejectedValue(new Error('SESSION_HANDOFF_FAILED'));

    render(
      <AuthContextOverride value={authValue({ adoptHandedOverSession })}>
        <AuthHandoffPage />
      </AuthContextOverride>
    );

    await waitFor(() => expect(location.search).toBe('?error=callback'));
    expect(location.pathname).toBe('/login');
  });
});

describe('/auth/handoff on the website', () => {
  it('hands its live session to the Agent origin that asked', async () => {
    history.replaceState(
      null,
      '',
      `/auth/handoff?returnTo=${encodeURIComponent(AGENT_ORIGIN)}&next=%2Faccount`
    );

    render(
      <AuthContextOverride
        value={authValue({
          status: 'authenticated',
          session: { access_token: 'access', refresh_token: 'refresh' } as AuthValue['session']
        })}
      >
        <AuthHandoffPage />
      </AuthContextOverride>
    );

    await waitFor(() => expect(navigation.assign).toHaveBeenCalledTimes(1));
    const url = new URL(navigation.assign.mock.calls[0][0] as string);
    expect(url.origin).toBe(AGENT_ORIGIN);
    expect(url.pathname).toBe('/auth/handoff');
    const fragment = new URLSearchParams(url.hash.slice(1));
    expect(fragment.get('access_token')).toBe('access');
    expect(fragment.get('refresh_token')).toBe('refresh');
    expect(fragment.get('next')).toBe('/account');
  });

  const signedIn = () =>
    authValue({
      status: 'authenticated',
      session: { access_token: 'access', refresh_token: 'refresh' } as AuthValue['session']
    });
  const delivered = () =>
    new URLSearchParams(new URL(navigation.assign.mock.calls[0][0] as string).hash.slice(1));

  it('gives an app that asked a ticket for its own session, and none of its own tokens', async () => {
    // Incident 2026-12-03: one session on two origins is one refresh-token
    // family renewed on two clocks, and a sign-out in one ended the other.
    const ticket = 'e'.repeat(56);
    tickets.request.mockResolvedValue(ticket);
    history.replaceState(
      null,
      '',
      `/auth/handoff?returnTo=${encodeURIComponent(AGENT_ORIGIN)}&next=%2Faccount&session=own`
    );

    render(
      <AuthContextOverride value={signedIn()}>
        <AuthHandoffPage />
      </AuthContextOverride>
    );

    await waitFor(() => expect(navigation.assign).toHaveBeenCalledTimes(1));
    expect(new URL(navigation.assign.mock.calls[0][0] as string).origin).toBe(AGENT_ORIGIN);
    expect(delivered().get('ticket')).toBe(ticket);
    expect(delivered().get('next')).toBe('/account');
    expect(delivered().get('access_token')).toBe(null);
    expect(delivered().get('refresh_token')).toBe(null);
  });

  it('lends its session, as before, when no ticket can be had', async () => {
    history.replaceState(
      null,
      '',
      `/auth/handoff?returnTo=${encodeURIComponent(AGENT_ORIGIN)}&session=own`
    );

    render(
      <AuthContextOverride value={signedIn()}>
        <AuthHandoffPage />
      </AuthContextOverride>
    );

    await waitFor(() => expect(navigation.assign).toHaveBeenCalledTimes(1));
    expect(tickets.request).toHaveBeenCalledOnce();
    expect(delivered().get('ticket')).toBe(null);
    expect(delivered().get('access_token')).toBe('access');
    expect(delivered().get('refresh_token')).toBe('refresh');
  });

  it('does not mint a ticket for an installed app too old to exchange one', async () => {
    tickets.request.mockResolvedValue('f'.repeat(56));
    history.replaceState(null, '', `/auth/handoff?returnTo=${encodeURIComponent(AGENT_ORIGIN)}`);

    render(
      <AuthContextOverride value={signedIn()}>
        <AuthHandoffPage />
      </AuthContextOverride>
    );

    await waitFor(() => expect(navigation.assign).toHaveBeenCalledTimes(1));
    expect(tickets.request).not.toHaveBeenCalled();
    expect(delivered().get('access_token')).toBe('access');
  });

  it('mints no ticket for a session the server has forgotten', async () => {
    liveness.confirm.mockResolvedValue({ state: 'gone' });
    history.replaceState(
      null,
      '',
      `/auth/handoff?returnTo=${encodeURIComponent(AGENT_ORIGIN)}&session=own`
    );

    render(
      <AuthContextOverride value={signedIn()}>
        <AuthHandoffPage />
      </AuthContextOverride>
    );

    await waitFor(() => expect(liveness.confirm).toHaveBeenCalledTimes(1));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(tickets.request).not.toHaveBeenCalled();
    expect(navigation.assign).not.toHaveBeenCalled();
  });

  describe('after a sign-out in the app', () => {
    // With a session of its own, the app would otherwise be put straight back
    // into the account the person has just left, with no way to pick another.
    const asked = `/auth/handoff?returnTo=${encodeURIComponent(AGENT_ORIGIN)}&next=%2Faccount&session=own&account=choose`;
    const account = () =>
      authValue({
        status: 'authenticated',
        user: { id: 'actor', email: 'person@example.invalid' } as AuthValue['user'],
        session: { access_token: 'access', refresh_token: 'refresh' } as AuthValue['session']
      });

    it('asks which account before it answers, and names the one it has', async () => {
      tickets.request.mockResolvedValue('e'.repeat(56));
      history.replaceState(null, '', asked);

      render(
        <AuthContextOverride value={account()}>
          <AuthHandoffPage />
        </AuthContextOverride>
      );

      expect(await screen.findByText(/person@example\.invalid/u)).toBeTruthy();
      expect(navigation.assign).not.toHaveBeenCalled();
      expect(tickets.request).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole('button', { name: /continue/iu }));

      await waitFor(() => expect(navigation.assign).toHaveBeenCalledTimes(1));
      expect(delivered().get('ticket')).toBe('e'.repeat(56));
      expect(delivered().get('next')).toBe('/account');
    });

    it('signs out here and signs in again when the person wants another account', async () => {
      history.replaceState(null, '', asked);
      const signOut = vi.fn().mockResolvedValue(undefined);

      const view = render(
        <AuthContextOverride value={{ ...account(), signOut }}>
          <AuthHandoffPage />
        </AuthContextOverride>
      );
      fireEvent.click(await screen.findByRole('button', { name: /another account/iu }));
      expect(signOut).toHaveBeenCalledOnce();

      // While the sign-out runs, nothing is handed over and nothing is asked again.
      view.rerender(
        <AuthContextOverride value={{ ...account(), signOut, status: 'signing-out' }}>
          <AuthHandoffPage />
        </AuthContextOverride>
      );
      view.rerender(
        <AuthContextOverride value={authValue({ signOut })}>
          <AuthHandoffPage />
        </AuthContextOverride>
      );

      await waitFor(() => expect(location.pathname).toBe('/login'));
      expect(navigation.assign).not.toHaveBeenCalled();
      expect(liveness.confirm).toHaveBeenCalledTimes(1);
      // The way back keeps the request and drops the question: signing in is choosing.
      const back = new URLSearchParams(
        new URLSearchParams(location.search).get('returnTo')!.split('?')[1]
      );
      expect(back.get('account')).toBe(null);
      expect(back.get('session')).toBe('own');
      expect(back.get('returnTo')).toBe(AGENT_ORIGIN);
      expect(back.get('next')).toBe('/account');
    });

    it('offers the choice again when the sign-out did not happen', async () => {
      history.replaceState(null, '', asked);
      const signOut = vi.fn().mockResolvedValue(undefined);

      const view = render(
        <AuthContextOverride value={{ ...account(), signOut }}>
          <AuthHandoffPage />
        </AuthContextOverride>
      );
      fireEvent.click(await screen.findByRole('button', { name: /another account/iu }));
      view.rerender(
        <AuthContextOverride value={{ ...account(), signOut, status: 'error', error: 'signout' }}>
          <AuthHandoffPage />
        </AuthContextOverride>
      );

      expect(await screen.findByRole('button', { name: /another account/iu })).toBeTruthy();
      expect(navigation.assign).not.toHaveBeenCalled();
      expect(location.pathname).toBe('/auth/handoff');
    });

    it('does not ask when there is nobody signed in to ask about', async () => {
      history.replaceState(null, '', asked);

      render(
        <AuthContextOverride value={authValue()}>
          <AuthHandoffPage />
        </AuthContextOverride>
      );

      await waitFor(() => expect(location.pathname).toBe('/login'));
      expect(new URLSearchParams(location.search).get('returnTo')).not.toContain('account=choose');
    });
  });

  it('hands over the pair the check left current, not the one it started with', async () => {
    history.replaceState(null, '', `/auth/handoff?returnTo=${encodeURIComponent(AGENT_ORIGIN)}`);
    liveness.confirm.mockResolvedValue({
      state: 'alive',
      session: { access_token: 'renewed', refresh_token: 'rotated' }
    });

    render(
      <AuthContextOverride
        value={authValue({
          status: 'authenticated',
          session: { access_token: 'access', refresh_token: 'refresh' } as AuthValue['session']
        })}
      >
        <AuthHandoffPage />
      </AuthContextOverride>
    );

    await waitFor(() => expect(navigation.assign).toHaveBeenCalledTimes(1));
    const fragment = new URLSearchParams(
      new URL(navigation.assign.mock.calls[0][0] as string).hash.slice(1)
    );
    expect(fragment.get('access_token')).toBe('renewed');
    expect(fragment.get('refresh_token')).toBe('rotated');
  });

  it('never hands over a session the server has forgotten, and signs in once it is dropped', async () => {
    // Incident 2026-12-03: a sign-out in the Agent copy ended the session both
    // origins shared; the website kept handing the dead pair back, and the app
    // answered "could not finish signing you in" every time.
    history.replaceState(null, '', `/auth/handoff?returnTo=${encodeURIComponent(AGENT_ORIGIN)}`);
    liveness.confirm.mockResolvedValue({ state: 'gone' });
    const held = { access_token: 'dead', refresh_token: 'dead' } as AuthValue['session'];

    const view = render(
      <AuthContextOverride value={authValue({ status: 'authenticated', session: held })}>
        <AuthHandoffPage />
      </AuthContextOverride>
    );

    await waitFor(() => expect(liveness.confirm).toHaveBeenCalledTimes(1));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(navigation.assign).not.toHaveBeenCalled();
    expect(location.pathname).toBe('/auth/handoff');

    // The session library has dropped it; the auth context reports no session.
    view.rerender(
      <AuthContextOverride value={authValue()}>
        <AuthHandoffPage />
      </AuthContextOverride>
    );

    await waitFor(() => expect(location.pathname).toBe('/login'));
    expect(navigation.assign).not.toHaveBeenCalled();
    expect(new URLSearchParams(location.search).get('returnTo')).toBe(
      `/auth/handoff?returnTo=${encodeURIComponent(AGENT_ORIGIN)}`
    );
  });

  it('signs in all the same when the auth context reported the loss before the answer came', async () => {
    history.replaceState(null, '', `/auth/handoff?returnTo=${encodeURIComponent(AGENT_ORIGIN)}`);
    let answer!: (value: unknown) => void;
    liveness.confirm.mockImplementation(() => new Promise(resolve => (answer = resolve)));
    const held = { access_token: 'dead', refresh_token: 'dead' } as AuthValue['session'];

    const view = render(
      <AuthContextOverride value={authValue({ status: 'authenticated', session: held })}>
        <AuthHandoffPage />
      </AuthContextOverride>
    );
    await waitFor(() => expect(liveness.confirm).toHaveBeenCalledTimes(1));
    view.rerender(
      <AuthContextOverride value={authValue()}>
        <AuthHandoffPage />
      </AuthContextOverride>
    );
    expect(location.pathname).toBe('/auth/handoff');

    answer({ state: 'gone' });

    await waitFor(() => expect(location.pathname).toBe('/login'));
    expect(navigation.assign).not.toHaveBeenCalled();
    expect(liveness.confirm).toHaveBeenCalledTimes(1);
  });

  it('signs in first when it has nothing to hand over, then comes back here', async () => {
    history.replaceState(null, '', `/auth/handoff?returnTo=${encodeURIComponent(AGENT_ORIGIN)}`);

    render(
      <AuthContextOverride value={authValue()}>
        <AuthHandoffPage />
      </AuthContextOverride>
    );

    await waitFor(() => expect(location.pathname).toBe('/login'));
    expect(navigation.assign).not.toHaveBeenCalled();
    const returnTo = new URLSearchParams(location.search).get('returnTo');
    expect(returnTo).toBe(`/auth/handoff?returnTo=${encodeURIComponent(AGENT_ORIGIN)}`);
  });

  it('waits rather than deciding while the session is still being checked', async () => {
    history.replaceState(null, '', `/auth/handoff?returnTo=${encodeURIComponent(AGENT_ORIGIN)}`);

    render(
      <AuthContextOverride value={authValue({ status: 'initializing' })}>
        <AuthHandoffPage />
      </AuthContextOverride>
    );

    await new Promise(resolve => setTimeout(resolve, 0));
    expect(navigation.assign).not.toHaveBeenCalled();
    expect(location.pathname).toBe('/auth/handoff');
  });

  it('refuses to deliver a session anywhere but this installation Agent', async () => {
    history.replaceState(null, '', '/auth/handoff?returnTo=https%3A%2F%2Fevil.example');

    render(
      <AuthContextOverride
        value={authValue({
          status: 'authenticated',
          session: { access_token: 'access', refresh_token: 'refresh' } as AuthValue['session']
        })}
      >
        <AuthHandoffPage />
      </AuthContextOverride>
    );

    await waitFor(() => expect(location.pathname).toBe('/'));
    expect(navigation.assign).not.toHaveBeenCalled();
  });
});
