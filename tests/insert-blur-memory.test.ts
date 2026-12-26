// @vitest-environment jsdom
/**
 * What a person hid is remembered by its clip, for the inserts and the hook alike: whichever way
 * the clip comes back onto the lanes, it comes back hidden. One test for each of the ways.
 */
import { describe, expect, it } from 'vitest';
import type { InsertClip, InsertPlacement, InsertsAnswer } from '@video-compressor/shared';
import { INITIAL_SETUP } from '../apps/web/src/inserts/job';
import { blankDoc, composedDocs } from '../apps/web/src/inserts/plan';
import { blankData, parseProjectData } from '../apps/web/src/inserts/project';
import { filledDocs } from '../apps/web/src/inserts/reinsert/fill';
import {
  dragInsert,
  duplicateInsert,
  edited,
  historyOf,
  laidAround,
  laidIn,
  layFiles,
  putClip,
  redone,
  replaceClip,
  rerollHook,
  rerollInsert,
  splitInsert,
  undone,
  withBlur,
  withClipKey,
  withClipReturned,
  withHook,
  withHookClip,
  withHookLength,
  without,
  type MontageContext
} from '../apps/web/src/studio/montage/document';
import type { ClipFacts, MontageDoc, MontageHook } from '../apps/web/src/studio/montage/types';

const facts = (key: string, folder = 'A', durationMs = 9000): ClipFacts => ({
  key,
  contentId: null,
  name: key,
  folder,
  durationMs,
  width: 1080,
  height: 1920
});
const clip = (key: string, folder = 'A'): InsertClip => ({ key, folder, durationMs: 9000 });
const X = clip('X');
const Y = clip('Y');
const context = (over: Partial<MontageContext> = {}): MontageContext => ({
  totalMs: 60_000,
  facts: key => facts(key),
  clips: [X, Y],
  hooks: [X, Y],
  hookGapMs: 500,
  ...over
});
const placement = (slotIndex: number, clipKey: string, blur?: number): InsertPlacement => ({
  slotIndex,
  startMs: 10_000 + slotIndex * 5000,
  endMs: 13_000 + slotIndex * 5000,
  folder: 'A',
  kind: 'fill',
  clipKey,
  clipOffsetMs: 0,
  loop: false,
  reused: false,
  zoom: 'combo',
  ...(blur ? { blur } : {})
});
const hookOf = (clipKey: string, blur?: number): MontageHook => ({
  clipKey,
  durationMs: 2000,
  offsetMs: 0,
  ...(blur ? { blur } : {})
});
const docOf = (hook: MontageHook | null, ...placements: InsertPlacement[]): MontageDoc => ({
  ...blankDoc(),
  hook,
  placements
});
const blurs = (doc: MontageDoc, key: string) =>
  doc.placements.filter(item => item.clipKey === key).map(item => item.blur ?? 0);

/** X hidden on 80 and taken out, in each of the two places it can have stood. */
const taken: readonly [string, MontageDoc][] = [
  ['an insert', without(docOf(null, placement(0, 'X', 80), placement(1, 'Z')), 0)],
  ['the hook', without(docOf(hookOf('X', 80), placement(1, 'Z')), 'hook')]
];

