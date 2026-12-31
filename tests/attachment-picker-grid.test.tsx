// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TaskAttachmentPicker } from '../apps/web/src/team/tasks/TaskAttachmentPicker';

// Owner, 2026-12-04: looking for a creative to add to a launch, the picker showed only names —
// «немає оцієї плиткою». It offers the explorer's list or tiles, and a tile shows the picture.

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('language', 'en');
});
afterEach(cleanup);

const folder = {
  id: '11111111-1111-4111-8111-0000000000f1',
  providerId: 'drive-geo',
  name: 'Geo',
  teamId: 'team',
  kind: 'folder',
  parentFolderId: null
};
const clip = (index: number) => ({
  id: `11111111-1111-4111-8111-00000000000${index}`,
  name: `clip-${index}.mp4`,
  teamId: 'team',
  kind: 'file',
  category: 'video',
  parentFolderId: null
});

function renderPicker(onAdd = vi.fn()) {
  const client = {
    listMaterials: vi.fn(async () => [folder, clip(1), clip(2)]),
    attachTaskMaterials: vi.fn(),
    mintThumbnailSession: vi.fn(async () => ({
      token: 'session-token',
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      teamId: 'team',
      endpoint: 'https://files.example.invalid'
    })),
    thumbnailUrl: vi.fn((_session: unknown, id: string) => `https://files.example.invalid/${id}`)
  };
  const view = render(
    <TaskAttachmentPicker
      teamId="team"
      client={client as never}
      attachedMaterialIds={new Set([clip(2).id])}
      onAdd={onAdd}
      trigger={open => (
        <button type="button" onClick={open}>
          Open picker
        </button>
      )}
    />
  );
  return { client, view };
}

it('shows the folder as tiles with pictures, ticks a file and keeps the choice', async () => {
  const onAdd = vi.fn();
  const { client, view } = renderPicker(onAdd);
  fireEvent.click(screen.getByRole('button', { name: 'Open picker' }));
  await screen.findByRole('button', { name: /clip-1\.mp4/u });
  // A list first: nothing was chosen, and a list asks for no pictures.
  expect(document.querySelector('.team-task-picker-grid')).toBeNull();
  expect(client.mintThumbnailSession).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('radio', { name: 'Tiles' }));
  const grid = document.querySelector<HTMLElement>('.team-task-picker-grid')!;
  expect(grid).toBeTruthy();
  const tile = await within(grid).findByRole('button', { name: 'clip-1.mp4' });
  await vi.waitFor(() =>
    expect(tile.querySelector('img')?.getAttribute('src')).toContain(clip(1).id)
  );
  // A folder has no picture; a file already added is shown, not offered.
  expect(within(grid).getByRole('button', { name: 'Geo' }).querySelector('img')).toBeNull();
  expect(within(grid).getByRole('button', { name: 'clip-2.mp4' }).hasAttribute('disabled')).toBe(
    true
  );
  fireEvent.click(tile);
  expect(tile.getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(screen.getByRole('button', { name: /Add to task/u }));
  expect(onAdd).toHaveBeenCalledWith([expect.objectContaining({ id: clip(1).id })]);

  // The next opening is tiles again.
  view.unmount();
  renderPicker();
  fireEvent.click(screen.getByRole('button', { name: 'Open picker' }));
  await screen.findByRole('button', { name: 'clip-1.mp4' });
  expect(document.querySelector('.team-task-picker-grid')).toBeTruthy();
});

// Bug 1.8.2 (prod): in tiles, a click on a picture did not tick it and several could not be
// chosen. A tile press ticks and unticks exactly as a list row does, any number of them.
it('ticks several tiles by clicking, and unticks one by clicking it again', async () => {
  const onAdd = vi.fn();
  renderPicker(onAdd);
  fireEvent.click(screen.getByRole('button', { name: 'Open picker' }));
  await screen.findByRole('button', { name: /clip-1\.mp4/u });
  fireEvent.click(screen.getByRole('radio', { name: 'Tiles' }));
  const grid = document.querySelector<HTMLElement>('.team-task-picker-grid')!;
  const tile = await within(grid).findByRole('button', { name: 'clip-1.mp4' });
  const folderTile = within(grid).getByRole('button', { name: 'Geo' });
  fireEvent.click(tile);
  expect(tile.getAttribute('aria-pressed')).toBe('true');
  // The press on a tile never opens a folder or the picker's own menu.
  expect(folderTile.getAttribute('aria-pressed')).toBeNull();
  expect(grid.querySelectorAll('.is-checked')).toHaveLength(1);
  fireEvent.click(tile);
  expect(tile.getAttribute('aria-pressed')).toBe('false');
  fireEvent.click(tile);
  expect(screen.getByRole('button', { name: /Add to task/u })).toBeTruthy();
});

it('ticks a tile by a press on its caption, not only on its picture', async () => {
  renderPicker();
  fireEvent.click(screen.getByRole('button', { name: 'Open picker' }));
  await screen.findByRole('button', { name: /clip-1\.mp4/u });
  fireEvent.click(screen.getByRole('radio', { name: 'Tiles' }));
  const grid = document.querySelector<HTMLElement>('.team-task-picker-grid')!;
  const tile = await within(grid).findByRole('button', { name: 'clip-1.mp4' });
  fireEvent.click(grid.querySelector('.team-explorer-tile-name[title="clip-1.mp4"]')!);
  expect(tile.getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(grid.querySelector('.team-explorer-tile-name[title="clip-1.mp4"]')!);
  expect(tile.getAttribute('aria-pressed')).toBe('false');
});

it.each([
  ['a video in the Studio', true, 'video'],
  ['a video in a launch', false, 'video'],
  ['a picture in a launch', false, 'image']
] as const)('keeps the end of a long name apart: %s', async (_, showVideoDetails, category) => {
  const name = (take: number) =>
    `Турція ліки від болю в суглобах дідусь на кухні дубль ${take}.mp4`;
  const listMaterials = vi.fn(async () =>
    [1, 2].map(at => ({ ...clip(at), name: name(at), category }))
  );
  render(
    <TaskAttachmentPicker
      teamId="team"
      client={{ listMaterials, attachTaskMaterials: vi.fn() } as never}
      attachedMaterialIds={new Set()}
      onAdd={vi.fn()}
      showVideoDetails={showVideoDetails}
      trigger={open => (
        <button type="button" onClick={open}>
          Open picker
        </button>
      )}
    />
  );
  fireEvent.click(screen.getByRole('button', { name: 'Open picker' }));
  const drawn = () =>
    [...document.querySelectorAll('[title^="Турція"] [class$="-tail"]')].map(
      tail => [tail.parentElement!.textContent, tail.textContent] as const
    );
  await vi.waitFor(() => expect(drawn()).toHaveLength(2));
  const check = () =>
    drawn().forEach(([whole, tail], at) => {
      expect(whole).toBe(name(at + 1));
      expect(tail).toContain(`${at + 1}.mp4`);
    });
  check();
  fireEvent.click(screen.getByRole('radio', { name: 'Tiles' }));
  await vi.waitFor(() => expect(document.querySelector('.team-task-picker-grid')).toBeTruthy());
  await vi.waitFor(() => expect(drawn()).toHaveLength(2));
  check();
});
