// @vitest-environment jsdom
import React from 'react';
import {
  act,
  cleanup,
  fireEvent,
  render as renderRaw,
  screen,
  waitFor,
  within
} from '@testing-library/react';
import { DEFAULT_ROLE_PERMISSIONS, type TeamTaskAttachmentSummary } from '@video-compressor/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TeamProvider } from '../apps/web/src/team/TeamContext';
import {
  attachTaskMaterialsInChunks,
  TaskAttachmentPicker
} from '../apps/web/src/team/tasks/TaskAttachmentPicker';
import {
  TaskAttachmentTile,
  taskVideoPreviewTimeSeconds
} from '../apps/web/src/team/tasks/TaskAttachmentTile';
import { TaskEditor } from '../apps/web/src/team/tasks/TaskEditor';
import { TaskSpace, type TaskSpaceClient } from '../apps/web/src/team/tasks/TaskSpace';
import userEvent from '@testing-library/user-event';
import { ToastProvider } from '../apps/web/src/components/toast';

/**
 * Task surfaces report their outcomes through the shared toast channel, and the
 * editor now reads the space it is in — a re-stitched download of an attached
 * video is offered to whoever may change the space's settings, and refused
 * politely to whoever may not. Both providers are part of what these surfaces
 * need rather than per-test scaffolding.
 *
 * `rerender` re-wraps too: handing it a bare element would change the tree's
 * shape, unmounting the providers and remounting everything under them — which
 * looks exactly like a component re-fetching when it should not have.
 */
const wrap = (ui: React.ReactElement) => (
  <ToastProvider>
    <TeamProvider
      initialTeams={[
        {
          id: TEAM_ID,
          name: 'Media buyers',
          role: 'editor',
          permissions: DEFAULT_ROLE_PERMISSIONS.editor,
          connectionState: 'connected' as const
        }
      ]}
      realtime={false}
    >
      {ui}
    </TeamProvider>
  </ToastProvider>
);

const render = (ui: React.ReactElement) => {
  const result = renderRaw(wrap(ui));
  return {
    ...result,
    rerender: (next: React.ReactElement) => result.rerender(wrap(next))
  };
};

const TEAM_ID = '31000000-0000-4000-8000-000000000001';
const ASSET_ID = '31000000-0000-4000-8000-000000000002';
const TASK_ID = '31000000-0000-4000-8000-000000000003';
const SECOND_ASSET_ID = '31000000-0000-4000-8000-000000000006';

afterEach(() => {
  cleanup();
  // Here and not at a test's end: left faked by one that failed, they hung every test after it.
  vi.useRealTimers();
  localStorage.clear();
  sessionStorage.clear();
  vi.restoreAllMocks();
});

function task() {
  return {
    id: TASK_ID,
    teamId: TEAM_ID,
    title: 'Task: launch.mp4',
    note: null,
    assigneeId: null,
    assigneeLabelSnapshot: null,
    status: 'todo' as const,
    progressMax: 100,
    progressValue: 0,
    progressManuallySet: false,
    attachmentCount: 1,
    dateOn: null,
    agents: [],
    labels: [],
    createdBy: '31000000-0000-4000-8000-000000000004',
    createdAt: '2026-08-14T10:00:00.000Z',
    updatedAt: '2026-08-14T10:00:00.000Z',
    completedAt: null
  };
}

function client(): TaskSpaceClient {
  return {
    listTasks: vi.fn().mockResolvedValue([]),
    createTask: vi.fn().mockResolvedValue(task()),
    updateTask: vi.fn().mockResolvedValue(task()),
    getTask: vi.fn().mockResolvedValue({
      task: task(),
      attachments: [
        {
          id: '31000000-0000-4000-8000-000000000005',
          taskId: TASK_ID,
          materialId: ASSET_ID,
          name: 'launch.mp4',
          category: 'video',
          availability: 'ready',
          previewState: 'ready',
          position: 0,
          driveVersion: null
        }
      ]
    }),
    detachTaskMaterial: vi.fn().mockResolvedValue(true),
    // 017 — accounts and tags; none in these fixtures.
    listAccounts: vi.fn().mockResolvedValue([]),
    attachTaskAgent: vi.fn().mockResolvedValue([]),
    detachTaskAgent: vi.fn().mockResolvedValue([]),
    addAgentRun: vi.fn(),
    updateAgentRun: vi.fn(),
    deleteAgentRun: vi.fn(),
    // 018 — the space's own tags; this space has none.
    listTaskLabels: vi.fn().mockResolvedValue([]),
    createTaskLabel: vi.fn(),
    updateTaskLabel: vi.fn(),
    deleteTaskLabel: vi.fn().mockResolvedValue(true),
    attachTaskLabel: vi.fn().mockResolvedValue([]),
    detachTaskLabel: vi.fn().mockResolvedValue([]),
    attachTaskMaterials: vi.fn().mockResolvedValue({
      attached: [],
      alreadyAttached: [],
      rejected: []
    }),
    previewMaterial: vi.fn().mockResolvedValue({
      kind: 'media',
      rangeUrl: 'https://example.test/video',
      mimeType: 'video/mp4',
      expiresAt: '2026-08-14T11:00:00.000Z'
    }),
    requestDownload: vi.fn().mockResolvedValue({
      kind: 'browser',
      rangeUrl: 'https://example.test/download',
      expiresAt: '2026-08-14T11:00:00.000Z',
      disposition: 'attachment'
    }),
    shareLibraryMaterial: vi.fn().mockResolvedValue({
      state: 'ready',
      url: 'https://drive.google.com/file/d/shared/view',
      public: true,
      permissionChanged: false
    }),
    listLandingRenders: vi.fn().mockResolvedValue([]),
    landingRenderImageUrl: vi.fn().mockReturnValue('https://example.test/landing.webp'),
    listMaterials: vi.fn().mockResolvedValue([]),
    listMembers: vi.fn().mockResolvedValue([]),
    deleteTask: vi.fn().mockResolvedValue(true as const)
  };
}

