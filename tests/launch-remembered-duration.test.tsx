// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { builtinLaunchDraft } from '../packages/shared/src/team/launches';

/*
 * 1.8.2: the stitch duration a user chose is remembered for them in this space and is what every
 * later launch and quick catalog form starts from; until they choose, each keeps its own value.
 */

const USER = 'u0000000-0000-4000-8000-000000000001';
const TEAM = 'c0790000-0000-4000-8000-000000000001';
const ACTOR = 'c0790000-0000-4000-8000-000000000002';
vi.mock('../apps/web/src/auth/AuthContext', async importOriginal => {
  const actual = await importOriginal<typeof import('../apps/web/src/auth/AuthContext')>();
  return { ...actual, useOptionalAuth: () => ({ user: { id: USER } }) as never };
});
vi.mock('../apps/web/src/api/quick-catalogs', () => ({
  quickCatalogApi: {
    submit: vi.fn(),
    cancel: vi.fn(),
    read: vi.fn(),
    cancelRow: vi.fn(),
    list: vi.fn()
  }
}));
const names = vi.hoisted(() => ({ nameTemplates: vi.fn() }));
vi.mock('../apps/web/src/api/team', async importOriginal => {
  const actual = await importOriginal<typeof import('../apps/web/src/api/team')>();
  return { ...actual, launchApi: { ...actual.launchApi, nameTemplates: names.nameTemplates } };
});

const { QuickCatalogs } = await import('../apps/web/src/team/launches/QuickCatalogs');
const { catalogDurationPreferenceKey } =
  await import('../apps/web/src/team/product-catalog/duration-preference');
const { withRememberedDuration } =
  await import('../apps/web/src/team/product-catalog/useDurationPreference');

const key = catalogDurationPreferenceKey(USER, TEAM)!;
const renderCatalogs = (onClose = vi.fn()) =>
  render(
    <QuickCatalogs
      teamId={TEAM}
      actorId={ACTOR}
      defaults={undefined}
      canRename={false}
      onClose={onClose}
    />
  );
const openDuration = () => {
  // «Перезашити» is remembered the moment it is ticked, so a later form may open with it on.
  const restitch = screen.getByRole('radio', {
    name: 'Re-stitch with a picture'
  }) as HTMLInputElement;
  if (!restitch.checked) fireEvent.click(restitch);
  return screen.getByText(/Stitch duration/u);
};

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem('language', 'en');
  names.nameTemplates.mockResolvedValue(null);
});
afterEach(cleanup);

it('starts from the automatic 30–40 until the user chooses', () => {
  renderCatalogs();
  expect(openDuration().textContent).toContain('30–40');
  expect(localStorage.getItem(key)).toBeNull();
});

it('remembers an exact time the user sets and starts the next form from it', () => {
  const first = renderCatalogs();
  openDuration();
  fireEvent.click(screen.getByRole('button', { name: 'Exact' }));
  const saved = JSON.parse(localStorage.getItem(key)!);
  expect(saved.finalDurationMode).toBe('custom');
  expect(saved.customFinalDurationSeconds).toBe(35 * 60);
  first.unmount();
  renderCatalogs();
  const label = openDuration().textContent;
  expect(label).toContain('35');
  expect(label).not.toContain('30–40');
});

it('lays the remembered choice over a launch draft, keeping the rest of its catalog', () => {
  const draft = builtinLaunchDraft(new Date('2026-12-07T12:00:00Z'), 'UTC');
  const range = {
    finalDurationMode: 'random-centered' as const,
    customFinalDurationSeconds: 1200,
    finalDurationRangeSeconds: [900, 1500] as const
  };
  const next = withRememberedDuration(draft, range);
  expect(next.catalog).toMatchObject({
    productCount: draft.catalog!.productCount,
    finalDurationMode: 'random-centered',
    customFinalDurationSeconds: 1200,
    finalDurationRangeSeconds: [900, 1500]
  });
  const exact = withRememberedDuration(next, {
    finalDurationMode: 'custom',
    customFinalDurationSeconds: 600
  });
  expect(exact.catalog!.finalDurationRangeSeconds).toBeUndefined();
  expect(withRememberedDuration(draft, null)).toBe(draft);
  const noCatalog = { ...draft, catalog: undefined };
  expect(withRememberedDuration(noCatalog, range)).toBe(noCatalog);
});
