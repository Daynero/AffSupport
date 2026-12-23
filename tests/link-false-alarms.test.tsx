// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { onRequestFailure, relaySpacePart } from '../apps/web/src/api/client';
import { storePairingToken } from '../apps/web/src/api/pairing-token';
import { AuthContextOverride } from '../apps/web/src/auth/AuthContext';
import { AuthRecoveryScreen } from '../apps/web/src/auth/AuthScreens';
import { adminAuthStub } from './support/auth-stub';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('a stopped upload', () => {
  const part = (signal?: AbortSignal) =>
    relaySpacePart({
      url: 'https://storage.invalid/part',
      contentMd5: 'x',
      body: new Blob(['x']),
      signal
    });

  it('is not a broken link', async () => {
    storePairingToken('a'.repeat(64));
    const failures = vi.fn();
    const off = onRequestFailure(failures);
    const controller = new AbortController();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        controller.abort(new Error('stopped by the person'));
        throw new TypeError('Failed to fetch');
      })
    );
    await expect(part(controller.signal)).rejects.toThrow('stopped by the person');
    expect(failures).not.toHaveBeenCalled();
    // The same failure that nobody asked for still is one.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      })
    );
    await expect(part()).rejects.toThrow('CONNECTION_FAILED');
    expect(failures).toHaveBeenCalledTimes(1);
    off();
  });
});

describe('the screen of a page that could not open', () => {
  const show = (error: 'network' | 'session') => {
    vi.useFakeTimers();
    const auth = adminAuthStub({ status: 'error', error });
    render(
      <AuthContextOverride value={auth}>
        <AuthRecoveryScreen />
      </AuthContextOverride>
    );
    return auth.refreshProfile;
  };

  it('tries again by itself when the network is back, without taking the screen away', async () => {
    const refresh = show('network');
    window.dispatchEvent(new Event('online'));
    await act(async () => vi.advanceTimersByTimeAsync(2_000));
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledWith({ quiet: true });
  });

  it('asks a server that was away again, ever slower', async () => {
    const refresh = show('network');
    await act(async () => vi.advanceTimersByTimeAsync(15_000));
    expect(refresh).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(10 * 60_000));
    expect(vi.mocked(refresh).mock.calls.length).toBeLessThanOrEqual(9);
    expect(vi.mocked(refresh).mock.calls.length).toBeGreaterThanOrEqual(4);
  });

  it('leaves an ended session to the person', async () => {
    const refresh = show('session');
    window.dispatchEvent(new Event('online'));
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(refresh).not.toHaveBeenCalled();
  });
});
