// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TeamProvider } from '../apps/web/src/team/TeamContext';
import { TeamSpace } from '../apps/web/src/team/TeamSpace';
import { resetNotFoundNotice } from '../apps/web/src/team/notFoundNotice';
import { makeClient, makeTeam } from './team-space-fixtures';
import '../apps/web/src/team/workspace/WorkspaceShell';

/**
 * 092: a link to a folder or file that is gone says so once and rewrites the address — a
 * replacement, never an entry. The explorer is stubbed: it only reports what it found.
 */
vi.mock('../apps/web/src/team/explorer/ExplorerShell', () => ({
  ExplorerShell: (props: { onNotFound?: (kind: 'folder' | 'file') => void }) => (
    <div>
      <button onClick={() => props.onNotFound?.('folder')}>report folder</button>
      <button onClick={() => props.onNotFound?.('file')}>report file</button>
    </div>
  )
}));

const STORAGE_KEY = 'wishly.active-team.v1';

beforeEach(() => {
  resetNotFoundNotice();
  document.documentElement.lang = 'en';
  window.localStorage.setItem('wishly-language', 'en');
});
afterEach(() => {
  cleanup();
  localStorage.clear();
});

async function enter(search: string) {
  const team = makeTeam();
  const client = makeClient({
    listTeams: vi.fn().mockResolvedValue([team]),
    listMaterials: vi.fn().mockResolvedValue([])
  });
  localStorage.setItem(STORAGE_KEY, team.id);
  window.history.replaceState(null, '', `/team/${team.id}${search}`);
  render(
    <TeamProvider realtime={false}>
      <TeamSpace client={client} directAddMode="disabled" />
    </TeamProvider>
  );
  await screen.findByRole('heading', { name: 'Media buyers' });
  return { team, user: userEvent.setup() };
}

describe('a folder or file that is gone', () => {
  it('sends a missing folder to the space root, by replacement', async () => {
    const { team, user } = await enter('?folder=f1&item=m1&open=1');
    const before = window.history.length;
    await user.click(await screen.findByRole('button', { name: 'report folder' }));
    await waitFor(() => expect(window.location.search).toBe(''));
    expect(window.location.pathname).toBe(`/team/${team.id}`);
    expect(window.history.length).toBe(before);
    expect(screen.getAllByText(/folder not found|не знайдено/i).length).toBeGreaterThan(0);
  });

  it('keeps the folder when only the file is gone', async () => {
    await enter('?folder=f1&item=m1&open=1');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'report file' }));
    await waitFor(() => expect(window.location.search).toBe('?folder=f1'));
    expect(screen.getAllByText(/file not found|не знайдено/i).length).toBeGreaterThan(0);
  });
});
