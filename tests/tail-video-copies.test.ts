import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  TAIL_COPY_BASE_SHAPES,
  inspectTailCopyMp4,
  parseRestitchTailCopies,
  parseTailCopyShapeKey,
  tailCopyCoverSeconds,
  tailCopyDemandQualifies,
  tailCopyFrameRate,
  tailCopyKey,
  tailCopyShapeKey,
  tailCopyTimescale
} from '../packages/shared/src/index';
import type { TailVideoTarget } from '../apps/agent/src/ffmpeg/stitch-presets.js';
import {
  buildTailVideoPicture,
  tailCopyShapeOf,
  tailFitTargetOf,
  type TailCopySource
} from '../apps/agent/src/stitcher/tail-video.js';
import { runTool } from '../apps/agent/src/stitcher/run.js';
import {
  TailCopyPreparer,
  parsePoolList,
  planTailCopyJobs
} from '../apps/agent/src/compressor/tail-copies-prepare.js';
import { describeRequiring } from './support/requires.js';
import { temporaryDirectory } from './support/temp-dir.js';
import { ffmpegBinaries } from './support/toolchain.js';

/**
 * 19.12: ready copies of the shared tail videos. A body of a common shape takes the
 * administrator's copy instead of encoding; a copy that is not what it says is thrown away and
 * the video is encoded, as before.
 */

const exec = promisify(execFile);

const high = (extra: Partial<TailVideoTarget> = {}): TailVideoTarget => ({
  width: 1080,
  height: 1080,
  frameRate: 60,
  pixelFormat: 'yuv420p',
  colorRange: 'tv',
  videoTimescale: 15360,
  profile: 'High',
  level: 42,
  ...extra
});

describe('the shape a ready copy has', () => {
  it('writes and reads the shape key', () => {
    const shape = tailCopyShapeOf(high(), 'cover')!;
    const key = tailCopyShapeKey(shape);
    expect(key).toBe('1080x1080@60/1:8:cover:r4');
    expect(parseTailCopyShapeKey(key)).toEqual(shape);
    expect(parseTailCopyShapeKey('1080x1080@60/1:12:cover:r4')).toBeNull();
    expect(parseTailCopyShapeKey('1080x1080@60:8:cover:r4')).toBeNull();
    expect(
      tailCopyShapeKey(
        tailCopyShapeOf(
          high({ frameRate: 29.97, pixelFormat: 'yuv420p10le', profile: 'High 10' }),
          'cover'
        )!
      )
    ).toBe('1080x1080@30000/1001:10:cover:r4');
  });

  it('gives no shape to a body whose own fit a copy may not stand in for', () => {
    expect(tailCopyShapeOf(high({ profile: 'Main' }), 'cover')).toBeNull();
    expect(tailCopyShapeOf(high({ profile: 'Constrained Baseline' }), 'cover')).toBeNull();
    expect(tailCopyShapeOf(high({ pixelFormat: 'yuv422p' }), 'cover')).toBeNull();
    expect(tailCopyShapeOf(high({ frameRate: 24.5 }), 'cover')).toBeNull();
    expect(tailCopyShapeOf(high({ profile: null }), 'cover')).toBeNull();
  });

  it('fits a High body to the shape, whatever its own level and timescale', () => {
    const a = tailFitTargetOf(high({ level: 40, videoTimescale: 90000 }), 'cover');
    const b = tailFitTargetOf(high({ level: 51, videoTimescale: 15360 }), 'cover');
    expect(a).toEqual(b);
    expect(a).toMatchObject({ profile: 'High', level: null, videoTimescale: 30720 });
    const main = high({ profile: 'Main' });
    expect(tailFitTargetOf(main, 'cover')).toBe(main);
  });

  it('reads exact rates and the timescale a rate gets', () => {
    expect(tailCopyFrameRate(30)).toEqual({ num: 30, den: 1 });
    expect(tailCopyFrameRate(29.97)).toEqual({ num: 30000, den: 1001 });
    expect(tailCopyFrameRate(59.94)).toEqual({ num: 60000, den: 1001 });
    expect(tailCopyFrameRate(24.5)).toBeNull();
    expect(tailCopyTimescale({ fpsNum: 30, fpsDen: 1 })).toBe(15360);
    expect(tailCopyTimescale({ fpsNum: 30000, fpsDen: 1001 })).toBe(30000);
  });

  it('covers at most an hour of the video', () => {
    expect(tailCopyCoverSeconds(900)).toBe(900);
    expect(tailCopyCoverSeconds(5400)).toBe(3600);
  });

  it('counts demand from two people or three reports', () => {
    expect(tailCopyDemandQualifies({ people: 1, reports: 2 })).toBe(false);
    expect(tailCopyDemandQualifies({ people: 2, reports: 2 })).toBe(true);
    expect(tailCopyDemandQualifies({ people: 1, reports: 3 })).toBe(true);
  });

  it('keeps only well-formed copies of a candidate', () => {
    const good = {
      id: '0c000000-0000-4000-8000-000000000001',
      shapeKey: '1080x1080@60/1:8:cover:r4',
      coverMs: 600000,
      frames: 36000,
      sizeBytes: 20000000,
      sha256: 'a'.repeat(64)
    };
    expect(
      parseRestitchTailCopies([good, { ...good, sha256: 'x' }, { ...good, shapeKey: 'no' }, null])
    ).toEqual([good]);
    expect(parseRestitchTailCopies('nope')).toEqual([]);
    expect(tailCopyKey('08600000-0000-4000-8000-000000000981', good.id)).toBe(
      `tail/c1/08600000-0000-4000-8000-000000000981/${good.id}`
    );
  });

  it('makes again an upload a stopped agent left behind', () => {
    const jobs = planTailCopyJobs(
      parsePoolList({
        videos: [{ id: 'v1', durationSeconds: 900 }],
        copies: [
          { videoId: 'v1', shapeKey: '1080x1080@60/1:8:cover:r4', state: 'ready' },
          { videoId: 'v1', shapeKey: '1080x1080@30/1:8:cover:r4', state: 'uploading' }
        ],
        demand: []
      }),
      4
    );
    expect(jobs.map(job => job.shapeKey)).toContain('1080x1080@30/1:8:cover:r4');
    expect(jobs.map(job => job.shapeKey)).not.toContain('1080x1080@60/1:8:cover:r4');
  });

  it('plans base shapes first, then demand enough people need, without what exists', () => {
    const video = { id: 'v1', durationSeconds: 900 };
    const base = TAIL_COPY_BASE_SHAPES.map(shape => tailCopyShapeKey({ ...shape, recipe: 4 }));
    const jobs = planTailCopyJobs(
      {
        videos: [video],
        copies: [{ videoId: 'v1', shapeKey: base[0]! }],
        demand: [
          { shapeKey: '1080x1920@30/1:8:cover:r4', people: 2, reports: 2 },
          { shapeKey: '810x1080@60/1:8:cover:r4', people: 1, reports: 1 },
          { shapeKey: '1080x1920@25/1:8:cover:r3', people: 9, reports: 9 }
        ]
      },
      4
    );
    expect(jobs.map(job => [job.shapeKey, job.kind])).toEqual([
      ...base.slice(1).map(key => [key, 'base']),
      ['1080x1920@30/1:8:cover:r4', 'demand']
    ]);
  });
});

