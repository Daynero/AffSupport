import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  REINSERT_VIDEOTOOLBOX_FLOOR,
  REINSERT_VIDEOTOOLBOX_QUALITY,
  buildInsertsFfmpegArgs,
  reinsertVideoToolboxQuality,
  type InsertRenderOptions
} from '../apps/agent/src/inserts/render-args.js';
import { encodeInserts } from '../apps/agent/src/inserts/render.js';
import {
  REINSERT_OWN_SHARE,
  buildSampleCompareArgs,
  buildSampleEncodeArgs,
  fitReinsertQuality,
  fittedQuality,
  pieceBytes,
  samplePieces,
  worstFrame,
  type FitTools
} from '../apps/agent/src/inserts/reinsert-quality.js';
import type { ToolResult, runTool } from '../apps/agent/src/stitcher/run.js';
import { removeTemporaryDirectory } from './support/temp-dir';

const insert = (startMs: number, endMs: number) =>
  ({
    path: '/v/clip.mp4',
    startMs,
    endMs,
    sourceStartMs: 0
  }) as unknown as InsertRenderOptions['inserts'][number];
const base: InsertRenderOptions = {
  mainPath: '/v/main.mp4',
  outputPath: '/v/out.mp4',
  width: 1080,
  height: 1080,
  frameRate: 60,
  hasAudio: true,
  inserts: [insert(0, 4_000), insert(200_000, 235_000)],
  crf: 18,
  reinsert: { fps: 60, captions: null }
};
const after = (args: readonly string[], flag: string) => args[args.indexOf(flag) + 1];
const done: ToolResult = {
  code: 0,
  stdout: '',
  stderr: '',
  spawnErrorCode: null,
  cancelled: false
};

describe('the quality a sample asks for', () => {
  // The measured video: its own picture comes back at its size at 60 and at 0.63 of it at 50.
  const pressed = { source: 1000, top: 1010, bottom: 630, topWorst: 43.3, bottomWorst: 40.3 };

  it('goes down until the video’s own picture costs its set share', () => {
    expect(fittedQuality(pressed)).toBe(53);
    const k = Math.log(1010 / 630) / 10;
    expect(1010 * Math.exp(-k * (60 - 53))).toBeLessThanOrEqual(1000 * REINSERT_OWN_SHARE + 30);
  });

  it('stays at the top for a video that costs less than its share there', () => {
    expect(fittedQuality({ ...pressed, top: 600, bottom: 380 })).toBe(
      REINSERT_VIDEOTOOLBOX_QUALITY
    );
  });

  it('stops at the bottom when even that is above the share', () => {
    expect(fittedQuality({ ...pressed, top: 1800, bottom: 1100 })).toBe(
      REINSERT_VIDEOTOOLBOX_FLOOR
    );
  });

  it('never lets a frame of the video under 40 dB for the sake of size', () => {
    // 41 dB at the top, 38 at the bottom: 40 is reached two thirds of the way up.
    expect(fittedQuality({ ...pressed, topWorst: 41, bottomWorst: 38 })).toBe(57);
    expect(fittedQuality({ ...pressed, topWorst: 39.5, bottomWorst: 37 })).toBe(60);
  });

  it('is the top when the sample says nothing usable', () => {
    for (const bad of [0, -1, NaN, Infinity])
      expect(fittedQuality({ ...pressed, source: bad })).toBe(REINSERT_VIDEOTOOLBOX_QUALITY);
    expect(fittedQuality({ ...pressed, bottom: 0 })).toBe(REINSERT_VIDEOTOOLBOX_QUALITY);
  });
});

describe('what is sampled', () => {
  it('is the longest stretches between the clips: the picture that stays', () => {
    const options = {
      ...base,
      inserts: [
        insert(0, 4_000),
        insert(9_000, 20_000),
        insert(21_000, 30_000),
        insert(32_000, 40_000),
        insert(46_000, 50_000)
      ]
    };
    // Stretches: 4–9 (5 s), 20–21 (too short), 30–32 (2 s), 40–46 (6 s); after 50 the held tail.
    const { starts, seconds } = samplePieces(options);
    expect(seconds).toBe(1.5);
    expect(starts).toEqual([5.75, 30.25, 42.25]);
  });

  it('takes all three from one long stretch when there is no other', () => {
    // base: clips at 0–4 and 200–235, one stretch of 196 s between them.
    const { starts, seconds } = samplePieces(base);
    expect(seconds).toBe(3);
    expect(starts).toEqual([35.167, 100.5, 165.833]);
  });

  it('is three pieces across the body when the clips leave no stretch between them', () => {
    const { starts, seconds } = samplePieces({ ...base, inserts: [insert(0, 235_000)] });
    expect(seconds).toBe(3);
    expect(starts).toHaveLength(3);
    expect(starts[0]).toBeCloseTo(235 / 6 - 1.5, 2);
    expect(starts[2]! + seconds).toBeLessThan(235);
  });

  it('is nothing for a video with no place in it', () => {
    expect(samplePieces({ ...base, inserts: [] }).starts).toEqual([]);
  });

  it('counts only the packets shown inside the pieces', () => {
    const packets = ['9.9,500', '10.0,100', '12.99,200', '13.0,400', 'N/A,7', '', '50.5,1000'].join(
      '\n'
    );
    expect(pieceBytes(packets, [10, 50], 3)).toBe(1300);
  });

  it('reads the worst frame of a statistics file', () => {
    expect(worstFrame('n:1 psnr_avg:44.10 x\nn:2 psnr_avg:41.25 x\nn:3 psnr_avg:inf x\n')).toBe(
      41.25
    );
    expect(worstFrame('')).toBeNull();
  });

  it('encodes the pieces at both ends in one run and compares both in another', () => {
    const encode = buildSampleEncodeArgs('/v/main.mp4', [10, 100, 200], 3);
    expect(encode.filter(arg => arg === '/v/main.mp4')).toHaveLength(3);
    expect(encode.filter(arg => arg === '-q:v').length).toBe(2);
    expect(encode).toContain('60');
    expect(encode).toContain('50');
    expect(encode.at(-1)).toBe('fit-bottom.mp4');
    const compare = buildSampleCompareArgs('/v/main.mp4', [10, 100, 200], 3);
    expect(after(compare, '-filter_complex')).toContain('[a][3:v]psnr=stats_file=fit-top.log');
    expect(after(compare, '-filter_complex')).toContain('[b][4:v]psnr=stats_file=fit-bottom.log');
  });
});

