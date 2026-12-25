import { describe, expect, it } from 'vitest';
import {
  INSERT_FRAME_SCALE_MAX,
  INSERT_FRAME_SCALE_MIN,
  insertFrame,
  parseInsertsRunOptions,
  type InsertPlacement,
  type TeamTransferGrant
} from '@video-compressor/shared';
import {
  buildInsertsFilterGraph,
  type InsertRenderOptions
} from '../apps/agent/src/inserts/render-args.js';
import {
  duplicateInsert,
  previewSourceOf,
  rerollInsert,
  splitInsert,
  withFrame,
  type MontageContext
} from '../apps/web/src/studio/montage/document';
import type { ClipFacts, MontageDoc } from '../apps/web/src/studio/montage/types';

/*
 * Where a clip stands in the picture (the clip's frame): the value's limits, what the render
 * makes of it (a box of even sides, placed by its centre), what the run request lets in, and
 * that the document keeps it through the operations that copy a clip and shows it to the preview.
 */

describe('insertFrame', () => {
  it('keeps a good frame, rounded to four digits', () => {
    expect(insertFrame({ scale: 0.5, x: 0.123456, y: -0.25 })).toEqual({
      scale: 0.5,
      x: 0.1235,
      y: -0.25
    });
  });

  it('holds the sides to their limits', () => {
    expect(insertFrame({ scale: 9, x: 4, y: -4 })).toEqual({
      scale: INSERT_FRAME_SCALE_MAX,
      x: 0.5,
      y: -0.5
    });
    expect(insertFrame({ scale: 0.01, x: 0, y: 0 })?.scale).toBe(INSERT_FRAME_SCALE_MIN);
  });

  it('is nothing when it is the whole picture, and when it is not a frame', () => {
    expect(insertFrame({ scale: 1, x: 0, y: 0 })).toBeNull();
    expect(insertFrame({ scale: 1.00001, x: -0.00001, y: 0 })).toBeNull();
    expect(insertFrame(undefined)).toBeNull();
    expect(insertFrame('big')).toBeNull();
    expect(insertFrame({ scale: Number.NaN, x: 0, y: 0 })).toBeNull();
    expect(insertFrame({ scale: 2, x: '1', y: 0 })).toBeNull();
  });
});

describe('the render of a frame', () => {
  const insert = (frame?: InsertPlacement['frame']): InsertRenderOptions['inserts'][number] => ({
    slotIndex: 0,
    startMs: 1000,
    endMs: 4000,
    folder: 'a',
    kind: 'fill',
    clipKey: 'a/1.mp4',
    clipOffsetMs: 0,
    loop: false,
    reused: false,
    zoom: 'none',
    clipPath: '/c/1.mp4',
    ...(frame ? { frame } : {})
  });
  const options = (inserts: InsertRenderOptions['inserts']): InsertRenderOptions => ({
    mainPath: '/v/main.mp4',
    outputPath: '/v/out.mp4',
    width: 1080,
    height: 1920,
    frameRate: 30,
    hasAudio: false,
    crf: 23,
    inserts
  });

  it('writes what it always wrote for a clip with no frame', () => {
    const { graph } = buildInsertsFilterGraph(options([insert()]));
    expect(graph).toContain('scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920');
    expect(graph).toContain("[base][i0]overlay=eof_action=repeat:enable='between(t,");
  });

  it('makes the clip the size of its box and lays it by the box’s centre', () => {
    const { graph } = buildInsertsFilterGraph(options([insert({ scale: 0.5, x: 0.1, y: -0.2 })]));
    expect(graph).toContain('scale=540:960:force_original_aspect_ratio=increase,crop=540:960');
    // (1080 - 540) / 2 + 0.1 * 1080 and (1920 - 960) / 2 - 0.2 * 1920
    expect(graph).toContain("[base][i0]overlay=x=378:y=96:eof_action=repeat:enable='between(t,");
  });

  it('keeps the sides of the box even, and a box bigger than the picture lays from before its edge', () => {
    const { graph } = buildInsertsFilterGraph(options([insert({ scale: 1.2345, x: 0, y: 0 })]));
    // 1080 * 1.2345 = 1333.26 and 1920 * 1.2345 = 2370.24
    expect(graph).toContain('scale=1334:2370:force_original_aspect_ratio=increase,crop=1334:2370');
    expect(graph).toContain('overlay=x=-127:y=-225:');
  });

  it('fits the zoom to the box, so the zoom is cut by the box and not by the picture', () => {
    const { graph } = buildInsertsFilterGraph(
      options([{ ...insert({ scale: 0.5, x: 0, y: 0 }), zoom: 'in' }])
    );
    expect(graph).toContain("crop=w='min(iw,ih*540/960)'");
    expect(graph).toContain('crop=540:960:x=');
  });

  it('places the hook the same way', () => {
    const { graph } = buildInsertsFilterGraph({
      ...options([]),
      hook: {
        path: '/c/h.mp4',
        durationMs: 3000,
        offsetMs: 0,
        frame: { scale: 0.5, x: -0.5, y: 0.5 }
      }
    });
    expect(graph).toContain('scale=540:960:force_original_aspect_ratio=increase');
    expect(graph).toContain('[hookv]overlay=x=-270:y=1440:');
  });
});