/**
 * Open a tile's overflow and read its menu.
 *
 * The tile shows the few actions it is for and keeps the rest behind one door
 * (024): six unlabelled icons in 158 pixels is a puzzle, not a shortcut.
 */
/** The downloads are one folded row (090): open it so its members are on screen. */
async function openDownloadSubmenu() {
  const folded = screen
    .getAllByRole('menuitem')
    .find(
      row => row.getAttribute('aria-haspopup') === 'menu' && /Download/.test(row.textContent ?? '')
    );
  if (folded) await userEvent.setup().click(folded);
}

async function openTileMenu() {
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: /^Actions for/ }));
  return screen.getAllByRole('menuitem');
}

/** The task as people open it: from its card, in the panel beside the board. */
async function openBesideBoard(api: TaskSpaceClient) {
  localStorage.setItem('wishly.active-team.v1', TEAM_ID);
  vi.mocked(api.listTasks).mockResolvedValue([task()]);
  render(<TaskSpace teamId={TEAM_ID} client={api} />);
  fireEvent.click(await screen.findByRole('article', { name: /Task: launch\.mp4/ }));
  const panel = await screen.findByRole('complementary', { name: 'Task details' });
  await within(panel).findByText('launch.mp4');
  return panel;
}
const closePanel = () =>
  fireEvent.click(
    within(screen.getByRole('complementary', { name: 'Task details' })).getByRole('button', {
      name: 'Close'
    })
  );

