// @vitest-environment jsdom

import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  compressJobs,
  TeamCompressorDialog,
  type CompressPlan
} from '../apps/web/src/team/explorer/TeamCompressorDialog';
import { clearSpaceStorageCaches, rememberSpaceBackend } from '../apps/web/src/api/space-storage';

/*
 * «Перезаписати оригінал» in every space (owner, 2026-12-07). On Drive the result is a new
 * revision of the same file; in Soty storage the same file takes the result's bytes
 * (20261231100000) and keeps no older version — which the window says before Start.
 */

afterEach(() => {
  cleanup();
  clearSpaceStorageCaches();
});

function open(teamId: string, onRun = vi.fn()) {
  render(
    <TeamCompressorDialog
      teamId={teamId}
      items={[{ id: 'video-1', name: 'clip.mp4', folderId: 'folder-1' }]}
      client={{ listFolderTree: vi.fn() } as never}
      onRun={onRun}
      onClose={vi.fn()}
    />
  );
  return screen.getByRole('radio', { name: /Overwrite the original/u });
}

describe('replacing the original when compressing', () => {
  it('is offered in a space on Soty storage, says the old version is not kept, and runs', async () => {
    const team = '00000000-0000-4000-8000-000000000022';
    rememberSpaceBackend(team, 'r2');
    const onRun = vi.fn();
    const radio = open(team, onRun);
    expect(radio).toHaveProperty('disabled', false);
    // Nothing is said until it is chosen.
    expect(screen.queryByText(/old version is not kept/u)).toBeNull();
    await userEvent.click(radio);
    expect(screen.getByText(/old version is not kept/u)).toBeTruthy();
    // Said before the press: a catalog's video keeps its bytes (20261231400000).
    expect(screen.getByText(/used by a catalog is not replaced/u)).toBeTruthy();
    expect(screen.queryByText(/cannot replace a file yet/u)).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /Compress \(1\)/u }));
    const plan = onRun.mock.calls[0]![0] as CompressPlan;
    expect(plan.destination).toEqual({ kind: 'overwrite' });
    // The queue asks for a run over the file itself, under its own name and folder.
    expect(compressJobs(plan)).toEqual([
      expect.objectContaining({
        id: 'video-1',
        folderId: 'folder-1',
        tool: 'compressor',
        outputName: 'clip.mp4',
        versionOf: 'video-1'
      })
    ]);
  });

  it('is offered in a space on Google Drive, with the Drive hint', async () => {
    const team = '00000000-0000-4000-8000-000000000033';
    rememberSpaceBackend(team, 'drive');
    const radio = open(team);
    expect(radio).toHaveProperty('disabled', false);
    await userEvent.click(radio);
    expect(screen.getByText(/transcripts stay attached, the modified date updates/u)).toBeTruthy();
    expect(screen.queryByText(/old version is not kept/u)).toBeNull();
  });
});
