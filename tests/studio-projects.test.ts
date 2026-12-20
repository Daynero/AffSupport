import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { projectStore, readyShelf, uniqueProjectName } from '../apps/web/src/studio/project/store';
import { ProjectSession, type ProjectBlueprint } from '../apps/web/src/studio/project/useProject';
import { readyOf } from '../apps/web/src/inserts/project';
import type { MovieRecord } from '../apps/web/src/studio/export/types';
import {
  MemoryStudioDatabase,
  replaceStudioDatabase,
  type StudioDatabase
} from '../apps/web/src/studio/store/db';
import type { StudioProject, StudioProjectSummary } from '../apps/web/src/studio/project/types';

let restore = () => {};
beforeEach(() => {
  restore = replaceStudioDatabase(new MemoryStudioDatabase());
});
afterEach(() => restore());

const draft = (id: string, extra: Partial<StudioProject<string>> = {}) => ({
  id,
  tool: 'inserts',
  name: `Montage ${id}`,
  cover: null,
  variations: 1,
  durationMs: null,
  ready: [],
  createdAt: 1,
  revision: 0,
  data: 'data',
  ...extra
});

describe('the project store', () => {
  it('saves a new project and the next save with the revision it was given', async () => {
    const store = projectStore('a');
    const first = await store.save(draft('p'));
    expect(first).toEqual({ state: 'saved', revision: 1 });
    const second = await store.save({ ...draft('p'), revision: 1, data: 'next' });
    expect(second).toEqual({ state: 'saved', revision: 2 });
    expect((await store.open<string>('p'))?.data).toBe('next');
  });

  it('writes nothing when the revision is not the stored one', async () => {
    const store = projectStore('a');
    await store.save(draft('p'));
    await store.save({ ...draft('p'), revision: 1, data: 'newer' });
    const late = await store.save({ ...draft('p'), revision: 1, data: 'late' });
    expect(late).toEqual({ state: 'stale', revision: 1 });
    expect((await store.open<string>('p'))?.data).toBe('newer');
    // A new project never overwrites one with the same id.
    expect((await store.save(draft('p'))).state).toBe('stale');
  });

  it('lists newest first without the data, and forgets what was removed', async () => {
    const store = projectStore('a');
    const times = [10, 30, 20];
    const now = vi_now(times);
    await store.save(draft('x'));
    await store.save(draft('y'));
    await store.save(draft('z'));
    now.restore();
    const listed = await store.list();
    expect(listed.map(item => item.id)).toEqual(['y', 'z', 'x']);
    expect(listed.every(item => !('data' in item))).toBe(true);
    await store.remove('y');
    expect((await store.list()).map(item => item.id)).toEqual(['z', 'x']);
    expect(await store.open('y')).toBeNull();
  });

  it('does not show a scope the projects of another', async () => {
    await projectStore('a').save(draft('p'));
    expect(await projectStore('b').list()).toEqual([]);
    expect(await projectStore('b').open('p')).toBeNull();
    // A scope that begins with another's name is still another scope.
    expect(await projectStore('a/').list()).toEqual([]);
  });

  it('tells its listeners about a save and a removal, until they stop', async () => {
    const store = projectStore('a');
    let told = 0;
    const stop = store.subscribe(() => told++);
    await store.save(draft('p'));
    await store.remove('p');
    stop();
    await store.save(draft('q'));
    expect(told).toBe(2);
  });

  it('says failed when the storage refuses, and writes nothing', async () => {
    const broken: StudioDatabase = {
      get: () => Promise.reject(new Error('STUDIO_STORAGE')),
      list: () => Promise.reject(new Error('STUDIO_STORAGE')),
      update: () => Promise.reject(new Error('STUDIO_STORAGE')),
      delete: () => Promise.reject(new Error('STUDIO_STORAGE'))
    };
    restore();
    restore = replaceStudioDatabase(broken);
    const store = projectStore('a');
    expect(await store.save(draft('p'))).toEqual({ state: 'failed', revision: 0 });
    await expect(store.list()).rejects.toThrow();
  });
});

/** Clock for `updatedAt`: each call answers the next time. */
function vi_now(times: number[]) {
  const real = Date.now;
  let index = 0;
  Date.now = () => times[index++] ?? real();
  return {
    restore: () => {
      Date.now = real;
    }
  };
}

