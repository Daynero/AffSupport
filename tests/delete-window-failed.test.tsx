// @vitest-environment jsdom
import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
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
