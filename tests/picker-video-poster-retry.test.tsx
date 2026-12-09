// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const kept = vi.hoisted(() => ({ forgotten: 0, canForget: true }));
vi.mock('../apps/web/src/api/space-storage', async importActual => ({
  ...(await importActual<typeof import('../apps/web/src/api/space-storage')>()),
  isR2Space: () => true,
  spaceMaterialOf: () => ({ contentId: 'a'.repeat(43), thumbnailReady: true })
}));
vi.mock('../apps/web/src/team/storage/spaceMediaUrls', async importActual => ({
  ...(await importActual<typeof import('../apps/web/src/team/storage/spaceMediaUrls')>()),
  forgetSpaceMediaUrl: () => {
    if (!kept.canForget) return false;
    kept.forgotten += 1;
    return true;
  }
}));
vi.mock('../apps/web/src/team/explorer/r2ResultPictures', () => ({
  useR2ResultFacts: () => 0,
  r2ResultPicture: () => null
}));
import { TaskAttachmentPicker } from '../apps/web/src/team/tasks/TaskAttachmentPicker';

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('language', 'en');
  kept.forgotten = 0;
  kept.canForget = true;
});
afterEach(cleanup);

const clip = {
  id: '11111111-1111-4111-8111-000000000001',
  name: 'clip-1.mp4',
  teamId: 'team',
  kind: 'file',
  category: 'video',
  parentFolderId: null
};

function renderPicker() {
  const client = {
    listMaterials: vi.fn(async () => [clip]),
    attachTaskMaterials: vi.fn(),
    mintThumbnailSession: vi.fn(async () => ({
      token: 'session-token',
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      teamId: 'team',
      endpoint: 'https://files.example.invalid'
    })),
    // A fresh address after the kept one was forgotten, as the real builder gives.
    thumbnailUrl: vi.fn(
      (_session: unknown, id: string) => `https://files.example.invalid/${id}?try=${kept.forgotten}`
    )
  };
  render(
    <TaskAttachmentPicker
      teamId="team"
      client={client as never}
      attachedMaterialIds={new Set()}
      onAdd={vi.fn()}
      trigger={open => (
        <button type="button" onClick={open}>
          Open picker
        </button>
      )}
    />
  );
}

async function openTiles() {
  fireEvent.click(screen.getByRole('button', { name: 'Open picker' }));
  await screen.findByRole('button', { name: /clip-1\.mp4/u });
  fireEvent.click(screen.getByRole('radio', { name: 'Tiles' }));
  const grid = document.querySelector<HTMLElement>('.team-task-picker-grid')!;
  return within(grid).findByRole('button', { name: 'clip-1.mp4' });
}

it('asks once more under a fresh address when a video tile is refused, then keeps the glyph', async () => {
  renderPicker();
  const tile = await openTiles();
  await vi.waitFor(() => expect(tile.querySelector('img')?.getAttribute('src')).toContain('try=0'));
  fireEvent.error(tile.querySelector('img')!);
  await vi.waitFor(() => expect(tile.querySelector('img')?.getAttribute('src')).toContain('try=1'));
  // Nothing left to forget: the second refusal is final.
  kept.canForget = false;
  fireEvent.error(tile.querySelector('img')!);
  await vi.waitFor(() => expect(tile.querySelector('img')).toBeNull());
});
