// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, it, expect, vi } from 'vitest';
import { StudioResults } from '../apps/web/src/inserts/StudioResults';
import type { MovieRecord } from '../apps/web/src/inserts/draft';

const events = vi.hoisted(() => vi.fn());
vi.mock('../apps/web/src/inserts/diagnostics', () => ({ studioAttempt: () => events }));
afterEach(() => {
  cleanup();
  localStorage.removeItem('language');
  events.mockClear();
});

it('combines a project search with status and opens the exact space material', async () => {
  localStorage.setItem('language', 'en');
  const base = {
    sourceName: 'День.mp4',
    started: 20,
    index: 0,
    folderId: 'folder',
    target: 'space' as const
  };
  const entries: MovieRecord[] = [
    { ...base, id: '1', result: { state: 'done', materialId: 'new', name: 'Cut (2).mp4' } },
    { ...base, id: '2', target: 'local', result: { state: 'done', name: 'Cut.mp4' } },
    { ...base, id: '3', result: { state: 'failed', code: 'unknown' } },
    { ...base, id: '4', sourceName: 'Ніч.mp4', result: { state: 'failed', code: 'render' } }
  ];
  render(
    <StudioResults
      entries={entries}
      flow="project"
      close={() => {}}
      linkFor={(entry, open = true) =>
        entry.result.state === 'done' && entry.result.materialId
          ? open
            ? '/material/' + entry.result.materialId
            : '/folder'
          : undefined
      }
    />
  );
  const dialog = within(await screen.findByRole('dialog'));
  const input = dialog.getByRole('searchbox');
  expect(dialog.getByRole('link', { name: 'Cut (2).mp4' }).getAttribute('href')).toBe(
    '/material/new'
  );
  expect(dialog.queryByRole('link', { name: 'Cut.mp4' })).toBeNull();
  fireEvent.change(input, { target: { value: 'день' } });
  expect(dialog.getByRole('status').textContent).toBe('3 / 4');
  fireEvent.click(dialog.getByText('Unknown'));
  expect(dialog.getByRole('status').textContent).toBe('1 / 4');
  expect(dialog.queryByText('Cut.mp4')).toBeNull();
  fireEvent.click(dialog.getByText('Failed'));
  expect(dialog.getByText('No matching results')).toBeTruthy();
  fireEvent.click(dialog.getByText('Clear filters'));
  expect(dialog.getByRole('status').textContent).toBe('4 / 4');
  expect(events.mock.calls).toEqual([['results', 'success']]);
});
