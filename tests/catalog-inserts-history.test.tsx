// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CatalogRegistryRow } from '../apps/web/src/api/team';
import type { CatalogContentClient } from '../apps/web/src/api/catalog-content';
import type { CatalogRowContext } from '../apps/web/src/team/catalog-updater/CatalogUpdaterRow';
import { CatalogContentHistory } from '../apps/web/src/team/catalog-updater/content/CatalogContentHistory';
import { createCatalogContentStore } from '../apps/web/src/team/catalog-updater/content/catalogContentStore';
import {
  insertsChangeOf,
  type CatalogInsertsChange
} from '../apps/web/src/team/catalog-updater/reinsert/useCatalogReinsert';
import type { ReinsertSnapshot } from '../apps/web/src/team/catalog-updater/reinsert/reinsertQueue';
import { setPrivateCacheScope } from '../apps/web/src/team/private-cache-scope';
import { en } from '../apps/web/src/locales/en';

/** «Inserts replaced» in a catalog's history: when, the way back, and what came of it. */

const row = { catalogId: 'c1', videoId: 'v1', videoName: 'Ad 7.mov' } as CatalogRegistryRow;

beforeEach(() => {
  localStorage.setItem('language', 'en');
  setPrivateCacheScope('actor', 'access');
});
afterEach(() => {
  cleanup();
  setPrivateCacheScope(null, 'none');
});

function history(change: CatalogInsertsChange | null) {
  const openInserts = vi.fn();
  const client = {
    status: vi.fn(async () => ({ receipts: [] }))
  } as unknown as CatalogContentClient;
  render(
    <CatalogContentHistory
      teamId="team"
      row={row}
      when={iso => `at ${iso}`}
      store={createCatalogContentStore({ teamId: 'team' })}
      reinsert={
        {
          previousVideoOf: () => null,
          insertsChangeOf: () => change,
          openInserts
        } as unknown as CatalogRowContext['reinsert']
      }
      onChanged={vi.fn()}
      client={client}
    />
  );
  return { openInserts };
}

const settle = () => act(async () => {});

it('«Revert» opens the window on the video, which names every catalog that shows it', async () => {
  const { openInserts } = history({ at: 'monday', undone: false });
  await settle();
  expect(screen.getByText(`${en.catalogReinsertChanged} · at monday`)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: en.catalogContentRevert }));
  expect(openInserts.mock.calls).toEqual([[row]]);
});

it('a replacement taken back says when it went back, and offers nothing', async () => {
  history({ at: 'tuesday', undone: true });
  await settle();
  expect(screen.getByText(en.catalogReinsertChanged)).toBeTruthy();
  expect(screen.getByText(`${en.catalogContentReverted} · at tuesday`)).toBeTruthy();
  expect(screen.queryByRole('button')).toBeNull();
});

it('no replacement, no line', async () => {
  history(null);
  await settle();
  expect(screen.queryByRole('list')).toBeNull();
});

it('reads the line off what the server says of the video', () => {
  const change = (video: unknown) =>
    insertsChangeOf({ videos: new Map([['v1', video]]) } as unknown as ReinsertSnapshot, row);
  const candidate = { createdAt: 'tuesday', undone: true };
  expect(change({ undo: { candidateId: 'x', acceptedAt: 'monday' }, candidate: null })).toEqual({
    at: 'monday',
    undone: false
  });
  expect(change({ undo: null, candidate })).toEqual({ at: 'tuesday', undone: true });
  expect(change({ undo: null, candidate: { ...candidate, undone: false } })).toBeNull();
  expect(change({ undo: null, candidate: null })).toBeNull();
  expect(change(undefined)).toBeNull();
});