describe.each(taken)('a clip hidden as %s and taken out', (_, doc) => {
  it('is hidden when it is put into free room or over an insert', () => {
    expect(blurs(putClip(doc, X, 30_000, context())!.doc, 'X')).toEqual([80]);
    expect(blurs(putClip(doc, X, 16_000, context())!.doc, 'X')).toEqual([80]);
    expect(blurs(replaceClip(doc, 1, X, context()), 'X')).toEqual([80]);
    expect(blurs(layFiles(doc, [X], null, 30_000, context()).doc, 'X')).toEqual([80]);
  });

  it('is hidden when «another clip» brings it', () => {
    expect(blurs(rerollInsert(doc, 1, context({ clips: [X] }), 1), 'X')).toEqual([80]);
  });

  it('is hidden as the hook, by a press, by «another clip» and by the recipe', () => {
    const open = withBlur(withHook(doc, hookOf('Y'), context()), ['hook'], 0);
    expect(open.hook?.blur).toBeUndefined();
    expect(withHookClip(open, X, context()).hook?.blur).toBe(80);
    expect(rerollHook(open, context({ hooks: [X] }), 1).hook?.blur).toBe(80);
    expect(withHook(open, hookOf('X'), context()).hook?.blur).toBe(80);
    expect(withHook(open, { ...hookOf('X'), durationMs: 3000 }, context()).hook?.blur).toBe(80);
  });

  it('is hidden by another rhythm, which leaves the others open', () => {
    const next = laidAround(doc, [placement(0, 'X'), placement(1, 'Y')]);
    expect([blurs(next, 'X'), blurs(next, 'Y')]).toEqual([[80], [0]]);
  });

  it('is hidden by a montage made anew, in a new variation too', () => {
    const answer: InsertsAnswer = {
      themes: [{ startMs: 0, endMs: 60_000, folder: 'A', kind: 'theme' }],
      wish: [],
      without: []
    };
    const made = composedDocs({
      scope: 'scope',
      setup: { ...INITIAL_SETUP, variations: 2 },
      answer,
      at: 5,
      words: [],
      durationMs: 60_000,
      clips: [facts('X'), facts('Y')],
      hooks: [],
      music: [],
      current: [doc]
    });
    expect(made).toHaveLength(2);
    for (const next of made) {
      expect(blurs(next, 'X').length).toBeGreaterThan(0);
      expect(blurs(next, 'X').every(blur => blur === 80)).toBe(true);
      expect(blurs(next, 'Y').some(blur => blur > 0)).toBe(false);
    }
  });

  it('is hidden by the first fill of «replace inserts»', () => {
    const base = { ...doc, placements: [] };
    const [next] = filledDocs(
      {
        scope: 'scope',
        setup: { ...INITIAL_SETUP, variations: 1 },
        at: 5,
        words: [],
        durationMs: 60_000,
        clips: [facts('X')],
        fixed: [{ startMs: 5000, endMs: 8000 }]
      },
      [base]
    );
    expect(blurs(next!, 'X')).toEqual([80]);
  });

  it('is hidden when it stands again after a file that did not get there', () => {
    const before = docOf(hookOf('X'), placement(1, 'X'));
    const now: MontageDoc = {
      ...docOf(hookOf('local:1'), placement(1, 'local:1')),
      hidden: doc.hidden
    };
    const back = withClipReturned(now, 'local:1', [before]);
    expect([blurs(back, 'X'), back.hook?.blur]).toEqual([[80], 80]);
  });

  it('is hidden under the key the space has it by', () => {
    const put = putClip(doc, clip('local:1'), 30_000, context())!.doc;
    expect(blurs(withClipKey(put, 'local:1', 'X'), 'X')).toEqual([80]);
    const open = withBlur(withHook(doc, hookOf('local:1'), context()), ['hook'], 0);
    expect(withClipKey(open, 'local:1', 'X').hook?.blur).toBe(80);
  });

  it('is open again once the person uncovers it, and stays so', () => {
    const put = putClip(doc, X, 30_000, context())!;
    const open = withBlur(put.doc, [put.slot], 0);
    expect(blurs(dragInsert(open, put.slot, 'move', 500, context()), 'X')).toEqual([0]);
    expect(blurs(without(open, 1), 'X')).toEqual([0]);
    expect(blurs(putClip(without(open, put.slot), X, 30_000, context())!.doc, 'X')).toEqual([0]);
    expect(blurs(laidAround(open, [placement(0, 'X')]), 'X')).toEqual([0]);
  });

  it('is open where «undo» goes back to before it was hidden, and hidden again by «redo»', () => {
    const put = putClip(doc, X, 30_000, context())!;
    const start = historyOf(withBlur(put.doc, [put.slot], 0));
    const hidden = edited(start, now => withBlur(now, [put.slot], 60));
    const gone = edited(hidden, now => without(now, put.slot));
    expect(blurs(undone(gone).now, 'X')).toEqual([60]);
    expect(blurs(undone(undone(gone)).now, 'X')).toEqual([0]);
    const again = redone(redone(undone(undone(gone)))).now;
    expect(blurs(putClip(again, X, 30_000, context())!.doc, 'X')).toEqual([60]);
  });
});

