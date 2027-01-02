// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { RestitchSource } from '@video-compressor/shared';
import type { CrewRestitchSources } from '../apps/web/src/api/team-restitch-pools';

/** «Зашивка команди» (102): the files every space of the team may take, and their order. */

const server = vi.hoisted(() => ({ read: vi.fn(), save: vi.fn(), track: vi.fn() }));
vi.mock('../apps/web/src/api/team-restitch-pools', () => ({
  readCrewRestitchSources: server.read,
  saveCrewRestitchSources: server.save,
  readRestitchPools: async () => null
}));
vi.mock('../apps/web/src/analytics/service', () => ({ analytics: { track: server.track } }));

const { TeamApiError } = await import('../apps/web/src/api/team');
const { ToastProvider } = await import('../apps/web/src/components/toast');
const { CrewRestitch } = await import('../apps/web/src/team/inserts/CrewRestitch');

const source = (id: string): RestitchSource => ({
  materialId: id,
  driveFileId: null,
  kind: 'file',
  name: `${id}.jpg`,
  availability: 'available',
  imageCount: 1,
  skipped: { format: 0, size: 0, animated: 0 }
});
const answer = (ids: string[], over: Partial<CrewRestitchSources> = {}): CrewRestitchSources => ({
  pools: {
    start: { state: 'empty', overLimit: false, eligibleCount: 0, sources: [] },
    end: {
      state: ids.length ? 'ready' : 'empty',
      overLimit: false,
      eligibleCount: ids.length,
      sources: ids.map(source)
    }
  },
  videos: { count: 0, sources: {} },
  spaces: 7,
  taking: 5,
  ...over
});

let homes = 0;
let home = '';
const open = () =>
  render(
    <ToastProvider>
      <CrewRestitch home={home} client={{ listMaterials: vi.fn().mockResolvedValue([]) }} />
    </ToastProvider>
  );
const end = async () => within(await screen.findByRole('region', { name: 'Фінал' }));
const order = (part: ReturnType<typeof within>) =>
  part
    .getAllByRole('button', { name: /місце/u })
    .map((tile: HTMLElement) => tile.getAttribute('aria-label'));

beforeEach(() => {
  localStorage.setItem('language', 'uk');
  home = `home-${++homes}`;
  for (const call of Object.values(server)) call.mockReset();
  server.read.mockResolvedValue(answer(['a', 'b', 'c']));
});
afterEach(cleanup);

it('counts the files of the team, and how many of its spaces take them', async () => {
  server.read.mockResolvedValue(
    answer(['a', 'b'], { videos: { count: 3, sources: {} } as CrewRestitchSources['videos'] })
  );
  open();
  expect(await (await end()).findByText('Картинок: 2 · відео: 3')).toBeTruthy();
  expect(screen.getByText('Беруть простори: 5 із 7')).toBeTruthy();
});

it('counts videos alone without a word of no pictures', async () => {
  const pack = { ...source('pack'), kind: 'folder' as const, imageCount: 0 };
  const files = answer(['pack'], { videos: { count: 97, sources: { pack: 97 } } });
  files.pools.end = { ...files.pools.end, state: 'empty', eligibleCount: 0, sources: [pack] };
  server.read.mockResolvedValue(files);
  open();
  expect(await (await end()).findByText('Відео: 97')).toBeTruthy();
  expect((await end()).getByText('відео: 97')).toBeTruthy();
  expect(screen.queryByText(/: 0/u)).toBeNull();
});

it('says nothing of takers while the head is alone', async () => {
  server.read.mockResolvedValue(answer([], { spaces: 1, taking: 0 }));
  open();
  await end();
  expect(screen.queryByText(/Беруть/u)).toBeNull();
});

it('is not there for a space that has no files to keep', async () => {
  server.read.mockRejectedValue(new TeamApiError('PERMISSION_DENIED', false));
  open();
  await waitFor(() => expect(screen.queryByText('Зашивка команди')).toBeNull());
});

