import { describe, expect, it } from 'vitest';
import type { LaunchDraft, LaunchSourceSnapshot } from '@video-compressor/shared';
import { mergeLaunchDraft } from '../apps/web/src/team/launches/launchDraftMerge';

const draft = (fields: Record<string, unknown>) => fields as unknown as LaunchDraft;
const sources = (offer: string) => ({ offer }) as unknown as LaunchSourceSnapshot;

describe('mergeLaunchDraft', () => {
  it('keeps what only this editor changed and takes what only the newer draft changed', () => {
    const merged = mergeLaunchDraft(
      { config: draft({ age: 45, maxBudget: 40, notes: [] }), sources: null },
      { config: draft({ age: 50, maxBudget: 40, notes: [] }), sources: null },
      { config: draft({ age: 45, maxBudget: 70, notes: [] }), sources: null }
    );
    expect(merged.config).toEqual({ age: 50, maxBudget: 70, notes: [] });
    expect(merged.clashes).toEqual([]);
  });

  it('keeps the value on screen when both changed the same field, and names it', () => {
    const merged = mergeLaunchDraft(
      { config: draft({ age: 45, catalog: { productCount: 400 } }), sources: null },
      { config: draft({ age: 45, catalog: { productCount: 120 } }), sources: null },
      { config: draft({ age: 45, catalog: { productCount: 300 } }), sources: null }
    );
    expect(merged.config).toEqual({ age: 45, catalog: { productCount: 120 } });
    expect(merged.clashes).toEqual(['catalog']);
  });

  it('is no clash when both sides reached the same value, and is unchanged by a version-only move', () => {
    const base = { config: draft({ age: 45, gender: 'f' }), sources: sources('A') };
    const mine = { config: draft({ age: 50, gender: 'f' }), sources: sources('A') };
    expect(mergeLaunchDraft(base, mine, { ...base }).config).toEqual(mine.config);
    const same = mergeLaunchDraft(base, mine, {
      config: draft({ age: 50, gender: 'f' }),
      sources: sources('A')
    });
    expect(same.clashes).toEqual([]);
    expect(same.config).toEqual(mine.config);
  });

  it('drops a field the newer draft removed and keeps one this editor added', () => {
    const merged = mergeLaunchDraft(
      { config: draft({ age: 45, advantagePlus: true }), sources: null },
      { config: draft({ age: 45, advantagePlus: true, creativeAlias: 'v2' }), sources: null },
      { config: draft({ age: 45 }), sources: null }
    );
    expect(merged.config).toEqual({ age: 45, creativeAlias: 'v2' });
  });

  it('keeps a colleague’s note beside the one being written, and names only a note both changed', () => {
    const note = (id: string, text: string) => ({ id, title: '', text });
    const notes = (...list: Array<ReturnType<typeof note>>) => ({
      config: draft({ notes: list }),
      sources: null
    });
    const base = notes(note('1', 'a'), note('2', 'b'), note('3', 'c'));
    const added = mergeLaunchDraft(
      base,
      notes(note('1', 'mine'), note('2', 'b'), note('3', 'c')),
      // A new one, an edited one, and one deleted.
      notes(note('1', 'a'), note('2', 'theirs'), note('4', 'new'))
    );
    expect(added.config.notes).toEqual([note('1', 'mine'), note('2', 'theirs'), note('4', 'new')]);
    expect(added.clashes).toEqual([]);
    // The same note on both sides, as this page's own save seen before its answer also is: what
    // is on screen stands, once, however often it is merged.
    const same = mergeLaunchDraft(base, notes(note('1', 'mine')), notes(note('1', 'theirs')));
    expect(same.config.notes).toEqual([note('1', 'mine')]);
    expect(same.clashes).toEqual(['notes']);
  });

  it('keeps sources this editor resolved, otherwise takes the newer ones', () => {
    const base = { config: draft({ age: 45 }), sources: null };
    expect(
      mergeLaunchDraft(
        base,
        { ...base, sources: sources('mine') },
        { ...base, sources: sources('theirs') }
      ).sources
    ).toEqual(sources('mine'));
    expect(mergeLaunchDraft(base, base, { ...base, sources: sources('theirs') }).sources).toEqual(
      sources('theirs')
    );
  });
});
