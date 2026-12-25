// @vitest-environment jsdom
import React, { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

/*
 * 089 (US6): the address of a file, a folder or a Studio project of this space in a task's
 * brief reads as a chip with the thing's name and the mark of its kind, and a click opens it.
 */

const state = vi.hoisted(() => ({
  navigate: vi.fn(),
  tree: vi.fn(),
  list: vi.fn(),
  projects: vi.fn(),
  catalogs: vi.fn()
}));
vi.mock('../apps/web/src/lib/navigation', async original => ({
  ...(await original<typeof import('../apps/web/src/lib/navigation')>()),
  navigateTo: state.navigate
}));
vi.mock('../apps/web/src/api/team', async original => {
  const real = await original<typeof import('../apps/web/src/api/team')>();
  return {
    ...real,
    teamApi: {
      ...real.teamApi,
      listFolderTree: state.tree,
      listMaterials: state.list,
      listTeamProductCatalogSnapshot: state.catalogs
    }
  };
});
vi.mock('../apps/web/src/studio/project/store', async original => ({
  ...(await original<typeof import('../apps/web/src/studio/project/store')>()),
  projectStore: () => ({ list: state.projects })
}));

const { TaskNoteEditor, TaskNoteText } = await import('../apps/web/src/team/tasks/TaskNoteEditor');
const { catalogManagerRoute } = await import('../apps/web/src/team/routes');
const { parseTaskNote } = await import('../apps/web/src/team/tasks/taskLaunchLinks');
const { forgetThingChipNames } = await import('../apps/web/src/team/tasks/taskThingNames');

const TEAM = '17d5b2c2-fffd-49c3-a006-d86317450be0';
const OTHER = '94eff3f2-ba92-4efa-a86a-1956b08a11b8';
const HOST = 'https://next.soty.pp.ua';
const fileUrl = `${HOST}/team/${TEAM}?folder=dir1&item=file1&open=1`;
const folderUrl = `${HOST}/team/${TEAM}?folder=dir1`;
const projectUrl = `${HOST}/team/${TEAM}/studio/inserts/proj1`;

beforeEach(() => {
  localStorage.setItem('language', 'en');
  state.tree.mockResolvedValue([{ id: 'n1', driveFileId: 'dir1', name: 'Креативи' }]);
  state.list.mockResolvedValue([
    { id: 'file1', providerId: 'p1', name: 'Відео 1.mp4', kind: 'file' }
  ]);
  state.projects.mockResolvedValue([{ id: 'proj1', tool: 'inserts', name: 'Монтаж TR' }]);
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  forgetThingChipNames();
  for (const mock of Object.values(state)) mock.mockReset();
});

function Field({ initial }: { initial: string }) {
  const [value, setValue] = useState(initial);
  return (
    <TaskNoteEditor
      teamId={TEAM}
      label="Description"
      value={value}
      maxLength={2_000}
      onChange={setValue}
    />
  );
}

it('reads files, folders and projects of its own space, and nothing else, by the route parser', () => {
  const foreign = `${HOST}/team/${OTHER}?folder=dir1&item=file1`;
  const search = `${HOST}/team/${TEAM}?q=abc`;
  expect(
    parseTaskNote(`A ${fileUrl} B ${folderUrl} C ${projectUrl} D ${foreign} ${search}`, TEAM)
  ).toEqual([
    'A ',
    { thing: 'item', id: 'file1', parent: 'dir1', url: fileUrl },
    ' B ',
    { thing: 'folder', id: 'dir1', parent: null, url: folderUrl },
    ' C ',
    { thing: 'project', id: 'proj1', parent: 'inserts', url: projectUrl },
    ' D ',
    // Another space's address, and a view that is no one thing, stay what they were: links.
    { external: foreign },
    ' ',
    { external: search }
  ]);
});

it('leaves a landing’s address a plain link: nobody else has that landing to be told its name', () => {
  const landing = `${HOST}/team/${TEAM}/studio/landing/l1`;
  expect(parseTaskNote(landing, TEAM)).toEqual([{ external: landing }]);
});

it('draws every kind with its name and mark, reading each kind once', async () => {
  render(<Field initial={`${fileUrl}\n${folderUrl}\n${projectUrl}`} />);
  const field = screen.getByRole('textbox', { name: 'Description' });
  await waitFor(() => expect(field.textContent).toBe('Відео 1.mp4Креативи' + 'Монтаж TR'));
  expect(state.tree).toHaveBeenCalledOnce();
  expect(state.list).toHaveBeenCalledOnce();
  expect(state.list).toHaveBeenCalledWith(TEAM, 'dir1');
  expect(state.projects).toHaveBeenCalledOnce();
  const chips = [...field.querySelectorAll<HTMLAnchorElement>('a.task-thing-chip')];
  expect(chips.map(chip => chip.dataset.icon)).toEqual(['file', 'folder', 'project']);
  expect(chips.every(chip => chip.querySelector('svg'))).toBe(true);
  expect(chips[0]!.getAttribute('href')).toBe(`/team/${TEAM}?folder=dir1&item=file1&open=1`);
  expect(chips[2]!.getAttribute('href')).toBe(`/team/${TEAM}/studio/inserts/proj1`);
});

it('keeps a deleted thing as a muted chip without a name', async () => {
  state.list.mockResolvedValue([]);
  state.projects.mockResolvedValue([]);
  render(<Field initial={`${fileUrl} ${projectUrl}`} />);
  const field = screen.getByRole('textbox', { name: 'Description' });
  await waitFor(() => expect(field.querySelectorAll('[data-missing]')).toHaveLength(2));
  expect(field.textContent?.trim()).toBe('');
  expect(field.querySelectorAll('.task-thing-chip svg')).toHaveLength(2);
});

it('keeps the address in the brief and opens the thing on a click, in a tab with Cmd', async () => {
  const open = vi.spyOn(window, 'open').mockImplementation(() => null);
  render(<Field initial={`Дивись ${folderUrl}`} />);
  const field = screen.getByRole('textbox', { name: 'Description' });
  await waitFor(() => expect(field.textContent).toContain('Креативи'));
  const chip = field.querySelector('a.task-thing-chip')!;
  fireEvent.click(chip);
  expect(state.navigate).toHaveBeenCalledWith(`/team/${TEAM}?folder=dir1`);
  fireEvent.click(chip, { metaKey: true });
  expect(open).toHaveBeenCalledWith(`/team/${TEAM}?folder=dir1`, '_blank', 'noopener');
  // Copying a selection that holds the chip gives the address, not the name.
  const range = document.createRange();
  range.selectNodeContents(field);
  document.getSelection()!.removeAllRanges();
  document.getSelection()!.addRange(range);
  const data = { setData: vi.fn() };
  fireEvent.copy(field, { clipboardData: data });
  expect(data.setData).toHaveBeenCalledWith('text/plain', `Дивись ${folderUrl}`);
  open.mockRestore();
});

it('draws the things on a card as chips that open nothing themselves', async () => {
  render(
    <p data-testid="card">
      <TaskNoteText teamId={TEAM} text={`${projectUrl} і ${HOST}/team/${OTHER}/studio/inserts/x`} />
    </p>
  );
  await waitFor(() => expect(screen.getByTestId('card').textContent).toContain('Монтаж TR'));
  expect(screen.getByTestId('card').querySelectorAll('.task-thing-chip')).toHaveLength(1);
  expect(screen.getByTestId('card').querySelector('a')).toBeNull();
});

it('names a catalog by the address its card gives a task, and says when it is gone (091)', async () => {
  const catalogUrl = `${HOST}${catalogManagerRoute(TEAM, 'cat1')}`;
  const gone = `${HOST}${catalogManagerRoute(TEAM, 'cat2')}`;
  expect(parseTaskNote(catalogUrl, TEAM)).toEqual([
    { thing: 'catalog', id: 'cat1', parent: null, url: catalogUrl }
  ]);
  // The manager itself, and another space's catalog, are no one thing here.
  expect(parseTaskNote(`${HOST}/team/${TEAM}?updater=1`, TEAM)).not.toContainEqual(
    expect.objectContaining({ thing: 'catalog' })
  );
  expect(parseTaskNote(`${HOST}${catalogManagerRoute(OTHER, 'cat1')}`, TEAM)).not.toContainEqual(
    expect.objectContaining({ thing: 'catalog' })
  );
  state.catalogs.mockResolvedValue({ rows: [{ catalogId: 'cat1', name: 'TR 84_v1' }] });
  render(<Field initial={`${catalogUrl} ${gone}`} />);
  const field = screen.getByRole('textbox', { name: 'Description' });
  await waitFor(() => expect(field.textContent).toContain('TR 84_v1'));
  expect(state.catalogs).toHaveBeenCalledOnce();
  const chips = [...field.querySelectorAll<HTMLAnchorElement>('a.task-thing-chip')];
  expect(chips.map(chip => chip.dataset.icon)).toEqual(['catalog', 'catalog']);
  expect(chips.map(chip => chip.hasAttribute('data-missing'))).toEqual([false, true]);
  fireEvent.click(chips[0]!);
  expect(state.navigate).toHaveBeenCalledWith(catalogManagerRoute(TEAM, 'cat1'));
});
