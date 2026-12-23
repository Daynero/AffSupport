import { describe, expect, it } from 'vitest';
import {
  INSERTS_SLOT_LIMIT,
  type InsertClip,
  type InsertPlacement,
  type InsertZoom
} from '@video-compressor/shared';
import {
  dragInsert,
  duplicateInsert,
  edited,
  freeSlot,
  historyOf,
  laidAround,
  putClip,
  redone,
  rerollHook,
  settled,
  splitInsert,
  undone,
  withHook,
  withHookLength,
  withVolume,
  previewSourceOf,
  without,
  type MontageContext
} from '../apps/web/src/studio/montage/document';
import type { ClipFacts, MontageDoc } from '../apps/web/src/studio/montage/types';
import { blankDoc } from '../apps/web/src/inserts/plan';

/**
 * The montage document's arithmetic: its history (a drag is one step), trimming from the left
 * (the clip's own start moves with the edge), putting a clip where the playhead stands, the hook
 * taking its time from the inserts, and the repeat marks.
 */

const TOTAL = 60_000;

function placement(
  slotIndex: number,
  startMs: number,
  endMs: number,
  over: Partial<InsertPlacement> = {}
): InsertPlacement {
  return {
    slotIndex,
    startMs,
    endMs,
    folder: 'A',
    kind: 'fill',
    clipKey: `clip-${slotIndex}`,
    clipOffsetMs: 1_000,
    loop: false,
    reused: false,
    zoom: 'combo',
    ...over
  };
}

const facts = (key: string): ClipFacts => ({
  key,
  contentId: null,
  name: key,
  folder: 'A',
  durationMs: 10_000,
  width: null,
  height: null
});

const clips: InsertClip[] = [1, 2, 3, 4, 5, 6].map(n => ({
  key: `clip-${n}`,
  folder: 'A',
  durationMs: 10_000
}));

const context: MontageContext = {
  totalMs: TOTAL,
  facts,
  clips,
  hooks: clips,
  hookGapMs: 500
};

const doc = (placements: InsertPlacement[], over: Partial<MontageDoc> = {}): MontageDoc => ({
  placements,
  hook: null,
  hookText: '',
  music: null,
  voiceVolume: 1,
  musicVolume: 1,
  captions: 'classic',
  captionLayout: { scale: 1, y: null },
  tracks: { voiceMuted: false, insertsMuted: false, musicMuted: false, insertsHidden: false },
  ...over
});

const find = (d: MontageDoc, slot: number) => d.placements.find(item => item.slotIndex === slot)!;

describe('history', () => {
  it('turns a whole drag into one step, however many live edits it passed through', () => {
    const start = doc([placement(0, 5_000, 8_000)]);
    let history = historyOf(start);
    for (const delta of [100, 400, 900, 1_500])
      history = edited(history, () => dragInsert(start, 0, 'move', delta, context), true);
    expect(history.past).toHaveLength(0);
    expect(find(history.now, 0).startMs).toBe(6_500);
    history = settled(history);
    expect(history.past).toEqual([start]);
    expect(find(history.now, 0).startMs).toBe(6_500);
    expect(undone(history).now).toBe(start);
    expect(redone(undone(history)).now).toBe(history.now);
  });

  it('records nothing when the edit changes nothing, or the drag came back', () => {
    const start = doc([placement(0, 5_000, 8_000)]);
    const same = edited(historyOf(start), d => ({ ...d }));
    expect(same.past).toHaveLength(0);
    let history = edited(historyOf(start), () => dragInsert(start, 0, 'move', 800, context), true);
    history = edited(history, () => start, true);
    history = settled(history);
    expect(history.past).toHaveLength(0);
    expect(history.anchor).toBeNull();
    expect(history.now).toBe(start);
  });

  it('a plain edit is a step of its own and clears what could be redone', () => {
    const start = doc([placement(0, 5_000, 8_000)]);
    let history = edited(historyOf(start), d => withVolume(d, 0, 0.5));
    history = undone(history);
    expect(history.future).toHaveLength(1);
    history = edited(history, d => withVolume(d, 0, 1.5));
    expect(history.future).toHaveLength(0);
    expect(history.past).toHaveLength(1);
  });
});

