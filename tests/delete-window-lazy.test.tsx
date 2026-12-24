// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { rememberSpaceBackend, spaceStorageApi } from '../apps/web/src/api/space-storage';
import { ToastProvider } from '../apps/web/src/components/toast';
import type { TeamPermissions } from '@video-compressor/shared';
import type { MaterialActionsClient } from '../apps/web/src/team/catalog/material-actions-client';
import type { MaterialRef } from '../apps/web/src/team/materials/actions';
import { LazyDeleteItemsDialog } from '../apps/web/src/team/LazyDeleteItemsDialog';
import { MaterialSurface } from './support/material-surface';

/*
 * The delete window is a chunk of its own, off the space's first screen. It is fetched when a
 * file's menu opens, so the press on «Видалити» finds it there.
 */
const R2 = '11111111-1111-4111-8111-1111111111d1';
const CLIP: MaterialRef = {
  id: '22222222-2222-4222-8222-2222222222d2',
  teamId: R2,
  name: 'clip.mp4',
  kind: 'file',
  category: 'other',
  sizeBytes: 1024,
  fileExtension: null
};
const loads = vi.hoisted(() => ({ window: 0 }));
vi.mock('../apps/web/src/team/DeleteItemsDialog', async original => {
  loads.window += 1;
  return original();
});

beforeEach(() => {
  rememberSpaceBackend(R2, 'r2');
  vi.spyOn(spaceStorageApi, 'deletionEffect').mockResolvedValue({ leaving: [], standing: [] });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('is fetched by the open menu, and then drawn in the same frame as the press', async () => {
  render(
    <ToastProvider>
      <MaterialSurface
        teamId={R2}
        material={CLIP}
        permissions={{ view: true, delete: true } as TeamPermissions}
        client={{} as MaterialActionsClient}
      />
    </ToastProvider>
  );
  expect(loads.window).toBe(0);
  await userEvent.click(screen.getByRole('button', { name: 'Actions for clip.mp4' }));
  await waitFor(() => expect(loads.window).toBe(1));
  // The mock counts the start of the load; one turn later the component is in.
  await new Promise(resolve => setTimeout(resolve, 50));

  render(
    <LazyDeleteItemsDialog
      teamId={R2}
      ids={[CLIP.id]}
      names={[CLIP.name]}
      onCancel={() => {}}
      onConfirm={() => {}}
    />
  );
  expect(screen.getByText('Delete “clip.mp4”?')).toBeTruthy();
});
