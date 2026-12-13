// @vitest-environment jsdom
import { it, expect } from 'vitest';
import { openDraft, type StudioDraft } from '../apps/web/src/inserts/draft';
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
