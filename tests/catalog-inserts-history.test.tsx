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
import type {
  ReinsertSnapshot,
  ReinsertUndoAnswer
} from '../apps/web/src/team/catalog-updater/reinsert/reinsertQueue';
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

function history(change: CatalogInsertsChange | null, answer?: Promise<ReinsertUndoAnswer>) {
  const undoInserts = vi.fn(() => answer ?? Promise.resolve({ state: 'done' as const }));
  const onChanged = vi.fn();
  const client = {
    status: vi.fn(async () => ({ receipts: [] }))
  } as unknown as CatalogContentClient;
  const view = (now: CatalogInsertsChange | null) => (
    <CatalogContentHistory
      teamId="team"
      row={row}
      when={iso => `at ${iso}`}
      store={store}
      reinsert={
        {
          previousVideoOf: () => null,
          insertsChangeOf: () => now,
          undoInserts
        } as unknown as CatalogRowContext['reinsert']
      }
      onChanged={onChanged}
      client={client}
    />
  );
  const store = createCatalogContentStore({ teamId: 'team' });
  const { rerender } = render(view(change));
  return {
    undoInserts,
    onChanged,
    show: (now: CatalogInsertsChange | null) => rerender(view(now))
  };
}

const settle = () => act(async () => {});
const revert = () =>
  screen.getByRole<HTMLButtonElement>('button', { name: en.catalogContentRevert });

it('takes the replacement back once, and says it was', async () => {
  let done = (_: ReinsertUndoAnswer) => {};
  const { undoInserts, onChanged, show } = history(
    { at: 'monday', undone: false },
    new Promise(resolve => (done = resolve))
  );
  await settle();
  expect(screen.getByText(`${en.catalogReinsertChanged} · at monday`)).toBeTruthy();
  const button = revert();
  fireEvent.click(button);
  expect(button.disabled).toBe(true);
  fireEvent.click(button);
  // The replaced version keeps a name of its own in the trash, without the old extension.
  await settle();
  expect(undoInserts.mock.calls).toEqual([[row, 'Ad 7 — inserts.mp4']]);
  expect(onChanged).not.toHaveBeenCalled();
  await act(async () => done({ state: 'done' }));
  expect(onChanged).toHaveBeenCalledTimes(1);
  show({ at: 'tuesday', undone: true });
  expect(screen.getByText(en.catalogContentReverted)).toBeTruthy();
  expect(screen.queryByRole('button')).toBeNull();
});

it('says what a catalog waits for, and can be asked again', async () => {
  const { onChanged } = history(
    { at: 'monday', undone: false },
    Promise.resolve({ state: 'blocked', blocker: 'updating' })
  );
  await settle();
  fireEvent.click(revert());
  expect(await screen.findByText(en.catalogReinsertBlockedUpdating)).toBeTruthy();
  expect(revert().disabled).toBe(false);
  expect(onChanged).not.toHaveBeenCalled();
});

it('a refusal is a word beside the button, not silence', async () => {
  history(
    { at: 'monday', undone: false },
    Promise.resolve({ state: 'failed' } as ReinsertUndoAnswer)
  );
  await settle();
  fireEvent.click(revert());
  expect(await screen.findByText(en.catalogContentWordFailed)).toBeTruthy();
  expect(revert().disabled).toBe(false);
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