describe('the administrator agent making copies', () => {
  it('stops the run when the page session is gone, instead of failing every copy', async () => {
    const asked: string[] = [];
    const fetchImpl = (async (url: string) => {
      const route = new URL(url).pathname.split('/space-storage')[1]!;
      asked.push(route);
      if (route === '/tail-pool/copy-list')
        return new Response(
          JSON.stringify({
            ok: true,
            value: {
              videos: [
                { id: 'v1', durationSeconds: 900 },
                { id: 'v2', durationSeconds: 900 }
              ],
              copies: [],
              demand: []
            }
          })
        );
      return new Response(JSON.stringify({ ok: false, error: { code: 'AUTH_REQUIRED' } }), {
        status: 401
      });
    }) as unknown as typeof fetch;
    const preparer = new TailCopyPreparer({
      backendOrigin: 'http://127.0.0.1:54321',
      session: { headers: { authorization: 'Bearer expired' } },
      reader: { register: async () => Promise.reject(new Error('unused')) },
      fetchImpl
    });
    expect(preparer.start()).toBe(true);
    expect(preparer.start()).toBe(false);
    await vi.waitFor(() => expect(preparer.status().running).toBe(false));
    const status = preparer.status();
    expect(status.error).toBe('AUTH_REQUIRED');
    expect(status.jobs.filter(job => job.state === 'failed')).toHaveLength(1);
    expect(status.jobs.filter(job => job.state === 'queued')).toHaveLength(13);
    expect(asked).toEqual(['/tail-pool/copy-list', '/tail-pool/copy-source']);
  });
});

