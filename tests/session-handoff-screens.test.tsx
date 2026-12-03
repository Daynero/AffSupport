// @vitest-environment jsdom
import React from 'react';
import { interceptCrossOriginNavigation } from './support/navigation';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/react';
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