describe('the run request', () => {
  const grant = (): TeamTransferGrant => ({
    ticket: 't'.repeat(32),
    purpose: 'download_range',
    expiresAt: '2027-01-01T00:00:00Z',
    maxRangeBytes: 8 * 1024 * 1024,
    maxUses: 100
  });
  const clip = (key: string) => ({
    key,
    transfer: {
      transferUrl: 'https://x.test/functions/v1/space-storage/agent/source',
      grant: grant()
    }
  });
  const placement = (extra: Record<string, unknown> = {}) => ({
    slotIndex: 0,
    startMs: 1000,
    endMs: 2500,
    folder: 'a',
    kind: 'theme',
    clipKey: 'a',
    clipOffsetMs: 0,
    loop: false,
    reused: false,
    zoom: 'in',
    ...extra
  });
  const request = (extra: Record<string, unknown> = {}) => ({
    placements: [placement()],
    clips: [clip('a')],
    hook: null,
    music: null,
    voiceVolume: 1,
    musicVolume: 0.2,
    crf: 23,
    captionsId: null,
    ...extra
  });

  it('takes a good frame on an insert and on the hook', () => {
    const frame = { scale: 0.6, x: 0.1, y: -0.1 };
    const parsed = parseInsertsRunOptions(
      request({
        placements: [placement({ frame })],
        hook: { clipKey: 'h', durationMs: 3000, offsetMs: 0, frame },
        clips: [clip('a'), clip('h')]
      })
    );
    expect(parsed?.placements[0]?.frame).toEqual(frame);
    expect(parsed?.hook?.frame).toEqual(frame);
  });

  it('drops a frame that is the whole picture', () => {
    const parsed = parseInsertsRunOptions(
      request({ placements: [placement({ frame: { scale: 1, x: 0, y: 0 } })] })
    );
    expect(parsed).not.toBeNull();
    expect(parsed?.placements[0]).not.toHaveProperty('frame');
  });

  it('refuses a frame out of shape or out of range, as it does a volume', () => {
    const bad = [
      { scale: 4, x: 0, y: 0 },
      { scale: 0.1, x: 0, y: 0 },
      { scale: 1, x: 0.8, y: 0 },
      { scale: 1, x: 0, y: Number.NaN },
      { scale: '1', x: 0, y: 0 },
      'big',
      null
    ];
    for (const frame of bad) {
      expect(parseInsertsRunOptions(request({ placements: [placement({ frame })] }))).toBeNull();
      expect(
        parseInsertsRunOptions(
          request({
            hook: { clipKey: 'h', durationMs: 3000, offsetMs: 0, frame },
            clips: [clip('a'), clip('h')]
          })
        )
      ).toBeNull();
    }
  });
});

