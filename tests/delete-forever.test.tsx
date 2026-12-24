// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DeleteItemsDialog } from '../apps/web/src/team/DeleteItemsDialog';
import { resetDeleteForeverForTests } from '../apps/web/src/team/deleteForeverPreference';
import { rememberSpaceBackend, spaceStorageApi } from '../apps/web/src/api/space-storage';
import { translate } from '../apps/web/src/i18n';

/**
 * «Видалити назавжди, без кошика» (20270101300000): offered in R2 spaces only, sticky across
 * dialogs and reloads, and the confirm button turns solid danger while it is ticked.
 */
const R2 = '11111111-1111-4111-8111-111111111111';
const DRIVE = '22222222-2222-4222-8222-222222222222';

const dialog = (teamId: string, onConfirm = vi.fn()) => (
  <DeleteItemsDialog
    teamId={teamId}
    ids={['item-1']}
    names={['a.mp4']}
    onCancel={() => {}}
    onConfirm={onConfirm}
  />
);

beforeEach(() => {
  window.localStorage.clear();
  resetDeleteForeverForTests();
  rememberSpaceBackend(R2, 'r2');
  rememberSpaceBackend(DRIVE, 'drive');
  vi.spyOn(spaceStorageApi, 'deletionEffect').mockResolvedValue({ leaving: [], standing: [] });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('the delete-forever tick', () => {
  it('is not offered in a Google space', () => {
    render(dialog(DRIVE));
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('is offered in an R2 space, unticked at first, with the soft button', () => {
    render(dialog(R2));
    expect(screen.getByRole('checkbox', { name: /./ })).toBeTruthy();
    const confirm = within(screen.getByRole('dialog')).getByRole('button', {
      name: translate('en', 'deleteItemsConfirm')
    });
    expect(confirm.className).toContain('ui-button--soft');
  });

  it('stays ticked in the next dialog and after a reload, and turns the button solid danger', async () => {
    const user = userEvent.setup();
    const first = render(dialog(R2));
    await user.click(screen.getByRole('checkbox'));
    const confirm = () =>
      within(screen.getByRole('dialog')).getByRole('button', {
        name: translate('en', 'deleteItemsConfirm')
      });
    expect(confirm().className).toContain('ui-button--solid');
    expect(confirm().className).toContain('ui-color-error');
    first.unmount();
    expect(window.localStorage.getItem('soty.delete-forever.v1')).toBe('true');

    // The next dialog, and a fresh page that only has the browser's memory.
    render(dialog(R2));
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(true);
    cleanup();
    resetDeleteForeverForTests();
    render(dialog(R2));
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(true);

    // Until the person clears it.
    await user.click(screen.getByRole('checkbox'));
    expect(window.localStorage.getItem('soty.delete-forever.v1')).toBe('false');
    expect(confirm().className).toContain('ui-button--soft');
  });

  it('confirms with what is ticked', async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    render(dialog(R2, onConfirm));
    await user.click(screen.getByRole('checkbox'));
    await vi.waitFor(() => expect(spaceStorageApi.deletionEffect).toHaveBeenCalled());
    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: translate('en', 'deleteItemsConfirm')
      })
    );
    expect(onConfirm).toHaveBeenCalledWith(true, { withCatalogs: ['item-1'], standing: [] });
  });
});
