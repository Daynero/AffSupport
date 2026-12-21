// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TeamMaterialRow } from '@video-compressor/shared';
import { PreviewActions } from '../apps/web/src/team/preview/PreviewActions';

/**
 * 090, FR-003: the viewer's «…» holds the two ways to a task in one «To a task ▸» row, as every other
 * menu does — not a bare «Add to task…».
 */
const createTask = vi.hoisted(() => vi.fn());
const addToTask = vi.hoisted(() => vi.fn());

vi.mock('../apps/web/src/team/TeamContext', () => ({
  useTeam: () => ({
    teams: [
      {
        id: 't1',
        role: 'owner',
        storageBackend: 'r2',
        connectionState: 'connected',
        permissions: {
          view: true,
          download: true,
          upload: true,
          edit: true,
          delete: true,
          process: true,
          manage_members: true,
          manage_metadata: true
        }
      }
    ],
    activeTeam: 't1'
  })
}));
vi.mock('../apps/web/src/AgentContext', () => ({
  useOptionalAgent: () => null,
  useOptionalAgentStatus: () => null
}));
vi.mock('../apps/web/src/team/materials/MaterialActionHost', () => ({
  useMaterialActionHost: () => ({ handlers: {}, dialogs: null })
}));
vi.mock('../apps/web/src/team/tasks/AddToTask', () => ({
  useOptionalAddToTask: () => addToTask
}));
vi.mock('../apps/web/src/team/tasks/useCreateTaskFromMaterial', () => ({
  useCreateTaskFromMaterial: () => createTask
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const row = {
  id: 'm1',
  teamId: 't1',
  name: 'clip.mp4',
  kind: 'video',
  category: 'video',
  fileExtension: 'mp4',
  parentFolderId: null
} as unknown as TeamMaterialRow;

describe('the viewer’s menu', () => {
  it('folds the ways to a task into one row with a submenu, and both ways work', async () => {
    const user = userEvent.setup();
    render(
      <PreviewActions
        teamId="t1"
        row={row}
        browseClient={{} as never}
        onChanged={vi.fn()}
        onGone={vi.fn()}
      />
    );
    await user.click(screen.getByRole('button', { name: /clip\.mp4/ }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).queryByRole('menuitem', { name: 'Add to task…' })).toBeNull();
    const fold = within(menu).getByRole('menuitem', { name: 'To a task' });
    await user.click(fold);
    const next = await screen.findByRole('menuitem', { name: 'New task' });
    expect(screen.getByRole('menuitem', { name: 'Existing task…' })).toBeTruthy();
    await user.click(next);
    await waitFor(() => expect(createTask).toHaveBeenCalledWith({ id: 'm1', name: 'clip.mp4' }));
    expect(addToTask).not.toHaveBeenCalled();
  });
});