describe('trimming from the left', () => {
  it('moves the clip offset with the edge, so the frame under the edge stays under it', () => {
    const start = doc([placement(0, 5_000, 9_000, { clipOffsetMs: 3_000 })]);
    const next = dragInsert(start, 0, 'start', 700, context);
    expect(find(next, 0)).toMatchObject({ startMs: 5_700, endMs: 9_000, clipOffsetMs: 3_700 });
  });

  it('does not run before the start of its clip', () => {
    const start = doc([placement(0, 5_000, 9_000, { clipOffsetMs: 400 })]);
    const next = dragInsert(start, 0, 'start', -3_000, context);
    expect(find(next, 0)).toMatchObject({ startMs: 4_600, clipOffsetMs: 0 });
  });

  it('does not run into the insert before it', () => {
    const start = doc([
      placement(0, 1_000, 3_000),
      placement(1, 5_000, 9_000, { clipOffsetMs: 5_000 })
    ]);
    const next = dragInsert(start, 1, 'start', -4_000, context);
    expect(find(next, 1).startMs).toBe(3_000);
    expect(find(next, 1).clipOffsetMs).toBe(3_000);
  });

  it('keeps the least length an insert may have', () => {
    const start = doc([placement(0, 5_000, 6_000)]);
    const next = dragInsert(start, 0, 'start', 5_000, context);
    expect(find(next, 0).endMs - find(next, 0).startMs).toBeGreaterThanOrEqual(600);
  });
});

describe('putClip', () => {
  const base = doc([placement(0, 5_000, 8_000), placement(1, 12_000, 15_000)]);
  const clip = clips[5]!;

  it('puts the clip in place of the insert under the playhead', () => {
    const put = putClip(base, clip, 6_000, context)!;
    expect(put.slot).toBe(0);
    expect(find(put.doc, 0).clipKey).toBe(clip.key);
    expect(put.doc.placements).toHaveLength(2);
  });

  it('puts a new insert into the gap as long as the others usually are', () => {
    const put = putClip(base, clip, 9_000, context)!;
    expect(put.slot).toBe(2);
    expect(put.doc.placements).toHaveLength(3);
    const made = find(put.doc, 2);
    expect(made.startMs).toBe(9_000);
    expect(made.endMs - made.startMs).toBe(3_000);
    expect(made.endMs).toBeLessThanOrEqual(12_000);
  });

  it('moves a new insert as the recipe says, whatever the ones beside it do', () => {
    const zoomOf = (zoom: InsertZoom) =>
      find(putClip(base, clip, 9_000, { ...context, zoom })!.doc, 2).zoom;
    expect(zoomOf('none')).toBe('none');
    // Between the two there are, so it is the second in turn.
    expect(zoomOf('alternate')).toBe('out');
    const alone = putClip(doc([]), clip, 0, { ...context, zoom: 'none' })!;
    expect(alone.doc.placements[0]!.zoom).toBe('none');
  });

  it('answers null where there is no room for one', () => {
    const tight = doc([placement(0, 5_000, 8_000), placement(1, 8_300, 12_000)]);
    expect(putClip(tight, clip, 8_100, context)).toBeNull();
  });
});

describe('the hook', () => {
  it('takes its time from the inserts, and leaves the rest under their words', () => {
    const start = doc([placement(0, 500, 3_500), placement(1, 5_000, 12_000)]);
    const hook = { clipKey: 'clip-6', durationMs: 4_000, offsetMs: 0 };
    const next = withHook(start, hook, context);
    expect(next.placements.map(item => [item.slotIndex, item.startMs, item.endMs])).toEqual([
      [1, 7_000, 12_000]
    ]);
    // It was cut from the left: the frame under a word is the one that was there.
    expect(find(next, 1).clipOffsetMs).toBe(find(start, 1).clipOffsetMs + 2_000);
    // Another clip, as long, has nothing to make room for.
    expect(withHook(next, { ...hook, clipKey: 'clip-5' }, context).placements).toBe(
      next.placements
    );
  });

  it('a longer hook makes room the same way, and never exceeds what its clip has', () => {
    const start = doc([placement(0, 7_000, 13_000)], {
      hook: { clipKey: 'clip-6', durationMs: 2_000, offsetMs: 4_000 }
    });
    const longer = withHookLength(start, 9_000, context);
    // 10 s of clip, from 4 s: 6 s at most.
    expect(longer.hook?.durationMs).toBe(6_000);
    expect(find(longer, 0)).toMatchObject({ startMs: 9_000, endMs: 13_000 });
  });

  it('a hook swapped for another keeps its length where the clip allows', () => {
    const start = doc([], { hook: { clipKey: 'clip-1', durationMs: 3_000, offsetMs: 0 } });
    const next = rerollHook(start, context, 7);
    expect(next.hook?.clipKey).not.toBe('clip-1');
    expect(next.hook?.durationMs).toBe(3_000);
  });
});

