import { describe, expect, it } from 'vitest';
import { workspaceToastInput } from '../apps/web/src/team/explorer/workspaceOperationHelpers';
import type { WorkspaceOperationGroup } from '../apps/web/src/team/explorer/WorkspaceOperationsProvider';

/*
 * The upload toast while videos are cut before they go up (owner, 2026-12-04): "0%" over a
 * cut that the local app does not measure looked hung. Two lines now — the cutting and the
 * sending — each moving when its work moves.
 */

const t = ((key: string, vars?: Record<string, unknown>) =>
  vars ? `${key} ${JSON.stringify(vars)}` : key) as never;

function group(patch: Partial<WorkspaceOperationGroup>): WorkspaceOperationGroup {
  return {
    id: 'g',
    teamId: 'team',
    destination: { driveFolderId: null } as never,
    state: 'running' as never,
    stage: 'transferring',
    items: [
      {
        clientItemKey: 'a',
        relativePath: 'a.mp4',
        idempotencyKey: 'a',
        state: 'running',
        errorCode: null
      },
      {
        clientItemKey: 'b',
        relativePath: 'b.mp4',
        idempotencyKey: 'b',
        state: 'running',
        errorCode: null
      }
    ],
    ...patch
  };
}

describe('upload toast with the stitching cut first', () => {
  it('shows the cut moving and the sending waiting while nothing is cut yet', () => {
    const input = workspaceToastInput(
      group({
        preparation: { label: 'teamTrimQueueTitle', total: 2, done: 0, running: 2 },
        progress: 0
      }),
      t
    );
    expect(input.progress).toBeUndefined();
    // Named as gone: the toast is updated by merging, and the preparing stage set these.
    expect(input).toHaveProperty('stageLabel', undefined);
    expect(input).toHaveProperty('detail', undefined);
    const [cut, send] = input.tracks!;
    expect(cut).toMatchObject({
      id: 'prepare',
      value: 'indeterminate',
      active: true,
      color: 'secondary'
    });
    expect(cut!.detail).toContain('"done":0');
    expect(send).toMatchObject({
      id: 'transfer',
      value: 0,
      active: false,
      color: 'info',
      detail: 'teamUploadTransferAfterTrim'
    });
  });

  it('counts the cut per video and the sending in bytes', () => {
    const input = workspaceToastInput(
      group({
        preparation: { label: 'teamTrimQueueTitle', total: 2, done: 1, running: 1 },
        confirmedBytes: 1000
      }),
      t
    );
    const [cut, send] = input.tracks!;
    expect(cut).toMatchObject({ value: 50, active: true });
    // Bytes are on their way but no file is confirmed yet: the line moves, the count stays.
    expect(send).toMatchObject({ value: 'indeterminate', active: true });
    expect(send!.detail).toContain('"done":0');
  });

  it('fills the cut line once every video is cut', () => {
    const input = workspaceToastInput(
      group({
        preparation: { label: 'teamTrimQueueTitle', total: 2, done: 2, running: 0 },
        progress: 80
      }),
      t
    );
    expect(input.tracks![0]).toMatchObject({ value: 100, active: false });
  });

  it('counts confirmed videos on the sending line once one is in', () => {
    const items = group({}).items.map((item, index) =>
      index === 0 ? { ...item, state: 'succeeded' as const } : item
    );
    const input = workspaceToastInput(
      group({
        items,
        preparation: { label: 'teamTrimQueueTitle', total: 2, done: 2, running: 0 },
        confirmedBytes: 1000
      }),
      t
    );
    expect(input.tracks![1]).toMatchObject({ value: 50, active: true });
  });

  it('keeps one bar, in confirmed items, for an upload with nothing to cut', () => {
    const idle = group({ progress: 42 }).items.map(item => ({
      ...item,
      state: 'pending' as const
    }));
    const input = workspaceToastInput(group({ progress: 42, items: idle }), t);
    expect(input.tracks).toBeUndefined();
    expect(input.progress).toBe(0);
    expect(input.stageLabel).toBe('teamWorkspaceStageTransfer');
  });

  it('stays on screen while running and offers Cancel, which stops the upload', () => {
    const controller = new AbortController();
    const input = workspaceToastInput(group({}), t, controller);
    expect(input.dismissible).toBe(false);
    expect(input.action?.label).toBe('teamCancel');
    void input.action!.run();
    expect(controller.signal.aborted).toBe(true);
  });

  it('moves the single bar while files are on their way and none is confirmed', () => {
    expect(workspaceToastInput(group({}), t).progress).toBe('indeterminate');
  });
});

describe('upload toast headline', () => {
  it('names the one file going up, and counts several', () => {
    const one = group({
      items: [
        {
          clientItemKey: 'a',
          relativePath: 'Folder/clip.mp4',
          idempotencyKey: 'a',
          state: 'running',
          errorCode: null
        }
      ]
    });
    expect(workspaceToastInput(one, t).text).toBe('teamUploadingFile {"name":"clip.mp4"}');
    expect(workspaceToastInput(group({}), t).text).toBe('teamUploadingFiles {"count":2}');
  });
});
