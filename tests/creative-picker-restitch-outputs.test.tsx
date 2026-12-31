// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { TaskAttachmentPicker } from '../apps/web/src/team/tasks/TaskAttachmentPicker';

// Owner, 2026-12-07: searching «BD» in «Обрати креативи» offered «BD_6 restitched 1.mp4», a file
// Soty itself made. Results of re-stitching are not creatives.

afterEach(cleanup);

const file = (id: string, name: string) => ({
  id,
  name,
  teamId: 'team',
  kind: 'file',
  category: 'video',
  parentFolderId: null
});

it('hides re-stitch outputs and the Restitched folder, in a folder and in a search', async () => {
  const original = file('a', 'BD_6.mp4');
  const output = file('b', 'BD_6 restitched 1.mp4');
  const folder = {
    id: 'f',
    name: 'Restitched',
    teamId: 'team',
    kind: 'folder',
    parentFolderId: null
  };
  const client = {
    listMaterials: vi.fn(async () => [folder, original, output]),
    searchCatalog: vi.fn(async () => ({ items: [original, output], total: 2 })),
    listRestitchOutputs: vi.fn(async () => new Set(['b']))
  };
  render(
    <TaskAttachmentPicker
      teamId="team"
      client={client as never}
      attachedMaterialIds={new Set()}
      onAdd={vi.fn()}
      hideRestitchOutputs
      trigger={open => (
        <button type="button" onClick={open}>
          Open picker
        </button>
      )}
    />
  );
  fireEvent.click(screen.getByRole('button', { name: 'Open picker' }));
  await screen.findByRole('button', { name: /^BD_6\.mp4/ });
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: /^BD_6 restitched 1\.mp4/ })).toBeNull()
  );
  expect(screen.queryByText('Restitched')).toBeNull();
  fireEvent.change(await screen.findByRole('searchbox'), { target: { value: 'BD' } });
  await screen.findByRole('button', { name: /^BD_6\.mp4/ }, { timeout: 2000 });
  expect(screen.queryByRole('button', { name: /^BD_6 restitched 1\.mp4/ })).toBeNull();
});
