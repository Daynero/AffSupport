import { describe, expect, it, vi } from 'vitest';
import {
  inspectTailMp4,
  spacePartCount,
  spacePartRange,
  tailPoolName
} from '../packages/shared/src/index';
import {
  tailPoolRoute,
  type TailPoolBucket,
  type TailPoolDeps
} from '../supabase/functions/space-storage/tail-pool';
import { spaceStorageRoute } from '../supabase/functions/space-storage/handler';
import { TeamFunctionError } from '../supabase/functions/_shared/errors';

/**
 * 086 follow-up: the admin page adds a video to Soty's shared tail pool. The function signs the
 * parts, completes the upload and registers only what it read in the stored file itself; a
 * caller the database does not call an operator never reaches the bucket.
 */

// A minimal MP4 -----------------------------------------------------------------------------------

const ascii = (text: string) => Array.from(text, char => char.charCodeAt(0));
const u32 = (value: number) => [
  (value >>> 24) & 255,
  (value >>> 16) & 255,
  (value >>> 8) & 255,
  value & 255
];
const u16 = (value: number) => [(value >>> 8) & 255, value & 255];
const box = (type: string, ...body: number[][]) => {
  const flat = body.flat();
  return [...u32(flat.length + 8), ...ascii(type), ...flat];
};
const zeros = (n: number) => new Array<number>(n).fill(0);

function mp4(options: {
  codec?: string;
  handler?: string;
  moovFirst?: boolean;
  seconds?: number;
  frames?: number;
  width?: number;
  height?: number;
}): Uint8Array {
  const { codec = 'avc1', handler = 'vide', moovFirst = true, seconds = 3600 } = options;
  const frames = options.frames ?? seconds * 30;
  const timescale = 1000;
  const mvhd = box(
    'mvhd',
    [0, 0, 0, 0],
    zeros(8),
    u32(timescale),
    u32(seconds * timescale),
    zeros(80)
  );
  const tkhd = box(
    'tkhd',
    [0, 0, 0, 7],
    zeros(76),
    u32((options.width ?? 1080) << 16),
    u32((options.height ?? 1920) << 16)
  );
  const mdhd = box(
    'mdhd',
    [0, 0, 0, 0],
    zeros(8),
    u32(timescale),
    u32(seconds * timescale),
    zeros(4)
  );
  const hdlr = box('hdlr', [0, 0, 0, 0], zeros(4), ascii(handler), zeros(12), [0]);
  const entry = box(
    codec,
    zeros(6),
    u16(1),
    zeros(16),
    u16(options.width ?? 1080),
    u16(options.height ?? 1920),
    zeros(50)
  );
  const stsd = box('stsd', [0, 0, 0, 0], u32(1), entry);
  const stsz = box('stsz', [0, 0, 0, 0], u32(0), u32(frames));
  const stbl = box('stbl', stsd, stsz);
  const minf = box('minf', stbl);
  const mdia = box('mdia', mdhd, hdlr, minf);
  const trak = box('trak', tkhd, mdia);
  const moov = box('moov', mvhd, trak);
  const ftyp = box('ftyp', ascii('isom'), u32(512), ascii('isomavc1'));
  const mdat = box('mdat', zeros(64));
  return new Uint8Array(moovFirst ? [...ftyp, ...moov, ...mdat] : [...ftyp, ...mdat, ...moov]);
}

describe('inspectTailMp4', () => {
  it('reads duration, size and frame rate of an H.264 video with moov first', () => {
    expect(inspectTailMp4(mp4({}))).toEqual({
      ok: true,
      facts: { durationSeconds: 3600, width: 1080, height: 1920, frameRate: 30, codec: 'avc1' }
    });
  });

  it('refuses what the agent cannot read from its first bytes, or is not an H.264 video', () => {
    expect(inspectTailMp4(mp4({ moovFirst: false }))).toEqual({
      ok: false,
      problem: 'MOOV_NOT_FIRST'
    });
    expect(inspectTailMp4(mp4({ codec: 'hvc1' }))).toEqual({ ok: false, problem: 'NOT_H264' });
    expect(inspectTailMp4(mp4({ handler: 'soun' }))).toEqual({ ok: false, problem: 'NO_VIDEO' });
    expect(inspectTailMp4(mp4({ seconds: 0 }))).toEqual({ ok: false, problem: 'NO_DURATION' });
    expect(inspectTailMp4(new TextEncoder().encode('<html>not a video at all</html>'))).toEqual({
      ok: false,
      problem: 'NOT_MP4'
    });
    // The head the server read ends inside moov.
    expect(inspectTailMp4(mp4({}).subarray(0, 120))).toEqual({ ok: false, problem: 'TRUNCATED' });
  });

  it('never throws on a length that points past the bytes', () => {
    const broken = mp4({});
    // moov (after the 24-byte ftyp) claims more than there is, and so does a trak inside it.
    broken.set([0x7f, 0xff, 0xff, 0xff], 24);
    expect(inspectTailMp4(broken)).toEqual({ ok: false, problem: 'TRUNCATED' });
    const nested = mp4({});
    nested.set([0x00, 0x0f, 0xff, 0xff], 24 + 8 + 108);
    expect(inspectTailMp4(nested).ok).toBe(false);
  });
});

