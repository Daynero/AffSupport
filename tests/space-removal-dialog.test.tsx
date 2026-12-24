// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TeamApiError } from '../apps/web/src/api/team';
import { ToastProvider } from '../apps/web/src/components/toast';
import { SpaceRemovalDialog } from '../apps/web/src/team/lobby/SpaceRemovalDialog';
import { makeClient, makeTeam } from './team-space-fixtures';

beforeEach(() => localStorage.setItem('language', 'en'));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  localStorage.clear();
});

async function holdDelete(removed: string[]) {
  const space = makeTeam();
  const client = makeClient({
    getSpaceRemovalPreview: vi.fn().mockResolvedValue({
      role: 'owner',
      otherMembers: 0,
      pendingInvitations: 0,
      files: 1,
      catalogs: 0,
      tasks: 0,
      launches: 0,
      accounts: 0,
      storedVideos: 0,
      storedPictures: 0,
      tariff: false,
      driveFolder: null,
      purgeAfter: '2026-12-31T12:00:00Z'
    }),
    deleteSpace: vi.fn().mockRejectedValue(new TeamApiError('SERVICE_UNAVAILABLE', true)),
    listRemovedSpaces: vi
      .fn()
      .mockResolvedValue(
        removed.map(id => ({ id, name: 'Media buyers', purgeAfter: '2026-12-31T12:00:00Z' }))
      )
  });
  const onRemoved = vi.fn();
  render(
    <ToastProvider>
      <SpaceRemovalDialog
        space={space}
        client={client}
        onClose={vi.fn()}
        onRemoved={onRemoved}
        onTransferred={vi.fn()}
      />
    </ToastProvider>
  );
  const button = await screen.findByRole('button', { name: 'Delete space' });
  button.focus();
  vi.useFakeTimers();
  fireEvent.keyDown(button, { key: ' ', code: 'Space' });
  await act(() => vi.advanceTimersByTimeAsync(5000));
  expect(client.deleteSpace).toHaveBeenCalledTimes(1);
  return { onRemoved };
}

it('believes the list of deleted spaces when the answer to a deletion got lost', async () => {
  const { onRemoved } = await holdDelete([makeTeam().id]);
  expect(onRemoved).toHaveBeenCalledTimes(1);
});

it('says a deletion failed when the space is not among the deleted ones', async () => {
  const { onRemoved } = await holdDelete(['20000000-0000-4000-8000-000000000099']);
  expect(onRemoved).not.toHaveBeenCalled();
});
