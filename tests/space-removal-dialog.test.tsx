// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TeamApiError } from '../apps/web/src/api/team';
import { ToastProvider } from '../apps/web/src/components/toast';
import { SpaceRemovalDialog } from '../apps/web/src/team/lobby/SpaceRemovalDialog';
import { SpaceAccessContext } from '../apps/web/src/team/tariffs/useSpaceAccess';
import { TeamProvider } from '../apps/web/src/team/TeamContext';
import { SpaceRemovalSection } from '../apps/web/src/team/workspace/SpaceRemovalSection';
import { makeClient, makeTeam } from './team-space-fixtures';

beforeEach(() => localStorage.setItem('language', 'en'));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  localStorage.clear();
});

function removalClient(removed: string[]) {
  return makeClient({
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
      sharedLinks: 0,
      tariff: false,
      driveFolder: null,
      purgeAfter: '2026-12-31T12:00:00Z'
    }),
    deleteSpace: vi.fn().mockRejectedValue(new TeamApiError('DRIVE_UNAVAILABLE', true)),
    listRemovedSpaces: vi
      .fn()
      .mockResolvedValue(
        removed.map(id => ({ id, name: 'Media buyers', purgeAfter: '2026-12-31T12:00:00Z' }))
      )
  });
}

async function hold() {
  const button = await screen.findByRole('button', { name: 'Delete space' });
  button.focus();
  vi.useFakeTimers();
  fireEvent.keyDown(button, { key: ' ', code: 'Space' });
  await act(() => vi.advanceTimersByTimeAsync(5000));
}

async function holdDelete(removed: string[]) {
  const client = removalClient(removed);
  const onRemoved = vi.fn();
  render(
    <ToastProvider>
      <SpaceRemovalDialog
        space={makeTeam()}
        client={client}
        onClose={vi.fn()}
        onRemoved={onRemoved}
        onTransferred={vi.fn()}
      />
    </ToastProvider>
  );
  await hold();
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

it('asks anew what the person may open after a deletion from the settings', async () => {
  const space = makeTeam();
  const recheck = vi.fn().mockResolvedValue(undefined);
  const client = removalClient([]);
  vi.mocked(client.deleteSpace).mockReset().mockResolvedValue(true);
  render(
    <TeamProvider initialTeams={[space]} realtime={false}>
      <ToastProvider>
        <SpaceAccessContext.Provider value={{ access: null, status: 'ready', recheck }}>
          <SpaceRemovalSection teamId={space.id} client={client} />
        </SpaceAccessContext.Provider>
      </ToastProvider>
    </TeamProvider>
  );
  fireEvent.click(screen.getByRole('button', { name: 'Delete space…' }));
  await hold();
  expect(recheck).toHaveBeenCalledTimes(1);
});

it('keeps the list of what goes out of a paragraph, where HTML does not allow it', async () => {
  await holdDelete([]);
  const list = document.querySelector('[role=alertdialog] ul, [role=dialog] ul');
  expect(list).not.toBeNull();
  expect(list?.closest('p')).toBeNull();
});
