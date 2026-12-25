// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DeleteItemsDialog } from '../apps/web/src/team/DeleteItemsDialog';
import { resetDeleteForeverForTests } from '../apps/web/src/team/deleteForeverPreference';
import { rememberSpaceBackend, spaceStorageApi } from '../apps/web/src/api/space-storage';
import { deleteItemsManyTitleKey, translate } from '../apps/web/src/i18n';

/**
 * The question before a deletion (090, FR-011): «Скасувати» on the left, «Видалити» on the
 * right, the focus on «Скасувати», the «назавжди» tick never the first thing under the keyboard,
 * and a title that counts in the right form.
 */
const R2 = '11111111-1111-4111-8111-111111111111';

beforeEach(() => {
  window.localStorage.clear();
  resetDeleteForeverForTests();
  rememberSpaceBackend(R2, 'r2');
  vi.spyOn(spaceStorageApi, 'deletionEffect').mockResolvedValue({ leaving: [], standing: [] });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const open = (names: string[], onConfirm = vi.fn(), onCancel = vi.fn()) =>
  render(
    <DeleteItemsDialog
      teamId={R2}
      ids={names.map((_, index) => `item-${index}`)}
      names={names}
      onCancel={onCancel}
      onConfirm={onConfirm}
    />
  );

describe('the delete dialog', () => {
  it('puts Cancel before Delete and opens with the focus on Cancel, not on the tick', async () => {
    open(['a.mp4']);
    const dialog = screen.getByRole('dialog');
    const cancel = within(dialog).getByRole('button', { name: translate('en', 'teamCancel') });
    const remove = within(dialog).getByRole('button', {
      name: translate('en', 'deleteItemsConfirm')
    });
    // Document order is the left-to-right order of the footer.
    expect(cancel.compareDocumentPosition(remove) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await vi.waitFor(() => expect(document.activeElement).toBe(cancel));
    expect(document.activeElement).not.toBe(screen.getByRole('checkbox'));
  });

  it('keeps the files when Enter is pressed at once, and deletes only on the second button', async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    open(['a.mp4'], onConfirm, onCancel);
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole('button', { name: translate('en', 'teamCancel') })
      )
    );
    await user.keyboard('{Enter}');
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('confirms with the tick as it stands', async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    open(['a.mp4'], onConfirm);
    await user.click(screen.getByRole('checkbox'));
    await vi.waitFor(() => expect(spaceStorageApi.deletionEffect).toHaveBeenCalled());
    await user.click(screen.getByRole('button', { name: translate('en', 'deleteItemsConfirm') }));
    // A delete for good waits for the names, then says which catalogs were shown.
    expect(onConfirm).toHaveBeenCalledWith(true, { withCatalogs: ['item-0'], standing: [] });
  });

  it('names one item and counts several', () => {
    const one = open(['a.mp4']);
    expect(screen.getByRole('heading').textContent).toBe(
      translate('en', 'deleteItemsTitle', { name: 'a.mp4' })
    );
    one.unmount();
    open(['a', 'b', 'c']);
    expect(screen.getByRole('heading').textContent).toBe('Delete 3 items?');
  });

  it('declines the count in Ukrainian: 21 елемент, 3 елементи, 5 елементів', () => {
    for (const [count, title] of [
      [21, 'Видалити 21 елемент?'],
      [3, 'Видалити 3 елементи?'],
      [5, 'Видалити 5 елементів?']
    ] as const) {
      expect(translate('uk', deleteItemsManyTitleKey('uk', count), { count })).toBe(title);
    }
  });
});

describe('«Delete» pressed before the names of what goes along have come', () => {
  const effect = (leaving: { id: string; name: string }[]) => ({ leaving, standing: [] });

  function pressEarly() {
    let answer!: (value: ReturnType<typeof effect>) => void;
    vi.mocked(spaceStorageApi.deletionEffect).mockReturnValue(
      new Promise(resolve => {
        answer = resolve;
      })
    );
    const onConfirm = vi.fn();
    open(['a.mp4'], onConfirm);
    const button = () =>
      screen.getByRole('button', { name: translate('en', 'deleteItemsConfirm') });
    return { onConfirm, button, answer: (value: ReturnType<typeof effect>) => answer(value) };
  }

  it('shows a catalog that turns out to go, and deletes only on a second press', async () => {
    const user = userEvent.setup();
    const dialog = pressEarly();
    await vi.waitFor(() => expect(spaceStorageApi.deletionEffect).toHaveBeenCalled());
    await user.click(dialog.button());
    expect(dialog.onConfirm).not.toHaveBeenCalled();
    dialog.answer(effect([{ id: 'c1', name: 'TR 1' }]));
    expect(await screen.findByText(/TR 1/u)).toBeTruthy();
    expect(dialog.onConfirm).not.toHaveBeenCalled();
    await user.click(dialog.button());
    expect(dialog.onConfirm).toHaveBeenCalledWith(false, {
      withCatalogs: ['c1', 'item-0'],
      standing: []
    });
  });

  it('goes through as pressed when nothing goes along', async () => {
    const user = userEvent.setup();
    const dialog = pressEarly();
    await vi.waitFor(() => expect(spaceStorageApi.deletionEffect).toHaveBeenCalled());
    await user.click(dialog.button());
    dialog.answer(effect([]));
    await vi.waitFor(() => expect(dialog.onConfirm).toHaveBeenCalledTimes(1));
  });

  it('forgets the press when the tick is set and taken off again', async () => {
    const user = userEvent.setup();
    const dialog = pressEarly();
    await vi.waitFor(() => expect(spaceStorageApi.deletionEffect).toHaveBeenCalled());
    await user.click(dialog.button());
    await user.click(screen.getByRole('checkbox'));
    await user.click(screen.getByRole('checkbox'));
    // The names are in when this is over: the press below acts at once instead of waiting.
    await act(async () => dialog.answer(effect([])));
    expect(dialog.onConfirm).not.toHaveBeenCalled();
    await user.click(dialog.button());
    expect(dialog.onConfirm).toHaveBeenCalledTimes(1);
  });

  it('does not wait past two seconds for an answer', async () => {
    const user = userEvent.setup();
    const dialog = pressEarly();
    await user.click(dialog.button());
    expect(dialog.onConfirm).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(dialog.onConfirm).toHaveBeenCalledTimes(1), { timeout: 4_000 });
  });
});
