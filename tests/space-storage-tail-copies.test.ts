import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { spacePartCount, spacePartRange } from '../packages/shared/src/index';
import {
  tailPoolRoute,
  type TailPoolBucket,
  type TailPoolDeps
} from '../supabase/functions/space-storage/tail-pool';
import { spaceStorageRoute } from '../supabase/functions/space-storage/handler';
import { TeamFunctionError } from '../supabase/functions/_shared/errors';
import { describeRequiring } from './support/requires.js';
import { temporaryDirectory } from './support/temp-dir.js';
import { ffmpegBinaries } from './support/toolchain.js';

/**
 * 19.12: the administrator's agent uploads ready copies of the shared tail videos. The function
 * signs the parts under `tail/c1/<video>/<copy>` and, on completion, reads the stored file
 * itself: one H.264 track of the shape the copy names, its frame count, no reordering, an even
 * frame rate in the shape's timescale. Anything else is deleted and refused.
 */

const exec = promisify(execFile);
const VIDEO = '08600000-0000-4000-8000-0000000000aa';
const COPY = '0c000000-0000-4000-8000-0000000000bb';
const KEY = `tail/c1/${VIDEO}/${COPY}`;
const SHAPE = '320x320@30/1:8:cover:r4';

function fakeBucket(file: Uint8Array) {
  const stored = new Map<string, Uint8Array>();
  const calls: string[] = [];
  const bucket: TailPoolBucket = {
    createMultipart: vi.fn(async key => {
      calls.push(`create ${key}`);
      return 'upload-1';
    }),
    signPart: vi.fn(async (key, uploadId, partNumber) => ({
      partNumber,
      url: `https://r2.example/${key}?partNumber=${partNumber}&uploadId=${uploadId}`,
      contentMd5: 'x',
      expiresAt: '2026-12-19T10:10:00Z'
    })),
    listParts: vi.fn(async () =>
      Array.from({ length: spacePartCount(file.length) }, (_, index) => ({
        partNumber: index + 1,
        etag: `e${index + 1}`,
        bytes: spacePartRange(file.length, index + 1).bytes
      }))
    ),
    completeMultipart: vi.fn(async key => {
      stored.set(key, file);
      return { etag: 'final' };
    }),
    abortMultipart: vi.fn(async () => undefined),
    head: vi.fn(async key =>
      stored.has(key) ? { bytes: file.length, etag: '"e"', contentType: 'video/mp4' } : null
    ),
    rangeGetTail: vi.fn(async (key, start, end) => stored.get(key)!.subarray(start, end + 1)),
    deleteTail: vi.fn(async key => {
      calls.push(`delete ${key}`);
      stored.delete(key);
    })
  };
  return { bucket, calls };
}

function deps(bucket: TailPoolBucket, row: Record<string, unknown> = {}) {
  const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
    if (name === 'admin_restitch_tail_copies' && args.p_action === 'get')
      return {
        id: COPY,
        videoId: VIDEO,
        shapeKey: SHAPE,
        kind: 'base',
        coverMs: 2000,
        frames: 60,
        sizeBytes: 0,
        sha256: 'a'.repeat(64),
        state: 'uploading',
        ...row
      };
    if (name === 'admin_restitch_tail_copies' && args.p_action === 'begin')
      return { id: COPY, objectKey: KEY, delete: [`tail/c1/${VIDEO}/old`] };
    return {};
  });
  const value: TailPoolDeps = {
    authorize: vi.fn(async () => undefined),
    rpc,
    bucket,
    signal: new AbortController().signal,
    newId: () => COPY,
    actorId: '50000000-0000-4000-8000-000000000001'
  };
  return { value, rpc };
}

