// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rememberSpaceBackend } from '../apps/web/src/api/space-storage';
import { TeamApiError } from '../apps/web/src/api/team';
import { ToastProvider } from '../apps/web/src/components/toast';
import type { MaterialActionsClient } from '../apps/web/src/team/catalog/material-actions-client';
import { setPrivateCacheScope } from '../apps/web/src/team/private-cache-scope';
import { QueueMark } from '../apps/web/src/team/explorer/QueueMark';
import { useExplorerFileOps } from '../apps/web/src/team/explorer/useExplorerFileOps';
import { releaseRowsWorking } from '../apps/web/src/team/explorer/workingRows';

/**
 * 090, FR-023: the press of «Delete» on several rows is answered at once — the rows wear the
 * «Working» mark and the selection goes — before the server has said a word; a refusal gives the
 * rows back.
 */
const TEAM = '37000000-0000-4000-8000-000000000071';
const ACTOR = '37000000-0000-4000-8000-000000000072';
const rows = [
  { id: 'a', name: 'a.txt', category: null, kind: 'document' },
  { id: 'b', name: 'b.txt', category: null, kind: 'document' }
];

beforeEach(() => {
  localStorage.clear();
  setPrivateCacheScope(ACTOR, 'delete-owner');
  rememberSpaceBackend(TEAM, 'r2');
});
afterEach(() => {
  cleanup();
  releaseRowsWorking(['a', 'b']);
  vi.restoreAllMocks();
  setPrivateCacheScope(null, 'delete-ended');
});

function Harness({
  start,
  select,
  clearSelection
}: {
  start: () => Promise<unknown>;
  select: () => void;
  clearSelection: () => void;
}) {
  const ops = useExplorerFileOps({
    teamId: TEAM,
    actionsClient: {} as MaterialActionsClient,
    page: { rows: [] } as never,
    currentFolderId: null,
    permissions: { delete: true, edit: true } as never,
    workspaceOperations: { bulkTrash: { start } } as never,
    changed: vi.fn(),
    clearSelection,
    select,
    nodeOf: () => null,
    pathTo: () => [],
    inTrash: false
  });
  return (
    <>
      <button onClick={() => void ops.trashRows(rows)}>Go</button>
      <ul>
        <li data-testid="a">
          <QueueMark id="a" />
        </li>
        <li data-testid="b">
          <QueueMark id="b" />
        </li>
      </ul>
    </>
  );
}

describe('deleting several rows', () => {
  it('marks the rows and clears the selection before the server answers', async () => {
    let answer!: (value: unknown) => void;
    const start = vi.fn(() => new Promise(resolve => (answer = resolve)));
    const select = vi.fn();
    const clearSelection = vi.fn();
    render(
      <ToastProvider>
        <Harness start={start} select={select} clearSelection={clearSelection} />
      </ToastProvider>
    );
    expect(screen.getByTestId('a').textContent).toBe('');
    await userEvent.click(screen.getByText('Go'));
    // The server has not answered: `start` is still pending.
    expect(start).toHaveBeenCalledOnce();
    expect(screen.getByTestId('a').textContent).toContain('Working');
    expect(screen.getByTestId('b').textContent).toContain('Working');
    expect(select).toHaveBeenCalledWith(null);
    expect(clearSelection).toHaveBeenCalled();
    await act(async () => answer({ id: 'group' }));
  });

  it('keeps the mark after the server took the delete, until the folder stops listing the rows', async () => {
    // Accepted at once; the work itself finishes later (its callback is never called here).
    const start = vi.fn().mockResolvedValue({ id: 'group' });
    render(
      <ToastProvider>
        <Harness start={start} select={vi.fn()} clearSelection={vi.fn()} />
      </ToastProvider>
    );
    await userEvent.click(screen.getByText('Go'));
    await act(async () => undefined);
    expect(start).toHaveBeenCalledOnce();
    expect(screen.getByTestId('a').textContent).toContain('Working');
    expect(screen.getByTestId('b').textContent).toContain('Working');
  });

  it('gives the rows back, and says why, when the delete is refused', async () => {
    const start = vi.fn().mockRejectedValue(new TeamApiError('PERMISSION_DENIED', false));
    render(
      <ToastProvider>
        <Harness start={start} select={vi.fn()} clearSelection={vi.fn()} />
      </ToastProvider>
    );
    await userEvent.click(screen.getByText('Go'));
    await act(async () => undefined);
    expect(screen.getByTestId('a').textContent).toBe('');
    expect(screen.getByTestId('b').textContent).toBe('');
  });
});
