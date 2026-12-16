// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { translate, type Language } from '../apps/web/src/i18n';

const { requestBody, listeners, unsubscribe } = vi.hoisted(() => ({
  requestBody: vi.fn(async (_path: string, _body: unknown, _method?: string) => ({})),
  listeners: [] as Array<(event: string, session: { access_token: string } | null) => void>,
  unsubscribe: vi.fn()
}));
vi.mock('../apps/web/src/api/client', () => ({ requestBody }));
vi.mock('../apps/web/src/lib/config', () => ({
  publicConfig: { ok: true, value: { supabasePublishableKey: 'pub-key' } }
}));
vi.mock('../apps/web/src/lib/supabase', () => ({
  getSupabaseClient: () => ({
    auth: {
      getSession: async () => ({ data: { session: null } }),
      onAuthStateChange: (cb: (typeof listeners)[number]) => {
        listeners.push(cb);
        return { data: { subscription: { unsubscribe } } };
      }
    }
  })
}));

const { useEndVideoPoolSession } = await import('../apps/web/src/lib/end-video-pool-session');

function Probe({ enabled }: { enabled: boolean }) {
  useEndVideoPoolSession(enabled);
  return null;
}

afterEach(() => {
  cleanup();
  requestBody.mockClear();
  listeners.length = 0;
});

describe('end-video pool session', () => {
  it('sends the token on sign-in and refresh, clears on sign-out', async () => {
    render(<Probe enabled />);
    listeners[0]('SIGNED_IN', { access_token: 'tok.1' });
    listeners[0]('TOKEN_REFRESHED', { access_token: 'tok.2' });
    listeners[0]('SIGNED_OUT', null);
    expect(requestBody).toHaveBeenNthCalledWith(
      1,
      '/api/end-videos/pool-session',
      { accessToken: 'tok.1', apikey: 'pub-key' },
      'POST'
    );
    expect(requestBody.mock.calls[1]?.[1]).toMatchObject({ accessToken: 'tok.2' });
    expect(requestBody).toHaveBeenNthCalledWith(
      3,
      '/api/end-videos/pool-session',
      { accessToken: null },
      'POST'
    );
  });

  it('does nothing without the capability', () => {
    render(<Probe enabled={false} />);
    expect(listeners).toHaveLength(0);
    expect(requestBody).not.toHaveBeenCalled();
  });
});

describe('tail video warning', () => {
  it('has plain texts in both languages', () => {
    for (const lang of ['en', 'uk'] as Language[])
      expect(translate(lang, 'tailVideoUnavailable')).toMatch(/\S/);
    expect(screen).toBeDefined();
  });
});