describeRequiring(ffmpegBinaries, 'a ready copy on real media', () => {
  let work: Awaited<ReturnType<typeof temporaryDirectory>>;
  let source: string;
  const target = high({ width: 320, height: 320, frameRate: 30, videoTimescale: 15360 });
  const calls: string[][] = [];
  const run: Parameters<typeof buildTailVideoPicture>[0]['run'] = (command, args, options) => {
    calls.push([path.basename(command), ...args]);
    return runTool(command, args, options);
  };
  const encodes = () => calls.filter(call => call.includes('libx264')).length;

  const build = (name: string, cacheRoot: string, copy: TailCopySource | null = null) =>
    buildTailVideoPicture({
      input: { path: source },
      contentId: 'pool-video-copy',
      sourceDurationSeconds: 4,
      target,
      frames: 60,
      fitMode: 'cover',
      workDir: work.path,
      name,
      cacheRoot,
      copy,
      run
    });

  beforeAll(async () => {
    work = await temporaryDirectory();
    source = path.join(work.path, 'pool.mp4');
    await exec('ffmpeg', [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=640x360:rate=25:duration=4',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-pix_fmt',
      'yuv420p',
      source
    ]);
  }, 120_000);
  afterAll(async () => {
    await work?.cleanup();
  });

  let made: { file: string; copy: TailCopySource['copy'] };

  it('encodes a shape no copy exists for, and names the shape for the demand report', async () => {
    const result = await build('first', path.join(work.path, 'admin'));
    if (!result.ok) throw new Error(JSON.stringify(result));
    expect(result).toMatchObject({ fitSource: 'encoded', demandShape: '320x320@30/1:8:cover:r4' });
    expect(encodes()).toBe(1);
    const fitted = path.join(work.path, 'admin', 'fitted');
    const name = (await readdir(fitted)).find(entry => entry.endsWith('.mp4'))!;
    const bytes = await readFile(path.join(fitted, name));
    const inspected = inspectTailCopyMp4(new Uint8Array(bytes));
    if (!inspected.ok) throw new Error(inspected.problem);
    const facts = inspected.facts;
    expect(facts).toMatchObject({
      tracks: 1,
      width: 320,
      height: 320,
      bitDepth: 8,
      timescale: 15360,
      frameDelta: 512,
      reordered: false,
      profileIndication: 100
    });
    made = {
      file: path.join(fitted, name),
      copy: {
        id: '0c000000-0000-4000-8000-000000000001',
        shapeKey: '320x320@30/1:8:cover:r4',
        coverMs: 4000,
        frames: facts.frames,
        sizeBytes: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex')
      }
    };
  }, 120_000);

  it('takes a ready copy instead of encoding', async () => {
    calls.length = 0;
    const cacheRoot = path.join(work.path, 'person');
    const result = await build('copy', cacheRoot, {
      copy: made.copy,
      download: file => copyFile(made.file, file)
    });
    if (!result.ok) throw new Error(JSON.stringify(result));
    expect(result).toMatchObject({ fitSource: 'copy', fitCacheHit: false, demandShape: null });
    expect(encodes()).toBe(0);
    // The next variation finds it on this computer.
    const again = await build('copy-2', cacheRoot);
    expect(again.ok && again.fitSource).toBe('cache');
  }, 120_000);

  it('throws away a copy whose bytes are not what the pool recorded, and encodes', async () => {
    calls.length = 0;
    const result = await build('forged', path.join(work.path, 'forged'), {
      copy: made.copy,
      download: async file => {
        const bytes = await readFile(made.file);
        bytes[bytes.length - 10] ^= 0xff;
        await writeFile(file, bytes);
      }
    });
    if (!result.ok) throw new Error(JSON.stringify(result));
    expect(result).toMatchObject({ fitSource: 'encoded', copyFailure: 'TAIL_COPY_CHECKSUM' });
    expect(encodes()).toBe(1);
    expect(
      (await readdir(path.join(work.path, 'forged', 'fitted'))).filter(name =>
        name.endsWith('.part')
      )
    ).toEqual([]);
  }, 120_000);

  it('throws away a copy that does not hold what its record says', async () => {
    calls.length = 0;
    const result = await build('short', path.join(work.path, 'short'), {
      copy: { ...made.copy, frames: made.copy.frames + 30 },
      download: file => copyFile(made.file, file)
    });
    expect(result.ok && result.copyFailure).toBe('TAIL_COPY_MISMATCH');
    expect(encodes()).toBe(1);
  }, 120_000);

  it('does not take a copy of another shape or one that covers too little', async () => {
    calls.length = 0;
    const other = await build('other', path.join(work.path, 'other'), {
      copy: { ...made.copy, shapeKey: '320x320@25/1:8:cover:r4' },
      download: file => copyFile(made.file, file)
    });
    expect(other.ok && other.copyFailure).toBe('TAIL_COPY_SHAPE');
    const short = await build('cover', path.join(work.path, 'cover'), {
      copy: { ...made.copy, coverMs: 2000 },
      download: file => copyFile(made.file, file)
    });
    expect(short.ok && short.copyFailure).toBe('TAIL_COPY_COVER');
  }, 120_000);
});
