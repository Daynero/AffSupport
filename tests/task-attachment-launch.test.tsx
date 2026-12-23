// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_ROLE_PERMISSIONS,
  type TeamTaskAttachmentSummary,
  type TeamTaskSummary
} from '@video-compressor/shared';
import { ToastProvider } from '../apps/web/src/components/toast';
import { TeamProvider } from '../apps/web/src/team/TeamContext';
import { parseTeamRoute } from '../apps/web/src/team/routes';
import { readLaunchSeed } from '../apps/web/src/team/launches/launchSeed';
import {
  TaskAttachmentTile,
  type TaskAttachmentPreviewClient
} from '../apps/web/src/team/tasks/TaskAttachmentTile';
import { TaskEditor } from '../apps/web/src/team/tasks/TaskEditor';

/**
 * Bug 1.8.1 (prod): «з тасок і прикріплені матеріали неможливо зробити з них запуск чи
 * швидкий». The registry offered «Швидкий запуск» and «Детальний запуск» on a task's
 * attachment, but the tile never handed over the two handlers, so both were dropped and a
 * task's videos could only be launched by finding them again in the explorer. Now the tile
 * launches one file, and the task's heading launches all of its videos — the explorer's own
 * flow, landing on the Launches page with the files already chosen.
 */

const TEAM_ID = '18200000-0000-4000-8000-000000000001';
const TASK_ID = '18200000-0000-4000-8000-000000000002';
const TASK_ROUTE = `/team/${TEAM_ID}/tasks?task=${TASK_ID}`;
const STAMP = '2026-12-07T10:00:00.000Z';
const id = (n: number) => `18200000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function attachment(
  n: number,
  name: string,
  category: TeamTaskAttachmentSummary['category'],
  over: Partial<TeamTaskAttachmentSummary> = {}
): TeamTaskAttachmentSummary {
  return {
    id: id(100 + n),
    taskId: TASK_ID,
    materialId: id(200 + n),
    name,
    category,
    availability: 'ready',
    previewState: 'ready',
    position: n,
    driveVersion: null,
    ...over
  } as TeamTaskAttachmentSummary;
}

function tileClient(): TaskAttachmentPreviewClient {
  return {
    previewMaterial: vi.fn().mockResolvedValue({
      kind: 'media',
      rangeUrl: 'https://files-beta.soty.pp.ua/t/x/o/y?g=grant',
      mimeType: 'video/mp4',
      expiresAt: '2099-01-01T00:00:00.000Z'
    }),
    listLandingRenders: vi.fn().mockResolvedValue([]),
    landingRenderImageUrl: vi.fn().mockReturnValue('https://example.test/landing.webp'),
    requestDownload: vi.fn(),
    shareLibraryMaterial: vi.fn()
  };
}

const wrap = (ui: React.ReactElement, role: 'editor' | 'viewer' = 'editor') => (
  <ToastProvider>
    <TeamProvider
      initialTeams={[
        {
          id: TEAM_ID,
          name: 'Space',
          role,
          permissions: DEFAULT_ROLE_PERMISSIONS[role],
          connectionState: 'connected' as const,
          storageBackend: 'r2'
        }
      ]}
      realtime={false}
    >
      {ui}
    </TeamProvider>
  </ToastProvider>
);

/** Where the launch went: the Launches page, and the files its seed carries. */
function landed() {
  const route = parseTeamRoute(window.location.pathname + window.location.search);
  const seed = readLaunchSeed(
    TEAM_ID,
    (route && 'query' in route ? route.query.launchSeed : undefined) ?? null
  );
  return { route, seed };
}

beforeEach(() => {
  localStorage.setItem('language', 'en');
  localStorage.setItem('wishly.active-team.v1', TEAM_ID);
  window.history.replaceState(null, '', TASK_ROUTE);
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, '', '/');
});

describe("a task's attachment", () => {
  const video = attachment(1, 'hook.mp4', 'video');

  it('starts a quick launch from the card with that video chosen', async () => {
    render(wrap(<TaskAttachmentTile teamId={TEAM_ID} attachment={video} client={tileClient()} />));
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Quick launch' }));
    const { route, seed } = landed();
    expect(route).toMatchObject({ spaceId: TEAM_ID, section: 'launches' });
    expect((route && 'query' in route ? route.query.launchId : undefined) ?? null).toBeNull();
    expect(seed).toEqual({
      mode: 'quick',
      kind: 'video',
      materials: [{ id: video.materialId, name: 'hook.mp4' }],
      // Closing the quick launch unsent comes back to this task (1.8.2).
      returnTo: TASK_ROUTE,
      // What it makes is written against the task (089).
      taskId: TASK_ID
    });
  });

  it('starts a detailed launch from its menu', async () => {
    render(wrap(<TaskAttachmentTile teamId={TEAM_ID} attachment={video} client={tileClient()} />));
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /^Actions for/ }));
    await user.click(await screen.findByRole('menuitem', { name: 'Detailed launch' }));
    const { route, seed } = landed();
    expect(route).toMatchObject({
      section: 'launches',
      query: { launchId: 'new', launchTab: 'settings' }
    });
    expect(seed).toMatchObject({ mode: 'full', kind: 'video' });
  });

  it('launches a picture as a picture', async () => {
    const picture = attachment(2, 'banner.png', 'image');
    render(
      wrap(<TaskAttachmentTile teamId={TEAM_ID} attachment={picture} client={tileClient()} />)
    );
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Quick launch' }));
    expect(landed().seed).toMatchObject({ kind: 'image', materials: [{ id: picture.materialId }] });
  });

  it('is not offered for a file still being attached', async () => {
    render(
      wrap(
        <TaskAttachmentTile
          teamId={TEAM_ID}
          attachment={{ ...video, id: 'draft:1' }}
          client={tileClient()}
          isDraft
        />
      )
    );
    await screen.findByRole('button', { name: /^Actions for/ });
    expect(screen.queryByRole('button', { name: 'Quick launch' })).toBeNull();
  });
});

describe("a task's heading", () => {
  function task(over: Partial<TeamTaskSummary> = {}): TeamTaskSummary {
    return {
      id: TASK_ID,
      teamId: TEAM_ID,
      title: 'TR 07/12',
      note: null,
      assigneeId: null,
      assigneeLabelSnapshot: null,
      status: 'todo',
      progressMax: 100,
      progressValue: 0,
      progressManuallySet: false,
      attachmentCount: 0,
      dateOn: null,
      agents: [],
      labels: [],
      createdBy: id(99),
      createdAt: STAMP,
      updatedAt: STAMP,
      completedAt: null,
      ...over
    };
  }

  function openTask(attachments: TeamTaskAttachmentSummary[]) {
    const current = task({ attachmentCount: attachments.length });
    const api = {
      ...tileClient(),
      listTasks: vi.fn(async () => [current]),
      updateTask: vi.fn(async () => current),
      getTask: vi.fn(async () => ({ task: current, attachments })),
      detachTaskMaterial: vi.fn().mockResolvedValue(true),
      detachTaskMaterialSafely: vi.fn(async (_team: string, _task: string, materialId: string) => ({
        id: id(300),
        materialId,
        undoUntil: new Date(Date.now() + 60_000).toISOString(),
        state: 'waiting',
        reason: null
      })),
      undoTaskMaterialDetach: vi.fn(async () => ({
        id: id(300),
        materialId: id(201),
        undoUntil: STAMP,
        state: 'cancelled',
        reason: null
      })),
      attachTaskMaterials: vi
        .fn()
        .mockResolvedValue({ attached: [], alreadyAttached: [], rejected: [] }),
      listTaskAttachmentFolders: vi.fn().mockResolvedValue(new Map()),
      listFolderTree: vi.fn().mockResolvedValue([]),
      listFolderPage: vi.fn().mockResolvedValue({ items: [], nextCursor: null }),
      listMaterials: vi.fn().mockResolvedValue([]),
      listMembers: vi.fn().mockResolvedValue([]),
      listAccounts: vi.fn().mockResolvedValue([])
    };
    render(
      wrap(
        <TaskEditor
          teamId={TEAM_ID}
          task={current}
          members={[]}
          canEdit
          client={api as never}
          onClose={vi.fn()}
          onChanged={vi.fn()}
        />
      )
    );
  }

  it("launches the task's videos together, leaving the rest behind", async () => {
    const first = attachment(1, 'hook.mp4', 'video');
    const second = attachment(2, 'body.mp4', 'video');
    openTask([first, second, attachment(3, 'banner.png', 'image')]);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Launch' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Quick launch' }));
    const { route, seed } = landed();
    expect(route).toMatchObject({ section: 'launches' });
    expect(seed).toEqual({
      mode: 'quick',
      kind: 'video',
      materials: [
        { id: first.materialId, name: 'hook.mp4' },
        { id: second.materialId, name: 'body.mp4' }
      ],
      returnTo: TASK_ROUTE,
      taskId: TASK_ID
    });
  });

  it('leaves a single file to its own card, and skips what cannot be a creative', async () => {
    openTask([
      attachment(1, 'hook.mp4', 'video'),
      attachment(2, 'gone.mp4', 'video', { availability: 'trashed' }),
      attachment(3, 'notes.txt', 'other')
    ]);
    await screen.findAllByRole('button', { name: 'Quick launch' });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Launch' })).toBeNull());
  });

  it('lets a file leave and come back while the rest travel to their cells', async () => {
    const moves: { node: Element; from: string }[] = [];
    const cells = (grid: Element) =>
      [...grid.children].filter(cell => !cell.hasAttribute('data-auto-ghost'));
    // jsdom lays nothing out: a cell stands where its order in the grid puts it.
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element
    ) {
      const grid = this.parentElement;
      const at = grid?.matches('.team-task-attachment-grid') ? cells(grid).indexOf(this) : 0;
      return new DOMRect(at * 200, 0, 180, 180);
    });
    Object.defineProperty(Element.prototype, 'animate', {
      configurable: true,
      value(this: Element, frames: { translate?: string }[]) {
        const from = frames?.[0]?.translate;
        if (from && this.parentElement?.matches('.team-task-attachment-grid'))
          moves.push({ node: this, from });
        return { finished: new Promise<void>(() => {}), cancel: () => {} };
      }
    });
    try {
      openTask([attachment(1, 'one.png', 'image'), attachment(2, 'two.png', 'image')]);
      const [off] = await screen.findAllByRole('button', { name: 'Take off the task' });
      const grid = document.querySelector('.team-task-attachment-grid')!;
      const [first, second, add] = cells(grid);
      // Opening the task is not files joining it.
      expect(grid.querySelector('[data-arrived]')).toBeNull();
      expect(moves).toEqual([]);

      const user = userEvent.setup();
      await user.click(off!);
      expect(cells(grid)).toEqual([second, add]);
      const copy = grid.querySelector('.is-leaving')!;
      expect(copy.textContent).toContain('one.png');
      expect(copy.getAttribute('aria-hidden')).toBe('true');
      expect(moves).toEqual([
        { node: second, from: '200px 0px' },
        { node: add, from: '200px 0px' }
      ]);

      moves.length = 0;
      await user.click(await screen.findByRole('button', { name: 'Undo' }));
      await waitFor(() => expect(cells(grid)).toHaveLength(3));
      const [back] = cells(grid);
      expect(back).not.toBe(first);
      expect(back!.hasAttribute('data-arrived')).toBe(true);
      expect(second!.hasAttribute('data-arrived')).toBe(false);
      expect(moves).toContainEqual({ node: add, from: '-200px 0px' });
      // A motion inside the tile is not the tile's own; its own is over once.
      fireEvent.animationEnd(back!.firstElementChild!);
      expect(back!.hasAttribute('data-arrived')).toBe(true);
      fireEvent.animationEnd(back!);
      expect(back!.hasAttribute('data-arrived')).toBe(false);
    } finally {
      delete (Element.prototype as { animate?: unknown }).animate;
    }
  });
});
