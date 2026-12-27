// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/*
 * 094 — for a person without a tariff чарунки do not exist (owner, 2026-12-23): the atlas has no
 * word of them for that person, in a name, in an article or in what the search finds.
 */

// The article these words are in is closed with payments; its words must be right the day it opens.
vi.mock('../apps/web/src/lib/knowledge-flag', async importOriginal => ({
  ...(await importOriginal<typeof import('../apps/web/src/lib/knowledge-flag')>()),
  KNOWLEDGE_TARIFF_ENABLED: true
}));
vi.mock('../apps/web/src/lib/supabase', async importOriginal => ({
  ...(await importOriginal<typeof import('../apps/web/src/lib/supabase')>()),
  requireSupabaseClient: () => ({
    rpc: async () => ({ data: { videos: [], left: {}, reward: null, counted: [] }, error: null })
  }),
  withFreshSession: (run: () => unknown) => run()
}));
vi.mock('../apps/web/src/analytics/service', () => ({
  analytics: { track: vi.fn(), setLocale: vi.fn() }
}));
vi.mock('../apps/web/src/auth/AuthContext', async importOriginal => ({
  ...(await importOriginal<typeof import('../apps/web/src/auth/AuthContext')>()),
  useOptionalAuth: () => ({ status: 'authenticated', user: { id: 'user-1' } })
}));

import { primeCellsVisible } from '../apps/web/src/credits/access';
import { loadLanguage } from '../apps/web/src/i18n';
import { resetKnowledgeList } from '../apps/web/src/knowledge/knowledge-list';
import { resetKnowledgeStore } from '../apps/web/src/knowledge/knowledge-store';
import { knowledgeWords } from '../apps/web/src/knowledge/knowledge-words';
import { KnowledgeAtlas } from '../apps/web/src/knowledge/KnowledgeSurface';

const NAMES_THEM = /чарун|\bcells?\b|\bcredits?\b/iu;

beforeAll(async () => {
  await loadLanguage('uk');
  await loadLanguage('en');
});
beforeEach(() => {
  window.localStorage.clear();
  resetKnowledgeStore();
  resetKnowledgeList();
});
afterEach(() => {
  cleanup();
  primeCellsVisible(null);
});

const openTariff = async (language: 'uk' | 'en') => {
  window.localStorage.setItem('language', language);
  render(<KnowledgeAtlas request={{ open: true, place: 'tariff', spaceId: 's1' }} />);
  await act(async () => {});
};
const heading = (name: string) => screen.queryByRole('heading', { name });

describe('чарунки in the words of the atlas', () => {
  it.each(['uk', 'en'] as const)('are only in words kept for who has them (%s)', language => {
    const words = Object.entries(knowledgeWords[language]);
    const plain = words.filter(([key]) => !key.endsWith('WithCells'));
    expect(plain.filter(([, text]) => NAMES_THEM.test(text))).toEqual([]);
    const kept = words.filter(([key]) => key.endsWith('WithCells')).map(([key]) => key);
    expect(kept).toHaveLength(2);
    for (const key of kept)
      expect(plain.map(([name]) => name)).toContain(key.slice(0, -'WithCells'.length));
  });

  it.each([
    ['uk', false, 'Тариф'],
    ['uk', null, 'Тариф'],
    ['en', false, 'Plan']
  ] as const)('are not said without a tariff (%s, %s)', async (language, paid, name) => {
    primeCellsVisible(paid);
    await openTariff(language);
    expect(heading(name)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(NAMES_THEM);
    for (const element of document.querySelectorAll('[aria-label], [title]'))
      expect(`${element.getAttribute('aria-label')} ${element.getAttribute('title')}`).not.toMatch(
        NAMES_THEM
      );
  });

  it('are not found by the search without a tariff', async () => {
    primeCellsVisible(false);
    await openTariff('uk');
    await userEvent.setup().type(screen.getByRole('searchbox'), 'чарунки');
    expect(await screen.findByText('Нічого не знайдено')).toBeTruthy();
  });

  it('are said to who has them, as soon as that is known', async () => {
    await openTariff('uk');
    await act(async () => primeCellsVisible(true));
    expect(heading('Тариф і чарунки')).toBeTruthy();
    expect(screen.getByText(/Чарунки йдуть на роботу ШІ/u)).toBeTruthy();
    await act(async () => primeCellsVisible(false));
    expect(heading('Тариф')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(NAMES_THEM);
  });
});
