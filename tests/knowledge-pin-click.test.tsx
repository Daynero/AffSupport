// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/*
 * 094 — the guide inside its real lazy root (KnowledgeRoot: boundary, Suspense, lazy layer,
 * lazy popover), each test in a fresh module graph so the popover's chunk is not yet loaded
 * when the pin is pressed — the case that looped on the beta (21.12).
 */

const api = vi.hoisted(() => ({ state: vi.fn(), mark: vi.fn(), setEnabled: vi.fn() }));
const track = vi.hoisted(() => vi.fn());
const boom = vi.hoisted(() => ({ on: false }));
vi.mock('../apps/web/src/api/knowledge', () => ({
  readKnowledgeState: api.state,
  parseKnowledgeState: (value: unknown) => value
}));
vi.mock('../apps/web/src/api/knowledge-writes', () => ({
  knowledgeWrites: { mark: api.mark, setEnabled: api.setEnabled }
}));
vi.mock('../apps/web/src/analytics/service', () => ({
  analytics: { track, setLocale: vi.fn() }
}));
vi.mock('../apps/web/src/knowledge/GuideMark', async importOriginal => {
  const real = await importOriginal<typeof import('../apps/web/src/knowledge/GuideMark')>();
  return {
    ...real,
    GuideMark: (props: Parameters<typeof real.GuideMark>[0]) => {
      if (boom.on) throw new Error('the pin broke');
      return real.GuideMark(props);
    }
  };
});

// The atlas and the guides are off in the product (no videos yet).
const guides = vi.hoisted(() => ({ on: true }));
vi.mock('../apps/web/src/lib/knowledge-flag', () => ({
  KNOWLEDGE_TARIFF_ENABLED: false,
  get KNOWLEDGE_UI_ENABLED() {
    return guides.on;
  }
}));

const raw = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock('../apps/web/src/auth/AuthContext', async importOriginal => ({
  ...(await importOriginal<typeof import('../apps/web/src/auth/AuthContext')>()),
  useOptionalAuth: () => ({ status: 'authenticated', user: { id: 'user-1' } })
}));
vi.mock('../apps/web/src/knowledge/knowledge-read', async importOriginal => ({
  ...(await importOriginal<typeof import('../apps/web/src/knowledge/knowledge-read')>()),
  readKnowledgeRaw: raw.read
}));

import { loadLanguage } from '../apps/web/src/i18n';
import { waitFor as pollUntil } from './support/wait.js';
import { KnowledgeRoot } from '../apps/web/src/knowledge/KnowledgeRoot';
import {
  guideMarkState,
  knowledgeSnapshot,
  resetKnowledgeStore
} from '../apps/web/src/knowledge/knowledge-store';
import { KnowledgeBoot } from '../apps/web/src/knowledge/KnowledgeBoot';
import { KnowledgeGuidesSwitch } from '../apps/web/src/knowledge/KnowledgeGuidesSwitch';

const READY = {
  enabled: true,
  videos: [{ place: 'launches', youtubeId: 'aaaaaaaaaaa', durationSeconds: 45, version: 1 }],
  progress: []
};

const realRect = Element.prototype.getBoundingClientRect;
beforeAll(async () => {
  await loadLanguage('uk');
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const [left, top, right, bottom] = (this.getAttribute('data-rect') ?? '10,40,110,60')
      .split(',')
      .map(Number) as [number, number, number, number];
    return {
      x: left,
      y: top,
      left,
      top,
      right,
      bottom,
      width: right - left,
      height: bottom - top,
      toJSON() {}
    } as DOMRect;
  };
});
afterAll(() => {
  Element.prototype.getBoundingClientRect = realRect;
});
beforeEach(() => {
  window.localStorage.setItem('language', 'uk');
  api.state.mockReset().mockResolvedValue(structuredClone(READY));
  api.mark.mockReset().mockResolvedValue(undefined);
  api.setEnabled.mockReset().mockResolvedValue(undefined);
  raw.read.mockReset().mockResolvedValue(structuredClone(READY));
  track.mockReset();
  boom.on = false;
  resetKnowledgeStore();
  window.history.replaceState(null, '', '/team/s1/launches');
  document.body.innerHTML = `
    <div class="team-space-shell-chrome" data-rect="43,96,1397,193">
      <div class="team-space-tabs-frame" data-rect="64,153,1376,192">
        <nav class="team-space-tabs" data-rect="64,153,1376,192">
          <a class="ui-tab is-selected" aria-current="page" href="/team/s1/launches" data-rect="266,153,350,193">Запуски</a>
        </nav>
      </div>
    </div>`;
});
afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  guides.on = true;
  window.history.replaceState(null, '', '/');
});

