import { beforeEach, describe, expect, it } from 'vitest';
import { WorkspaceMutationJournal } from '../apps/web/src/team/workspace/mutationJournal';

/**
 * Production 2026-12-21: a catalog whose bulk delete of 13.12 never finished stayed in the
 * browser's journal and made every later start over a set that contained it refuse with
 * PROCESS_RESULT_UNCERTAIN, so the owner could not delete 53 catalogs. `heldBy` names the ones
 * held, so the rest can be started.
 */
const ACTOR = '11111111-1111-4111-8111-111111111111';
const TEAM = '22222222-2222-4222-8222-222222222222';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

class MemoryStorage implements Storage {
  private readonly data = new Map<string, string>();
  get length() {
    return this.data.size;
  }
  clear() {
    this.data.clear();
  }
  getItem(key: string) {
    return this.data.get(key) ?? null;
  }
  key(index: number) {
    return [...this.data.keys()][index] ?? null;
  }
  removeItem(key: string) {
    this.data.delete(key);
  }
  setItem(key: string, value: string) {
    this.data.set(key, value);
  }
}

describe('the ids an unfinished bulk trash holds', () => {
  let storage: MemoryStorage;
  let journal: WorkspaceMutationJournal;
  beforeEach(() => {
    storage = new MemoryStorage();
    journal = new WorkspaceMutationJournal('bulk-trash', ACTOR, TEAM, storage);
  });

  it('names the overlap, and a start over the rest is accepted', () => {
    journal.acquire([id(1), id(2)]);
    const selection = [id(2), id(3), id(4)];
    // As before the change: the whole set is refused.
    expect(() => journal.acquire(selection)).toThrowError(/PROCESS_RESULT_UNCERTAIN/u);
    expect(journal.heldBy(selection)).toEqual([id(2)]);
    expect(() => journal.acquire([id(3), id(4)])).not.toThrow();
  });

  it('holds nothing when nothing is pending, or when the intent covers exactly this set', () => {
    expect(journal.heldBy([id(1), id(2)])).toEqual([]);
    journal.acquire([id(1), id(2)]);
    // The same set is resumed by `acquire`, not refused.
    expect(journal.heldBy([id(2), id(1)])).toEqual([]);
    expect(() => journal.acquire([id(2), id(1)])).not.toThrow();
  });

  it('leaves another team, another action and a finished intent alone', () => {
    const intent = journal.acquire([id(1)]);
    const otherTeam = new WorkspaceMutationJournal(
      'bulk-trash',
      ACTOR,
      '33333333-3333-4333-8333-333333333333',
      storage
    );
    const restore = new WorkspaceMutationJournal('restore', ACTOR, TEAM, storage);
    expect(otherTeam.heldBy([id(1)])).toEqual([]);
    expect(restore.heldBy([id(1)])).toEqual([]);
    journal.confirmed(intent.id);
    expect(journal.heldBy([id(1), id(2)])).toEqual([]);
  });
});
