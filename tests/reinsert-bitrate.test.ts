import { describe, expect, it } from 'vitest';
import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { renderRequest } from '../apps/agent/src/inserts/delegate.js';
import {
  REINSERT_BITRATE_MAX,
  REINSERT_BITRATE_MIN,
  REINSERT_VIDEOTOOLBOX_QUALITY,
  buildInsertsFfmpegArgs,
  reinsertTargetBitrate,
  type InsertRenderOptions
} from '../apps/agent/src/inserts/render-args.js';
import type { MediaInfo } from '../apps/agent/src/ffmpeg/tools.js';

const base: InsertRenderOptions = {
  mainPath: '/v/main.mp4',
  outputPath: '/v/out.mp4',
  width: 1080,
  height: 1080,
  frameRate: 60,
  hasAudio: true,
  inserts: [],
  crf: 18
};
const after = (args: string[], flag: string) => args[args.indexOf(flag) + 1];
const withRate = (sourceBitrate?: number | null): InsertRenderOptions => ({
  ...base,
  reinsert: { fps: 60, captions: null, ...(sourceBitrate === undefined ? {} : { sourceBitrate }) }
});

describe('the bitrate of a replaced video', () => {
  it('is a quarter above the source, inside the limits', () => {
    expect(reinsertTargetBitrate(2_674_274)).toBe(3_342_843);
    expect(reinsertTargetBitrate(500_000)).toBe(REINSERT_BITRATE_MIN);
    expect(reinsertTargetBitrate(40_000_000)).toBe(REINSERT_BITRATE_MAX);
  });

  it('is unknown when the source says nothing usable', () => {
    for (const bad of [undefined, null, 0, -5, NaN, Infinity])
      expect(reinsertTargetBitrate(bad as number | null | undefined)).toBeNull();
  });

  it('gives VideoToolbox a fixed quality, whatever the source bitrate', () => {
    for (const rate of [undefined, null, 2_674_274, 40_000_000]) {
      const args = buildInsertsFfmpegArgs(withRate(rate), 'h264_videotoolbox');
      expect(after(args, '-q:v')).toBe(String(REINSERT_VIDEOTOOLBOX_QUALITY));
      expect(args).not.toContain('-b:v');
      expect(args).not.toContain('-maxrate');
      expect(after(args, '-g')).toBe('240');
      expect(after(args, '-allow_sw')).toBe('0');
    }
    expect(REINSERT_VIDEOTOOLBOX_QUALITY).toBe(60);
  });

  it('keeps libx264 on its crf and fences the peak', () => {
    const args = buildInsertsFfmpegArgs(withRate(2_674_274), 'libx264');
    expect(after(args, '-crf')).toBe('18');
    expect(after(args, '-maxrate')).toBe('10028529');
    expect(after(args, '-bufsize')).toBe('8022823');
    expect(args).not.toContain('-b:v');
  });

  it('leaves libx264 on its crf alone when the bitrate is not known', () => {
    const plain = buildInsertsFfmpegArgs(withRate(), 'libx264');
    expect(buildInsertsFfmpegArgs(withRate(null), 'libx264')).toEqual(plain);
    expect(plain).not.toContain('-maxrate');
    expect(after(plain, '-crf')).toBe('18');
  });

  it('does not touch a render without a reinsert', () => {
    const plain = buildInsertsFfmpegArgs(base, 'h264_videotoolbox');
    expect(after(plain, '-q:v')).toBe('72');
    expect(plain).not.toContain('-b:v');
    expect(buildInsertsFfmpegArgs(base)).not.toContain('-maxrate');
  });
});

describe('the delegate reads the source bitrate', () => {
  const media = (extra: Partial<MediaInfo>): MediaInfo =>
    ({
      duration: 10,
      videoDuration: 10,
      width: 1080,
      height: 1080,
      frameRate: 60,
      hasAudio: true,
      ...extra
    }) as MediaInfo;
  const options = {
    placements: [],
    clips: [],
    hook: null,
    music: null,
    voiceVolume: 1,
    musicVolume: 0.2,
    crf: 18,
    captionsId: null,
    reinsert: { fps: 60, captions: null }
  };
  const probe = async () => media({});
  const run = (main: MediaInfo, sourceFile: string) =>
    renderRequest(options, new Map(), main, { workspace: '/w', sourceFile }, probe);

  it('takes the probe’s figure', async () => {
    const request = await run(media({ bitrate: 2_674_274 }), '/nowhere.mp4');
    expect(request.reinsert).toEqual({ fps: 60, captions: null, sourceBitrate: 2_674_274 });
  });

  it('works it out from the size less the sound when the probe has none', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'reinsert-bitrate-'));
    const file = path.join(dir, 'v.mp4');
    // 10 s and 5 000 000 bytes: 4 000 000 bit/s in all, 128 000 of it the sound.
    await writeFile(file, Buffer.alloc(5_000_000));
    const request = await run(media({ audioBitrate: 128_000 }), file);
    expect(request.reinsert).toEqual({ fps: 60, captions: null, sourceBitrate: 3_872_000 });
  });

  it('adds nothing when the figure cannot be had', async () => {
    const request = await run(media({}), '/nowhere.mp4');
    expect(request.reinsert).toEqual({ fps: 60, captions: null });
    expect('sourceBitrate' in request.reinsert!).toBe(false);
  });
});