describe('the section pin, pressed in the real root', () => {
  it('opens its popover without a loop of updates, the pin still there', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const user = userEvent.setup();
    render(<KnowledgeRoot userId="user-1" />);
    const pin = await screen.findByRole('button', { name: 'Відеопідказка: Запуски' });
    await user.click(pin);
    await screen.findByRole('checkbox', { name: 'Більше не показувати' });
    expect(screen.getByRole('button', { name: 'Відеопідказка: Запуски' })).toBe(pin);
    expect(pin.isConnected).toBe(true);
    const loops = errors.mock.calls.filter(call => /Maximum update depth/.test(String(call[0])));
    expect(loops).toEqual([]);
    expect(track).not.toHaveBeenCalledWith('error_occurred', expect.anything());
    errors.mockRestore();
  });
});

describe('the guides hidden', () => {
  it('a direct atlas link reads nothing and draws nothing', async () => {
    guides.on = false;
    raw.read.mockClear();
    api.state.mockClear();
    window.history.replaceState(null, '', '/team/s1/launches?knowledge=launches');
    render(<KnowledgeBoot />);
    await act(async () => {
      // Two frames: a boot that was on would have asked for its read after the first.
      await new Promise(resolve => requestAnimationFrame(() => resolve(null)));
      await new Promise(resolve => requestAnimationFrame(() => resolve(null)));
    });
    expect(raw.read).not.toHaveBeenCalled();
    expect(api.state).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /^Відеопідказка/ })).toBeNull();
  });
});

describe('the way back', () => {
  it('the atlas article unticks «Більше не показувати», and the pin is back', async () => {
    const dismissed = {
      ...READY,
      progress: [
        { place: 'launches', videoVersion: 1, opened: true, completed: false, dismissed: true }
      ]
    };
    api.state.mockResolvedValue(structuredClone(dismissed));
    window.history.replaceState(null, '', '/team/s1/launches?knowledge=launches');
    const user = userEvent.setup();
    render(<KnowledgeRoot userId="user-1" />);
    const box = await screen.findByRole('checkbox', { name: 'Більше не показувати' });
    expect((box as HTMLInputElement).checked).toBe(true);
    await user.click(box);
    expect(api.mark).toHaveBeenCalledWith('launches', 1, 'restored');
    expect((box as HTMLInputElement).checked).toBe(false);
    expect(guideMarkState(knowledgeSnapshot(), 'launches')).toBe('seen');
  });

  it('the switch, off since the session began, turned on shows the pin; off hides it at once', async () => {
    const off = { ...READY, enabled: false };
    raw.read.mockResolvedValue(structuredClone(off));
    api.state.mockResolvedValue(structuredClone(off));
    const user = userEvent.setup();
    render(
      <>
        <KnowledgeBoot />
        <KnowledgeGuidesSwitch />
      </>
    );
    const toggle = await screen.findByRole('switch', { name: 'Відеопідказки' });
    await waitFor(() => expect((toggle as HTMLInputElement).disabled).toBe(false));
    await act(async () => {
      await new Promise(resolve => requestAnimationFrame(() => resolve(null)));
    });
    expect(screen.queryByRole('button', { name: 'Відеопідказка: Запуски' })).toBeNull();

    await user.click(toggle);
    expect(api.setEnabled).toHaveBeenCalledWith(true);
    // The shell fetches the guide's root now: a lazy chunk, given time to arrive.
    await screen.findByRole('button', { name: 'Відеопідказка: Запуски' }, { timeout: 8000 });

    await user.click(toggle);
    expect(api.setEnabled).toHaveBeenLastCalledWith(false);
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Відеопідказка: Запуски' })).toBeNull()
    );
  }, 20000);
});