describe('repeats', () => {
  it('marks the second and later showings of a clip, in time order', () => {
    const start = doc([
      placement(0, 2_000, 4_000, { clipKey: 'a' }),
      placement(1, 8_000, 10_000, { clipKey: 'b' }),
      placement(2, 14_000, 16_000, { clipKey: 'c' })
    ]);
    // Clip a put under the playhead at slot 1, which comes after slot 0 in time: the repeat.
    const swapped = putClip(start, { key: 'a', folder: 'A', durationMs: 10_000 }, 8_500, context)!;
    expect(find(swapped.doc, 1).reused).toBe(true);
    expect(find(swapped.doc, 0).reused).toBe(false);
  });

  it('recounts when an insert goes: the next one showing the clip is no longer a repeat', () => {
    const start = doc([
      placement(0, 2_000, 4_000, { clipKey: 'a' }),
      placement(1, 8_000, 10_000, { clipKey: 'a', reused: true })
    ]);
    const next = without(start, 0);
    expect(find(next, 1).reused).toBe(false);
  });
});

describe('volume', () => {
  it('sets an insert, the hook, the voice or the music, within the range', () => {
    const start = doc([placement(0, 5_000, 8_000)], {
      hook: { clipKey: 'clip-6', durationMs: 2_000, offsetMs: 0 }
    });
    expect(find(withVolume(start, 0, 1.5), 0).volume).toBe(1.5);
    expect(withVolume(start, 'hook', 0.5).hook?.volume).toBe(0.5);
    expect(withVolume(start, 'voice', 0.2).voiceVolume).toBe(0.2);
    expect(withVolume(start, 'music', 99).musicVolume).toBeLessThanOrEqual(2);
    expect(withVolume(start, 'voice', -3).voiceVolume).toBe(0);
  });
});

describe('split and duplicate', () => {
  it('cuts an insert in two, the second going on from the frame the first ends on', () => {
    const start = doc([placement(0, 5_000, 9_000, { volume: 0.5 })]);
    const cut = splitInsert(start, 7_000, context)!;
    expect(cut.slot).toBe(1);
    expect(find(cut.doc, 0)).toMatchObject({ startMs: 5_000, endMs: 7_000, clipOffsetMs: 1_000 });
    expect(find(cut.doc, 1)).toMatchObject({
      startMs: 7_000,
      endMs: 9_000,
      clipOffsetMs: 3_000,
      volume: 0.5,
      zoom: 'combo',
      folder: 'A'
    });
    expect(find(cut.doc, 1).reused).toBe(true);
  });

  it('refuses a cut that leaves a part shorter than an insert may be, or none under it', () => {
    const start = doc([placement(0, 5_000, 9_000)]);
    expect(splitInsert(start, 5_300, context)).toBeNull();
    expect(splitInsert(start, 8_700, context)).toBeNull();
    expect(splitInsert(start, 5_000, context)).toBeNull();
    expect(splitInsert(start, 20_000, context)).toBeNull();
  });

  it('counts the cut where the clip itself ends, not where the slot does', () => {
    // clip-0 is 10 s long, offset 8 s: only 2 s of it is left, so the insert shows until 7 s.
    const start = doc([placement(0, 5_000, 12_000, { clipOffsetMs: 8_000 })]);
    expect(splitInsert(start, 6_000, context)).not.toBeNull();
    expect(splitInsert(start, 9_000, context)).toBeNull();
  });

  it('puts the copy in the first room after the insert, as long as the original', () => {
    const start = doc([placement(0, 5_000, 8_000), placement(1, 9_000, 12_000)]);
    const copy = duplicateInsert(start, 0, context)!;
    expect(find(copy.doc, copy.slot)).toMatchObject({
      startMs: 8_000,
      endMs: 9_000,
      clipKey: 'clip-0',
      clipOffsetMs: 1_000
    });
    const roomy = duplicateInsert(doc([placement(0, 5_000, 8_000)]), 0, context)!;
    expect(find(roomy.doc, roomy.slot)).toMatchObject({ startMs: 8_000, endMs: 11_000 });
    expect(find(roomy.doc, roomy.slot).reused).toBe(true);
  });

  it('skips a room that is too small and gives up when there is none', () => {
    const start = doc([
      placement(0, 5_000, 8_000),
      placement(1, 8_300, 11_000),
      placement(2, 13_000, 15_000)
    ]);
    const copy = duplicateInsert(start, 0, context)!;
    expect(find(copy.doc, copy.slot)).toMatchObject({ startMs: 11_000, endMs: 13_000 });
    const short = { ...context, totalMs: 20_000 };
    const full = doc([
      placement(0, 0, 10_000, { clipOffsetMs: 0 }),
      placement(1, 10_200, 20_000, { clipOffsetMs: 0 })
    ]);
    expect(duplicateInsert(full, 0, short)).toBeNull();
    expect(duplicateInsert(full, 9, short)).toBeNull();
  });

  it('numbers a new insert one past the highest, then the smallest free number', () => {
    expect(freeSlot([])).toBe(0);
    expect(freeSlot([placement(0, 0, 1_000), placement(4, 2_000, 3_000)])).toBe(5);
    const top = placement(INSERTS_SLOT_LIMIT - 1, 0, 1_000);
    expect(freeSlot([placement(0, 2_000, 3_000), top])).toBe(1);
  });
});

