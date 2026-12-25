import { describe, expect, it, vi } from 'vitest';
import type { InsertClip, InsertPlacement } from '@video-compressor/shared';
import { aimClip, createClipDrag } from '../apps/web/src/studio/montage/clipDrag';
import type { MontageContext } from '../apps/web/src/studio/montage/document';
import type { MontageDoc } from '../apps/web/src/studio/montage/types';

/** Where a clip dragged onto the lane lands: the same place a click would put it. */

const placement = (slotIndex: number, startMs: number, endMs: number): InsertPlacement => ({
  slotIndex,
  startMs,
  endMs,
  folder: 'A',
  kind: 'fill',
  clipKey: `clip-${slotIndex}`,
  clipOffsetMs: 0,
  loop: false,
  reused: false,
  zoom: 'combo'
});

const clip: InsertClip = { key: 'new', folder: 'A', durationMs: 10_000 };
const context: MontageContext = {
  totalMs: 30_000,
  facts: key => ({
    key,
    contentId: null,
    name: key,
    folder: 'A',
    durationMs: 10_000,
    width: null,
    height: null
  }),
  clips: [clip],
  hooks: [clip],
  hookGapMs: 500
};
const doc = (placements: InsertPlacement[], hook = false): MontageDoc => ({
  placements,
  hook: hook ? { clipKey: 'h', durationMs: 2_000, offsetMs: 0 } : null,
  hookText: '',
  music: null,
  voiceVolume: 1,
  musicVolume: 1,
  captions: 'classic',
  captionLayout: { scale: 1, y: null },
  tracks: { voiceMuted: false, insertsMuted: false, musicMuted: false, insertsHidden: false }
});

describe('aimClip', () => {
  it('replaces the insert under it, showing its whole span', () => {
    expect(aimClip(doc([placement(0, 5_000, 8_000)]), clip, 6_000, context)).toEqual({
      over: 0,
      startMs: 5_000,
      endMs: 8_000
    });
  });

  it('replaces the hook over the hook', () => {
    expect(aimClip(doc([placement(0, 5_000, 8_000)], true), clip, 1_000, context)).toEqual({
      over: 'hook',
      startMs: 0,
      endMs: 2_000
    });
  });

  it('shows a new insert in the free room, as long as a click would make it', () => {
    const aim = aimClip(doc([placement(0, 5_000, 8_000)]), clip, 12_000, context)!;
    expect(aim.over).toBeNull();
    expect(aim.startMs).toBe(12_000);
    expect(aim.endMs - aim.startMs).toBe(3_000);
  });

  it('has no answer where there is no room', () => {
    const full = doc([placement(0, 0, 14_800), placement(1, 15_000, 30_000)]);
    expect(aimClip(full, clip, 14_900, context)).toBeNull();
  });
});

describe('the drag object', () => {
  it('tells its listeners, and only while a clip is held', () => {
    const drag = createClipDrag();
    const heard = vi.fn();
    const stop = drag.subscribe(event => heard(event.type));
    drag.move({ x: 1, y: 1, alt: false });
    drag.start('a', null, { x: 0, y: 0, alt: false });
    drag.move({ x: 5, y: 5, alt: false });
    expect(drag.active()).toBe(true);
    drag.drop();
    drag.drop();
    expect(drag.active()).toBe(false);
    drag.start('b', null, { x: 0, y: 0, alt: false });
    drag.cancel();
    stop();
    expect(heard.mock.calls.map(call => call[0])).toEqual([
      'start',
      'move',
      'drop',
      'start',
      'cancel'
    ]);
  });
});
