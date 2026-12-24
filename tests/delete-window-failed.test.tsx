// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { LazyDeleteItemsDialog } from '../apps/web/src/team/LazyDeleteItemsDialog';

/*
 * The delete window's file did not load. The names of the catalogs that go along are in the same
 * file, so the window is not brought back without them: the page is reloaded, or nothing happens.
 */
vi.mock('../apps/web/src/lib/quiet-import', () => ({
  quietImport: () =>
    Promise.reject(
      new TypeError(
        `Failed to fetch dynamically imported module: ${window.location.origin}/assets/delete-window.js`
      )
    )
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('offers the reload, not a retry, and deletes nothing', async () => {
  const onCancel = vi.fn();
  const onConfirm = vi.fn();
  render(
    <LazyDeleteItemsDialog
      teamId="space"
      ids={['clip']}
      names={['clip.mp4']}
      onCancel={onCancel}
      onConfirm={onConfirm}
    />
  );
  expect(await screen.findByRole('button', { name: 'Reload page' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  await userEvent.keyboard('{Escape}');
  expect(onCancel).toHaveBeenCalledOnce();
  expect(onConfirm).not.toHaveBeenCalled();
});

it('fetches the file again past the cache before the page reloads', async () => {
  // The browser may keep a bad copy of the file for hours: a plain reload leads back here.
  const steps: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      steps.push(`${init?.cache} ${new URL(url).pathname}`);
      throw new TypeError('offline');
    })
  );
  // jsdom does not navigate: it reports the attempt here.
  vi.spyOn(console, 'error').mockImplementation(message => {
    if (/navigation/u.test(String(message))) steps.push('page reload');
  });
  render(
    <LazyDeleteItemsDialog
      teamId="space"
      ids={['clip']}
      names={['clip.mp4']}
      onCancel={() => {}}
      onConfirm={() => {}}
    />
  );
  await userEvent.click(await screen.findByRole('button', { name: 'Reload page' }));
  await waitFor(() => expect(steps).toEqual(['reload /assets/delete-window.js', 'page reload']));
});