// The route -----------------------------------------------------------------------------------------

const VIDEO_ID = '08600000-0000-4000-8000-0000000000aa';
const KEY = `tail/v1/${VIDEO_ID}`;
const MIB = 1024 * 1024;

function fakeBucket(file: Uint8Array, declared = file.length) {
  const stored = new Map<string, Uint8Array>();
  const uploaded = new Map<number, number>();
  const calls: string[] = [];
  const bucket: TailPoolBucket = {
    createMultipart: vi.fn(async key => {
      calls.push(`create ${key}`);
      return 'upload-1';
    }),
    signPart: vi.fn(async (key, uploadId, partNumber, md5) => ({
      partNumber,
      url: `https://r2.example/${key}?partNumber=${partNumber}&uploadId=${uploadId}&md5=${md5}`,
      contentMd5: 'x',
      expiresAt: '2026-12-18T10:10:00Z'
    })),
    listParts: vi.fn(async () =>
      [...uploaded.entries()]
        .sort(([a], [b]) => a - b)
        .map(([partNumber, bytes]) => ({ partNumber, etag: `e${partNumber}`, bytes }))
    ),
    completeMultipart: vi.fn(async key => {
      calls.push(`complete ${key}`);
      stored.set(key, file);
      return { etag: 'final-etag' };
    }),
    abortMultipart: vi.fn(async () => undefined),
    head: vi.fn(async key =>
      stored.has(key)
        ? {
            bytes: declared === file.length ? file.length : declared,
            etag: '"final-etag-2"',
            contentType: 'video/mp4'
          }
        : null
    ),
    rangeGetTail: vi.fn(async (key, start, end) => stored.get(key)!.subarray(start, end + 1)),
    deleteTail: vi.fn(async key => {
      calls.push(`delete ${key}`);
      stored.delete(key);
    })
  };
  const sendAll = (total: number) => {
    for (let part = 1; part <= spacePartCount(total); part += 1)
      uploaded.set(part, spacePartRange(total, part).bytes);
  };
  return { bucket, stored, uploaded, calls, sendAll };
}

function deps(bucket: TailPoolBucket, allowed = true) {
  const rpc = vi.fn(async (_name: string, _args: Record<string, unknown>) => ({ id: VIDEO_ID }));
  const authorize = vi.fn(async () => {
    if (!allowed) throw new TeamFunctionError('PERMISSION_DENIED');
  });
  const value: TailPoolDeps = {
    authorize,
    rpc,
    bucket,
    signal: new AbortController().signal,
    newId: () => VIDEO_ID
  };
  return { value, rpc, authorize };
}

