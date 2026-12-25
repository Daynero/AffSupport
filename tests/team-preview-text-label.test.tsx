// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TeamMaterialRow } from '@video-compressor/shared';
import {
  MaterialPreview,
  type MaterialPreviewClient
} from '../apps/web/src/team/preview/MaterialPreview';
import { setPreviewNeighborsForTest } from '../apps/web/src/team/preview/previewNeighbors';
import { forgetPreviewPosters } from '../apps/web/src/team/preview/previewPoster';
import { previewSummary } from '../apps/web/src/team/explorer/rowKinds';

vi.mock('../apps/web/src/team/preview/PreviewActions', () => ({
  PreviewActions: () => null
}));

const TEAM_ID = '42000000-0000-4000-8000-000000000002';

function row(id: string, companionKind?: string): TeamMaterialRow {
  return {
    id,
    teamId: TEAM_ID,
    name: `${id}.txt`,
    kind: 'transcript',
    category: 'transcript',
    fileExtension: 'txt',
    companionKind,
    labels: []
  } as unknown as TeamMaterialRow;
}

function client(): MaterialPreviewClient {
  return {
    requestPreview: vi.fn().mockResolvedValue({
      kind: 'transcript',
      text: 'hello',
      ingestState: 'full',
      truncated: false,
      indexedBytes: 5,
      sourceVersion: null,
      allowedActions: ['download']
    }),
    openAgentArchive: vi.fn(),
    openAgentLanding: vi.fn(),
    closeAgentPreview: vi.fn().mockResolvedValue(undefined)
  };
}

function open(item: TeamMaterialRow) {
  const summary = previewSummary(item);
  render(
    <MaterialPreview
      teamId={TEAM_ID}
      material={{
        id: summary.id,
        name: summary.name,
        category: summary.category,
        fileExtension: summary.fileExtension,
        companionKind: summary.companionKind
      }}
      client={client()}
      onClose={vi.fn()}
    />
  );
}

afterEach(() => {
  cleanup();
  act(() => setPreviewNeighborsForTest(null));
  forgetPreviewPosters();
});

const header = () => document.querySelector('.team-preview-title small')?.textContent;

describe('the viewer names a text file as the tile does (090, FR-043)', () => {
  it('says "Text" for a text someone uploaded, opened from its tile', async () => {
    open(row('plain'));
    expect(header()).toBe('Text');
    expect(await screen.findByText('hello')).toBeTruthy();
  });

  it('says "Transcript" only for a text linked to its video', () => {
    open(row('made', 'transcript'));
    expect(header()).toBe('Transcript');
  });

  it('keeps the same word when the arrows step onto the file', async () => {
    const rows = [row('first', 'transcript'), row('plain'), row('made', 'transcript')];
    act(() =>
      setPreviewNeighborsForTest({
        teamId: TEAM_ID,
        rows,
        browseClient: {} as never,
        onChanged: vi.fn()
      })
    );
    open(rows[0]!);
    expect(header()).toBe('Transcript');
    fireEvent.click(screen.getByRole('button', { name: 'Next file' }));
    await screen.findByText('2 of 3');
    expect(header()).toBe('Text');
    fireEvent.click(screen.getByRole('button', { name: 'Next file' }));
    await screen.findByText('3 of 3');
    expect(header()).toBe('Transcript');
  });
});
