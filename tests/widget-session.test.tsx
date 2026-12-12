// @vitest-environment jsdom
import { act, cleanup, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openWidgetSession, type WidgetPage } from '../apps/web/src/widget/widget-session';
import { createActivityClient } from '../apps/web/src/widget/activity-client';
import { WIDGET_LIST } from '../apps/web/src/widget/fixtures';

/**
 * The widget's page boots from the fragment the agent hands it. The first build took the
 * token out of the address and never adopted it: every reading went out without one, the
 * agent answered 401 and then 429, and the window stayed empty and invisible.
 */

const token = 'a'.repeat(64);

/** The agent as the page sees it: the feed for the right token, 401 for anything else. */
function agent() {
  const sent: string[] = [];
  const fetcher = vi.fn(async (_input: unknown, init?: RequestInit) => {
    const presented = (init?.headers as Record<string, string>)['x-session-token'];
    sent.push(presented);
    return presented === token
      ? new Response(JSON.stringify(WIDGET_LIST), { status: 200 })
      : new Response('{}', { status: 401 });
  });
  return { sent, fetcher: fetcher as unknown as typeof fetch };
}

beforeEach(() => {
  vi.useFakeTimers();
  document.body.innerHTML = '<div id="root"></div>';
  localStorage.clear();
  sessionStorage.clear();
  window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener: () => {} });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
});

/** The real entry, with nothing between it and the page but the network. */
async function boot(hash: string, fetcher: typeof fetch) {
  window.history.replaceState(null, '', `/widget.html?lang=uk${hash}`);
  vi.stubGlobal('fetch', fetcher);
  await act(async () => {
    await import('../apps/web/src/widget/main');
    await vi.advanceTimersByTimeAsync(0);
  });
}

describe('the widget page', () => {
  it('reads the feed with the token from the fragment and draws the card', async () => {
    const { sent, fetcher } = agent();
    await boot(`#agentToken=${token}`, fetcher);

    expect(sent[0]).toBe(token);
    expect(screen.getByText('3 з 7')).toBeTruthy();
    expect(window.location.hash).toBe('');
    // The application's stored pairing is not the widget's to write.
    expect(localStorage.getItem('agentToken')).toBeNull();
  });

  it('says it cannot reach Soty instead of staying an invisible window', async () => {
    const fetcher = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    await boot(`#agentToken=${token}`, fetcher as unknown as typeof fetch);
    expect(screen.queryByText('Soty не відповідає')).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(screen.getByText('Soty не відповідає')).toBeTruthy();

    // The agent answering again replaces it with the work.
    fetcher.mockImplementation(async () => new Response(JSON.stringify(WIDGET_LIST)));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(screen.queryByText('Soty не відповідає')).toBeNull();
    expect(screen.getByText('3 з 7')).toBeTruthy();
  });
});

describe('a token the restarted agent refuses', () => {
  function page(hash: string): WidgetPage & { replaced: string[] } {
    const replaced: string[] = [];
    return {
      replaced,
      location: {
        hash,
        pathname: '/widget.html',
        search: '?mode=pill',
        replace: (url: string | URL) => void replaced.push(String(url))
      },
      history: { replaceState: () => {} },
      sessionStorage
    };
  }

  it('opens the page again for a new one, and not in a loop', async () => {
    const stale = page(`#agentToken=${'b'.repeat(64)}`);
    const session = openWidgetSession(stale);
    const client = createActivityClient(session.token, agent().fetcher, session.renew);

    await expect(client.read()).rejects.toThrow('NATIVE_ACTIVITY_401');
    await expect(client.read()).rejects.toThrow('NATIVE_ACTIVITY_401');
    expect(stale.replaced).toEqual(['/local/widget?mode=pill']);

    vi.advanceTimersByTime(10_001);
    await expect(client.read()).rejects.toThrow();
    expect(stale.replaced).toHaveLength(2);
  });
});