describe('a hidden clip', () => {
  it('comes back to the hook hidden after the one between was uncovered', () => {
    const next = rerollHook(docOf(hookOf('X', 80)), context(), 1);
    expect(next.hook).toMatchObject({ clipKey: 'Y', blur: 80 });
    const open = withBlur(next, ['hook'], 0);
    expect(rerollHook(open, context(), 2).hook).toMatchObject({ clipKey: 'X', blur: 80 });
    // The one the person uncovered stays open where the hook before it is open too.
    const other = withBlur(withHookClip(open, clip('Q'), context()), ['hook'], 0);
    expect(withHookClip(other, Y, context()).hook?.blur).toBeUndefined();
  });

  it('is hidden among the inserts while it is the hook', () => {
    const doc = docOf(hookOf('X', 80), placement(1, 'Z'));
    expect(blurs(laidAround(doc, [placement(0, 'X')]), 'X')).toEqual([80]);
    expect(blurs(putClip(doc, X, 30_000, context())!.doc, 'X')).toEqual([80]);
  });

  it('is remembered when an open copy of it is left', () => {
    const doc = docOf(null, placement(0, 'X', 80), placement(1, 'X'));
    const left = without(doc, 0);
    // The copy that was open is not touched: neither by this nor when it is cut or repeated.
    expect(blurs(left, 'X')).toEqual([0]);
    expect(blurs(splitInsert(left, 16_500, context())!.doc, 'X')).toEqual([0, 0]);
    expect(blurs(duplicateInsert(left, 1, context())!.doc, 'X')).toEqual([0, 0]);
    expect(blurs(putClip(left, X, 30_000, context())!.doc, 'X')).toEqual([0, 80]);
  });

  it('is hidden in both parts of it and in its copy', () => {
    const doc = docOf(null, placement(0, 'X', 80));
    expect(blurs(splitInsert(doc, 11_500, context())!.doc, 'X')).toEqual([80, 80]);
    expect(blurs(duplicateInsert(doc, 0, context())!.doc, 'X')).toEqual([80, 80]);
  });

  it('is remembered when a longer hook takes its place', () => {
    const doc = docOf(hookOf('Y'), { ...placement(0, 'X', 80), startMs: 2600, endMs: 4000 });
    const long = withHookLength(doc, 6000, context());
    expect(long.placements).toEqual([]);
    expect(blurs(putClip(long, X, 30_000, context())!.doc, 'X')).toEqual([80]);
  });

  it('is as hidden as it was where the same clip is laid anew in its place', () => {
    const doc = docOf(hookOf('X', 80), { ...placement(0, 'X'), blur: 60 });
    const anew = laidIn(doc, [placement(0, 'X')], hookOf('X'));
    expect(blurs(anew, 'X')).toEqual([60]);
    expect(anew.hook?.blur).toBe(80);
  });

  it('in the hook alone says nothing of the folder it is also laid from', () => {
    const doc = docOf(hookOf('X', 80), placement(0, 'X'));
    const open = withBlur(withHookClip(doc, clip('V', 'V'), context()), ['hook'], 0);
    expect(laidAround(without(open, 0), [placement(0, 'Y')]).placements[0]!.blur).toBeUndefined();
  });

  it('is not remembered twice once its file has a new key', () => {
    const doc = docOf(hookOf('Z'), placement(0, 'local:1', 90));
    const there = withClipKey(doc, 'local:1', 'S');
    expect(blurs(there, 'S')).toEqual([90]);
    expect(there.hidden).toBeUndefined();
  });

  it('is remembered under its new key, and the hook the person uncovered stays open', () => {
    const doc = docOf(hookOf('local:1', 80), placement(0, 'Z'));
    const there = withClipKey(doc, 'local:1', 'S');
    expect(there.hook).toMatchObject({ clipKey: 'S', blur: 80 });
    expect(blurs(putClip(there, clip('S'), 30_000, context())!.doc, 'S')).toEqual([80]);
    const gone = withClipKey(without(doc, 'hook'), 'local:1', 'S');
    expect(blurs(putClip(gone, clip('S'), 30_000, context())!.doc, 'S')).toEqual([80]);
    const open = withBlur(
      withHook(without(doc, 'hook'), hookOf('local:2'), context()),
      ['hook'],
      0
    );
    expect(withClipKey(open, 'local:2', 'T').hook?.blur).toBeUndefined();
  });

  it('is remembered by a stored project, and a hook’s strength that cannot be read is the strongest', () => {
    const stored = (doc: object) =>
      parseProjectData({ ...blankData(INITIAL_SETUP), composed: 'key', docs: [doc] })!.docs[0]!;
    const doc = stored(JSON.parse(JSON.stringify(taken[1][1])) as object);
    expect(blurs(putClip(doc, X, 30_000, context())!.doc, 'X')).toEqual([80]);
    expect(stored({ ...blankDoc(), hiddenHook: 'x' }).hiddenHook).toBe(100);
    // Stored by a version that kept the hook's strength alone: the next hook has it, as before.
    const old = stored({ ...blankDoc(), hiddenHook: 70 });
    expect(withHook(old, hookOf('Y'), context()).hook?.blur).toBe(70);
    expect(stored(blankDoc())).toEqual(blankDoc());
  });
});