describe('the document', () => {
  const placement = (slotIndex: number, startMs: number, endMs: number): InsertPlacement => ({
    slotIndex,
    startMs,
    endMs,
    folder: 'A',
    kind: 'fill',
    clipKey: `clip-${slotIndex}`,
    clipOffsetMs: 1_000,
    loop: false,
    reused: false,
    zoom: 'combo'
  });
  const facts = (key: string): ClipFacts => ({
    key,
    contentId: null,
    name: key,
    folder: 'A',
    durationMs: 10_000,
    width: null,
    height: null
  });
  const clips = [1, 2, 3, 4].map(n => ({ key: `clip-${n}`, folder: 'A', durationMs: 10_000 }));
  const context: MontageContext = { totalMs: 60_000, facts, clips, hooks: clips, hookGapMs: 500 };
  const doc = (over: Partial<MontageDoc> = {}): MontageDoc => ({
    placements: [placement(0, 5_000, 12_000)],
    hook: { clipKey: 'hook', durationMs: 3_000, offsetMs: 0 },
    hookText: '',
    music: null,
    voiceVolume: 1,
    musicVolume: 1,
    captions: 'classic',
    captionLayout: { scale: 1, y: null },
    tracks: { voiceMuted: false, insertsMuted: false, musicMuted: false, insertsHidden: false },
    ...over
  });
  const frame = { scale: 0.5, x: 0.2, y: -0.1 };

  it('sets and takes away the frame of an insert and of the hook', () => {
    const set = withFrame(withFrame(doc(), 0, frame), 'hook', frame);
    expect(set.placements[0]?.frame).toEqual(frame);
    expect(set.hook?.frame).toEqual(frame);
    const gone = withFrame(withFrame(set, 0, null), 'hook', { scale: 1, x: 0, y: 0 });
    expect(gone.placements[0]).not.toHaveProperty('frame');
    expect(gone.hook).not.toHaveProperty('frame');
    expect(withFrame(doc(), 7, frame).placements).toEqual(doc().placements);
  });

  it('clamps what it is given, and leaves other inserts as they were', () => {
    const two = doc({ placements: [placement(0, 5_000, 12_000), placement(1, 20_000, 24_000)] });
    const set = withFrame(two, 1, { scale: 10, x: 3, y: 0 });
    expect(set.placements[1]?.frame).toEqual({ scale: 3, x: 0.5, y: 0 });
    expect(set.placements[0]).toBe(two.placements[0]);
  });

  it('keeps the frame when an insert is cut in two, copied, or given another clip', () => {
    const framed = withFrame(doc(), 0, frame);
    const cut = splitInsert(framed, 8_000, context);
    expect(cut?.doc.placements.map(item => item.frame)).toEqual([frame, frame]);
    const copy = duplicateInsert(framed, 0, context);
    expect(copy?.doc.placements.map(item => item.frame)).toEqual([frame, frame]);
    const other = rerollInsert(framed, 0, context, 5);
    expect(other.placements[0]?.frame).toEqual(frame);
  });

  it('hands the frames to the preview', () => {
    const source = previewSourceOf(withFrame(withFrame(doc(), 0, frame), 'hook', frame), {
      main: 'main',
      totalMs: 60_000,
      width: 1080,
      height: 1920,
      words: [],
      facts
    });
    expect(source.overlays.map(item => item.frame)).toEqual([frame, frame]);
    const plain = previewSourceOf(doc(), {
      main: 'main',
      totalMs: 60_000,
      width: 1080,
      height: 1920,
      words: [],
      facts
    });
    for (const item of plain.overlays) expect(item).not.toHaveProperty('frame');
  });
});
