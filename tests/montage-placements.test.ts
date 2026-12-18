import { describe, expect, it } from 'vitest';
import type { InsertPlacement } from '@video-compressor/shared';
import {
  clearOfHook,
  dragPlacement,
  grippedRange,
  hookRoomMs,
  resizeHook,
  swapPlacements
} from '../apps/web/src/studio/montage/placements';

/**
 * Where inserts may stand: every edit of the timeline only moves numbers, in the finished
 * video's time, through the shared engine's rules.
 */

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
    folder: 'гроші',
    kind: 'theme',
    clipKey: `clip-${slotIndex}`,
    clipOffsetMs: 0,
    loop: false,
    reused: false,
    zoom: 'none',
    ...over
  };
}

describe('where inserts may stand', () => {
  it('turns a grip and a distance into the range it asks for', () => {
    const origin = { startMs: 2_000, endMs: 4_000 };
    expect(grippedRange(origin, 'move', 500)).toEqual({ startMs: 2_500, endMs: 4_500 });
    expect(grippedRange(origin, 'start', -500)).toEqual({ startMs: 1_500, endMs: 4_000 });
    expect(grippedRange(origin, 'end', 700)).toEqual({ startMs: 2_000, endMs: 4_700 });
    // An edge never crosses the other one: the shortest insert stays.
    expect(grippedRange(origin, 'start', 5_000).startMs).toBe(3_400);
    expect(grippedRange(origin, 'end', -5_000).endMs).toBe(2_600);
    expect(grippedRange(origin, 'move', Number.NaN)).toEqual(origin);
  });

  it('moves an insert and stops it at its neighbour, keeping its length', () => {
    const list = [
      placement(0, 1_000, 3_000, { loop: true }),
      placement(1, 5_000, 7_000, { loop: true })
    ];
    const moved = dragPlacement(list, 0, 'move', 1_000, { videoMs: 10_000, clip: null });
    expect(moved[0]).toMatchObject({ startMs: 2_000, endMs: 4_000 });
    const stuck = dragPlacement(list, 0, 'move', 3_000, { videoMs: 10_000, clip: null });
    expect(stuck[0]).toMatchObject({ startMs: 3_000, endMs: 5_000 });
    const start = dragPlacement(list, 0, 'move', -9_000, { videoMs: 10_000, clip: null });
    expect(start[0]).toMatchObject({ startMs: 0, endMs: 2_000 });
    expect(dragPlacement(list, 9, 'move', 1_000, { videoMs: 10_000, clip: null })).toEqual(list);
  });

  it('keeps an insert after the hook, sliding it there when blocked', () => {
    const list = [
      placement(0, 3_000, 5_000, { loop: true }),
      placement(1, 6_000, 8_000, { loop: true })
    ];
    const context = { videoMs: 10_000, clip: null, floorMs: 2_000 };
    expect(dragPlacement(list, 0, 'move', -9_000, context)[0]).toMatchObject({
      startMs: 2_000,
      endMs: 4_000
    });
    expect(dragPlacement(list, 0, 'start', -2_500, context)[0]).toMatchObject({
      startMs: 2_000,
      endMs: 5_000
    });
  });

  it('stretches an insert only as far as its clip goes', () => {
    const list = [placement(0, 1_000, 3_000, { clipOffsetMs: 1_000 })];
    const clip = { key: 'clip-0', folder: 'гроші', durationMs: 4_000 };
    const stretched = dragPlacement(list, 0, 'end', 5_000, { videoMs: 10_000, clip });
    expect(stretched[0]).toMatchObject({ startMs: 1_000, endMs: 4_000 });
  });

  it('trades places with a neighbour once the pointer is past its middle and there is room', () => {
    const list = [
      placement(0, 1_000, 3_000),
      placement(1, 3_500, 5_500),
      placement(2, 8_000, 9_000)
    ];
    const ctx = { videoMs: 10_000 };
    expect(swapPlacements(list, 0, { startMs: 1_500, endMs: 3_500 }, ctx)).toBeNull();
    const forward = swapPlacements(list, 0, { startMs: 3_800, endMs: 5_800 }, ctx)!;
    expect(forward.map(p => [p.slotIndex, p.startMs, p.endMs])).toEqual([
      [0, 3_800, 5_800],
      [1, 1_000, 3_000],
      [2, 8_000, 9_000]
    ]);
    // No room behind the neighbour: the later one is in the way.
    expect(
      swapPlacements(list, 1, { startMs: 7_700, endMs: 9_700 }, { videoMs: 6_000 })
    ).toBeNull();
    const back = swapPlacements(list, 1, { startMs: 800, endMs: 2_800 }, ctx)!;
    expect(back.map(p => [p.slotIndex, p.startMs, p.endMs])).toEqual([
      [0, 3_500, 5_500],
      [1, 800, 2_800],
      [2, 8_000, 9_000]
    ]);
  });

  it('carries an insert past every neighbour one drag crosses, and back again', () => {
    const list = [
      placement(0, 1_000, 3_000),
      placement(1, 3_000, 6_000),
      placement(2, 7_000, 9_000),
      placement(3, 10_000, 12_000)
    ];
    const ctx = { videoMs: 20_000, clip: null };
    const at = (deltaMs: number) =>
      dragPlacement(list, 0, 'move', deltaMs, ctx).map(p => [p.slotIndex, p.startMs, p.endMs]);
    // Past the first only: it stands in the gap before the second.
    expect(at(3_500)).toEqual([
      [0, 4_500, 6_500],
      [1, 1_000, 4_000],
      [2, 7_000, 9_000],
      [3, 10_000, 12_000]
    ]);
    // Past the second too: that one steps back by the insert's length.
    expect(at(7_000)).toEqual([
      [0, 8_000, 10_000],
      [1, 1_000, 4_000],
      [2, 5_000, 7_000],
      [3, 10_000, 12_000]
    ]);
    // Past all three, to where the pointer is.
    expect(at(13_000)).toEqual([
      [0, 14_000, 16_000],
      [1, 1_000, 4_000],
      [2, 5_000, 7_000],
      [3, 8_000, 10_000]
    ]);
    // The same drag brought back: every step starts from the list as it was.
    expect(at(0)).toEqual(list.map(p => [p.slotIndex, p.startMs, p.endMs]));
    const back = dragPlacement(list, 3, 'move', -9_500, ctx);
    expect(back.map(p => [p.slotIndex, p.startMs, p.endMs])).toEqual([
      [0, 3_000, 5_000],
      [1, 5_000, 8_000],
      [2, 10_000, 12_000],
      [3, 500, 2_500]
    ]);
  });

  it('gives a hook its time: what stood there begins later in its clip, or goes', () => {
    const list = [
      placement(0, 1_000, 4_000),
      placement(1, 4_000, 10_000),
      placement(2, 10_000, 14_000)
    ];
    const starts = (hookEndMs: number, gapMs: number) =>
      clearOfHook(list, hookEndMs, gapMs).map(p => [p.slotIndex, p.startMs, p.endMs]);
    // The first is left too little of, the second stays under its words, the third is far away.
    expect(starts(3_000, 3_000)).toEqual([
      [1, 6_000, 10_000],
      [2, 10_000, 14_000]
    ]);
    const [cut] = clearOfHook(list, 3_000, 3_000);
    expect(cut.clipOffsetMs).toBe(list[1].clipOffsetMs + 2_000);
    // Right after the hook, or far enough for the video not to blink between them.
    expect(starts(4_000, 0)[0]).toEqual([1, 4_000, 10_000]);
    expect(starts(3_500, 0)[0]).toEqual([1, 6_500, 10_000]);
  });

  it('lets the hook grow only as far as its clip, the cap, and the voiceover', () => {
    const hook = { offsetMs: 1_000 };
    const clip = { durationMs: 20_000 };
    expect(hookRoomMs(hook, 60_000, clip)).toBe(10_000);
    expect(hookRoomMs(hook, 60_000, { durationMs: 4_000 })).toBe(3_000);
    expect(hookRoomMs(hook, 2_500, clip)).toBe(2_500);
    expect(hookRoomMs(hook, 60_000, null)).toBe(10_000);
    // Never under the shortest hook, however little of its clip is left.
    expect(hookRoomMs(hook, 60_000, { durationMs: 1_200 })).toBe(500);
  });

  it('moves only the hook’s end, between half a second and its room', () => {
    expect(resizeHook(2_000, 700, 10_000)).toBe(2_700);
    expect(resizeHook(2_000, 9_000, 4_000)).toBe(4_000);
    expect(resizeHook(2_000, -9_000, 4_000)).toBe(500);
    expect(resizeHook(2_000, Number.NaN, 4_000)).toBe(2_000);
  });
});
