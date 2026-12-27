// @vitest-environment jsdom
import React from 'react';
import userEvent from '@testing-library/user-event';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ROLE_PERMISSIONS } from '@video-compressor/shared';
import type { FolderPage, TeamMaterialRow } from '@video-compressor/shared';
import { ToastProvider } from '../apps/web/src/components/toast';
import { TeamProvider } from '../apps/web/src/team/TeamContext';
import { AddToTaskProvider } from '../apps/web/src/team/tasks/AddToTask';
import {
  ExplorerShell,
  type ExplorerShellClient
} from '../apps/web/src/team/explorer/ExplorerShell';
import { emptyTeamRouteQuery, type TeamRouteQuery } from '../apps/web/src/team/routes';
import { clearThumbnailSessions } from '../apps/web/src/team/explorer/useThumbnailSession';
import { makeTeam } from './team-space-fixtures';

/**
 * What the explorer says about a selection (090, FR-008, FR-010): the bar's acts in one order
 * under the spec's names, the same list behind a right-click on the selection, a right-click on
 * the empty place, and on a thing that is not checked.
 */

afterEach(() => {
  cleanup();
  clearThumbnailSessions();
  localStorage.clear();
  vi.restoreAllMocks();
});

const ADMIN = makeTeam({ permissions: DEFAULT_ROLE_PERMISSIONS.admin, role: 'admin' });
const VIEWER = makeTeam({
  permissions: { ...DEFAULT_ROLE_PERMISSIONS.viewer, upload: false, edit: false, delete: false },
  role: 'viewer'
});

function row(index: number, kind: 'video' | 'image' = 'video'): TeamMaterialRow {
  return {
    id: `id-${index}`,
    teamId: ADMIN.id,
    name: kind === 'video' ? `clip-${index}.mp4` : `pic-${index}.png`,
    category: kind,
    mimeType: kind === 'video' ? 'video/mp4' : 'image/png',
    fileExtension: kind === 'video' ? 'mp4' : 'png',
    sizeBytes: 1_000,
    kind,
    driveFileId: `drive-${index}`,
    parentFolderId: 'root',
    modifiedAt: null,
    driveVersion: '1',
    previewState: 'pending',
    thumbnailReady: false
  };
}

function makeClient(rows: TeamMaterialRow[]): ExplorerShellClient {
  return {
    listFolderTree: vi.fn().mockResolvedValue([]),
    listFolderPage: vi.fn(async (): Promise<FolderPage> => ({
      rows,
      total: rows.length,
      next: null
    })),
    mintThumbnailSession: vi.fn().mockRejectedValue(new Error('no session in this test')),
    thumbnailUrl: () => '',
    listMaterials: vi.fn().mockResolvedValue([]),
    searchCatalog: vi.fn(),
    getCatalogVocabulary: vi
      .fn()
      .mockResolvedValue({ geo: [], languages: [], offers: [], tags: [] }),
    updateMaterialMetadata: vi.fn()
  } as unknown as ExplorerShellClient;
}

function renderShell(
  rows: TeamMaterialRow[],
  { team = ADMIN, query = {} }: { team?: typeof ADMIN; query?: Partial<TeamRouteQuery> } = {}
) {
  localStorage.setItem('wishly.active-team.v1', team.id);
  render(
    <ToastProvider>
      <TeamProvider realtime={false} initialTeams={[team]}>
        <AddToTaskProvider teamId={team.id} client={{ listTasks: vi.fn() } as never}>
          <ExplorerShell
            teamId={team.id}
            client={makeClient(rows)}
            query={{ ...emptyTeamRouteQuery(), view: 'list', ...query }}
            onQueryChange={vi.fn()}
            onFolderChange={vi.fn()}
            onSearched={vi.fn()}
            onPreview={vi.fn()}
            onCreateTaskFromSelection={vi.fn()}
            onProcess={vi.fn()}
          />
        </AddToTaskProvider>
      </TeamProvider>
    </ToastProvider>
  );
}

const checkAll = (count: number) => {
  const boxes = document.querySelectorAll<HTMLElement>('.team-explorer-row-check input');
  for (let index = 0; index < count; index += 1) fireEvent.click(boxes[index]!);
};
const rightClick = (target: Element) => {
  const event = new MouseEvent('contextmenu', {
    bubbles: true,
    cancelable: true,
    clientX: 200,
    clientY: 160
  });
  target.dispatchEvent(event);
  return event;
};
/** A menu row's name without the key drawn at its right: «Select all Ctrl+A» is «Select all». */
const textOf = (item: Element | string) =>
  (typeof item === 'string' ? item : (item.textContent ?? ''))
    .replace(/\s+/gu, ' ')
    .replace(/\s*(⌘|Ctrl\+)[A-Z]$/u, '')
    .trim();
