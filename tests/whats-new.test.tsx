// @vitest-environment jsdom
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PRODUCT_VERSION, type TeamPermissions } from '@video-compressor/shared';
import { AgentContextOverride } from '../apps/web/src/AgentContext';
import { loadLanguage } from '../apps/web/src/i18n';
import { behaviourFlag } from '../apps/web/src/lib/feature-flags';
import {
  ALSO,
  NEWS,
  alsoFor,
  newsFor,
  spaceFor,
  type NewsSpace,
  type NewsWorld
} from '../apps/web/src/updates/whats-new/news';
import { AutoReload } from '../apps/web/src/updates/AutoReload';
import { openWhatsNew } from '../apps/web/src/updates/whats-new/open';
import {
  appHasNews,
  claimNews,
  keepSeen,
  newAccount,
  unseen
} from '../apps/web/src/updates/whats-new/seen';
import { WhatsNew } from '../apps/web/src/updates/whats-new/WhatsNew';
import { WhatsNewBoot } from '../apps/web/src/updates/whats-new/WhatsNewBoot';
import { NEWS_WINDOW_MS } from '../apps/web/src/updates/whats-new/WhatsNewRoot';
import { fakeAgentValue } from './support/fake-agent';

const SPACE = '11111111-1111-4111-8111-111111111111';
const may = (...flags: string[]) =>
  Object.fromEntries(flags.map(flag => [flag, true])) as unknown as TeamPermissions;
const FULL: NewsSpace = {
  id: SPACE,
  storageBackend: 'r2',
  permissions: may('view', 'upload', 'edit', 'process')
};
const h = vi.hoisted(() => ({
  holds: false,
  createdAt: '2020-01-01T00:00:00Z',
  teams: [] as object[],
  track: vi.fn(),
  navigate: vi.fn()
}));
vi.mock('../apps/web/src/updates/webAutoReload', async original => ({
  ...(await original<object>()),
  pageHoldsWork: () => h.holds
}));
vi.mock('../apps/web/src/auth/AuthContext', () => ({
  useAuth: () => ({ status: 'authenticated', user: { id: 'u', created_at: h.createdAt } }),
  useOptionalAuth: () => null
}));
vi.mock('../apps/web/src/team/TeamContext', () => ({
  useTeam: () => ({
    teams: h.teams,
    activeTeamId: (h.teams[0] as { id: string } | undefined)?.id ?? null,
    loading: false,
    error: null
  }),
  readRememberedSpaceId: () => null
}));
vi.mock('../apps/web/src/analytics/service', () => ({ analytics: { track: h.track } }));
vi.mock('../apps/web/src/lib/navigation', async original => ({
  ...(await original<object>()),
  navigateTo: h.navigate
}));

const SEEN = 'soty.whats-new.seen.v1';
const all: NewsWorld = {
  locked: () => false,
  can: () => true,
  paid: true,
  built: () => true,
  spaces: [FULL]
};
const idsFor = (over: Partial<NewsWorld>) => newsFor({ ...all, ...over }).map(item => item.id);
const app = (over: object = {}) =>
  fakeAgentValue({
    connection: 'connected',
    settledConnection: 'connected',
    agentVersion: PRODUCT_VERSION,
    capabilities: ['compressor-end-video-v1'],
    ...over
  } as never);
const boot = (value = app()) =>
  render(
    <>
      <AgentContextOverride value={value}>
        <WhatsNewBoot />
      </AgentContextOverride>
    </>
  );
const dialog = () => screen.findByRole('dialog', { name: /Що нового/u }, { timeout: 10_000 });
/** Long enough for the code to arrive and for several looks, well inside the window. */
const quiet = (ms = 2_000) =>
  act(async () => {
    await import('../apps/web/src/updates/whats-new/WhatsNew');
    await new Promise(resolve => setTimeout(resolve, ms));
  });

