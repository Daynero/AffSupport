import { describe, expect, it } from 'vitest';
import type { InsertPlacement } from '@video-compressor/shared';
import {
  decimalMark,
  dragPlacement,
  formatTimelineMs,
  grippedRange,
  hookRoomMs,
  pushPlacementsPastHook,
  swapPlacements,
  insertFrameAt,
  loopedMs,
  msAtShare,
  placementAt,
  placementBox,
  previewStateAt,
  resizeHook,
  rulerTicks,
  samePlacements,
  shareAt,
  timelineKeyAction,
  timelineTotalMs,
  PREVIEW_ZOOM_MAX
} from '../apps/web/src/inserts/timeline';

/**
 * The inserts timeline's arithmetic: the strip is drawn in the voiceover's time, which is the
 * finished video's time too (the hook only covers its start), and every edit only moves
 * numbers through the shared engine's rules.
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

const frame = { mainMs: 10_000 };
const long = { mainMs: 12_000 };

describe('inserts timeline scale', () => {
  it('maps the finished video onto the strip and back', () => {
    expect(timelineTotalMs(long)).toBe(12_000);
    expect(timelineTotalMs({ mainMs: -5 })).toBe(0);
    expect(shareAt(3_000, 12_000)).toBe(0.25);
    expect(shareAt(-5, 12_000)).toBe(0);
    expect(shareAt(99_000, 12_000)).toBe(1);
    expect(shareAt(5, 0)).toBe(0);
    expect(msAtShare(0.5, 12_000)).toBe(6_000);
    expect(msAtShare(Number.NaN, 12_000)).toBe(0);
    expect(msAtShare(2, 12_000)).toBe(12_000);
  });

  it('draws an insert at its own time: the hook never moves the voiceover', () => {
    expect(placementBox(placement(0, 3_000, 6_000), long)).toEqual({ left: 0.25, width: 0.25 });
    expect(placementBox(placement(0, 1_000, 4_000), frame)).toEqual({
      left: 0.1,
      width: 0.30000000000000004
    });
    // The hook is drawn the same way, from 0.
    expect(placementBox({ startMs: 0, endMs: 3_000 }, long)).toEqual({ left: 0, width: 0.25 });
  });

  it('finds the insert showing at a moment', () => {
    const list = [placement(0, 1_000, 3_000), placement(1, 5_000, 7_000)];
    expect(placementAt(list, 2_500)?.slotIndex).toBe(0);
    expect(placementAt(list, 500)).toBeNull();
    expect(placementAt(list, 5_000)?.slotIndex).toBe(1);
    expect(placementAt(list, 7_000)).toBeNull();
  });

  it('spaces ruler ticks so they never crowd', () => {
    expect(rulerTicks(10_000)).toEqual([
      0, 1_000, 2_000, 3_000, 4_000, 5_000, 6_000, 7_000, 8_000, 9_000, 10_000
    ]);
    expect(rulerTicks(60_000)).toEqual(Array.from({ length: 13 }, (_, i) => i * 5_000));
    expect(rulerTicks(120_000)[1]).toBe(10_000);
    expect(rulerTicks(0)).toEqual([0]);
    expect(rulerTicks(10 * 3_600_000).length).toBeLessThanOrEqual(61);
  });

  it('writes times as minutes and seconds', () => {
    expect(formatTimelineMs(65_400)).toBe('1:05');
    expect(formatTimelineMs(3_450, true)).toBe('0:03.4');
    expect(formatTimelineMs(-1)).toBe('0:00');
  });

  it('writes tenths after the decimal mark of the language', () => {
    expect(decimalMark('uk')).toBe(',');
    expect(decimalMark('en')).toBe('.');
    expect(formatTimelineMs(29_950, true, decimalMark('uk'))).toBe('0:29,9');
  });
});

describe('inserts timeline edits', () => {
  it('tells an edit that changed nothing from one that did', () => {
    const list = [placement(0, 1_000, 3_000), placement(1, 5_000, 7_000)];
    expect(
      samePlacements(
        list,
        list.map(p => ({ ...p }))
      )
    ).toBe(true);
    expect(samePlacements(list, [list[0]!, placement(1, 5_100, 7_100)])).toBe(false);
    expect(samePlacements(list, [list[0]!])).toBe(false);
  });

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

  it('pushes inserts past the hook end plus the gap, in order', () => {
    const list = [
      placement(0, 1_000, 3_000),
      placement(1, 3_500, 5_000),
      placement(2, 9_000, 10_000)
    ];
    const out = pushPlacementsPastHook(list, 2_000, 1_000, 60_000);
    expect(out.map(p => [p.startMs, p.endMs])).toEqual([
      [3_000, 5_000],
      [5_000, 6_500],
      [9_000, 10_000]
    ]);
    expect(pushPlacementsPastHook(list, 0, 500, 60_000)).toEqual(list);
  });

  it('lets the hook grow only as far as its clip, the cap, and the voiceover', () => {
    const hook = { durationMs: 2_000, offsetMs: 1_000 };
    const clip = { durationMs: 20_000 };
    expect(hookRoomMs(hook, [], { mainMs: 60_000 }, clip)).toBe(10_000);
    expect(hookRoomMs(hook, [], { mainMs: 60_000 }, { durationMs: 4_000 })).toBe(3_000);
    expect(hookRoomMs(hook, [], { mainMs: 2_500 }, clip)).toBe(2_500);
    expect(hookRoomMs(hook, [placement(0, 4_000, 6_000)], { mainMs: 60_000 }, clip)).toBe(10_000);
    expect(hookRoomMs(hook, [], { mainMs: 60_000 }, null)).toBe(10_000);
    // Never under the shortest hook, whatever is in the way.
    expect(hookRoomMs(hook, [], { mainMs: 60_000 }, { durationMs: 1_200 })).toBe(500);
  });

  it('moves only the hook’s end, between half a second and its room', () => {
    expect(resizeHook(2_000, 700, 10_000)).toBe(2_700);
    expect(resizeHook(2_000, 9_000, 4_000)).toBe(4_000);
    expect(resizeHook(2_000, -9_000, 4_000)).toBe(500);
    expect(resizeHook(2_000, Number.NaN, 4_000)).toBe(2_000);
  });

  it('reads the keys the timeline answers to', () => {
    expect(timelineKeyAction({ key: 'ArrowRight' })).toEqual({
      kind: 'drag',
      grip: 'move',
      deltaMs: 100
    });
    expect(timelineKeyAction({ key: 'ArrowLeft', shiftKey: true })).toEqual({
      kind: 'drag',
      grip: 'move',
      deltaMs: -1_000
    });
    expect(timelineKeyAction({ key: 'ArrowRight', altKey: true })).toEqual({
      kind: 'drag',
      grip: 'end',
      deltaMs: 100
    });
    expect(timelineKeyAction({ key: 'Delete' })).toEqual({ kind: 'remove' });
    expect(timelineKeyAction({ key: 'Backspace' })).toEqual({ kind: 'remove' });
    expect(timelineKeyAction({ key: 'к' })).toEqual({ kind: 'reroll' });
    expect(timelineKeyAction({ key: 'Escape' })).toEqual({ kind: 'deselect' });
    expect(timelineKeyAction({ key: 'a' })).toBeNull();
  });
});

describe('inserts preview state', () => {
  it('seeks an insert into its clip and zooms it the way the render does', () => {
    const zoomIn = placement(0, 2_000, 4_000, { clipOffsetMs: 500, zoom: 'in' });
    expect(insertFrameAt(zoomIn, 3_000, null)).toEqual({
      clipMs: 1_500,
      scale: 1 + (PREVIEW_ZOOM_MAX - 1) / 2
    });
    expect(insertFrameAt({ ...zoomIn, zoom: 'out' }, 2_000, null)?.scale).toBe(PREVIEW_ZOOM_MAX);
    expect(insertFrameAt({ ...zoomIn, zoom: 'none' }, 4_000, null)).toEqual({
      clipMs: 2_500,
      scale: 1
    });
    // A clip shorter than the slot is not looped: the insert ends with the clip.
    const short = { ...zoomIn, loop: false, clipOffsetMs: 0, endMs: 9_000 };
    expect(insertFrameAt(short, 3_500, { durationMs: 2_000 })?.clipMs).toBe(1_500);
    expect(insertFrameAt(short, 7_500, { durationMs: 2_000 })).toBeNull();
  });

  it('lays the hook over the voiceover, which plays on and is heard under it', () => {
    const list = [placement(0, 3_000, 4_000)];
    const state = previewStateAt(500, frame, list, {
      hook: { durationMs: 3_000, offsetMs: 300 },
      musicOffsetMs: 1_000,
      clipFor: () => null
    });
    expect(state.main).toEqual({ ms: 500, visible: false });
    expect(state.hook).toEqual({ ms: 800 });
    expect(state.insert).toBeNull();
    expect(state.musicMs).toBe(1_500);

    const after = previewStateAt(3_500, frame, list, {
      hook: { durationMs: 3_000, offsetMs: 0 },
      musicOffsetMs: 0,
      clipFor: () => null
    });
    expect(after.main).toEqual({ ms: 3_500, visible: true });
    expect(after.hook).toBeNull();
    expect(after.insert?.placement.slotIndex).toBe(0);
  });

  it('shows nothing over the voiceover without a hook or an insert, and stops at its end', () => {
    const state = previewStateAt(1_000, frame, [], {
      hook: null,
      musicOffsetMs: 0,
      clipFor: () => null
    });
    expect(state.main).toEqual({ ms: 1_000, visible: true });
    expect(state.hook).toBeNull();
    expect(
      previewStateAt(99_000, frame, [], { hook: null, musicOffsetMs: 0, clipFor: () => null }).main
        .ms
    ).toBe(10_000);
  });

  it('wraps the music around its own length', () => {
    expect(loopedMs(5_500, 2_000)).toBe(1_500);
    expect(loopedMs(-500, 2_000)).toBe(1_500);
    expect(loopedMs(700, 0)).toBe(700);
  });
});