const barOf = () => screen.findByRole('toolbar', { name: 'What to do with the selection' });
const names = (bar: HTMLElement) =>
  within(bar)
    .getAllByRole('button')
    .map(button => button.getAttribute('aria-label') ?? button.textContent ?? '');

const pane = () => screen.getByRole('complementary', { name: 'Selected item' });

describe('on a phone', () => {
  const media = window.matchMedia;
  beforeEach(() => {
    window.matchMedia = ((query: string) => ({
      matches: query === '(max-width: 768px)',
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false
    })) as unknown as typeof window.matchMedia;
  });
  afterEach(() => {
    window.matchMedia = media;
  });

  it('keeps the acts in the row above the files, with the count and the cross', async () => {
    renderShell([row(1), row(2)]);
    await screen.findByText('clip-2.mp4');
    checkAll(2);
    const bar = await barOf();
    expect(bar.textContent).toContain('Selected: 2');
    expect(names(bar)).toEqual([
      'Launch',
      'Process',
      'To a task',
      'Tags',
      'Move to…',
      'Download',
      'Delete',
      'More',
      'Clear selection (2)'
    ]);
    // A tick is not a press on a file: nothing covers the list.
    expect(screen.queryByRole('complementary', { name: 'Selected item' })).toBeNull();
  });
});

describe('the acts in the pane', () => {
  it('lists its acts in the spec’s order, under the spec’s names, with no counter when all are taken', async () => {
    renderShell([row(1), row(2)]);
    await screen.findByText('clip-2.mp4');
    checkAll(2);
    const bar = await barOf();
    expect(names(bar)).toEqual([
      'Launch',
      'Process',
      'To a task',
      'Tags',
      'Move to…',
      'Download',
      'More',
      'Delete'
    ]);
    expect(pane().textContent).toContain('Selected: 2');
    expect(within(pane()).getByRole('button', { name: 'Clear selection (2)' })).toBeTruthy();
    // The row above the files is not there beside the pane.
    expect(document.querySelector('.team-explorer-selection-bar')).toBeNull();
  });

  it('stands the same for one file as for many, and goes back to the one still ticked', async () => {
    const user = userEvent.setup();
    renderShell([row(1), row(2)]);
    await screen.findByText('clip-2.mp4');
    checkAll(2);
    const many = names(await barOf());
    const boxes = document.querySelectorAll<HTMLElement>('.team-explorer-row-check input');
    await user.click(boxes[1]!);
    await waitFor(() => expect(pane().textContent).not.toContain('Selected:'));
    await waitFor(() => expect(pane().textContent).toContain('clip-1.mp4'));
    expect(names(await barOf())).toEqual(many);
  });

  it('is let go of by the cross', async () => {
    const user = userEvent.setup();
    renderShell([row(1), row(2)]);
    await screen.findByText('clip-2.mp4');
    checkAll(2);
    await barOf();
    await user.click(within(pane()).getByRole('button', { name: 'Clear selection (2)' }));
    await waitFor(() => expect(document.querySelector('.team-explorer-row.is-checked')).toBeNull());
  });

  it('says how many a part-taking act takes, and only then', async () => {
    renderShell([row(1), row(2, 'image')]);
    await screen.findByText('pic-2.png');
    checkAll(2);
    const bar = await barOf();
    // The picture is not processed; the video alone is launched ahead of it.
    expect(names(bar)).toContain('Process · 1 video');
    expect(names(bar)).toContain('Launch · 1 creative');
    expect(names(bar)).toContain('Delete');
  });

  it('folds «Launch», «To a task» and «Download» into menus of their variants', async () => {
    const user = userEvent.setup();
    renderShell([row(1), row(2)]);
    await screen.findByText('clip-2.mp4');
    checkAll(2);
    const bar = await barOf();

    await user.click(within(bar).getByRole('button', { name: 'Launch' }));
    expect(await screen.findByRole('menuitem', { name: 'Quick launch' })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: 'Detailed launch' })).toBeTruthy();
    await user.keyboard('{Escape}');

    await user.click(within(bar).getByRole('button', { name: 'To a task' }));
    expect(await screen.findByRole('menuitem', { name: 'New task' })).toBeTruthy();
    await user.keyboard('{Escape}');

    await user.click(within(bar).getByRole('button', { name: 'Download' }));
    expect(await screen.findByRole('menuitem', { name: 'Download' })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: 'With metadata' })).toBeTruthy();
  });

  it('keeps Select all, Copy and Cut under «More»', async () => {
    const user = userEvent.setup();
    renderShell([row(1), row(2)]);
    await screen.findByText('clip-2.mp4');
    checkAll(1);
    const bar = await barOf();
    await user.click(within(bar).getByRole('button', { name: 'More' }));
    expect(await screen.findByRole('menuitem', { name: 'Select all' })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: 'Copy' })).toBeTruthy();
    await user.click(screen.getByRole('menuitem', { name: 'Cut' }));
    // The same words as ⌘X says.
    expect(await screen.findByText('Cut: 1')).toBeTruthy();
  });
});

