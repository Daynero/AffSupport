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

import { loadLanguage } from '../apps/web/src/i18n';
import { KnowledgeRoot } from '../apps/web/src/knowledge/KnowledgeRoot';
import { resetKnowledgeStore } from '../apps/web/src/knowledge/knowledge-store';

const READY = {
  enabled: true,
  videos: [{ place: 'launches', youtubeId: 'aaaaaaaaaaa', durationSeconds: 45, version: 1 }],
  progress: []
};

const realRect = Element.prototype.getBoundingClientRect;
beforeAll(async () => {
  await loadLanguage('uk');
  Element.prototype.getBoundingClientRect = function () {
    return {
      x: 10,
      y: 40,
      left: 10,
      top: 40,
      right: 110,
      bottom: 60,
      width: 100,
      height: 20,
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
  track.mockReset();
  boom.on = false;
  resetKnowledgeStore();
  window.history.replaceState(null, '', '/team/s1/launches');
  document.body.innerHTML = `
    <div class="team-space-shell-chrome">
      <nav class="team-space-tabs">
        <a class="ui-tab is-selected" aria-current="page" href="/team/s1/launches">Запуски</a>
      </nav>
    </div>`;
});
afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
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
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20));
    });
    expect(screen.getByRole('button', { name: 'Оболонка' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Відеопідказка/ })).toBeNull();
    errors.mockRestore();
  });
});
