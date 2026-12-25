// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { TeamFolderNode } from '@video-compressor/shared';
import { ToastProvider } from '../apps/web/src/components/toast';
import { FolderPicker } from '../apps/web/src/team/catalog/FolderPicker';

/**
 * 090, FR-034: «Перемістити…» opens on the folder the item lies in, marks it as the current one
 * and does not offer it as a destination.
 */

const TEAM_ID = '46000000-0000-4000-8000-000000000001';
const node = (id: string, parent: string | null, name: string): TeamFolderNode => ({
  id: `m-${id}`,
  driveFileId: id,
  parentFolderId: parent,
  selectionId: null,
  name,
  indexedAt: null,
  childFolderCount: 0,
  childFileCount: 0,
  thumbnailReadyCount: 0
});
const tree = [node('a', null, 'Campaigns'), node('b', 'a', 'Spring'), node('c', 'b', 'Final')];

const client = {
  listMaterials: vi.fn().mockResolvedValue([]),
  listFolderTree: vi.fn().mockResolvedValue(tree)
};

beforeEach(() => localStorage.setItem('language', 'en'));
afterEach(() => {
  cleanup();
  localStorage.clear();
});

const open = (extra: Partial<React.ComponentProps<typeof FolderPicker>> = {}) =>
  render(
    <ToastProvider>
      <FolderPicker
        teamId={TEAM_ID}
        client={client}
        title="Move to…"
        onSelect={vi.fn()}
        onClose={vi.fn()}
        {...extra}
      />
    </ToastProvider>
  );

it('opens on the folder the item lies in, which is the current one and cannot be chosen', async () => {
  open({ startFolderId: 'b', currentFolderId: 'b' });
  const choose = (await screen.findByRole('button', {
    name: /Select “Spring”/
  })) as HTMLButtonElement;
  const trail = document.querySelector('.team-folder-picker-trail');
  expect(trail?.textContent).toContain('Campaigns');
  expect(screen.getByText('Current')).toBeTruthy();
  expect(choose.disabled).toBe(true);
});

it('opens at the root as before when no start folder is given', async () => {
  open();
  const choose = (await screen.findByRole('button', {
    name: 'Select the space root'
  })) as HTMLButtonElement;
  expect(choose.disabled).toBe(false);
  expect(screen.queryByText('Current')).toBeNull();
});

it('offers «New folder» only when asked', async () => {
  open();
  await screen.findByRole('button', { name: 'Select the space root' });
  expect(screen.queryByRole('button', { name: 'New folder' })).toBeNull();
  cleanup();
  open({ allowCreate: true });
  await userEvent.click(await screen.findByRole('button', { name: 'New folder' }));
  expect(screen.getByRole('textbox', { name: 'Folder name' })).toBeTruthy();
});