describe('right-clicking a selection', () => {
  it('on one of several checked things opens the selection’s menu, headed by the count', async () => {
    renderShell([row(1), row(2), row(3)]);
    await screen.findByText('clip-3.mp4');
    checkAll(2);
    await barOf();
    const first = document.querySelector('.team-explorer-row') as HTMLElement;
    const event = rightClick(first);
    expect(event.defaultPrevented).toBe(true);
    const menu = await screen.findByRole('menu');
    expect(within(menu).getByText('Selected: 2')).toBeTruthy();
    const labels = within(menu)
      .getAllByRole('menuitem')
      .map(item => item.textContent ?? '');
    // Same acts, same order as the bar; the file's own menu is not what opened.
    expect(labels.slice(0, 7).map(textOf)).toEqual([
      'Launch',
      'Process',
      'To a task',
      'Tags',
      'Move to…',
      'Download',
      'Delete'
    ]);
    expect(within(menu).queryByRole('menuitem', { name: 'Open' })).toBeNull();
  });

  it('on a thing that is not checked narrows the selection to it and opens its own menu', async () => {
    renderShell([row(1), row(2), row(3)]);
    await screen.findByText('clip-3.mp4');
    checkAll(2);
    await barOf();
    const third = document.querySelectorAll<HTMLElement>('.team-explorer-row')[2]!;
    rightClick(third);
    const menu = await screen.findByRole('menu');
    expect(within(menu).getByRole('menuitem', { name: 'Open' })).toBeTruthy();
    expect(within(menu).queryByText(/^Selected: /u)).toBeNull();
    // The open menu hides the page from the role queries, so the pane is read by its class.
    await waitFor(() =>
      expect(document.querySelector('.ui-side-panel')?.textContent).toContain('clip-3.mp4')
    );
  });
});

describe('right-clicking the empty place', () => {
  it('opens the open folder’s menu: New folder, uploads, Select all — and Paste only after a copy', async () => {
    const user = userEvent.setup();
    renderShell([row(1), row(2)]);
    await screen.findByText('clip-2.mp4');
    const content = document.querySelector('.team-explorer-content-keys') as HTMLElement;

    const event = rightClick(content);
    expect(event.defaultPrevented).toBe(true);
    let menu = await screen.findByRole('menu');
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map(item => textOf(item))
    ).toEqual(['New folder', 'Upload files…', 'Upload folder…', 'Select all']);
    await user.keyboard('{Escape}');

    // Something on the clipboard: Paste joins.
    checkAll(1);
    const bar = await barOf();
    await user.click(within(bar).getByRole('button', { name: 'More' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Copy' }));
    rightClick(content);
    menu = await screen.findByRole('menu');
    expect(within(menu).getByRole('menuitem', { name: /^Paste/u })).toBeTruthy();
  });

  it('offers only what the reader may do', async () => {
    renderShell([row(1)], { team: VIEWER });
    await screen.findByText('clip-1.mp4');
    rightClick(document.querySelector('.team-explorer-content-keys') as HTMLElement);
    const menu = await screen.findByRole('menu');
    const labels = within(menu)
      .getAllByRole('menuitem')
      .map(item => textOf(item));
    expect(labels).toEqual(['Select all']);
  });

  it('leaves the browser’s menu alone in the trash and on a field', async () => {
    renderShell([row(1)], { query: { trash: true } });
    await waitFor(() => expect(document.querySelector('.team-explorer')).toBeTruthy());
    const event = rightClick(document.querySelector('.team-explorer-main') as HTMLElement);
    expect(event.defaultPrevented).toBe(false);
    expect(screen.queryByRole('menu')).toBeNull();
  });
});
