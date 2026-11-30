// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setPrivateCacheScope } from '../apps/web/src/team/private-cache-scope';
import { ToastProvider } from '../apps/web/src/components/toast';
import { TrashView, type TrashViewClient } from '../apps/web/src/team/catalog/TrashView';
import { rememberSpaceBackend } from '../apps/web/src/api/space-storage';
import { translate } from '../apps/web/src/i18n';

/**
 * 057 beta acceptance 2026-11-28: the trash of an R2 space said «These files are in the Google
 * Drive trash, Drive decides…» and offered no way to empty it. It is Soty's own 30-day trash
 * (FR-048), and «Empty trash» frees the space at once where the trash is shown.
 */
const R2 = '57000000-0000-4000-8000-0000000000a1';
const DRIVE = '57000000-0000-4000-8000-0000000000a2';

beforeEach(() => setPrivateCacheScope('57000000-0000-4000-8000-0000000000a9', 'trash-owner'));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  setPrivateCacheScope(null, 'trash-ended');
});

function client(): TrashViewClient & { emptyTrash: ReturnType<typeof vi.fn> } {
  return {
    listTrashedMaterials: vi
      .fn()
      .mockResolvedValueOnce([
        {
          id: '57000000-0000-4000-8000-0000000000b1',
          name: 'old.mp4',
          kind: 'file' as const,
          trashedAt: '2026-11-20T10:00:00.000Z',
          parentPathHint: 'Root'
        }
      ])
      .mockResolvedValue([]),
    restoreMaterial: vi.fn(),
    emptyTrash: vi.fn().mockResolvedValue({ deleted: 1 })
  };
}

describe('the trash of a space on Soty storage', () => {
  it('says it is Soty that keeps it for 30 days, and empties it after a confirmation', async () => {
    rememberSpaceBackend(R2, 'r2');
    const api = client();
    render(
      <ToastProvider>
        <TrashView teamId={R2} client={api} />
      </ToastProvider>
    );
    expect(await screen.findByText('old.mp4')).toBeTruthy();
    expect(screen.queryByText(/Google Drive/)).toBeNull();
    expect(screen.getByText(translate('en', 'teamTrashRetentionNoteR2'))).toBeTruthy();
    await userEvent.click(
      screen.getByRole('button', { name: translate('en', 'spaceStorageEmptyTrash') })
    );
    expect(api.emptyTrash).not.toHaveBeenCalled();
    const buttons = await screen.findAllByRole('button', {
      name: translate('en', 'spaceStorageEmptyTrash')
    });
    await userEvent.click(buttons.at(-1)!);
    await waitFor(() => expect(api.emptyTrash).toHaveBeenCalledWith(R2));
    await waitFor(() => expect(screen.queryByText('old.mp4')).toBeNull());
  });
});

describe('the trash of a Drive space', () => {
  it('keeps the Drive note and offers no emptying', async () => {
    rememberSpaceBackend(DRIVE, 'drive');
    const api = client();
    render(
      <ToastProvider>
        <TrashView teamId={DRIVE} client={api} />
      </ToastProvider>
    );
    expect(await screen.findByText('old.mp4')).toBeTruthy();
    expect(screen.getByText(/Google Drive trash/)).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: translate('en', 'spaceStorageEmptyTrash') })
    ).toBeNull();
  });
});
