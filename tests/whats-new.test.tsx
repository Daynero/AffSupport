// @vitest-environment jsdom
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PRODUCT_VERSION } from '@video-compressor/shared';
import { AgentContextOverride } from '../apps/web/src/AgentContext';
import { loadLanguage } from '../apps/web/src/i18n';
import { behaviourFlag } from '../apps/web/src/lib/feature-flags';
import { ALSO, NEWS, newsFor } from '../apps/web/src/updates/whats-new/news';
import { openWhatsNew } from '../apps/web/src/updates/whats-new/open';
import {
  appHasNews,
  hasUnseen,
  keepSeen,
  newAccount
} from '../apps/web/src/updates/whats-new/seen';
import { WhatsNew } from '../apps/web/src/updates/whats-new/WhatsNew';
import { WhatsNewBoot } from '../apps/web/src/updates/whats-new/WhatsNewBoot';
import { NEWS_LOOK_MS } from '../apps/web/src/updates/whats-new/WhatsNewRoot';
import { fakeAgentValue } from './support/fake-agent';

const SPACE = '11111111-1111-4111-8111-111111111111';
const h = vi.hoisted(() => ({
  holds: false,
  createdAt: '2020-01-01T00:00:00Z',
  teams: [] as { id: string }[],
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
  useTeam: () => ({ teams: h.teams, activeTeamId: h.teams[0]?.id ?? null, loading: false }),
  readRememberedSpaceId: () => null
}));
vi.mock('../apps/web/src/analytics/service', () => ({ analytics: { track: h.track } }));
vi.mock('../apps/web/src/lib/navigation', async original => ({
  ...(await original<object>()),
  navigateTo: h.navigate
}));

const SEEN = 'soty.whats-new.seen.v1';
const all = { locked: () => false, can: () => true };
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
/** Long enough for the code to arrive and for two looks. */
const quiet = () =>
  act(async () => {
    await import('../apps/web/src/updates/whats-new/WhatsNew');
    await new Promise(resolve => setTimeout(resolve, 1_200 + NEWS_LOOK_MS * 2));
  });

beforeAll(() => loadLanguage('uk'));
beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('language', 'uk');
  localStorage.setItem('soty.flag.whatsNew', 'on');
  h.holds = false;
  h.createdAt = '2020-01-01T00:00:00Z';
  h.teams = [{ id: SPACE }];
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
    for (const words of [...NEWS.map(item => item.title), ...ALSO]) {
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
    const ids = (world: Partial<typeof all>) =>
      newsFor({ ...all, ...world } as never, true).map(item => item.id);
    expect(ids({})).toHaveLength(NEWS.length);
    expect(ids({ locked: () => true })).not.toContain('studio-inserts');
    expect(ids({ locked: () => true })).not.toContain('replace-inserts');
    expect(ids({ can: () => false })).not.toContain('final-video');
  });

  it('puts what needs a space last for a person without one', () => {
    const items = newsFor(all, false);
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
        /data:|\.(png|jpe?g|webp|mp4)\b['"]/u
      );
  });
});

describe('what the browser remembers', () => {
  it('knows news by id and survives a broken record', () => {
    localStorage.setItem(SEEN, '{');
    expect(hasUnseen(['never-shown'])).toBe(true);
    keepSeen(['never-shown']);
    expect(hasUnseen(['never-shown'])).toBe(false);
    expect(hasUnseen(['never-shown', 'newer'])).toBe(true);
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
    vi.stubEnv('VITE_WHATS_NEW', 'on');
    expect(behaviourFlag('whatsNew')).toBe(true);
  });

  it('waits for the page to be free, opens once, and stays closed after that', async () => {
    h.holds = true;
    const page = boot();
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
    boot();
    await quiet();
    expect(screen.queryByRole('dialog')).toBeNull();
  }, 40_000);

  it('opens again from the menu, over any app, and leads to the feature', async () => {
    boot(app({ agentVersion: '1.0.0' }));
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
          items={newsFor(all, true)}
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