describe('the name of a new project', () => {
  it('is the video’s, then “(2)”, “(3)” with the smallest number that is free', () => {
    expect(uniqueProjectName('Clip', [])).toBe('Clip');
    expect(uniqueProjectName('Clip', ['Clip'])).toBe('Clip (2)');
    expect(uniqueProjectName('Clip', ['Clip', 'Clip (2)', 'clip (4)'])).toBe('Clip (3)');
    expect(uniqueProjectName('Clip', ['Other', ' CLIP '])).toBe('Clip (2)');
    // One that has a number counts on from it.
    expect(uniqueProjectName('Clip (3)', ['Clip', 'Clip (3)', 'Clip (4)'])).toBe('Clip (5)');
    expect(uniqueProjectName('Clip (3)', ['Clip'])).toBe('Clip (3)');
  });

  it('is taken by a second project made from the same video, once, before its first save', async () => {
    const store = projectStore('a');
    await store.save(draft('first', { name: 'Clip' }));
    const blueprint: ProjectBlueprint<{ video: string }> = {
      tool: 'inserts',
      blank: () => ({ video: '' }),
      parse: raw => raw as { video: string },
      video: data => (data.video ? { name: data.video } : null),
      summary: () => ({ cover: null, variations: 0, durationMs: null, ready: [] })
    };
    const second = store.begin();
    const session = new ProjectSession(store, second, blueprint);
    await session.start();
    session.update({ data: { video: 'Clip.mp4' } });
    session.flush();
    await vi.waitFor(async () => expect((await store.open(second))?.name).toBe('Clip (2)'));
    expect(session.get().project?.name).toBe('Clip (2)');
    // A later save does not look again: the name is now the project's own.
    session.update({ data: { video: 'Clip.mp4' } });
    session.flush();
    await vi.waitFor(async () => expect((await store.open(second))?.revision).toBe(2));
    expect((await store.open(second))?.name).toBe('Clip (2)');
    session.dispose();
  });
});

describe('a project that is not there', () => {
  const blueprint: ProjectBlueprint<{ video: string }> = {
    tool: 'inserts',
    blank: () => ({ video: '' }),
    parse: raw => raw as { video: string },
    video: data => (data.video ? { name: data.video } : null),
    summary: () => ({ cover: null, variations: 0, durationMs: null, ready: [] })
  };

  it('is missing when nobody began it, and nothing is made or saved', async () => {
    const store = projectStore('a');
    const session = new ProjectSession(store, 'stale-link', blueprint);
    await session.start();
    expect(session.get()).toMatchObject({ state: 'missing', project: null });
    session.update({ data: { video: 'Clip.mp4' } });
    session.flush();
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(await store.list()).toEqual([]);
    session.dispose();
  });

  it('is an empty project, ready, when this store began it', async () => {
    const store = projectStore('a');
    const session = new ProjectSession(store, store.begin(), blueprint);
    await session.start();
    expect(session.get().state).toBe('ready');
    expect(session.get().project?.data).toEqual({ video: '' });
    session.dispose();
  });

  it('stays begun for a new store of the same tab, through the session storage', () => {
    const kept = new Map<string, string>();
    vi.stubGlobal('sessionStorage', {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => void kept.set(key, value)
    });
    try {
      const id = projectStore('a').begin();
      expect(projectStore('a').begun(id)).toBe(true);
      expect(projectStore('a').begun('another')).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('the finished videos', () => {
  const summary = (id: string, ready: StudioProjectSummary['ready']) =>
    ({ ...draft(id), ready, data: undefined }) as unknown as StudioProjectSummary;

  it('are collected from every project, newest first, each file once', () => {
    const shelf = readyShelf([
      summary('p1', [
        { id: 'a', name: 'A.mp4', at: 10 },
        { id: 'c', name: 'C.mp4', at: 5 }
      ]),
      summary('p2', [
        { id: 'b', name: 'B.mp4', at: 30 },
        { id: 'a', name: 'A.mp4', at: 20 }
      ])
    ]);
    expect(shelf.map(video => [video.id, video.project.id])).toEqual([
      ['b', 'p2'],
      ['a', 'p2'],
      ['c', 'p1']
    ]);
  });

  it('are none for a project saved before the field existed', async () => {
    const store = projectStore('old');
    const { ready, ...old } = draft('p');
    void ready;
    await store.save(old as never);
    expect((await store.list())[0]?.ready).toEqual([]);
    expect((await store.open('p'))?.ready).toEqual([]);
    expect(readyShelf(await store.list())).toEqual([]);
  });

  it('are what an inserts project exported: done, in the space, newest first, at most twenty', () => {
    const record = (n: number, result: MovieRecord['result']): MovieRecord => ({
      id: `r${n}`,
      target: 'space',
      index: 0,
      started: n,
      folderId: 'f',
      result
    });
    const done = Array.from({ length: 25 }, (_, n) =>
      record(n + 1, { state: 'done', name: `V${n}.mp4`, materialId: `m${n}` })
    );
    const ready = readyOf([
      record(99, { state: 'failed' }),
      record(98, { state: 'done', name: 'Local.mp4' }),
      record(97, { state: 'done', name: 'Again.mp4', materialId: 'm3' }),
      ...done
    ]);
    expect(ready).toHaveLength(20);
    expect(ready[0]).toMatchObject({ id: 'm3', name: 'Again.mp4', at: 97, folderId: 'f' });
    expect(new Set(ready.map(video => video.id)).size).toBe(20);
  });
});