describe('/tail-pool/copy-*', () => {
  it('are routes of space-storage, and the demand report too', () => {
    for (const route of [
      '/tail-pool/copy-list',
      '/tail-pool/copy-source',
      '/tail-pool/copy-begin',
      '/tail-pool/copy-parts',
      '/tail-pool/copy-complete',
      '/tail-pool/copy-abort',
      '/agent/tail-demand'
    ])
      expect(spaceStorageRoute(route)).toBe(route);
  });

  it('refuses a caller who does not operate the pool before touching the bucket', async () => {
    const { bucket, calls } = fakeBucket(new Uint8Array(10));
    const { value } = deps(bucket);
    value.authorize = vi.fn(async () => {
      throw new TeamFunctionError('PERMISSION_DENIED');
    });
    await expect(
      tailPoolRoute('/tail-pool/copy-begin', { videoId: VIDEO }, value)
    ).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(calls).toEqual([]);
  });

  it('begins under tail/c1/<video>/<copy>, deletes what the database retired', async () => {
    const { bucket, calls } = fakeBucket(new Uint8Array(10));
    const { value, rpc } = deps(bucket);
    const answer = await tailPoolRoute(
      '/tail-pool/copy-begin',
      {
        videoId: VIDEO,
        shapeKey: SHAPE,
        kind: 'base',
        coverMs: 2000,
        frames: 60,
        sizeBytes: 50_000,
        sha256: 'a'.repeat(64)
      },
      value
    );
    expect(answer).toMatchObject({ copyId: COPY, uploadId: 'upload-1', partCount: 1 });
    expect(calls).toEqual([`delete tail/c1/${VIDEO}/old`, `create ${KEY}`]);
    expect(rpc.mock.calls[0]![1]).toMatchObject({
      p_action: 'begin',
      p_payload: { madeBy: '50000000-0000-4000-8000-000000000001', frames: 60 }
    });
  });

  it('refuses a begin whose numbers cannot be a copy of that shape', async () => {
    const { bucket } = fakeBucket(new Uint8Array(10));
    const { value } = deps(bucket);
    const begin = (extra: Record<string, unknown>) =>
      tailPoolRoute(
        '/tail-pool/copy-begin',
        {
          videoId: VIDEO,
          shapeKey: SHAPE,
          kind: 'base',
          coverMs: 2000,
          frames: 60,
          sizeBytes: 50_000,
          sha256: 'a'.repeat(64),
          ...extra
        },
        value
      );
    await expect(begin({ shapeKey: '320x320' })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(begin({ kind: 'pinned' })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(begin({ frames: 90 })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(begin({ coverMs: 7_200_000 })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    // Two seconds at 280 kbit/s are tens of kilobytes, not a hundred megabytes.
    await expect(begin({ sizeBytes: 100_000_000 })).rejects.toMatchObject({ code: 'TOO_LARGE' });
  });
});

describeRequiring(ffmpegBinaries, 'completing a copy on real media', () => {
  let work: Awaited<ReturnType<typeof temporaryDirectory>>;
  const files: Record<string, Uint8Array> = {};

  async function encode(name: string, extra: string[], size = '320x320') {
    const file = path.join(work.path, `${name}.mp4`);
    await exec('ffmpeg', [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      `testsrc2=size=${size}:rate=30:duration=2`,
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-profile:v',
      'high',
      '-video_track_timescale',
      '15360',
      '-movflags',
      '+faststart',
      ...extra,
      file
    ]);
    files[name] = new Uint8Array(await readFile(file));
  }

  beforeAll(async () => {
    work = await temporaryDirectory();
    await encode('good', ['-bf', '0', '-pix_fmt', 'yuv420p']);
    await encode('reordered', ['-bf', '2', '-pix_fmt', 'yuv420p']);
    await encode('wide', ['-bf', '0', '-pix_fmt', 'yuv420p'], '480x320');
  }, 120_000);
  afterAll(async () => {
    await work?.cleanup();
  });

  const complete = (name: string, row: Record<string, unknown> = {}) => {
    const file = files[name]!;
    const { bucket, calls } = fakeBucket(file);
    const { value, rpc } = deps(bucket, { sizeBytes: file.length, ...row });
    return {
      calls,
      rpc,
      answer: tailPoolRoute(
        '/tail-pool/copy-complete',
        { videoId: VIDEO, copyId: COPY, uploadId: 'upload-1', sizeBytes: file.length },
        value
      )
    };
  };

  it('marks ready a copy that is what its record says', async () => {
    const { answer, rpc, calls } = complete('good');
    expect((await answer).copy).toMatchObject({ id: COPY, shapeKey: SHAPE, state: 'ready' });
    expect(rpc).toHaveBeenCalledWith('admin_restitch_tail_copies', {
      p_action: 'ready',
      p_payload: { id: COPY }
    });
    expect(calls).not.toContain(`delete ${KEY}`);
  });

  it.each([
    ['reordered', {}, 'REORDERED'],
    ['wide', {}, 'SIZE'],
    ['good', { frames: 61 }, 'FRAMES'],
    ['good', { shapeKey: '320x320@25/1:8:cover:r4', frames: 60 }, 'FRAME_RATE'],
    ['good', { shapeKey: '320x320@30/1:10:cover:r4' }, 'BIT_DEPTH']
  ])('deletes and refuses %s (%o): %s', async (name, row, reason) => {
    const { answer, rpc, calls } = complete(name, row);
    await expect(answer).rejects.toMatchObject({
      code: 'UNSUPPORTED_MEDIA',
      details: { reason }
    });
    expect(calls).toContain(`delete ${KEY}`);
    expect(rpc).toHaveBeenCalledWith('admin_restitch_tail_copies', {
      p_action: 'abort',
      p_payload: { id: COPY }
    });
  });
});