it('offers to read again after a lost answer', async () => {
  server.read.mockRejectedValueOnce(new TeamApiError('BACKEND_UNREACHABLE', true));
  open();
  fireEvent.click(await screen.findByRole('button', { name: 'Повторити' }));
  expect(await (await end()).findByText('Картинок: 3')).toBeTruthy();
});

it('moves a file by the keyboard: seen at once, kept whole, the focus with it', async () => {
  let done!: (value: CrewRestitchSources) => void;
  server.save.mockReturnValue(new Promise(resolve => (done = resolve)));
  open();
  const part = await end();
  const tile = await part.findByRole('button', { name: 'a.jpg: місце 1 із 3' });
  tile.focus();
  fireEvent.keyDown(tile, { key: 'ArrowRight', altKey: true });
  await waitFor(() =>
    expect(order(part)).toEqual([
      'b.jpg: місце 1 із 3',
      'a.jpg: місце 2 із 3',
      'c.jpg: місце 3 із 3'
    ])
  );
  await waitFor(() =>
    expect(server.save).toHaveBeenCalledWith(home, 'end', [
      { materialId: 'b' },
      { materialId: 'a' },
      { materialId: 'c' }
    ])
  );
  await waitFor(() =>
    expect(document.activeElement?.getAttribute('aria-label')).toBe('a.jpg: місце 2 із 3')
  );
  done(answer(['b', 'a', 'c']));
  await waitFor(() => expect(screen.getByText('Збережено')).toBeTruthy());
  expect(server.track).toHaveBeenCalledWith('setting_changed', {
    setting_name: 'crew_restitch_sources',
    setting_value: 'end',
    file_count: 3
  });
});

it('does not move the first file before itself', async () => {
  open();
  const tile = await (await end()).findByRole('button', { name: 'a.jpg: місце 1 із 3' });
  fireEvent.keyDown(tile, { key: 'ArrowLeft', altKey: true });
  fireEvent.keyDown(tile, { key: 'ArrowRight' });
  expect(server.save).not.toHaveBeenCalled();
});

it('keeps two quick changes, one after another', async () => {
  const waiting: ((value: CrewRestitchSources) => void)[] = [];
  server.save.mockImplementation(() => new Promise(resolve => waiting.push(resolve)));
  open();
  const part = await end();
  fireEvent.click(
    await part.findByRole('button', { name: /Прибрати.*a\.jpg|a\.jpg.*[Пп]рибрати/u })
  );
  await waitFor(() => expect(order(part)).toHaveLength(2));
  fireEvent.click(part.getByRole('button', { name: /Прибрати.*b\.jpg|b\.jpg.*[Пп]рибрати/u }));
  await waitFor(() => expect(waiting).toHaveLength(1));
  waiting[0]!(answer(['b', 'c']));
  await waitFor(() => expect(waiting).toHaveLength(2));
  // The first answer does not bring back what the second press took away.
  expect(part.queryByText('b.jpg')).toBeNull();
  expect(server.save).toHaveBeenLastCalledWith(home, 'end', [{ materialId: 'c' }]);
  waiting[1]!(answer(['c']));
  await waitFor(() => expect(part.getByText('Картинок: 1')).toBeTruthy());
});

it('puts the files back and says why when a change is refused', async () => {
  server.save.mockRejectedValue(new TeamApiError('WRONG_STATE', false));
  open();
  const part = await end();
  const tile = await part.findByRole('button', { name: 'a.jpg: місце 1 із 3' });
  fireEvent.keyDown(tile, { key: 'ArrowRight', altKey: true });
  await waitFor(() => expect(server.read).toHaveBeenCalledTimes(2));
  expect(await part.findByRole('button', { name: 'a.jpg: місце 1 із 3' })).toBeTruthy();
  expect(screen.getAllByRole('alert').length).toBeGreaterThan(0);
});