describe('/tail-pool/*', () => {
  it('is a route of space-storage', () => {
    expect(spaceStorageRoute('/tail-pool/begin')).toBe('/tail-pool/begin');
    expect(spaceStorageRoute('/tail-pool/complete')).toBe('/tail-pool/complete');
  });

  it('refuses a caller who does not operate the pool before touching the bucket', async () => {
    const { bucket, calls } = fakeBucket(mp4({}));
    const { value } = deps(bucket, false);
    for (const route of [
      '/tail-pool/begin',
      '/tail-pool/parts',
      '/tail-pool/complete',
      '/tail-pool/abort'
    ] as const)
      await expect(
        tailPoolRoute(route, { sizeBytes: 10, videoId: VIDEO_ID, uploadId: 'u' }, value)
      ).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(calls).toEqual([]);
    expect(bucket.signPart).not.toHaveBeenCalled();
  });

  it('begins a multipart under tail/v1/<id> and signs only parts the size has', async () => {
    const { bucket } = fakeBucket(mp4({}));
    const { value } = deps(bucket);
    const total = 40 * MIB;
    expect(await tailPoolRoute('/tail-pool/begin', { sizeBytes: total }, value)).toEqual({
      videoId: VIDEO_ID,
      uploadId: 'upload-1',
      partBytes: 16 * MIB,
      partCount: 3
    });
    const md5 = '0123456789abcdef0123456789abcdef';
    const signed = await tailPoolRoute(
      '/tail-pool/parts',
      {
        videoId: VIDEO_ID,
        uploadId: 'upload-1',
        sizeBytes: total,
        parts: [{ partNumber: 3, md5 }]
      },
      value
    );
    expect(signed.parts).toHaveLength(1);
    expect(bucket.signPart).toHaveBeenCalledWith(KEY, 'upload-1', 3, md5);
    await expect(
      tailPoolRoute(
        '/tail-pool/parts',
        {
          videoId: VIDEO_ID,
          uploadId: 'upload-1',
          sizeBytes: total,
          parts: [{ partNumber: 4, md5 }]
        },
        value
      )
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(
      tailPoolRoute('/tail-pool/begin', { sizeBytes: 9 * 1024 * MIB }, value)
    ).rejects.toMatchObject({ code: 'TOO_LARGE' });
  });

  it('registers what it read in the stored file, not what the page said', async () => {
    const file = mp4({ seconds: 1800, frames: 1800 * 25, width: 720, height: 1280 });
    const { bucket, sendAll } = fakeBucket(file);
    const { value, rpc } = deps(bucket);
    sendAll(file.length);
    const answer = await tailPoolRoute(
      '/tail-pool/complete',
      {
        videoId: VIDEO_ID,
        uploadId: 'upload-1',
        sizeBytes: file.length,
        name: 'folder/Sea\u0007 view.mp4',
        poster: 'data:image/jpeg;base64,AAAA',
        durationSeconds: 5
      },
      value
    );
    expect(rpc).toHaveBeenCalledTimes(1);
    const [name, args] = rpc.mock.calls[0]!;
    expect(name).toBe('admin_restitch_global_videos');
    expect(args).toMatchObject({
      p_action: 'add',
      p_payload: {
        id: VIDEO_ID,
        durationSeconds: 1800,
        width: 720,
        height: 1280,
        frameRate: 25,
        sizeBytes: file.length,
        name: 'Sea view.mp4',
        poster: 'data:image/jpeg;base64,AAAA'
      }
    });
    expect((args as { p_payload: { checksum: string } }).p_payload.checksum).toMatch(
      /^[0-9a-f]{64}$/u
    );
    expect(answer.video).toMatchObject({ id: VIDEO_ID, durationSeconds: 1800 });
  });

  it('deletes and refuses a stored file that is not an H.264 video', async () => {
    const file = mp4({ codec: 'hvc1' });
    const { bucket, sendAll, calls } = fakeBucket(file);
    const { value, rpc } = deps(bucket);
    sendAll(file.length);
    await expect(
      tailPoolRoute(
        '/tail-pool/complete',
        { videoId: VIDEO_ID, uploadId: 'upload-1', sizeBytes: file.length, name: 'x.mp4' },
        value
      )
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_MEDIA', details: { reason: 'NOT_H264' } });
    expect(calls).toContain(`delete ${KEY}`);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('does not complete while a part is missing', async () => {
    const file = mp4({});
    const { bucket, uploaded } = fakeBucket(file);
    const { value } = deps(bucket);
    const total = 40 * MIB;
    uploaded.set(1, 16 * MIB);
    uploaded.set(2, 16 * MIB);
    await expect(
      tailPoolRoute(
        '/tail-pool/complete',
        { videoId: VIDEO_ID, uploadId: 'upload-1', sizeBytes: total, name: 'x.mp4' },
        value
      )
    ).rejects.toMatchObject({ code: 'WRONG_STATE' });
    expect(bucket.completeMultipart).not.toHaveBeenCalled();
  });

  it('registers after a completion whose answer was lost (NoSuchUpload, the object is there)', async () => {
    const file = mp4({});
    const { bucket, stored } = fakeBucket(file);
    stored.set(KEY, file);
    vi.mocked(bucket.listParts).mockRejectedValue(new TeamFunctionError('NOT_FOUND'));
    const { value, rpc } = deps(bucket);
    await tailPoolRoute(
      '/tail-pool/complete',
      { videoId: VIDEO_ID, uploadId: 'upload-1', sizeBytes: file.length, name: 'x.mp4' },
      value
    );
    expect(bucket.completeMultipart).not.toHaveBeenCalled();
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it('names a file as the script would show it', () => {
    expect(tailPoolName('C:\\clips\\sea.mp4')).toBe('sea.mp4');
    expect(tailPoolName('')).toBe('video');
    expect(tailPoolName('a'.repeat(300))).toHaveLength(200);
  });
});
