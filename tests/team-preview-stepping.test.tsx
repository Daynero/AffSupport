// @vitest-environment jsdom
import React from 'react';
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TeamMaterialRow } from '@video-compressor/shared';
import {
  MaterialPreview,
  type MaterialPreviewClient
} from '../apps/web/src/team/preview/MaterialPreview';
import {
  setPreviewNeighborsForTest,
  usePreviewNeighbors,
  usePublishPreviewNeighbors
} from '../apps/web/src/team/preview/previewNeighbors';
import { forgetPreviewPosters } from '../apps/web/src/team/preview/previewPoster';

// The header's «…» is the registry's list, covered by the registry and surface tests; here it is
// only a door through which the test says "this file was trashed".
const gone = vi.hoisted(() => ({ fire: () => undefined as void }));
vi.mock('../apps/web/src/team/preview/PreviewActions', () => ({
  PreviewActions: ({ row, onGone }: { row: { id: string }; onGone: () => void }) => {
    gone.fire = onGone;
    return <div data-testid="header-actions">{row.id}</div>;
  }
}));

const TEAM_ID = '42000000-0000-4000-8000-000000000001';

function row(id: string, kind: TeamMaterialRow['kind'] = 'image'): TeamMaterialRow {
  return {
    id,
    teamId: TEAM_ID,
    name: `${id}.png`,
    kind,
    category: kind === 'folder' ? null : 'image',
    fileExtension: 'png',
    labels: []
  } as unknown as TeamMaterialRow;
}

function publish(rows: TeamMaterialRow[], onStepped?: (id: string) => void) {
  act(() => {
    setPreviewNeighborsForTest({
      teamId: TEAM_ID,
      rows: rows.filter(item => item.kind !== 'folder'),
      browseClient: {} as never,
      onChanged: vi.fn(),
      onStepped
    });
  });
}

function client(): MaterialPreviewClient {
  return {
    requestPreview: vi.fn().mockResolvedValue({
      kind: 'media',
      rangeUrl: 'https://project.supabase.co/range?grant=opaque',
      mimeType: 'image/png',
      expiresAt: '2026-08-01T12:05:00.000Z'
    }),
    openAgentArchive: vi.fn(),
    openAgentLanding: vi.fn(),
    closeAgentPreview: vi.fn().mockResolvedValue(undefined)
  };
}

function open(id: string, onClose = vi.fn()) {
  const previewClient = client();
  render(
    <MaterialPreview
      teamId={TEAM_ID}
      material={{ id, name: `${id}.png`, category: 'image', fileExtension: 'png' }}
      client={previewClient}
      onClose={onClose}
    />
  );
  return { previewClient, onClose };
}

afterEach(() => {
  cleanup();
  act(() => setPreviewNeighborsForTest(null));
  vi.restoreAllMocks();
  forgetPreviewPosters();
});