describe('the section pin across a resize', () => {
  const shell = (frameRight: number, lastRight: number, more = false) => `
    <div class="team-space-shell-chrome" data-rect="43,96,${frameRight + 21},193">
      <div class="team-space-tabs-frame${more ? ' has-more' : ''}" data-rect="64,153,${frameRight},192">
        <nav class="team-space-tabs" data-rect="64,153,${frameRight},192">
          <a href="/team/s1" data-rect="64,153,165,193">Провідник</a>
          <a href="/team/s1/launches" aria-current="page" data-rect="266,153,350,193">Запуски</a>
          <a href="/team/s1/tasks" data-rect="360,153,${lastRight},193">Завдання</a>
        </nav>
      </div>
    </div>`;
  const pin = () => screen.queryByRole('button', { name: /^Відеопідказка/ });
  const lay = (frameRight: number, lastRight: number, more = false) => {
    const frame = document.querySelector<HTMLElement>('.team-space-tabs-frame')!;
    frame.setAttribute('data-rect', `64,153,${frameRight},192`);
    frame.querySelector('nav')!.setAttribute('data-rect', `64,153,${frameRight},192`);
    frame.querySelectorAll('a')[2]!.setAttribute('data-rect', `360,153,${lastRight},193`);
    frame.classList.toggle('has-more', more);
    window.dispatchEvent(new Event('resize'));
  };

  it('1440 → 760 hides it, 1100 brings it back, with no reload — even when «ще» stays on the frame', async () => {
    document.body.innerHTML = shell(1376, 611);
    render(<KnowledgeRoot userId="user-1" />);
    await waitFor(() => expect(pin()).not.toBeNull());

    // 760: the last tab runs past the frame — no room for the pin.
    lay(723, 760, true);
    await waitFor(() => expect(pin()).toBeNull());

    // 1100: everything fits; the frame still says «ще», left over from the narrow moment.
    lay(1063, 584, true);
    await waitFor(() => expect(pin()).not.toBeNull());
  });

  // Each starts from a pin on screen, so the layer is known to be up and reading; then the
  // shell goes to a state with nothing to pin to, and comes back with no resize, no reload.
  const shown = async (html: string) => {
    document.body.innerHTML = html;
    render(<KnowledgeRoot userId="user-1" />);
    await waitFor(() => expect(pin()).not.toBeNull());
  };
  const real = () => {
    const box = document.createElement('div');
    box.innerHTML = shell(1376, 611);
    return box.firstElementChild!;
  };

  it('comes once the tabs arrive after a skeleton, with no resize and no reload', async () => {
    await shown(shell(1376, 611));
    // The shell swaps its chrome for a skeleton with no tabs, then for the real one again.
    const skeleton = document.createElement('div');
    skeleton.className = 'team-space-shell-chrome';
    skeleton.setAttribute('data-rect', '43,96,1397,193');
    document.querySelector('.team-space-shell-chrome')!.replaceWith(skeleton);
    await waitFor(() => expect(pin()).toBeNull());

    skeleton.replaceWith(real());
    await waitFor(() => expect(pin()).not.toBeNull());
  });

  it('comes once the chrome itself arrives on a page that had none', async () => {
    await shown(`<main>${shell(1376, 611)}</main>`);
    document.querySelector('main')!.replaceChildren();
    await waitFor(() => expect(pin()).toBeNull());

    document.querySelector('main')!.append(real());
    await waitFor(() => expect(pin()).not.toBeNull());
  });

  it('comes once tabs fill a frame that was read empty', async () => {
    await shown(shell(1376, 611));
    const nav = document.querySelector('nav')!;
    const tabs = [...nav.querySelectorAll('a')];
    nav.replaceChildren();
    await waitFor(() => expect(pin()).toBeNull());

    nav.replaceChildren(...tabs);
    await waitFor(() => expect(pin()).not.toBeNull());
  });
});

describe('the section pin in the Tab order', () => {
  it('comes right after the last tab — in the chrome, beside the frame, not in it', async () => {
    document.body.innerHTML = `
      <div class="team-space-shell-chrome" data-rect="43,96,1397,193">
        <button type="button" data-rect="213,110,247,144">Налаштування</button>
        <div class="team-space-tabs-frame" data-rect="64,153,1376,192">
          <nav class="team-space-tabs" data-rect="64,153,1376,192">
            <a href="/team/s1" data-rect="64,153,165,193">Провідник</a>
            <a href="/team/s1/launches" aria-current="page" data-rect="266,153,350,193">Запуски</a>
          </nav>
        </div>
      </div>
      <button type="button" data-rect="64,230,200,260">Вміст</button>`;
    const user = userEvent.setup();
    render(<KnowledgeRoot userId="user-1" />);
    const pin = await screen.findByRole('button', { name: 'Відеопідказка: Запуски' });
    const chrome = document.querySelector('.team-space-shell-chrome')!;
    const frame = document.querySelector('.team-space-tabs-frame')!;
    expect(chrome.contains(pin)).toBe(true);
    expect(frame.contains(pin)).toBe(false);

    screen.getByRole('link', { name: 'Запуски' }).focus();
    await user.tab();
    expect(document.activeElement).toBe(pin);
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Вміст' }));
    await user.tab({ shift: true });
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(screen.getByRole('link', { name: 'Запуски' }));
  });
});

describe('the guide failing', () => {
  it('draws nothing, says so, and leaves the page alive', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    boom.on = true;
    render(
      <>
        <button type="button">Оболонка</button>
        <KnowledgeRoot userId="user-1" />
      </>
    );
    await waitFor(() =>
      expect(track).toHaveBeenCalledWith(
        'error_occurred',
        expect.objectContaining({ error_fingerprint: 'knowledge:render:render_failed' })
      )
    );
    // Settled: the boundary has drawn nothing where the pin would be, and the page is there.
    await act(() =>
      pollUntil(
        () =>
          document.querySelector('[data-knowledge-pin]') === null &&
          document.body.textContent?.includes('Оболонка') === true,
        { describe: 'the failed guide gone, the page still there' }
      )
    );
    expect(screen.getByRole('button', { name: 'Оболонка' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Відеопідказка/ })).toBeNull();
    errors.mockRestore();
  });
});
