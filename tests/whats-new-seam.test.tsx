// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** The shell's neighbours are not what is asked here: each is its children, or nothing. */
const h = vi.hoisted(() => {
  const through = ({ children }: { children?: unknown }) => children ?? null;
  return { through, none: () => null, boots: 0 };
});
vi.mock('../apps/web/src/AgentContext', async original => ({
  ...(await original<object>()),
  AgentProvider: h.through,
  useAgentStatus: () => ({ connection: 'connected', settledConnection: 'connected' })
}));
vi.mock('../apps/web/src/agent-lock/AgentLockProvider', () => ({ AgentLockProvider: h.through }));
vi.mock('../apps/web/src/App', () => ({ Header: h.none }));
vi.mock('../apps/web/src/auth/AuthScreens', () => ({ ProfileOnboarding: h.none }));
vi.mock('../apps/web/src/HomePage', () => ({ default: () => <p>the page</p> }));
vi.mock('../apps/web/src/components/ReleaseTesterGate', () => ({ ReleaseTesterGate: h.through }));
vi.mock('../apps/web/src/components/NextChannelBadge', () => ({ NextChannelBadge: h.none }));
vi.mock('../apps/web/src/knowledge/KnowledgeBoot', () => ({ KnowledgeBoot: h.none }));
vi.mock('../apps/web/src/lib/power', () => ({ PowerProvider: h.through }));
vi.mock('../apps/web/src/updates/AutoReload', () => ({ AutoReload: h.none }));
vi.mock('../apps/web/src/updates/UpdateCenter', () => ({ UpdateCenter: h.through }));
vi.mock('../apps/web/src/team/TeamContext', () => ({ TeamProvider: h.through }));
vi.mock('../apps/web/src/team/space-folder/FolderSignOut', () => ({ FolderSignOut: h.none }));
vi.mock('../apps/web/src/team/catalog-updater/BackgroundReach', () => ({ default: h.none }));
vi.mock('../apps/web/src/tools/ToolDeck', () => ({ ToolDeck: () => <p>the page</p> }));
vi.mock('../apps/web/src/updates/whats-new/WhatsNewBoot', () => {
  h.boots += 1;
  return { WhatsNewBoot: () => <p>the news</p> };
});

const { default: ProtectedSoty } = await import('../apps/web/src/ProtectedSoty');

beforeEach(() => {
  localStorage.clear();
  window.history.replaceState(null, '', '/');
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe('the news in the shell', () => {
  // First: afterwards their code is already on the page.
  it('are not even fetched by a build that has not turned them on', async () => {
    vi.stubEnv('VITE_WHATS_NEW', 'off');
    render(<ProtectedSoty path="/" />);
    await vi.dynamicImportSettled();
    expect(document.querySelector('.app-shell')).toBeTruthy();
    expect(screen.queryByText('the news')).toBeNull();
    expect(h.boots).toBe(0);
  }, 30_000);

  it('come with the build that has', async () => {
    vi.stubEnv('VITE_WHATS_NEW', 'on');
    render(<ProtectedSoty path="/" />);
    expect(await screen.findByText('the news', undefined, { timeout: 10_000 })).toBeTruthy();
    expect(h.boots).toBe(1);
  }, 30_000);
});

describe('a stylesheet that did not arrive', () => {
  const sheet = (href: string) => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    document.head.append(link);
    return link;
  };
  const inPage = (href: string) =>
    [...document.head.querySelectorAll<HTMLLinkElement>('link')].filter(link =>
      link.href.endsWith(href)
    );
  /** A load of `name` during which these stylesheets do not arrive. */
  const open = async (name: string, ...fails: Element[]) => {
    const { withStyles } = await import('../apps/web/src/updates/whats-new/styles');
    const state = { value: 'waits' };
    const done = withStyles(name, async () => {
      for (const link of fails) link.dispatchEvent(new Event('error'));
      // As the bundler does: a chunk whose stylesheet is lost is not given out the first time.
      if (fails.length > 0) throw new Error('Unable to preload CSS');
      return 'code';
    }).then(
      code => (state.value = code),
      () => (state.value = 'failed')
    );
    return { state, done };
  };
  const cameAgain = (lost: Element) =>
    waitFor(() => {
      const links = inPage('/assets/news.css');
      expect(links).toHaveLength(1);
      expect(links[0]).not.toBe(lost);
      return links[0]!;
    });

  it('is fetched again before the screen opens, and again after another failure', async () => {
    await import('../apps/web/src/updates/whats-new/styles');
    const link = sheet('/assets/news.css');
    const lost = await open('screen', link);
    await lost.done;
    expect(lost.state.value).toBe('failed');

    const first = await open('screen');
    const again = await cameAgain(link);
    expect(first.state.value, 'the screen would be undressed').toBe('waits');
    again.dispatchEvent(new Event('error'));
    await first.done;
    expect(first.state.value).toBe('failed');

    const second = await open('screen');
    (await cameAgain(again)).dispatchEvent(new Event('load'));
    await second.done;
    expect(second.state.value).toBe('code');

    const third = await open('screen');
    await third.done;
    expect(third.state.value, 'nothing is lost any more').toBe('code');
  });

  it('does not hold back what never needed it', async () => {
    await import('../apps/web/src/updates/whats-new/styles');
    sheet('/assets/page.css').dispatchEvent(new Event('error'));
    const scene = await open('scene');
    await scene.done;
    expect(scene.state.value).toBe('code');
    expect(inPage('/assets/page.css')).toHaveLength(1);
  });

  it('holds back its own scene and not the one that was loading beside it', async () => {
    const { withStyles } = await import('../apps/web/src/updates/whats-new/styles');
    const link = sheet('/assets/one.css');
    let arrive = (_: string) => {};
    const beside = withStyles('two', () => new Promise<string>(resolve => (arrive = resolve)));
    const broken = await open('one', link);
    await broken.done;
    arrive('code');
    await expect(beside).resolves.toBe('code');
    await expect(withStyles('two', async () => 'code')).resolves.toBe('code');
    expect(inPage('/assets/one.css')[0], 'nobody asked for it again').toBe(link);
  });
});