describe('Creative Library task workflows', () => {
  it('chunks an unlimited UI attachment selection into idempotent batches of 100', async () => {
    const attachTaskMaterials = vi.fn(async ({ materialIds }: { materialIds: string[] }) => ({
      attached: materialIds,
      alreadyAttached: [],
      rejected: []
    }));
    const ids = Array.from(
      { length: 250 },
      (_, index) => `31000000-0000-4000-8000-${String(index).padStart(12, '0')}`
    );
    const result = await attachTaskMaterialsInChunks({
      client: { attachTaskMaterials },
      teamId: TEAM_ID,
      taskId: TASK_ID,
      materialIds: [...ids, ids[0]]
    });
    expect(attachTaskMaterials).toHaveBeenCalledTimes(3);
    expect(result.attached).toHaveLength(250);
  });

  it('keeps a video tile hidden until the exact one-second seek completes', async () => {
    const attachment: TeamTaskAttachmentSummary = {
      id: '31000000-0000-4000-8000-000000000005',
      taskId: TASK_ID,
      materialId: ASSET_ID,
      name: 'launch.mp4',
      category: 'video',
      availability: 'ready',
      previewState: 'ready',
      position: 0,
      driveVersion: null
    };
    render(<TaskAttachmentTile teamId={TEAM_ID} attachment={attachment} client={client()} />);
    // The caption says the kind in the reader's language, not the classifier key.
    expect(screen.getByText('Video')).toBeTruthy();
    expect(screen.queryByText('video')).toBeNull();
    const element = (await screen.findByLabelText(
      'Video preview for launch.mp4 at one second'
    )) as HTMLVideoElement;
    Object.defineProperty(element, 'duration', { configurable: true, value: 12 });
    fireEvent.loadedMetadata(element);
    expect(element.currentTime).toBe(1);
    expect(element.classList.contains('is-ready')).toBe(false);
    fireEvent.seeked(element);
    expect(element.classList.contains('is-ready')).toBe(true);
    expect(element.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(taskVideoPreviewTimeSeconds(0.6)).toBe(0.6);
  });

  it('opens the file’s details card over the task, the explorer’s own (070, T025)', async () => {
    const video: TeamTaskAttachmentSummary = {
      id: '31000000-0000-4000-8000-000000000016',
      taskId: TASK_ID,
      materialId: ASSET_ID,
      name: 'launch.mp4',
      category: 'video',
      availability: 'ready',
      previewState: 'ready',
      position: 0,
      driveVersion: '17'
    };
    render(<TaskAttachmentTile teamId={TEAM_ID} attachment={video} client={client()} />);
    const items = await openTileMenu();
    const details = items.find(item => item.textContent?.includes('Details'));
    expect(details).toBeTruthy();
    await userEvent.setup().click(details!);
    const card = await screen.findByRole('dialog', { name: 'Details' });
    expect(card.querySelector('.team-material-detail-name')?.textContent).toContain('launch.mp4');
    expect(card.textContent).toContain('Video');
  });

  it('offers a re-stitched download of a saved video, and of nothing else', async () => {
    const video: TeamTaskAttachmentSummary = {
      id: '31000000-0000-4000-8000-000000000015',
      taskId: TASK_ID,
      materialId: ASSET_ID,
      name: 'launch.mp4',
      category: 'video',
      availability: 'ready',
      previewState: 'ready',
      position: 0,
      driveVersion: '17'
    };
    const onDownloadRestitched = vi.fn();
    const { rerender } = render(
      <TaskAttachmentTile
        teamId={TEAM_ID}
        attachment={video}
        client={client()}
        onDownloadRestitched={onDownloadRestitched}
      />
    );
    const items = await openTileMenu();
    // Beside the plain download, not in place of it: one gives the file as it
    // is, the other the file re-cut.
    expect(items.map(item => item.textContent)).toEqual(
      expect.arrayContaining([expect.stringContaining('Download')])
    );
    // Offered, and honest about what it is waiting for: with no Soty on this
    // computer there is nothing to re-cut the file with. 077: the item is locked,
    // not disabled — it says who does it, and a press explains instead of running.
    await openDownloadSubmenu();
    // Inside «Download ▸» the row wears its short name.
    const restitched = screen.getByRole('menuitem', { name: 'Re-stitched' });
    expect(restitched.getAttribute('aria-disabled')).not.toBe('true');
    expect(restitched.classList.contains('is-locked')).toBe(true);
    const reason = restitched.getAttribute('aria-describedby');
    expect(reason && document.getElementById(reason)?.textContent).toContain(
      'Soty on a computer does this'
    );
    fireEvent.click(restitched);
    expect(onDownloadRestitched).toHaveBeenCalledTimes(0);

    // An image has nothing to re-stitch.
    rerender(
      <TaskAttachmentTile
        teamId={TEAM_ID}
        attachment={{ ...video, category: 'image', name: 'shot.png' }}
        client={client()}
        onDownloadRestitched={onDownloadRestitched}
      />
    );
    expect(screen.queryByRole('menuitem', { name: 'Download re-stitched' })).toBeNull();

    // Nor has a video the task has not saved yet: the agent is handed a
    // material by id, and a draft has not got one on the server.
    rerender(
      <TaskAttachmentTile
        teamId={TEAM_ID}
        attachment={video}
        client={client()}
        isDraft
        onDownloadRestitched={onDownloadRestitched}
      />
    );
    expect(screen.queryByRole('menuitem', { name: 'Download re-stitched' })).toBeNull();
  });

  it('shows a saved attachment on Drive, and not a draft', async () => {
    const attachment: TeamTaskAttachmentSummary = {
      id: '31000000-0000-4000-8000-000000000015',
      taskId: TASK_ID,
      materialId: ASSET_ID,
      name: 'RS 2.mp4',
      category: 'video',
      availability: 'ready',
      previewState: 'ready',
      position: 0,
      driveVersion: null
    };
    const onReveal = vi.fn();
    const { unmount } = render(
      <TaskAttachmentTile
        teamId={TEAM_ID}
        attachment={attachment}
        client={client()}
        onReveal={onReveal}
      />
    );
    // A tile is a card in a grid: open and its one make stay on it, the rest
    // are named in "…" (024, US10).
    fireEvent.click(screen.getByRole('button', { name: /^Actions for / }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Show in folder' }));
    expect(onReveal).toHaveBeenCalledTimes(1);
    unmount();
    render(
      <TaskAttachmentTile
        teamId={TEAM_ID}
        attachment={{ ...attachment, id: 'draft:1' }}
        client={client()}
        onReveal={onReveal}
        isDraft
      />
    );
    expect(screen.queryByRole('button', { name: 'Show in folder' })).toBeNull();
  });

  it('does not leave a broken attachment preview in a loading state', async () => {
    const attachment: TeamTaskAttachmentSummary = {
      id: '31000000-0000-4000-8000-000000000005',
      taskId: TASK_ID,
      materialId: ASSET_ID,
      name: 'launch.mp4',
      category: 'video',
      availability: 'ready',
      previewState: 'ready',
      position: 0,
      driveVersion: null
    };
    render(<TaskAttachmentTile teamId={TEAM_ID} attachment={attachment} client={client()} />);
    const element = (await screen.findByLabelText(
      'Video preview for launch.mp4 at one second'
    )) as HTMLVideoElement;
    fireEvent.error(element);

    expect(await screen.findByText('Preview unavailable')).toBeTruthy();
    expect(screen.queryByLabelText('Video preview for launch.mp4 at one second')).toBeNull();
  });

  it('does not regenerate an existing preview when its attachment object is refreshed', async () => {
    const attachment: TeamTaskAttachmentSummary = {
      id: '31000000-0000-4000-8000-000000000005',
      taskId: TASK_ID,
      materialId: ASSET_ID,
      name: 'launch.mp4',
      category: 'video',
      availability: 'ready',
      previewState: 'ready',
      position: 0,
      driveVersion: null
    };
    const api = client();
    const { rerender } = render(
      <TaskAttachmentTile teamId={TEAM_ID} attachment={attachment} client={api} />
    );
    await screen.findByLabelText('Video preview for launch.mp4 at one second');
    rerender(<TaskAttachmentTile teamId={TEAM_ID} attachment={{ ...attachment }} client={api} />);
    await waitFor(() => expect(api.previewMaterial).toHaveBeenCalledTimes(1));
  });

  it('opens a file by a new address when the task has stood open longer than the old one lives', async () => {
    const attachment: TeamTaskAttachmentSummary = {
      id: '31000000-0000-4000-8000-000000000005',
      taskId: TASK_ID,
      materialId: ASSET_ID,
      name: 'launch.mp4',
      category: 'video',
      availability: 'ready',
      previewState: 'ready',
      position: 0,
      driveVersion: null
    };
    const api = client();
    const media = (name: string, expiresAt: string) => ({
      kind: 'media' as const,
      rangeUrl: `https://example.test/${name}`,
      mimeType: 'video/mp4',
      expiresAt
    });
    vi.mocked(api.previewMaterial)
      .mockResolvedValueOnce(media('old', '2026-08-14T11:00:00.000Z'))
      .mockResolvedValue(media('new', '2099-01-01T00:00:00.000Z'));
    render(<TaskAttachmentTile teamId={TEAM_ID} attachment={attachment} client={api} />);
    await screen.findByLabelText('Video preview for launch.mp4 at one second');
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    const dialog = await screen.findByRole('dialog');
    await waitFor(() =>
      expect(dialog.querySelector('video')?.getAttribute('src')).toBe('https://example.test/new')
    );
    fireEvent.waiting(dialog.querySelector('video')!);
    expect(api.previewMaterial).toHaveBeenCalledTimes(2);
  });

  it('opens, downloads and copies a share-ready Drive link for an attachment', async () => {
    const attachment: TeamTaskAttachmentSummary = {
      id: '31000000-0000-4000-8000-000000000005',
      taskId: TASK_ID,
      materialId: ASSET_ID,
      name: 'launch.mp4',
      category: 'video',
      availability: 'ready',
      previewState: 'ready',
      position: 0,
      driveVersion: null
    };
    const api = client();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText }
    });
    const anchorClick = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    // 073: the browser fetches the file and saves a clean copy, so the test serves a movie
    // whose user data names a place, and reads back what was handed to the save.
    const movie = Uint8Array.from([
      ...[0, 0, 0, 16, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 2, 0],
      ...[0, 0, 0, 28, 0x6d, 0x6f, 0x6f, 0x76, 0, 0, 0, 20, 0x75, 0x64, 0x74, 0x61],
      ...new TextEncoder().encode('GPS 50.45 30')
    ]);
    render(<TaskAttachmentTile teamId={TEAM_ID} attachment={attachment} client={api} />);

    await screen.findByLabelText('Video preview for launch.mp4 at one second');
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    expect(await screen.findByRole('dialog')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(() =>
        Promise.resolve(new Response(movie, { headers: { 'content-type': 'video/mp4' } }))
      );
    const saved: Blob[] = [];
    const createObjectURL = vi.fn((blob: Blob) => {
      saved.push(blob);
      return 'blob:clean';
    });
    Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() });
    fireEvent.click(screen.getByRole('button', { name: /^Actions for / }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Download' }));
    await waitFor(() =>
      expect(api.requestDownload).toHaveBeenCalledWith(TEAM_ID, ASSET_ID, 'browser')
    );
    await waitFor(() => expect(anchorClick).toHaveBeenCalledOnce());
    expect(fetchMock).toHaveBeenCalledOnce();
    const clean = new Uint8Array(await saved[0]!.arrayBuffer());
    expect(clean.length).toBe(movie.length);
    expect(new TextDecoder().decode(clean)).not.toContain('GPS');
    fetchMock.mockRestore();

    // The card's second place is «Швидкий запуск» (bug 1.8.1); the link waits behind «…».
    fireEvent.click(screen.getByRole('button', { name: /^Actions for / }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Copy link' }));
    await waitFor(() =>
      expect(api.shareLibraryMaterial).toHaveBeenCalledWith(
        expect.objectContaining({
          teamId: TEAM_ID,
          materialId: ASSET_ID,
          allowIfRestricted: true,
          rememberChoice: false
        })
      )
    );
    expect(writeText).toHaveBeenCalledWith('https://drive.google.com/file/d/shared/view');
  });

  it('keeps the attachment count after an inline progress update', async () => {
    localStorage.setItem('wishly.active-team.v1', TEAM_ID);
    const api = client();
    api.listTasks = vi.fn().mockResolvedValue([task()]);
    // update_team_task returns a team_tasks row, so its RPC shape has no
    // derived attachment_count field.
    api.updateTask = vi.fn().mockResolvedValue({ ...task(), progressValue: 1, attachmentCount: 0 });
    const team = {
      id: TEAM_ID,
      name: 'Creative team',
      role: 'editor' as const,
      permissions: DEFAULT_ROLE_PERMISSIONS.editor,
      connectionState: 'connected' as const
    };
    render(
      <TeamProvider initialTeams={[team]} realtime={false}>
        <TaskSpace teamId={TEAM_ID} client={api} />
      </TeamProvider>
    );

    // The count sits behind a paperclip now; the words are its tooltip.
    await screen.findByLabelText('1 attachments');
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Progress scale' }), {
      key: 'ArrowRight'
    });
    await waitFor(() => expect(api.updateTask).toHaveBeenCalledOnce());
    expect(screen.getByLabelText('1 attachments')).toBeTruthy();
  });

  /**
   * 024 turned these three inside out, and they are kept rather than deleted
   * because the thing they were protecting is still the point: a person's work
   * must not be lost by closing a dialog.
   *
   * It used to be protected by staging the work, keeping a copy in
   * sessionStorage, and putting a dialog in the doorway. Now it is protected by
   * not holding the work in the first place.
   */
  it('attaches the moment media is picked, and closing keeps it', async () => {
    const api = client();
    api.listMaterials = vi.fn().mockResolvedValue([
      {
        id: SECOND_ASSET_ID,
        teamId: TEAM_ID,
        providerId: 'drive-new-image',
        parentFolderId: 'drive-root',
        name: 'new-image.png',
        kind: 'file',
        category: 'image',
        previewState: 'ready'
      }
    ]);
    await openBesideBoard(api);
    fireEvent.click(screen.getByRole('button', { name: /Add from the space/ }));
    fireEvent.click(await screen.findByRole('button', { name: /new-image\.png/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Add to task (1)' }));

    await waitFor(() =>
      expect(api.attachTaskMaterials).toHaveBeenCalledWith({
        teamId: TEAM_ID,
        taskId: TASK_ID,
        materialIds: [SECOND_ASSET_ID]
      })
    );

    // And the door is a door: nothing stands in it asking about unsaved work.
    closePanel();
    expect(screen.queryByRole('heading', { name: 'You have unsaved changes' })).toBeNull();
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(api.detachTaskMaterial).not.toHaveBeenCalled();
  });

  it('replaces the draft tile with the attached file, so one file counts once', async () => {
    const api = client();
    api.listMaterials = vi.fn().mockResolvedValue([
      {
        id: SECOND_ASSET_ID,
        teamId: TEAM_ID,
        providerId: 'drive-new-image',
        parentFolderId: 'drive-root',
        name: 'new-image.png',
        kind: 'file',
        category: 'image',
        previewState: 'ready'
      }
    ]);
    const saved = {
      id: '31000000-0000-4000-8000-000000000009',
      taskId: TASK_ID,
      materialId: SECOND_ASSET_ID,
      name: 'new-image.png',
      category: 'image' as const,
      availability: 'ready' as const,
      previewState: 'ready' as const,
      position: 1,
      driveVersion: null
    };
    render(
      <TaskEditor
        teamId={TEAM_ID}
        task={task()}
        members={[]}
        canEdit
        client={api}
        onClose={vi.fn()}
        onChanged={vi.fn()}
      />
    );
    await screen.findByText('launch.mp4');
    const first = await api.getTask({ teamId: TEAM_ID, taskId: TASK_ID });
    vi.mocked(api.getTask).mockResolvedValue({
      ...first,
      attachments: [...first.attachments, saved]
    });
    fireEvent.click(screen.getByRole('button', { name: /Add from the space/ }));
    fireEvent.click(await screen.findByRole('button', { name: /new-image\.png/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Add to task (1)' }));

    await waitFor(() => expect(screen.getByText('2 attachments')).toBeTruthy());
    await waitFor(() => expect(screen.getAllByText('new-image.png')).toHaveLength(1));
  });

  it('writes a typed field after the typing stops, so a discarded tab loses nothing', async () => {
    vi.useFakeTimers();
    const api = client();
    const view = render(
      <TaskEditor
        teamId={TEAM_ID}
        task={task()}
        members={[]}
        canEdit
        client={api}
        onClose={vi.fn()}
        onChanged={vi.fn()}
      />
    );

    await vi.waitFor(() => expect(screen.getByText('launch.mp4')).toBeTruthy());
    fireEvent.change(document.querySelector('#team-task-title') as HTMLInputElement, {
      target: { value: 'Keep this title' }
    });
    // Mid-word, nothing has gone yet: one write per sentence, not per keystroke.
    expect(api.updateTask).not.toHaveBeenCalled();
    await act(async () => {
      vi.advanceTimersByTime(1_000);
    });
    await vi.waitFor(() =>
      expect(api.updateTask).toHaveBeenCalledWith(
        TEAM_ID,
        TASK_ID,
        expect.objectContaining({ title: 'Keep this title' })
      )
    );
    view.unmount();
  });

  it('sends a field left mid-pause when the editor closes', async () => {
    const api = client();
    await openBesideBoard(api);
    vi.useFakeTimers();
    // The brief is a text field drawn by hand (launch chips, 2026-12-05): typed into as such.
    const brief = document.querySelector<HTMLElement>('.team-task-description-input')!;
    brief.textContent = 'Half a thought';
    fireEvent.input(brief);
    expect(api.updateTask).not.toHaveBeenCalled();
    closePanel();
    // The clock stands still: it is the closing that sends it, and not the end of the pause.
    await act(async () => undefined);
    expect(api.updateTask).toHaveBeenCalledWith(
      TEAM_ID,
      TASK_ID,
      expect.objectContaining({ note: 'Half a thought' })
    );
  });

  it('saves status immediately without treating it as an unsaved editor change', async () => {
    const api = client();
    api.updateTask = vi.fn().mockResolvedValue({ ...task(), status: 'in_progress' });
    const panel = await openBesideBoard(api);
    fireEvent.click(within(panel).getByRole('button', { name: 'In progress' }));
    await waitFor(() =>
      expect(api.updateTask).toHaveBeenCalledWith(
        TEAM_ID,
        TASK_ID,
        expect.objectContaining({ status: 'in_progress' })
      )
    );
    closePanel();
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'You have unsaved changes' })).toBeNull();
    expect(api.updateTask).toHaveBeenCalledOnce();
  });

  it('browses nested team folders before staging media for a task', async () => {
    const api = client();
    api.listMaterials = vi.fn((_: string, parentId: string | null) => {
      if (parentId === null) {
        return Promise.resolve([
          {
            id: '31000000-0000-4000-8000-000000000007',
            teamId: TEAM_ID,
            providerId: 'drive-folder-campaigns',
            parentFolderId: 'drive-root',
            name: 'Campaigns',
            kind: 'folder' as const,
            category: null,
            previewState: 'ready'
          }
        ]);
      }
      return Promise.resolve([
        {
          id: SECOND_ASSET_ID,
          teamId: TEAM_ID,
          providerId: 'drive-new-image',
          parentFolderId: 'drive-folder-campaigns',
          name: 'new-image.png',
          kind: 'file' as const,
          category: 'image' as const,
          previewState: 'ready'
        }
      ]);
    });
    const onAdd = vi.fn();
    render(
      <TaskAttachmentPicker
        teamId={TEAM_ID}
        client={api}
        attachedMaterialIds={new Set()}
        onAdd={onAdd}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Add from the space/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Campaigns/ }));
    await waitFor(() =>
      expect(api.listMaterials).toHaveBeenCalledWith(TEAM_ID, 'drive-folder-campaigns')
    );
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    await waitFor(() => expect(api.listMaterials).toHaveBeenLastCalledWith(TEAM_ID, null));

    fireEvent.click(screen.getByRole('button', { name: /Campaigns/ }));
    fireEvent.click(await screen.findByRole('button', { name: /new-image\.png/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Add to task (1)' }));

    expect(onAdd).toHaveBeenCalledWith([
      expect.objectContaining({ id: SECOND_ASSET_ID, name: 'new-image.png' })
    ]);
  });

  it("says where each found file lives, and opens where the task's files are", async () => {
    const api = client();
    api.listMaterials = vi.fn().mockResolvedValue([]);
    api.searchCatalog = vi.fn().mockResolvedValue({
      items: [
        {
          id: SECOND_ASSET_ID,
          teamId: TEAM_ID,
          parentFolderId: 'drive-glucosoft',
          name: 'Gs2_2.mp4',
          kind: 'file' as const,
          category: 'video' as const,
          previewState: 'ready'
        }
      ],
      total: 1
    });
    render(
      <TaskAttachmentPicker
        teamId={TEAM_ID}
        client={api}
        attachedMaterialIds={new Set()}
        onAdd={vi.fn()}
        startTrail={[
          { id: 'drive-creo', name: 'Creo' },
          { id: 'drive-glucosoft', name: 'GlucoSoft' }
        ]}
        pathOf={parent => (parent === 'drive-glucosoft' ? 'Creo / GlucoSoft' : 'All files')}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /Add from the space/ }));
    // Opens in the folder the task's files are in (024).
    await waitFor(() => expect(api.listMaterials).toHaveBeenCalledWith(TEAM_ID, 'drive-glucosoft'));
    fireEvent.change(await screen.findByRole('searchbox', { name: 'Search the space by name' }), {
      target: { value: 'Gs2_2' }
    });
    const found = await screen.findByRole('button', { name: /Gs2_2\.mp4/ });
    expect(found.textContent).toContain('Creo / GlucoSoft');
  });

  it('finds media by name across the space instead of walking folders', async () => {
    const api = client();
    api.listMaterials = vi.fn().mockResolvedValue([]);
    // The whole space, not the open folder: the file sits three levels down.
    api.searchCatalog = vi.fn().mockResolvedValue({
      items: [
        {
          id: SECOND_ASSET_ID,
          teamId: TEAM_ID,
          parentFolderId: 'drive-folder-campaigns',
          name: 'new-image.png',
          kind: 'file' as const,
          category: 'image' as const,
          previewState: 'ready'
        }
      ],
      total: 1
    });
    const onAdd = vi.fn();
    render(
      <TaskAttachmentPicker
        teamId={TEAM_ID}
        client={api}
        attachedMaterialIds={new Set()}
        onAdd={onAdd}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Add from the space/ }));
    const field = await screen.findByRole('searchbox', { name: 'Search the space by name' });
    fireEvent.change(field, { target: { value: 'new-image' } });

    await waitFor(() =>
      expect(api.searchCatalog).toHaveBeenCalledWith(
        TEAM_ID,
        expect.objectContaining({ query: 'new-image' })
      )
    );
    fireEvent.click(await screen.findByRole('button', { name: /new-image\.png/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Add to task (1)' }));
    expect(onAdd).toHaveBeenCalledWith([
      expect.objectContaining({ id: SECOND_ASSET_ID, name: 'new-image.png' })
    ]);
  });

  it('offers exactly one root control, and it is the one focus opens on', async () => {
    // The picker used to render "Root" twice -- a standalone action and the
    // first crumb -- and the dialog focused the standalone one, which is
    // disabled while already at the root.
    const api = client();
    render(
      <TaskAttachmentPicker
        teamId={TEAM_ID}
        client={api}
        attachedMaterialIds={new Set()}
        onAdd={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Add from the space/ }));
    const roots = await screen.findAllByRole('button', { name: 'Root' });
    expect(roots).toHaveLength(1);
    expect((roots[0] as HTMLButtonElement).disabled).toBe(false);
    expect(roots[0].id).toBe('team-task-picker-root');
  });

  it('sends an asset straight into a real task, attached and open', async () => {
    localStorage.setItem('wishly.active-team.v1', TEAM_ID);
    const api = client();
    const team = {
      id: TEAM_ID,
      name: 'Creative team',
      role: 'editor' as const,
      permissions: DEFAULT_ROLE_PERMISSIONS.editor,
      connectionState: 'connected' as const
    };
    render(
      <TeamProvider initialTeams={[team]} realtime={false}>
        <TaskSpace
          teamId={TEAM_ID}
          client={api}
          createFromAsset={{ id: ASSET_ID, name: 'launch.mp4' }}
        />
      </TeamProvider>
    );

    // No "name it first" step: the task exists, carries the asset, and the one
    // thing that opens is the task itself.
    await waitFor(() =>
      expect(api.createTask).toHaveBeenCalledWith(
        expect.objectContaining({ teamId: TEAM_ID, initialMaterialId: ASSET_ID })
      )
    );
    expect(await screen.findByRole('heading', { name: 'Task details' })).toBeTruthy();
    const title = await screen.findByLabelText(/Title/);
    expect((title as HTMLInputElement).value).toContain('launch.mp4');
  });

  it('opens a new task at once and removes it again if nothing was given to it', async () => {
    localStorage.setItem('wishly.active-team.v1', TEAM_ID);
    const api = client();
    const team = {
      id: TEAM_ID,
      name: 'Creative team',
      role: 'editor' as const,
      permissions: DEFAULT_ROLE_PERMISSIONS.editor,
      connectionState: 'connected' as const
    };
    render(
      <TeamProvider initialTeams={[team]} realtime={false}>
        <TaskSpace teamId={TEAM_ID} client={api} />
      </TeamProvider>
    );

    // An empty board's one way in is its empty state (024, FR-092).
    await userEvent.click(await screen.findByRole('button', { name: 'Create your first task' }));
    expect(await screen.findByRole('heading', { name: 'Task details' })).toBeTruthy();
    await waitFor(() => expect(api.createTask).toHaveBeenCalledOnce());

    // Closing an untouched draft takes it away again, so walking out of the
    // editor still leaves nothing behind (FR-026).
    closePanel();
    await waitFor(() => expect(api.deleteTask).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.queryByLabelText(/Title/)).toBeNull());
  });
});

it('reuses the media browser in single Creative mode with Launch-specific words and no task attachment writes', async () => {
  const api = client();
  api.listMaterials = vi.fn().mockResolvedValue([
    {
      id: ASSET_ID,
      teamId: TEAM_ID,
      name: 'one.mp4',
      kind: 'file',
      category: 'video',
      previewState: 'ready'
    },
    {
      id: SECOND_ASSET_ID,
      teamId: TEAM_ID,
      name: 'two.mp4',
      kind: 'file',
      category: 'video',
      previewState: 'ready'
    }
  ]);
  const picked = vi.fn();
  render(
    <TaskAttachmentPicker
      teamId={TEAM_ID}
      client={api}
      attachedMaterialIds={new Set()}
      onAdd={picked}
      single
      title="Choose creative"
      confirmLabel={() => 'Choose creative'}
    />
  );
  fireEvent.click(screen.getByRole('button', { name: /Add from the space/ }));
  await screen.findByRole('heading', { name: 'Choose creative' });
  fireEvent.click(await screen.findByRole('button', { name: /one.mp4/ }));
  fireEvent.click(screen.getByRole('button', { name: /two.mp4/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Choose creative' }));
  expect(picked).toHaveBeenCalledWith([
    expect.objectContaining({ id: SECOND_ASSET_ID, name: 'two.mp4' })
  ]);
  expect(api.attachTaskMaterials).not.toHaveBeenCalled();
});
it('keeps the board search during copy and allows selecting the next card with one click', async () => {
  localStorage.setItem('language', 'en');
  localStorage.setItem('wishly.active-team.v1', TEAM_ID);
  const api = client();
  const next = { ...task(), id: '31000000-0000-4000-8000-000000000099', title: 'Task: second' };
  api.listTasks = vi.fn().mockResolvedValue([task(), next]);
  api.copyTasks = vi.fn().mockResolvedValue(['31000000-0000-4000-8000-000000000098']);
  render(<TaskSpace teamId={TEAM_ID} client={api} />);
  const search = await screen.findByRole('searchbox');
  fireEvent.change(search, { target: { value: 'Task:' } });
  const first = await screen.findByRole('checkbox', { name: /launch.mp4/ });
  fireEvent.click(first);
  const data = {
    getData: () => 'SOTY_TASKS_V1:' + JSON.stringify({ teamId: TEAM_ID, taskIds: [TASK_ID] })
  };
  fireEvent.paste(document, { clipboardData: data });
  await waitFor(() => expect(api.copyTasks).toHaveBeenCalledOnce());
  await waitFor(() => expect((first as HTMLInputElement).checked).toBe(false));
  expect((search as HTMLInputElement).value).toBe('Task:');
  const second = screen.getByRole('checkbox', { name: /Task: second/ });
  fireEvent.click(second);
  expect((second as HTMLInputElement).checked).toBe(true);
});
it('does not promise Undo for a delayed detach receipt and shows cleanup separately', async () => {
  localStorage.setItem('language', 'en');
  localStorage.setItem('wishly.active-team.v1', TEAM_ID);
  const api = client();
  api.detachTaskMaterialSafely = vi.fn().mockResolvedValue({
    id: '37000000-0000-4000-8000-000000000088',
    materialId: ASSET_ID,
    undoUntil: new Date(Date.now() + 5000).toISOString(),
    state: 'waiting',
    reason: null
  });
  api.undoTaskMaterialDetach = vi.fn();
  render(
    <TaskEditor
      teamId={TEAM_ID}
      task={task()}
      members={[]}
      canEdit
      client={api}
      onChanged={vi.fn()}
      onClose={vi.fn()}
    />
  );
  const detach = await screen.findByRole('button', { name: 'Take off the task' });
  fireEvent.click(detach);
  await waitFor(() => expect(api.detachTaskMaterialSafely).toHaveBeenCalledOnce());
  const waiting = await screen.findByText(
    'Attachment removed. File cleanup is awaiting confirmation.'
  );
  // Read out, not drawn: the dialog keeps its height, and nothing is left "to load".
  expect(waiting.className).toBe('visually-hidden');
  expect(screen.queryByRole('button', { name: 'Load more attachments' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  expect(api.detachTaskMaterial).not.toHaveBeenCalled();
});
