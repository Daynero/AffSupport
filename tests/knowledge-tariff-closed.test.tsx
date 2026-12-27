// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/*
 * 094 — while payments are closed (owner, 2026-12-27) nobody meets the article about the plan:
 * not in the contents, not in the search, not at its address, not beside another article. The
 * switch is KNOWLEDGE_TARIFF_ENABLED, one line in lib/knowledge-flag.ts.
 */

const flag = vi.hoisted(() => ({ tariff: undefined as boolean | undefined }));
vi.mock('../apps/web/src/lib/knowledge-flag', async importOriginal => {
  const real = await importOriginal<typeof import('../apps/web/src/lib/knowledge-flag')>();
  return {
    ...real,
    get KNOWLEDGE_TARIFF_ENABLED() {
      return flag.tariff ?? real.KNOWLEDGE_TARIFF_ENABLED;
    }
  };
});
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

beforeEach(() => {
  window.localStorage.clear();
  window.localStorage.setItem('language', 'uk');
  // The list of places is made when the module is: each case reads its own switch.
  vi.resetModules();
});
afterEach(() => {
  cleanup();
  flag.tariff = undefined;
});

const open = async (place: 'tariff' | 'settings' | 'members') => {
  const { loadLanguage } = await import('../apps/web/src/i18n');
  await loadLanguage('uk');
  const { KnowledgeAtlas } = await import('../apps/web/src/knowledge/KnowledgeSurface');
  render(<KnowledgeAtlas request={{ open: true, place, spaceId: 's1' }} />);
  await act(async () => {});
};
const NAMED = /^Тариф/u;

describe('the article about the plan', () => {
  it('is in no contents, and its address opens the first page', async () => {
    await open('tariff');
    expect(screen.queryByRole('heading', { name: NAMED })).toBeNull();
    expect(screen.queryByRole('button', { name: NAMED })).toBeNull();
    const article = within(screen.getByRole('article'));
    expect(article.getByRole('heading', { name: 'Перші кроки' })).toBeTruthy();
  });

  it('is not found by the search', async () => {
    await open('members');
    await userEvent.setup().type(screen.getByRole('searchbox'), 'тариф');
    expect(await screen.findByText('Нічого не знайдено')).toBeTruthy();
  });

  it.each(['members', 'settings'] as const)('is not beside %s', async place => {
    await open(place);
    expect(within(screen.getByRole('article')).queryByRole('button', { name: NAMED })).toBeNull();
  });

  it('comes back with its one line', async () => {
    flag.tariff = true;
    await open('tariff');
    expect(screen.getByRole('heading', { name: NAMED })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: NAMED }).length).toBeGreaterThan(0);
  });
});
