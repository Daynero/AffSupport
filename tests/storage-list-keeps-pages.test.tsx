// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import type { SpaceStorageItem } from '@video-compressor/shared';
import {
  StorageItemsList,
  type StorageItemsClient
} from '../apps/web/src/team/storage/StorageItemsList';
import { translate } from '../apps/web/src/i18n';

afterEach(() => cleanup());

const row = (index: number): SpaceStorageItem => ({
  kind: 'file',
  id: `92000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
  name: `Clip ${index}.mp4`,
  bytes: 1000n,
  sharedBytes: 0n,
  freedBytes: 0n,
  authorId: null,
  authorName: 'Owner',
  at: '2026-12-30T10:00:00Z',
  parentFolderId: null,
  materialKind: 'video',
  mimeType: 'video/mp4',
  trashed: true
});

it('a list opened further keeps its length when it is read again', async () => {
  let rows = Array.from({ length: 130 }, (_, at) => row(at + 1));
  const client = {
    storageItems: vi.fn(async ({ cursor, limit = 50 }) => {
      const from = Number(cursor ?? 0);
      return {
        category: 'trash' as const,
        items: rows.slice(from, from + limit),
        total: rows.length,
        nextCursor: from + limit < rows.length ? String(from + limit) : null
      };
    }),
    mutate: vi.fn(async () => ({})),
    emptyTrash: vi.fn(async () => ({}))
  } satisfies StorageItemsClient;
  const view = (revision: number) => (
    <StorageItemsList
      teamId="92000000-0000-4000-8000-0000000000a1"
      category="trash"
      revision={revision}
      client={client}
    />
  );
  const { rerender } = render(view(0));
  const count = () => screen.getByTestId('space-storage-rows').children.length;
  await screen.findByText('Clip 1.mp4');
  await userEvent.click(
    screen.getByRole('button', { name: translate('en', 'spaceStorageAll', { count: 130 }) })
  );
  await waitFor(() => expect(count()).toBe(50));
  await userEvent.click(screen.getByRole('button', { name: translate('en', 'spaceStorageMore') }));
  await waitFor(() => expect(count()).toBe(100));
  // A video and its catalog were erased: both rows go, the rest stays where it was.
  rows = rows.filter((_, at) => at !== 69 && at !== 70);
  rerender(view(1));
  await waitFor(() => expect(screen.queryByText('Clip 70.mp4')).toBeNull());
  expect(screen.queryByText('Clip 71.mp4')).toBeNull();
  expect(count()).toBe(100);
});
