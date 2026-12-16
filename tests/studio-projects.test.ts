import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { projectStore } from '../apps/web/src/studio/project/store';
import {
  MemoryStudioDatabase,
  replaceStudioDatabase,
  type StudioDatabase
} from '../apps/web/src/studio/store/db';
import type { StudioProject } from '../apps/web/src/studio/project/types';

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
