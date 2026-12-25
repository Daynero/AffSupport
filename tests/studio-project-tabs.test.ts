// @vitest-environment jsdom
import { rememberBegun } from '../apps/web/src/studio/project/begun';
import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { blankData, insertsBlueprint } from '../apps/web/src/inserts/project';
import type { InsertsProjectData } from '../apps/web/src/inserts/project';
import { usePublishStudioActivity } from '../apps/web/src/studio/activity';
import { studioDevice } from '../apps/web/src/studio/device';
import { projectStore } from '../apps/web/src/studio/project/store';
import { ProjectSession } from '../apps/web/src/studio/project/useProject';
import { MemoryStudioDatabase, replaceStudioDatabase } from '../apps/web/src/studio/store/db';

const job = (id: string) => ({
  ...{ id, target: 'space' as const, index: 0, started: 1, folderId: null },
  device: studioDevice()
});
const ended = (id: string) => ({
  ...{ ...job(id), finishedAt: Number(id) },
  result: { state: 'done' as const, name: `${id}.mp4`, materialId: id }
});

const sessions: ProjectSession<InsertsProjectData>[] = [];
/** The project on the screen of one more tab. */
async function tab() {
  rememberBegun('p');
  const session = new ProjectSession(projectStore('s'), 'p', insertsBlueprint('s'));
  sessions.push(session);
  await session.start();
  return session;
}
type Tab = Awaited<ReturnType<typeof tab>>;
const dataOf = (session: Tab) => session.get().project!.data;
const wishOf = (session: Tab) => dataOf(session).recipe.wish;
const wish = (text: string) => (data: InsertsProjectData) => ({
  ...data,
  recipe: { ...data.recipe, wish: text }
});
async function change(session: Tab, data: (data: InsertsProjectData) => InsertsProjectData) {
  session.update({ data });
  session.flush();
  await vi.waitFor(() => expect(session.atRest).toBe(true));
}
/** The browser's word to the other tabs, which jsdom keeps to itself. */
const tell = () =>
  window.dispatchEvent(
    new StorageEvent('storage', {
      key: 'soty.studio.arrived',
      newValue: localStorage.getItem('soty.studio.arrived')
    })
  );
const look = (visible: boolean) => {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(visible ? 'visible' : 'hidden');
  document.dispatchEvent(new Event('visibilitychange'));
};

let restore = () => {};
beforeEach(async () => {
  restore = replaceStudioDatabase(new MemoryStudioDatabase());
  const { recipe } = blankData();
  const data = blankData({ ...recipe, voice: { id: 'v', name: 'Clip.mp4' } });
  const shown = { cover: 'v', variations: 0, durationMs: null, ready: [] };
  await projectStore('s').save({
    ...{ id: 'p', tool: 'inserts', name: 'Clip', createdAt: 1, revision: 0 },
    ...shown,
    data
  });
});
afterEach(() => {
  sessions.splice(0).forEach(session => session.dispose());
  vi.restoreAllMocks();
  restore();
});

it('a tab that is looked at again has what was done in the other one', async () => {
  const [a, b] = [await tab(), await tab()];
  look(false);
  for (const text of ['fast', 'faster']) {
    await change(a, wish(text));
    tell();
  }
  expect(wishOf(b)).toBe('');
  look(true);
  await vi.waitFor(() => expect(wishOf(b)).toBe('faster'));
  expect(b.get().epoch).toBe(1);
  await change(b, wish('slower'));
  expect(b.get().saved).toBe('saved');
});

it('an export that ended before two tabs is one, and neither is made again', async () => {
  const [a, b] = [await tab(), await tab()];
  await change(a, data => ({ ...data, job: job('7') }));
  // The other one has not heard of it, and has made another of its own since.
  await change(b, data => ({ ...data, variation: 0, results: [ended('3')] }));
  expect(dataOf(b)).toMatchObject({ job: { id: '7' }, results: [{ id: '3' }] });
  const end = (data: InsertsProjectData) => ({
    ...data,
    job: null,
    results: [ended('7'), ...data.results.filter(result => result.id !== '7')]
  });
  await change(a, end);
  await change(b, end);
  for (const session of [a, b]) {
    expect(session.get()).toMatchObject({ saved: 'saved', epoch: 0 });
    expect(dataOf(session)).toMatchObject({ job: null, results: [{ id: '7' }, { id: '3' }] });
  }
});

it('what is being made goes on while the other tab works, and nothing of the two is lost', async () => {
  const [a, b] = [await tab(), await tab()];
  const work = renderHook(() => usePublishStudioActivity('s', 'inserts', 'p', 'Export'));
  await change(b, wish('faster'));
  tell();
  await change(a, data => ({ ...data, results: [ended('7')] }));
  expect(a.get()).toMatchObject({ saved: 'saved', epoch: 0 });
  expect(wishOf(a)).toBe('');
  expect((await projectStore('s').open<InsertsProjectData>('p'))?.data).toMatchObject({
    recipe: { wish: 'faster' },
    results: [{ id: '7' }]
  });
  work.unmount();
  await vi.waitFor(() => expect(wishOf(a)).toBe('faster'));
  expect(a.get().epoch).toBe(1);
  expect(dataOf(a).results).toHaveLength(1);
});

it('keeps both versions when both tabs changed the work, and a change made meanwhile is no conflict', async () => {
  const [a, b] = [await tab(), await tab()];
  await change(a, data => ({ ...data, results: [ended('7')] }));
  b.update({ data: wish('fast') });
  b.flush();
  b.update({ data: wish('faster') });
  await change(b, data => data);
  expect(b.get().saved).toBe('saved');
  expect(dataOf(b)).toMatchObject({ recipe: { wish: 'faster' }, results: [{ id: '7' }] });

  // What is worked on goes on, and the other tab's is a project of its own.
  await change(a, wish('slower'));
  expect(a.get()).toMatchObject({ saved: 'saved', epoch: 0 });
  const wishes = async () => {
    const store = projectStore('s');
    const open = async ({ id, name }: { id: string; name: string }) =>
      [name, (await store.open<InsertsProjectData>(id))?.data.recipe.wish] as const;
    return Object.fromEntries(await Promise.all((await store.list()).map(open)));
  };
  expect(await wishes()).toEqual({ Clip: 'slower', 'Clip (2)': 'faster' });
  tell();
  await vi.waitFor(() => expect(wishOf(b)).toBe('slower'));
  // One that was taken away there is made again by the next change here.
  await projectStore('s').remove('p');
  await change(a, wish('still here'));
  expect(await wishes()).toEqual({ Clip: 'still here', 'Clip (2)': 'faster' });
});