describe('the viewer between files of a folder (090, FR-035)', () => {
  it('shows no stepper and no actions when no folder is published', () => {
    open('b');
    expect(screen.queryByText('2 of 3')).toBeNull();
    expect(screen.queryByTestId('header-actions')).toBeNull();
  });

  it('counts files only, in screen order, and steps with the buttons', async () => {
    publish([row('a'), row('folder-x', 'folder'), row('b'), row('c')]);
    const { previewClient } = open('b');
    expect(screen.getByText('2 of 3')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Next file' }));
    expect(await screen.findByText('3 of 3')).toBeTruthy();
    await waitFor(() =>
      expect(previewClient.requestPreview).toHaveBeenLastCalledWith(TEAM_ID, 'c', 'media')
    );
    expect(screen.getByRole('heading', { name: 'c.png' })).toBeTruthy();
  });

  it('tells the explorer which file it stepped to, so the address follows', async () => {
    const stepped = vi.fn();
    publish([row('a'), row('b'), row('c')], stepped);
    open('b');
    fireEvent.click(screen.getByRole('button', { name: 'Next file' }));
    expect(stepped).toHaveBeenLastCalledWith('c');
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'ArrowLeft' });
    expect(stepped).toHaveBeenLastCalledWith('b');
    expect(stepped).toHaveBeenCalledTimes(2);
  });

  it('disables the arrow at each end', () => {
    publish([row('a'), row('b')]);
    open('a');
    expect(screen.getByRole('button', { name: 'Previous file' }).hasAttribute('disabled')).toBe(
      true
    );
    expect(screen.getByRole('button', { name: 'Next file' }).hasAttribute('disabled')).toBe(false);
  });

  it('steps with ←/→ from the dialog, but leaves them to the video player and to fields', async () => {
    publish([row('a'), row('b'), row('c')]);
    open('b');
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'ArrowRight' });
    expect(await screen.findByText('3 of 3')).toBeTruthy();

    // On the player the arrows seek: the viewer does not move.
    const video = document.createElement('video');
    screen.getByRole('dialog').appendChild(video);
    fireEvent.keyDown(video, { key: 'ArrowLeft' });
    expect(screen.getByText('3 of 3')).toBeTruthy();

    const field = document.createElement('input');
    screen.getByRole('dialog').appendChild(field);
    fireEvent.keyDown(field, { key: 'ArrowLeft' });
    expect(screen.getByText('3 of 3')).toBeTruthy();

    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'ArrowLeft' });
    expect(await screen.findByText('2 of 3')).toBeTruthy();
  });

  it('does not step with an arrow pressed inside another dialog over the viewer', () => {
    publish([row('a'), row('b'), row('c')]);
    open('b');
    const other = document.createElement('div');
    other.setAttribute('role', 'dialog');
    document.body.appendChild(other);
    fireEvent.keyDown(other, { key: 'ArrowRight' });
    expect(screen.getByText('2 of 3')).toBeTruthy();
    other.remove();
  });

  it('moves on to the next file when the one shown is trashed, and out when none is left', async () => {
    const rows = [row('a'), row('b'), row('c')];
    publish(rows);
    const { onClose } = open('b');
    act(() => gone.fire());
    // Still listed: nothing is decided until the explorer has read its page again.
    expect(screen.getByText('2 of 3')).toBeTruthy();
    publish([rows[0]!, rows[2]!]);
    expect(await screen.findByText('2 of 2')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'c.png' })).toBeTruthy();

    act(() => gone.fire());
    publish([rows[0]!]);
    expect(await screen.findByText('1 of 1')).toBeTruthy();
    act(() => gone.fire());
    publish([]);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });
});

describe('what the explorer publishes to the viewer (090, FR-035)', () => {
  it('drops the folders, and is not republished when only its callbacks are new', () => {
    const browseClient = {} as never;
    const rows = [row('a'), row('folder-x', 'folder'), row('b')];
    const seen: Array<ReturnType<typeof usePreviewNeighbors>> = [];
    const stepped = vi.fn();
    const { rerender } = renderHook(
      ({ onStepped }: { onStepped: (id: string) => void }) => {
        usePublishPreviewNeighbors({
          teamId: TEAM_ID,
          rows,
          browseClient,
          onChanged: () => undefined,
          onStepped
        });
        seen.push(usePreviewNeighbors(TEAM_ID));
      },
      { initialProps: { onStepped: () => undefined } }
    );
    const first = seen.at(-1);
    expect(first?.rows.map(item => item.id)).toEqual(['a', 'b']);
    // The explorer builds its callbacks inline on every render: the viewer must not redraw.
    rerender({ onStepped: stepped });
    expect(seen.at(-1)).toBe(first);
    // And the newest callback is the one that runs.
    first?.onStepped?.('b');
    expect(stepped).toHaveBeenCalledWith('b');
  });

  it('is gone from the viewer when the explorer unmounts', () => {
    const { unmount } = renderHook(() =>
      usePublishPreviewNeighbors({
        teamId: TEAM_ID,
        rows: [row('a')],
        browseClient: {} as never,
        onChanged: () => undefined
      })
    );
    const reader = renderHook(() => usePreviewNeighbors(TEAM_ID));
    expect(reader.result.current?.rows).toHaveLength(1);
    unmount();
    expect(reader.result.current).toBeNull();
  });
});