beforeAll(() => loadLanguage('uk'));
beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('language', 'uk');
  localStorage.setItem('soty.flag.whatsNew', 'on');
  h.holds = false;
  h.createdAt = '2020-01-01T00:00:00Z';
  h.teams = [FULL];
  h.track.mockReset();
  h.navigate.mockReset();
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe('the list of news', () => {
  it('has unique ids, both languages, and a scene behind every item', async () => {
    expect(new Set(NEWS.map(item => item.id)).size).toBe(NEWS.length);
    for (const words of [...NEWS.map(item => item.title), ...ALSO.map(line => line.text)]) {
      expect(words.uk).toMatch(/[а-яіїє]/u);
      expect(words.en).not.toMatch(/[а-яіїє]/iu);
    }
    for (const item of NEWS) {
      const scene = (await item.scene!()).default;
      for (const language of ['uk', 'en'] as const) {
        const { length, still } = scene(language);
        expect(still).toBeGreaterThan(0);
        expect(still).toBeLessThanOrEqual(length);
      }
    }
  });

  it('hides what is behind a lock, and what the installed app cannot do', () => {
    expect(idsFor({})).toHaveLength(NEWS.length);
    expect(idsFor({ locked: () => true })).not.toContain('studio-inserts');
    expect(idsFor({ locked: () => true })).not.toContain('replace-inserts');
    expect(idsFor({ can: () => false })).not.toContain('landing-editor');
    expect(alsoFor({ ...all, locked: () => true })).toHaveLength(ALSO.length - 2);
    expect(idsFor({ can: () => false })).not.toContain('final-video');
    expect(alsoFor({ ...all, can: () => false })).toHaveLength(ALSO.length - 1);
  });

  it('says nothing of a feature this build was made without', () => {
    const without = (id: string) => idsFor({}).filter(item => item !== id);
    expect(idsFor({ built: feature => feature !== 'sidePanel' })).toEqual(without('side-panel'));
    expect(idsFor({ built: feature => feature !== 'landingEditor' })).toEqual(
      without('landing-editor')
    );
  });

  it('says nothing of a paid step to a person without a bought space', () => {
    const ids = idsFor({ paid: false });
    expect(ids).not.toContain('studio-inserts');
    expect(ids).not.toContain('replace-inserts');
    expect(ids).toContain('landing-editor');
  });

  it('hides what none of the person’s spaces has, and leads to the one that does', () => {
    const drive: NewsSpace = { ...FULL, id: 'drive', storageBackend: 'drive' };
    const viewer: NewsSpace = { ...FULL, id: 'viewer', permissions: may('view') };
    const uploader: NewsSpace = { ...FULL, id: 'uploader', permissions: may('view', 'upload') };
    const everywhere = ['landing-editor', 'side-panel', 'final-video'];
    expect(idsFor({ spaces: [drive] })).toEqual(everywhere);
    expect(idsFor({ spaces: [viewer] })).toEqual(everywhere);
    expect(idsFor({ spaces: [uploader] })).toEqual(everywhere);
    const studio = NEWS.find(item => item.id === 'studio-inserts')!;
    expect(spaceFor(studio, [drive, viewer, FULL])).toBe(SPACE);
    expect(idsFor({ spaces: [drive, FULL] })).toHaveLength(NEWS.length);
  });

  it('puts what needs a space last for a person without one', () => {
    const items = newsFor({ ...all, spaces: [] });
    expect(items[0]!.id).toBe('final-video');
    expect(items).toHaveLength(NEWS.length);
    expect(items.at(-1)!.go(null)).toBe('/team');
    expect(items.at(-1)!.go(SPACE)).toContain(SPACE);
  });

  it('keeps the scenes small', () => {
    const dir = join(__dirname, '../apps/web/src/updates/whats-new/scenes');
    let sum = 0;
    for (const item of readdirSync(dir)) sum += statSync(join(dir, item)).size;
    // Source, not gzip: a scene stays a drawing in code, never a recording.
    expect(sum).toBeLessThan(120_000);
    for (const item of readdirSync(dir))
      expect(readFileSync(join(dir, item), 'utf8')).not.toMatch(
        // A path, that is: a file's bare name may stand in a scene as its words.
        /data:|[/(][^'"\s]*\.(png|jpe?g|webp|mp4)\b/u
      );
  });
});

describe('what the browser remembers', () => {
  it('knows news by id and survives a broken record', () => {
    localStorage.setItem(SEEN, '{');
    expect(unseen(['never-shown'])).toEqual(['never-shown']);
    keepSeen(['never-shown']);
    expect(unseen(['never-shown'])).toEqual([]);
    expect(unseen(['never-shown', 'newer'])).toEqual(['newer']);
  });

  it('gives the showing to one tab, and to none where it cannot be remembered', async () => {
    expect(await claimNews(['first-tab'])).toEqual(['first-tab']);
    expect(await claimNews(['first-tab'])).toEqual([]);
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    expect(await claimNews(['not-kept'])).toEqual([]);
    full.mockRestore();
  });

  it('tells a new account and an app that already has the news', () => {
    const now = Date.parse('2026-12-23T00:00:00Z');
    expect(newAccount('2026-12-22T00:00:00Z', now)).toBe(true);
    expect(newAccount('2026-12-01T00:00:00Z', now)).toBe(false);
    expect(newAccount(undefined, now)).toBe(false);
    expect(appHasNews('1.9.0', '1.9.0')).toBe(true);
    expect(appHasNews('1.8.5', '1.9.0')).toBe(false);
    expect(appHasNews(null, '1.9.0')).toBe(false);
  });
});

// In this order: a page remembers what it has shown even where the storage was wiped.
describe('the screen by itself', () => {
  it('is off until a build says so', async () => {
    localStorage.removeItem('soty.flag.whatsNew');
    expect(behaviourFlag('whatsNew')).toBe(false);
    boot();
    await quiet();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(localStorage.getItem(SEEN)).toBeNull();
    vi.stubEnv('VITE_WHATS_NEW', 'on');
    expect(behaviourFlag('whatsNew')).toBe(true);
  }, 20_000);

  // Before the showings below: nothing has been seen on this page yet.
  it('does not open over a person who has already pressed, and keeps the news unseen', async () => {
    render(
      <AgentContextOverride value={app()}>
        <AutoReload />
        <WhatsNewBoot />
      </AgentContextOverride>
    );
    fireEvent.pointerDown(document.body);
    fireEvent.pointerUp(document.body);
    await quiet();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(localStorage.getItem(SEEN)).toBeNull();
  }, 20_000);

  it('does not open once the page has been there for a while', async () => {
    h.holds = true;
    boot();
    // The code arrives first: `act` mounts it only when its scope is left.
    await quiet(500);
    await quiet(NEWS_WINDOW_MS + 500);
    h.holds = false;
    await quiet(1_000);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(localStorage.getItem(SEEN)).toBeNull();
  }, 20_000);

  it('waits for the page to be free, opens once, and stays closed after that', async () => {
    h.holds = true;
    const before = app({ capabilities: [] });
    const page = boot(before);
    await quiet();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(localStorage.getItem(SEEN)).toBeNull();

    h.holds = false;
    const opened = await dialog();
    expect(within(opened).getByText(`Soty ${PRODUCT_VERSION}`)).toBeTruthy();
    expect(h.track).toHaveBeenCalledWith('whats_new_shown', { source_kind: 'update' });
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    page.unmount();
    boot(before);
    await quiet();
    expect(screen.queryByRole('dialog')).toBeNull();
  }, 40_000);

  it('after the update shows only what the person has not looked at before it', async () => {
    // The rest was shown a test ago, with an app that could not do this one.
    boot();
    const opened = await dialog();
    expect(
      within(opened)
        .getAllByRole('heading', { level: 3 })
        .map(h3 => h3.textContent)
    ).toEqual([NEWS.find(item => item.id === 'final-video')!.title.uk]);
    await userEvent.keyboard('{Escape}');
  }, 20_000);

  it('has nothing to say to an account that has just begun', async () => {
    h.createdAt = new Date().toISOString();
    boot();
    await waitFor(() => expect(localStorage.getItem(SEEN)).toContain('catalog-link'), {
      timeout: 10_000
    });
    expect(screen.queryByRole('dialog')).toBeNull();
  }, 20_000);

  it('opens again from the menu, over any app, and leads to the feature', async () => {
    const from = document.body.appendChild(document.createElement('button'));
    // Pressed before the one who answers has come: it is answered when it comes.
    openWhatsNew('menu', from);
    boot(app({ agentVersion: '1.0.0' }));
    await dialog();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(document.activeElement).toBe(from));
    from.remove();

    act(() => openWhatsNew('menu'));
    const opened = await dialog();
    const link = NEWS.find(item => item.id === 'catalog-link')!;
    await userEvent.click(
      within(opened).getByRole('button', { name: `Спробувати: ${link.title.uk}` })
    );
    expect(h.navigate).toHaveBeenCalledWith(link.go(SPACE));
    expect(h.track).toHaveBeenCalledWith('whats_new_tried', { feature_identifier: link.id });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  }, 20_000);
});

describe('the screen', () => {
  const draw = (over: Partial<React.ComponentProps<typeof WhatsNew>> = {}) => {
    const onClose = vi.fn();
    render(
      <>
        <WhatsNew
          version="1.9.0"
          items={newsFor(all)}
          also={alsoFor(all)}
          hasSpace
          onClose={onClose}
          onTry={vi.fn()}
          {...over}
        />
      </>
    );
    return onClose;
  };
  const current = () =>
    screen
      .getAllByRole('button')
      .find(button => button.getAttribute('aria-current') === 'true')
      ?.getAttribute('aria-label');

  it('walks the news with the keys', () => {
    draw();
    const list = screen.getByRole('region', { name: 'Новини' });
    expect(document.activeElement).toBe(list);
    expect(current()).toBe(NEWS[0]!.title.uk);
    fireEvent.keyDown(list, { key: 'ArrowDown' });
    fireEvent.keyDown(list, { key: 'PageDown' });
    expect(current()).toBe(NEWS[2]!.title.uk);
    fireEvent.keyDown(list, { key: 'ArrowUp' });
    expect(current()).toBe(NEWS[1]!.title.uk);
    fireEvent.keyDown(list, { key: 'End' });
    expect(current()).toBe(NEWS.at(-1)!.title.uk);
    fireEvent.keyDown(list, { key: 'Home' });
    expect(current()).toBe(NEWS[0]!.title.uk);
  });

  it('turns the page with Space, but leaves a button its own press', () => {
    draw();
    const list = screen.getByRole('region', { name: 'Новини' });
    fireEvent.keyDown(list, { key: ' ' });
    fireEvent.keyDown(document.activeElement!, { key: ' ' });
    expect(current()).toBe(NEWS[2]!.title.uk);
    fireEvent.keyDown(document.activeElement!, { key: ' ', shiftKey: true });
    expect(current()).toBe(NEWS[1]!.title.uk);
    fireEvent.keyDown(screen.getByRole('button', { name: `Спробувати: ${NEWS[1]!.title.uk}` }), {
      key: ' '
    });
    expect(current()).toBe(NEWS[1]!.title.uk);
  });

  it('puts the focus on the news a dot led to', async () => {
    const onTry = vi.fn();
    draw({ onTry });
    const title = NEWS[3]!.title.uk;
    await userEvent.click(screen.getByRole('button', { name: title }));
    expect(document.activeElement).toBe(screen.getByRole('region', { name: title }));
    await userEvent.keyboard('{Tab}{Enter}');
    expect(onTry).toHaveBeenCalledWith(NEWS[3]);
  });

  it('keeps its goal when a press cuts the glide under way short', () => {
    draw();
    const list = screen.getByRole('region', { name: 'Новини' });
    const sections = [...list.querySelectorAll('.wn-item')];
    sections.forEach((section, index) =>
      Object.defineProperty(section, 'offsetTop', { value: index * 800 })
    );
    Object.defineProperty(list, 'clientHeight', { value: 800 });
    Object.defineProperty(list, 'scrollHeight', { value: sections.length * 800 });
    fireEvent.keyDown(list, { key: 'ArrowDown' });
    fireEvent.keyDown(list, { key: 'ArrowDown' });
    // The browser says the first glide is over where the second one caught it.
    list.scrollTop = 300;
    fireEvent(list, new Event('scrollend'));
    expect(current()).toBe(NEWS[2]!.title.uk);
    fireEvent.keyDown(list, { key: 'ArrowDown' });
    expect(current()).toBe(NEWS[3]!.title.uk);
    list.scrollTop = 2_400;
    fireEvent(list, new Event('scrollend'));
    // Arrived: from here the person's own scrolling decides again.
    list.scrollTop = 800;
    fireEvent.scroll(list);
    expect(current()).toBe(NEWS[1]!.title.uk);
  });

  it('opens with Enter the news the arrows led to', async () => {
    const onTry = vi.fn();
    draw({ onTry });
    await userEvent.keyboard('{ArrowDown}{ArrowDown}{Tab}{Enter}');
    expect(onTry).toHaveBeenCalledWith(NEWS[2]);
    await userEvent.keyboard('{ArrowDown}{Tab}{Enter}');
    expect(onTry).toHaveBeenLastCalledWith(NEWS[3]);
  });

  it('draws the cell of an item whose scene did not arrive', async () => {
    const gone = { ...NEWS[0]!, scene: () => Promise.reject(new Error('gone')) };
    // What the page's own recovery turns a failed import into.
    const empty = { ...NEWS[1]!, scene: () => Promise.resolve(undefined as never) };
    draw({ items: [gone, empty] });
    await waitFor(() => expect(document.querySelectorAll('.wn-hive')).toHaveLength(2));
  });

  it('stands still on the telling moment for a person who asked for less motion', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('reduced-motion'),
      addEventListener: () => undefined,
      removeEventListener: () => undefined
    }));
    draw();
    // The link scene at its still: every product already leads to the new address.
    const scene = await screen.findByRole('group', { name: 'Нове посилання на всі товари' });
    await waitFor(() =>
      expect(scene.querySelector<HTMLElement>('[data-n="v"]')?.textContent).toContain('sale')
    );
    vi.unstubAllGlobals();
  });

  it('offers the update instead of trying while the app is behind', async () => {
    const onUpdate = vi.fn();
    const onClose = draw({ onUpdate });
    expect(screen.queryByRole('button', { name: /Спробувати/u })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Оновити' }));
    expect(onUpdate).toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Пізніше' }));
    expect(onClose).toHaveBeenCalled();
  });
});