describe('the preview of a finished video', () => {
  const input = {
    main: 'main',
    totalMs: TOTAL,
    width: 1080,
    height: 1920,
    words: [],
    facts: () => null
  };
  const burned = {
    top: 1700,
    bottom: 1800,
    lineTop: 1720,
    lineBottom: 1780,
    kind: 'over' as const,
    inks: [[255, 255, 255]] as [number, number, number][],
    boxes: [],
    shadow: [],
    ringLuma: 40
  };
  const plain = {
    placements: [],
    hook: null,
    hookText: '',
    music: null,
    voiceVolume: 1,
    musicVolume: 1,
    captions: 'none',
    captionLayout: { scale: 1, y: null },
    tracks: { voiceMuted: false, insertsMuted: false, musicMuted: false, insertsHidden: false }
  } as MontageDoc;

  it('carries the burned captions, even when none were found, and only then', () => {
    expect(previewSourceOf(plain, { ...input, burned }).burned).toBe(burned);
    expect(previewSourceOf(plain, { ...input, burned: null }).burned).toBeNull();
    expect(previewSourceOf(plain, input)).not.toHaveProperty('burned');
  });
});

describe('another rhythm around what a person placed', () => {
  const at = (slotIndex: number, startMs: number, endMs: number, own = false): InsertPlacement => ({
    slotIndex,
    startMs,
    endMs,
    folder: 'A',
    kind: 'fill',
    clipKey: `clip-${own ? 'own' : 'new'}-${slotIndex}`,
    clipOffsetMs: 0,
    loop: false,
    reused: false,
    zoom: 'none',
    ...(own ? { byHand: true as const } : {})
  });
  const holding = (...placements: InsertPlacement[]) => ({ ...blankDoc(), placements });

  it('leaves it where it is, trims what would lie on it and drops what has no room', () => {
    const own = at(1, 10_000, 14_000, true);
    const doc = holding(at(0, 0, 5_000), own);
    const next = laidAround(doc, [
      at(0, 2_000, 8_000),
      at(1, 8_000, 12_000), // 2 s are left of it before the person's own
      at(2, 12_000, 18_000), // 4 s are left after it
      at(3, 20_000, 24_000)
    ]).placements;
    expect(next).toContainEqual(own);
    expect(next.map(({ startMs, endMs }) => [startMs, endMs])).toEqual([
      [2_000, 8_000],
      [10_000, 14_000],
      [14_000, 18_000],
      [20_000, 24_000]
    ]);
    expect(new Set(next.map(item => item.slotIndex)).size).toBe(next.length);
  });

  it('lays the rhythm as it is when nothing was placed by hand', () => {
    const laid = [at(0, 1_000, 5_000)];
    expect(laidAround(holding(at(0, 0, 4_000)), laid).placements).toBe(laid);
  });
});
