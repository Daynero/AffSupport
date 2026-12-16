import { describe, expect, it } from 'vitest';
import type { InsertClip, InsertPlacement } from '@video-compressor/shared';
import {
  dragInsert,
  edited,
  historyOf,
  putClip,
  redone,
  rerollHook,
  settled,
  undone,
  withHook,
  withHookLength,
  withVolume,
  without,
  type MontageContext
} from '../apps/web/src/studio/montage/document';
import type { ClipFacts, MontageDoc } from '../apps/web/src/studio/montage/types';

/**
 * The montage document's arithmetic: its history (a drag is one step), trimming from the left
 * (the clip's own start moves with the edge), putting a clip where the playhead stands, the hook
 * pushing the inserts, and the repeat marks.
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

  it('answers null where there is no room for one', () => {
    const tight = doc([placement(0, 5_000, 8_000), placement(1, 8_300, 12_000)]);
    expect(putClip(tight, clip, 8_100, context)).toBeNull();
  });
});

describe('the hook', () => {
  it('pushes the inserts it would cover past its end and the gap', () => {
    const start = doc([placement(0, 500, 3_500), placement(1, 6_000, 9_000)]);
    const next = withHook(start, { clipKey: 'clip-6', durationMs: 4_000, offsetMs: 0 }, context);
    expect(find(next, 0).startMs).toBe(4_500);
    expect(find(next, 0).endMs - find(next, 0).startMs).toBe(3_000);
    expect(find(next, 1).startMs).toBeGreaterThanOrEqual(find(next, 0).endMs);
  });

  it('a longer hook makes room the same way, and never exceeds what its clip has', () => {
    const start = withHook(
      doc([placement(0, 3_000, 6_000)]),
      { clipKey: 'clip-6', durationMs: 2_000, offsetMs: 4_000 },
      context
    );
    const longer = withHookLength(start, 9_000, context);
    // 10 s of clip, from 4 s: 6 s at most.
    expect(longer.hook?.durationMs).toBe(6_000);
    expect(find(longer, 0).startMs).toBe(6_500);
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
