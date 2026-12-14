// @vitest-environment jsdom
import { it, expect } from 'vitest';
import {
  openDraft,
  resultHistory,
  filterResults,
  type MovieRecord,
  type StudioDraft
} from '../apps/web/src/inserts/draft';
import { INITIAL_SETUP } from '../apps/web/src/inserts/job';
it('restores the selected cut and prevents a stale tab overwriting it', () => {
  const first = openDraft('actor:space'),
    other = openDraft('actor:space');
  const value: StudioDraft = {
    setup: { ...INITIAL_SETUP, voice: { id: 'v', name: 'video' } },
    planKey: 'x',
    versions: { v: '1' },
    plans: [{ variation: 1, placements: [], hook: null, music: null, uses: [] }],
    variation: '0',
    edits: {}
  };
  expect(first.save(value)).toBe('saved');
  expect(other.save(value)).toBe('stale');
  expect(openDraft('actor:space').initial).toEqual(value);
  expect(openDraft('other:space').initial).toBeNull();
  expect(openDraft('actor:other').initial).toBeNull();
});

it('finds old projects by source or output without losing delivery uncertainty', () => {
  const old: StudioDraft = {
    setup: { ...INITIAL_SETUP, voice: { id: 'old', name: 'Місто.mp4' } },
    history: [],
    planKey: 'old',
    versions: {},
    plans: [{ variation: 1, placements: [], hook: null, music: null, uses: [] }],
    variation: '0',
    edits: {}
  };
  const base = { target: 'space' as const, started: 10, index: 0, folderId: null };
  const done: MovieRecord = {
    ...base,
    id: 'a',
    result: { state: 'done', name: 'Sunset.mp4', materialId: 'exact' }
  };
  old.history = [done, { ...base, id: 'b', result: { state: 'failed', code: 'unknown' } }];
  const next = {
    ...old,
    setup: { ...old.setup, voice: { id: 'next', name: 'New.mp4' } },
    history: [{ ...base, id: 'c', result: { state: 'canceled' as const } }],
    previousResults: resultHistory(old)
  };
  expect(openDraft('history:space').save(next)).toBe('saved');
  const records = resultHistory(openDraft('history:space').initial);
  expect(records.map(r => r.id)).toEqual(['c', 'a', 'b']);
  expect(filterResults(records, ' МІСТО ', 'all').map(r => r.id)).toEqual(['a', 'b']);
  expect(filterResults(records, 'sunSET', 'done')[0].result).toEqual(done.result);
  expect(filterResults(records, '', 'failed')).toHaveLength(0);
  expect(filterResults(records, '', 'unknown')[0].id).toBe('b');
  expect(filterResults(records, 'New', 'canceled')[0].id).toBe('c');
  expect(resultHistory(openDraft('history:other').initial)).toEqual([]);
  expect(resultHistory({ ...next, previousResults: [...records, ...records] })).toHaveLength(3);
  expect(
    resultHistory({
      ...next,
      previousResults: Array.from({ length: 60 }, (_, i) => ({ ...done, id: String(i) }))
    })
  ).toHaveLength(50);
});
