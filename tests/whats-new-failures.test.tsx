// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentContextOverride } from '../apps/web/src/AgentContext';
import { primeCellsVisible } from '../apps/web/src/credits/access';
import { loadLanguage } from '../apps/web/src/i18n';
import { quietImport } from '../apps/web/src/lib/quiet-import';
import { newsVersion } from '../apps/web/src/updates/whats-new/news-version';
import { openWhatsNew } from '../apps/web/src/updates/whats-new/open';
import WhatsNewRoot, { NEWS_LOOK_MS } from '../apps/web/src/updates/whats-new/WhatsNewRoot';
import { WhatsNewBoot } from '../apps/web/src/updates/whats-new/WhatsNewBoot';
import { fakeAgentValue } from './support/fake-agent';

const h = vi.hoisted(() => ({ looks: 0, quiet: 0, empty: false }));
vi.mock('../apps/web/src/updates/webAutoReload', async original => ({
  ...(await original<object>()),
  pageHoldsWork: () => {
    h.looks += 1;
    return false;
  }
}));
vi.mock('../apps/web/src/auth/AuthContext', () => ({
  useAuth: () => ({ status: 'authenticated', user: { id: 'u', created_at: '2020-01-01' } }),
  useOptionalAuth: () => null
}));
vi.mock('../apps/web/src/team/TeamContext', () => ({
  useTeam: () => ({ teams: [], activeTeamId: null, loading: false, error: null }),
  readRememberedSpaceId: () => null
}));
vi.mock('../apps/web/src/analytics/service', () => ({ analytics: { track: vi.fn() } }));
vi.mock('../apps/web/src/lib/quiet-import', async original => {
  const real = await original<typeof import('../apps/web/src/lib/quiet-import')>();
  return {
    quietImport: (load: () => Promise<unknown>) => {
      h.quiet += 1;
      if (h.empty) return Promise.resolve(undefined);
      return real.quietImport(load);
    }
  };
});
// The host answers the file of the screen with something that is not it.
vi.mock('../apps/web/src/updates/whats-new/WhatsNew', () => {
  throw new Error('gone');
});

const failed = (payload: unknown) =>
  Object.assign(new Event('vite:preloadError', { cancelable: true }), { payload });

beforeAll(() => loadLanguage('uk'));
beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('language', 'uk');
  primeCellsVisible(true);
  localStorage.setItem('soty.flag.whatsNew', 'on');
  h.looks = 0;
  h.quiet = 0;
  h.empty = false;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('a chunk nobody has asked for', () => {
  it('fails on its own: the recovery that reloads the page hears only of the others', async () => {
    const recovery = vi.fn();
    window.addEventListener('vite:preloadError', recovery);
    const mine = new Error('mine');
    const other = new Error('other');
    await expect(
      quietImport(async () => {
        window.dispatchEvent(failed(other));
        window.dispatchEvent(failed(mine));
        throw mine;
      })
    ).rejects.toBe(mine);
    expect(recovery.mock.calls.map(([event]) => (event as { payload?: unknown }).payload)).toEqual([
      other
    ]);
    window.dispatchEvent(failed(mine));
    expect(recovery).toHaveBeenCalledTimes(2);

    // Two at once, and the one that failed is over first.
    let arrive = () => {};
    const slow = quietImport(() => new Promise<void>(resolve => (arrive = resolve)));
    await expect(
      quietImport(async () => {
        window.dispatchEvent(failed(mine));
        throw mine;
      })
    ).rejects.toBe(mine);
    arrive();
    await slow;
    expect(recovery).toHaveBeenCalledTimes(2);
    window.removeEventListener('vite:preloadError', recovery);
  });
});

describe('the screen whose code does not arrive', () => {
  it('is not asked for again by itself, and leaves the page standing', async () => {
    vi.useFakeTimers();
    const value = fakeAgentValue({
      connection: 'connected',
      settledConnection: 'connected',
      agentVersion: newsVersion(),
      capabilities: ['compressor-end-video-v1']
    } as never);
    const onFailed = vi.fn();
    const page = (asked: React.ComponentProps<typeof WhatsNewRoot>['asked']) => (
      <>
        <p>work</p>
        <AgentContextOverride value={value}>
          <WhatsNewRoot asked={asked} onAnswered={() => undefined} onFailed={onFailed} />
        </AgentContextOverride>
      </>
    );
    const view = render(page(null));
    await act(() => vi.advanceTimersByTimeAsync(NEWS_LOOK_MS));
    vi.useRealTimers();
    await act(() => vi.dynamicImportSettled());
    vi.useFakeTimers();
    const looks = h.looks;
    expect(looks).toBeGreaterThan(0);
    expect(h.quiet).toBe(1);

    view.rerender(page(null));
    await act(() => vi.advanceTimersByTimeAsync(NEWS_LOOK_MS * 10));
    expect(h.quiet, 'the code was fetched once').toBe(1);
    expect(h.looks).toBe(looks);
    // Nothing was shown, so nothing is marked as seen.
    expect(localStorage.getItem('soty.whats-new.seen.v1')).toBeNull();

    expect(onFailed, 'nobody has asked for it').not.toHaveBeenCalled();
    const press = { source: 'menu' } as const;
    view.rerender(page(press));
    vi.useRealTimers();
    await act(() => vi.dynamicImportSettled());
    expect(view.container.textContent).toBe('work');
    expect(onFailed).toHaveBeenCalledExactlyOnceWith(press);
  });

  it('leaves the page standing when the recovery swallowed the failure', async () => {
    h.empty = true;
    const view = render(
      <>
        <p>work</p>
        <AgentContextOverride value={fakeAgentValue({} as never)}>
          <WhatsNewBoot />
        </AgentContextOverride>
      </>
    );
    await vi.waitFor(() => expect(h.quiet).toBe(1), { timeout: 3_000 });
    await act(async () => undefined);
    expect(view.container.textContent).toBe('work');
  });

  it('says nothing to a press while the recovery reloads the page', async () => {
    h.empty = true;
    const onFailed = vi.fn();
    const onAnswered = vi.fn();
    const value = fakeAgentValue({
      connection: 'connected',
      settledConnection: 'connected',
      agentVersion: newsVersion()
    } as never);
    const page = (asked: React.ComponentProps<typeof WhatsNewRoot>['asked']) => (
      <AgentContextOverride value={value}>
        <WhatsNewRoot asked={asked} onAnswered={onAnswered} onFailed={onFailed} />
      </AgentContextOverride>
    );
    const view = render(page(null));
    expect(h.quiet, 'the code is on its way').toBe(1);
    view.rerender(page({ source: 'menu' }));
    await act(async () => undefined);
    expect(onAnswered).toHaveBeenCalled();
    expect(onFailed).not.toHaveBeenCalled();
    expect(view.container.textContent).toBe('');
  });

  it('tells a person who has pressed, and tries again', async () => {
    render(
      <>
        <p>work</p>
        <AgentContextOverride value={fakeAgentValue({} as never)}>
          <WhatsNewBoot />
        </AgentContextOverride>
      </>
    );
    act(() => openWhatsNew('menu'));
    const said = 'Ця частина Soty не завантажилась';
    expect(await screen.findByText(said, undefined, { timeout: 10_000 })).toBeTruthy();
    expect(screen.getByText('work')).toBeTruthy();
    act(() => screen.getByRole('button', { name: 'Спробувати знову' }).click());
    await vi.waitFor(() => expect(screen.getAllByText(said).length).toBeGreaterThan(0));
  });
});
