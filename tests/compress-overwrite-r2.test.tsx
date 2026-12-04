// @vitest-environment jsdom

import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TeamCompressorDialog } from '../apps/web/src/team/explorer/TeamCompressorDialog';
import { clearSpaceStorageCaches, rememberSpaceBackend } from '../apps/web/src/api/space-storage';

/*
 * Soty storage keeps no versions of a file yet, and the server refuses a compressed copy that
 * replaces its original (owner, 2026-12-04: two red toasts and nothing compressed). The
 * window says so before Start instead.
 */

afterEach(() => {
  cleanup();
  clearSpaceStorageCaches();
});

function open(teamId: string) {
  render(
    <TeamCompressorDialog
      teamId={teamId}
      items={[{ id: 'video-1', name: 'clip.mp4', folderId: null }]}
      client={{ listFolderTree: vi.fn() } as never}
      onRun={vi.fn()}
      onClose={vi.fn()}
    />
  );
  return screen.getByRole('radio', { name: /Overwrite the original/u });
}

describe('replacing the original when compressing', () => {
  it('is not offered in a space on Soty storage, and says why', () => {
    const team = '00000000-0000-4000-8000-000000000022';
    rememberSpaceBackend(team, 'r2');
    expect(open(team)).toHaveProperty('disabled', true);
    expect(screen.getByText(/cannot replace a file yet/u)).toBeTruthy();
  });

  it('is offered in a space on Google Drive', () => {
    const team = '00000000-0000-4000-8000-000000000033';
    rememberSpaceBackend(team, 'drive');
    expect(open(team)).toHaveProperty('disabled', false);
  });
});