describe('fitting a replaced video', () => {
  const withFiles = async (sizes: [number, number], worst: [number, number]) => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'soty-fit-'));
    await writeFile(path.join(dir, 'fit-top.mp4'), Buffer.alloc(sizes[0]));
    await writeFile(path.join(dir, 'fit-bottom.mp4'), Buffer.alloc(sizes[1]));
    await writeFile(path.join(dir, 'fit-top.log'), `n:1 psnr_avg:${worst[0]}\n`);
    await writeFile(path.join(dir, 'fit-bottom.log'), `n:1 psnr_avg:${worst[1]}\n`);
    return dir;
  };
  const packets = (bytes: number) => async () => `101,${bytes}\n`;

  it('measures and answers', async () => {
    const dir = await withFiles([1010, 630], [43.3, 40.3]);
    try {
      const run = vi.fn<typeof runTool>().mockResolvedValue(done);
      const tools: FitTools = { run, packets: packets(1000) };
      expect(await fitReinsertQuality(base, dir, undefined, 'ffmpeg', tools)).toBe(53);
      expect(run).toHaveBeenCalledTimes(2);
    } finally {
      await removeTemporaryDirectory(dir);
    }
  });

  it('answers nothing when a run fails, the packets are missing, or it is not a reinsert', async () => {
    const dir = await withFiles([1010, 630], [43.3, 40.3]);
    try {
      const failing: FitTools = { run: async () => ({ ...done, code: 1 }), packets: packets(1000) };
      expect(await fitReinsertQuality(base, dir, undefined, 'ffmpeg', failing)).toBeNull();
      const silent: FitTools = { run: async () => done, packets: async () => null };
      expect(await fitReinsertQuality(base, dir, undefined, 'ffmpeg', silent)).toBeNull();
      const plain: InsertRenderOptions = { ...base };
      delete plain.reinsert;
      expect(await fitReinsertQuality(plain, dir, undefined, 'ffmpeg', silent)).toBeNull();
    } finally {
      await removeTemporaryDirectory(dir);
    }
  });
});

describe('the encode uses the fitted quality', () => {
  const job = { totalMs: 1000 };
  // The filter graph is written there for FFmpeg to read.
  let cwd = '';
  beforeEach(async () => {
    cwd = await mkdtemp(path.join(os.tmpdir(), 'reinsert-encode-'));
  });
  afterEach(() => removeTemporaryDirectory(cwd));

  it('passes it to VideoToolbox, inside the range', () => {
    const args = (quality?: number | null) =>
      buildInsertsFfmpegArgs(
        { ...base, reinsert: { ...base.reinsert!, ...(quality === undefined ? {} : { quality }) } },
        'h264_videotoolbox'
      );
    expect(after(args(), '-q:v')).toBe('60');
    expect(after(args(null), '-q:v')).toBe('60');
    expect(after(args(53), '-q:v')).toBe('53');
    expect(after(args(20), '-q:v')).toBe('50');
    expect(after(args(90), '-q:v')).toBe('60');
    expect(reinsertVideoToolboxQuality(NaN)).toBe(60);
    // libx264 has its own fence and is not touched.
    const x264 = buildInsertsFfmpegArgs(
      { ...base, reinsert: { ...base.reinsert!, quality: 53 } },
      'libx264'
    );
    expect(x264).not.toContain('-q:v');
  });

  it('fits before the VideoToolbox run and only for a replaced video', async () => {
    const run = vi.fn<typeof runTool>().mockResolvedValue(done);
    const fit = vi.fn(async () => 53);
    await encodeInserts(base, job, cwd, true, run, fit);
    expect(fit).toHaveBeenCalledTimes(1);
    expect(after(run.mock.calls[0]![1], '-q:v')).toBe('53');

    const plain: InsertRenderOptions = { ...base };
    delete plain.reinsert;
    await encodeInserts(plain, job, cwd, true, run, fit);
    await encodeInserts(base, job, cwd, false, run, fit);
    expect(fit).toHaveBeenCalledTimes(1);
  });

  it('keeps the fixed quality when the fit answers nothing', async () => {
    const run = vi.fn<typeof runTool>().mockResolvedValue(done);
    await encodeInserts(base, job, cwd, true, run, async () => null);
    expect(after(run.mock.calls[0]![1], '-q:v')).toBe('60');
  });
});
