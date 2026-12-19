import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { promisify } from 'node:util';
import Fastify from 'fastify';
import fastifyMultipart from '@fastify/multipart';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { RestitchTailVideo, VideoAsset } from '../packages/shared/src/index.js';
import {
  activeEmbeddingImages,
  draftImageEmbedding,
  estimatedFinalImageDurationSeconds,
  imageEmbeddingKey
} from '../packages/shared/src/types.js';
import { registerCompressorRoutes } from '../apps/agent/src/compressor/routes.js';
import { parseSettingsPatch } from '../apps/agent/src/compressor/settings-validation.js';
import { createEndVideoTailFactory } from '../apps/agent/src/compressor/end-video-tail.js';
import { TailPoolSession, createTailPoolDraw } from '../apps/agent/src/compressor/tail-pool.js';
import { heldFinalImageSeconds } from '../apps/agent/src/ffmpeg/presets.js';
import { freezeImageEmbedding } from '../apps/agent/src/images/embedding.js';
import {
  MAX_END_VIDEO_BYTES,
  VideoAssetError,
  VideoAssetStore
} from '../apps/agent/src/images/video-store.js';
import { JobQueue } from '../apps/agent/src/queue/queue.js';
import { loadState } from '../apps/agent/src/queue/store.js';
import { makeEmbedding, makeEmbeddingSettings, optimalSettings } from './helpers.js';
import { describeRequiring } from './support/requires.js';
import { ffmpegBinaries } from './support/toolchain.js';
import { removeTemporaryDirectory } from './support/temp-dir.js';

const run = promisify(execFile);
const ID_A = '11111111-1111-4111-8111-111111111111';
const ID_B = '22222222-2222-4222-8222-222222222222';

const video = (id: string, extra: Partial<VideoAsset> = {}): VideoAsset => ({
  id,
  fileName: `${id}.mp4`,
  size: 1000,
  durationSeconds: 5,
  width: 640,
  height: 360,
  extension: '.mp4',
  ...extra
});

let directory = '';
let sample = '';

beforeAll(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'soty-end-video-'));
});
afterAll(async () => {
  if (directory) await removeTemporaryDirectory(directory);
});

describeRequiring(ffmpegBinaries, 'the end video store', () => {
  beforeAll(async () => {
    sample = path.join(directory, 'sample.mp4');
    await run('ffmpeg', [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=320x180:rate=25:duration=2',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      sample
    ]);
  }, 60_000);

  const store = () => new VideoAssetStore(path.join(directory, `store-${Math.random()}`));

  it('keeps a copy and measures it', async () => {
    const files = store();
    const asset = await files.import(Readable.from([await readFile(sample)]), 'Мій хвіст.MP4');
    expect(asset).toMatchObject({
      fileName: 'Мій хвіст.MP4',
      width: 320,
      height: 180,
      extension: '.mp4'
    });
    expect(asset.durationSeconds).toBeCloseTo(2, 0);
    expect(asset.size).toBe((await stat(sample)).size);
    expect(await files.validate(asset)).toBe(files.pathFor(asset));
  });

  it('forgets a video when asked, and says it is gone afterwards', async () => {
    const files = store();
    const asset = await files.import(Readable.from([await readFile(sample)]), 'a.mp4');
    expect(await files.exists(asset)).toBe(true);
    await files.remove(asset);
    expect(await files.exists(asset)).toBe(false);
    await expect(files.validate(asset)).rejects.toMatchObject({ code: 'VIDEO_UNAVAILABLE' });
  });

  it('does not trust a file that changed size', async () => {
    const files = store();
    const asset = await files.import(Readable.from([await readFile(sample)]), 'a.mp4');
    await expect(files.validate({ ...asset, size: asset.size + 1 })).rejects.toMatchObject({
      code: 'VIDEO_DAMAGED'
    });
  });

  it('refuses a file ffprobe finds no picture in, and leaves nothing behind', async () => {
    const root = path.join(directory, 'damaged');
    const files = new VideoAssetStore(root);
    await expect(
      files.import(Readable.from([Buffer.from('not a video at all')]), 'broken.mp4')
    ).rejects.toMatchObject({ code: 'VIDEO_DAMAGED' });
    expect(await readdir(root)).toEqual([]);
  });

  it('keeps the video that already has the id when a second copy collides', async () => {
    const files = store();
    const asset = await files.import(Readable.from([await readFile(sample)]), 'a.mp4', ID_A);
    await expect(
      files.import(Readable.from([Buffer.from('other')]), 'b.mp4', ID_A)
    ).rejects.toBeInstanceOf(VideoAssetError);
    expect(await files.exists(asset)).toBe(true);
  });
});

describe('the end video store without media tools', () => {
  it('takes only the video extensions the tail supports', async () => {
    const root = path.join(directory, 'extensions');
    const files = new VideoAssetStore(root);
    for (const name of ['clip.avi', 'clip.png', 'clip', 'clip.mp4.exe']) {
      await expect(files.import(Readable.from([Buffer.from('x')]), name)).rejects.toMatchObject({
        code: 'VIDEO_UNSUPPORTED_FORMAT'
      });
    }
    await expect(readdir(root)).rejects.toThrow();
  });

  it('refuses a stream the upload limit cut short', async () => {
    const root = path.join(directory, 'truncated');
    const files = new VideoAssetStore(root);
    const stream = Object.assign(Readable.from([Buffer.from('half a vid')]), { truncated: true });
    await expect(files.import(stream, 'clip.mp4')).rejects.toMatchObject({
      code: 'VIDEO_TOO_LARGE'
    });
    expect(await readdir(root)).toEqual([]);
  });

  it('states its ceiling as four GiB', () => {
    expect(MAX_END_VIDEO_BYTES).toBe(4 * 1024 ** 3);
  });

  it('never leaves the folder it is given', () => {
    const files = new VideoAssetStore(path.join(directory, 'safe'));
    expect(() => files.pathFor(video('../../etc/passwd'))).toThrow(VideoAssetError);
    expect(() => files.pathFor(video(ID_A, { extension: '.exe' as never }))).toThrow(
      VideoAssetError
    );
  });
});

describe('the end videos the queue keeps for a person', () => {
  async function keeping(name: string) {
    const root = path.join(directory, name);
    await mkdir(root);
    const files = new VideoAssetStore(root);
    const queue = new JobQueue(
      { ffmpeg: false, ffprobe: false },
      () => {},
      [],
      { ...optimalSettings, imageEmbedding: makeEmbeddingSettings() },
      null,
      undefined,
      undefined,
      undefined,
      files
    );
    const [first, second] = [video(ID_A), video(ID_B)];
    for (const asset of [first, second]) {
      await writeFile(files.pathFor(asset), Buffer.alloc(asset.size));
      await queue.addEndVideo(asset);
    }
    const listed = () => queue.state().settings.imageEmbedding.endVideos?.map(asset => asset.id);
    return { files, queue, first, second, listed };
  }

  it('lists a video once, and frees its file only after it was taken off the list', async () => {
    const { files, queue, first, listed } = await keeping('queue-list');
    await queue.addEndVideo(first);
    expect(listed()).toEqual([ID_A, ID_B]);
    await queue.releaseImageIfUnused(first);
    expect(await files.exists(first)).toBe(true);

    await queue.releaseImageIfUnused(await queue.removeEndVideo(ID_A));
    expect(await files.exists(first)).toBe(false);
    expect(await queue.removeEndVideo(ID_A)).toBeNull();
    expect(listed()).toEqual([ID_B]);
    await queue.removeEndVideo(ID_B);
    expect(listed()).toBeUndefined();
  });

  it('drops a video whose file is gone or is not the one that was added', async () => {
    const { files, queue, first, second, listed } = await keeping('queue-gone');
    expect(await queue.revalidateSettingsImages()).toBe(false);
    await files.remove(first);
    expect(await queue.revalidateSettingsImages()).toBe(true);
    expect(listed()).toEqual([ID_B]);
    await writeFile(files.pathFor(second), Buffer.alloc(second.size + 1));
    expect(await queue.revalidateSettingsImages()).toBe(true);
    expect(listed()).toBeUndefined();
  });
});

describe('the end video routes', () => {
  async function server(overrides: { import?: () => Promise<VideoAsset>; noStore?: boolean } = {}) {
    const calls = { added: [] as VideoAsset[], released: [] as unknown[], limits: [] as unknown[] };
    const app = Fastify();
    app.addHook('onRoute', route => {
      if (route.url === '/api/end-videos' && route.method === 'POST')
        calls.limits.push(route.bodyLimit);
    });
    await app.register(fastifyMultipart, { limits: { files: 1, fields: 4, fileSize: 1024 } });
    const stored = new Map<string, VideoAsset>();
    const queue = {
      state: () => ({ settings: { imageEmbedding: makeEmbeddingSettings() } }),
      addEndVideo: async (asset: VideoAsset) => {
        stored.set(asset.id, asset);
        calls.added.push(asset);
      },
      removeEndVideo: async (id: string) => {
        const previous = stored.get(id) ?? null;
        stored.delete(id);
        return previous;
      },
      releaseImageIfUnused: async (asset: unknown) => void calls.released.push(asset)
    };
    const imported: string[] = [];
    const videoStore = {
      import: async (stream: Readable, name: string) => {
        stream.resume();
        imported.push(name);
        if (overrides.import) return overrides.import();
        return video(ID_A, { fileName: name });
      }
    };
    const pool = new TailPoolSession();
    registerCompressorRoutes(app, {
      queue: queue as never,
      estimator: {} as never,
      imageStore: {} as never,
      ...(overrides.noStore ? {} : { videoStore: videoStore as never, tailPool: pool }),
      events: { handler: async () => undefined } as never,
      tools: { ffmpeg: true, ffprobe: true }
    });
    return { app, calls, imported, pool, stored };
  }

  function multipart(name: string, body: string) {
    const boundary = '----soty-test';
    return {
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload:
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\n` +
        `Content-Type: video/mp4\r\n\r\n${body}\r\n--${boundary}--\r\n`
    };
  }

  it('states its own body ceiling, above the file limit it enforces', async () => {
    const { calls } = await server();
    expect(calls.limits).toHaveLength(1);
    expect(calls.limits[0]).toBeGreaterThan(MAX_END_VIDEO_BYTES);
  }, 60_000);

  it('adds an uploaded video', async () => {
    const { app, calls, imported } = await server();
    const response = await app.inject({
      method: 'POST',
      url: '/api/end-videos',
      ...multipart('tail.mp4', 'bytes')
    });
    expect(response.statusCode).toBe(200);
    expect(imported).toEqual(['tail.mp4']);
    expect(calls.added.map(asset => asset.id)).toEqual([ID_A]);
  });

  it.each([
    ['VIDEO_TOO_LARGE', 413],
    ['VIDEO_UNSUPPORTED_FORMAT', 400],
    ['VIDEO_DAMAGED', 400],
    ['TOOL_UNAVAILABLE', 503]
  ])('answers %s with %i and adds nothing', async (code, status) => {
    const { app, calls } = await server({
      import: async () => {
        throw new VideoAssetError(code);
      }
    });
    const response = await app.inject({
      method: 'POST',
      url: '/api/end-videos',
      ...multipart('tail.mp4', 'bytes')
    });
    expect(response.statusCode).toBe(status);
    expect(response.json()).toEqual({ error: code });
    expect(calls.added).toEqual([]);
  });

  it('refuses an upload that has no file', async () => {
    const { app } = await server();
    const response = await app.inject({
      method: 'POST',
      url: '/api/end-videos',
      headers: { 'content-type': 'multipart/form-data; boundary=x' },
      payload: '--x--\r\n'
    });
    expect(response.statusCode).toBe(400);
  });

  it('answers that videos are unavailable when the agent has no store', async () => {
    const { app } = await server({ noStore: true });
    const response = await app.inject({
      method: 'POST',
      url: '/api/end-videos',
      ...multipart('tail.mp4', 'bytes')
    });
    expect(response.statusCode).toBe(501);
  });

  it('removes a video and frees its file, or says it is not there', async () => {
    const { app, calls } = await server();
    await app.inject({
      method: 'POST',
      url: '/api/end-videos',
      ...multipart('tail.mp4', 'bytes')
    });
    const gone = await app.inject({ method: 'DELETE', url: `/api/end-videos/${ID_A}` });
    expect(gone.statusCode).toBe(200);
    expect(calls.released).toEqual([expect.objectContaining({ id: ID_A })]);
    const again = await app.inject({ method: 'DELETE', url: `/api/end-videos/${ID_A}` });
    expect(again.statusCode).toBe(404);
  });

  it('keeps the page session in memory, and drops it on request', async () => {
    const { app, pool } = await server();
    const put = (payload: unknown) =>
      app.inject({
        method: 'POST',
        url: '/api/end-videos/pool-session',
        payload: payload as never
      });
    expect((await put({ accessToken: 'abc.def.ghi', apikey: 'anon-key' })).statusCode).toBe(204);
    expect(pool.headers).toEqual({ authorization: 'Bearer abc.def.ghi', apikey: 'anon-key' });
    expect((await put({ accessToken: 'bad token with spaces' })).statusCode).toBe(400);
    expect(pool.headers?.authorization).toBe('Bearer abc.def.ghi');
    expect((await put({ accessToken: null })).statusCode).toBe(204);
    expect(pool.headers).toBeNull();
  });
});

describe('the end kind in settings', () => {
  const current = makeEmbeddingSettings();
  it('takes video, and drops the key for image so a picture tail is what it always was', () => {
    const video = parseSettingsPatch({ imageEmbedding: { endKind: 'video' } }, current);
    expect(video.ok && video.patch.imageEmbedding?.endKind).toBe('video');
    const back = parseSettingsPatch(
      { imageEmbedding: { endKind: 'image' } },
      { ...current, endKind: 'video' }
    );
    expect(back.ok && 'endKind' in (back.patch.imageEmbedding ?? {})).toBe(false);
  });

  it('refuses anything else, and the list of videos', () => {
    expect(parseSettingsPatch({ imageEmbedding: { endKind: 'gif' as never } }, current).ok).toBe(
      false
    );
    expect(
      parseSettingsPatch({ imageEmbedding: { endVideos: [video(ID_A)] } as never }, current).ok
    ).toBe(false);
  });
});

describe('freezing a job with a video tail', () => {
  const videos = [video(ID_A), video(ID_B)];
  const picture = {
    id: 'pic',
    fileName: 'p.png',
    width: 10,
    height: 10,
    size: 10,
    mimeType: 'image/png' as const,
    extension: '.png' as const
  };
  const settings = (patch = {}) =>
    makeEmbeddingSettings({
      enabled: true,
      endKind: 'video',
      endVideos: videos,
      customFinalDurationSeconds: 7,
      finalDurationMode: 'custom',
      ...patch
    });

  it('draws one of the active videos and keeps the duration of a final picture', () => {
    const frozen = freezeImageEmbedding(settings(), () => 0.99);
    expect(frozen).toMatchObject({ endKind: 'video', finalDurationSeconds: 7 });
    expect(frozen?.endVideo?.id).toBe(ID_B);
    expect(freezeImageEmbedding(settings(), () => 0)?.endVideo?.id).toBe(ID_A);
  });

  it('skips a video that was switched off', () => {
    const frozen = freezeImageEmbedding(settings({ disabledImageIds: [ID_A] }), () => 0);
    expect(frozen?.endVideo?.id).toBe(ID_B);
  });

  it('names no video when none is left, so the job takes the shared pool', () => {
    const none = freezeImageEmbedding(settings({ disabledImageIds: [ID_A, ID_B] }));
    expect(none).toMatchObject({ endKind: 'video', endVideo: null, finalDurationSeconds: 7 });
    expect(freezeImageEmbedding(settings({ endVideos: undefined }))?.endVideo).toBeNull();
  });

  it('holds a random length the same way a picture does', () => {
    const frozen = freezeImageEmbedding(settings({ finalDurationMode: 'random-30-40' }), () => 0);
    expect(frozen?.finalDurationSeconds).toBe(30 * 60);
  });

  it('keeps the pictures as what the tail falls back to', () => {
    const frozen = freezeImageEmbedding(settings({ endImages: [picture] }), () => 0);
    expect(frozen?.endImage?.id).toBe('pic');
    expect(frozen?.endVideo?.id).toBe(ID_A);
  });

  it('is nothing at all with the final slot switched off', () => {
    expect(freezeImageEmbedding(settings({ endEnabled: false }))).toBeNull();
  });

  it('leaves a job that never chose a video exactly as it was', () => {
    const plain = freezeImageEmbedding(
      makeEmbeddingSettings({ enabled: true, endImages: [picture], endVideos: videos })
    );
    expect(plain).not.toBeNull();
    expect('endKind' in plain!).toBe(false);
    expect('endVideo' in plain!).toBe(false);
    expect(freezeImageEmbedding(makeEmbeddingSettings({ enabled: true }))).toBeNull();
  });

  it('counts the video tail in the length and the key, only when it is one', () => {
    const draft = draftImageEmbedding(settings())!;
    expect(estimatedFinalImageDurationSeconds(draft)).toBe(7);
    const withoutKind = { ...draft };
    delete withoutKind.endKind;
    expect(imageEmbeddingKey(draft)).not.toBe(imageEmbeddingKey(withoutKind));
    expect(JSON.parse(imageEmbeddingKey(withoutKind))).toHaveLength(11);
  });

  it('is built on its own however short', () => {
    const shortVideo = makeEmbedding({ endKind: 'video', finalDurationSeconds: 1 });
    expect(heldFinalImageSeconds(shortVideo, 30)).toBe(1);
    expect(
      heldFinalImageSeconds(makeEmbedding({ endImage: picture, finalDurationSeconds: 1 }), 30)
    ).toBeNull();
    expect(activeEmbeddingImages(settings(), 'end')).toEqual([]);
  });
});

describe('what the queue remembers', () => {
  it('reads back a video tail, its list and a job that could not make one', async () => {
    const file = path.join(directory, 'state.json');
    const input = path.join(directory, 'input.mp4');
    await writeFile(input, 'x');
    const base = {
      id: 'job',
      inputPath: input,
      outputPath: path.join(directory, 'out.mp4'),
      fileName: 'input.mp4',
      status: 'ready',
      durationSeconds: 10
    };
    await writeFile(
      file,
      JSON.stringify({
        settings: {
          imageEmbedding: {
            enabled: true,
            endKind: 'video',
            endVideos: [video(ID_A), { id: 'broken' }, video(ID_A)]
          }
        },
        jobs: [
          {
            ...base,
            warningCode: 'TAIL_VIDEO_UNAVAILABLE',
            imageEmbedding: {
              endKind: 'video',
              endVideo: video(ID_B),
              finalDurationSeconds: 7
            }
          },
          {
            ...base,
            id: 'plain',
            warningCode: 'SOMETHING_ELSE',
            imageEmbedding: { endKind: 'video', endVideo: null, finalDurationSeconds: 0 }
          }
        ]
      })
    );
    const state = await loadState(file);
    expect(state.settings.imageEmbedding.endKind).toBe('video');
    expect(state.settings.imageEmbedding.endVideos?.map(asset => asset.id)).toEqual([ID_A]);
    const [first, second] = state.jobs;
    expect(first?.warningCode).toBe('TAIL_VIDEO_UNAVAILABLE');
    expect(first?.imageEmbedding).toMatchObject({
      endKind: 'video',
      endVideo: { id: ID_B },
      finalDurationSeconds: 7
    });
    expect(second && 'warningCode' in second).toBe(false);
    expect(second?.imageEmbedding).toMatchObject({
      endKind: 'video',
      endVideo: null,
      finalDurationSeconds: 0
    });
  });

  it('leaves settings that never chose a video without either key', async () => {
    const file = path.join(directory, 'old-state.json');
    await writeFile(file, JSON.stringify({ settings: { imageEmbedding: { enabled: true } } }));
    const { settings } = await loadState(file);
    expect('endKind' in settings.imageEmbedding).toBe(false);
    expect('endVideos' in settings.imageEmbedding).toBe(false);
  });
});

describe('where the tail comes from', () => {
  const target = {
    width: 1080,
    height: 1920,
    frameRate: 30,
    pixelFormat: 'yuv420p',
    colorRange: 'tv' as const,
    videoTimescale: 15360
  };
  const request = () => ({
    target,
    frames: 90,
    fitMode: 'cover' as const,
    workDir: directory,
    name: 'tail',
    threads: null,
    run: (async () => ({}) as never) as never
  });
  const pooled = (id = 'pool-video-0001'): RestitchTailVideo => ({
    source: 'global',
    id,
    contentId: id,
    sizeBytes: 10,
    durationSeconds: 30,
    transfer: {
      transferUrl: 'https://example.test/functions/v1/space-storage/agent/tail',
      grant: { ticket: 't', purpose: 'p' } as never
    }
  });

  function setup(plan: {
    build?: (input: { contentId: string; input: object }) => Promise<unknown>;
    pool?: RestitchTailVideo | null;
    refused?: string[];
    validate?: () => Promise<string>;
  }) {
    const refused = new Set(plan.refused ?? []);
    const refusals = {
      isRefused: vi.fn(async (id: string) => refused.has(id)),
      refuse: vi.fn(async (id: string) => void refused.add(id))
    };
    const registered: string[] = [];
    const released: string[] = [];
    const reader = {
      register: vi.fn(async (candidate: RestitchTailVideo) => {
        registered.push(candidate.contentId);
        return {
          url: `http://127.0.0.1:1/${candidate.contentId}`,
          stats: () => ({ downloadedBytes: 0, blocksFetched: 0, blocksFromCache: 0 }),
          failure: () => null,
          release: () => void released.push(candidate.contentId)
        };
      })
    };
    const drawPool = vi.fn(async () => (plan.pool === undefined ? null : plan.pool));
    const build = vi.fn(
      plan.build ??
        (async (input: { contentId: string }) => ({
          ok: true,
          path: `/tmp/${input.contentId}.mp4`,
          fitCacheHit: false,
          prepareMs: 1
        }))
    );
    const factory = createEndVideoTailFactory({
      videoStore: { validate: plan.validate ?? (async () => '/videos/own.mp4') },
      drawPool,
      reader: reader as never,
      refusals,
      build: build as never
    });
    return { factory, refusals, build, drawPool, registered, released };
  }

  it('uses the own video first and never asks the pool', async () => {
    const { factory, drawPool, build } = setup({ pool: pooled() });
    const outcome = await factory(video(ID_A)).build(request());
    expect(outcome).toMatchObject({ ok: true, source: 'own', failures: [] });
    expect(build.mock.calls[0]![0]).toMatchObject({
      input: { path: '/videos/own.mp4' },
      contentId: `local-${ID_A}-1000`,
      sourceDurationSeconds: 5
    });
    expect(drawPool).not.toHaveBeenCalled();
  });

  it('goes to the pool when the job drew no own video', async () => {
    const { factory, build, registered, released } = setup({ pool: pooled() });
    const outcome = await factory(null).build(request());
    expect(outcome).toMatchObject({ ok: true, source: 'global' });
    expect(build.mock.calls[0]![0]).toMatchObject({
      input: { url: expect.stringContaining('127.0.0.1') }
    });
    expect(registered).toEqual(['pool-video-0001']);
    expect(released).toEqual(['pool-video-0001']);
  });

  it('writes a broken own video to the refusal list and moves on to the pool', async () => {
    const { factory, refusals } = setup({
      pool: pooled(),
      build: async (input: { contentId: string }) =>
        input.contentId.startsWith('local-')
          ? { ok: false, error: 'TAIL_VIDEO_UNDECODABLE' }
          : { ok: true, path: '/tmp/p.mp4', fitCacheHit: false, prepareMs: 1 }
    });
    const outcome = await factory(video(ID_A)).build(request());
    expect(refusals.refuse).toHaveBeenCalledWith(`local-${ID_A}-1000`, 'TAIL_VIDEO_UNDECODABLE');
    expect(outcome).toMatchObject({
      ok: true,
      source: 'global',
      failures: ['TAIL_VIDEO_UNDECODABLE']
    });
  });

  it('does not read an own video it already knows is broken', async () => {
    const { factory, build } = setup({ refused: [`local-${ID_A}-1000`], pool: pooled() });
    const outcome = await factory(video(ID_A)).build(request());
    expect(outcome).toMatchObject({ ok: true, source: 'global', failures: ['TAIL_VIDEO_REFUSED'] });
    expect(build).toHaveBeenCalledTimes(1);
  });

  it('moves on when the own file is gone from disk', async () => {
    const { factory } = setup({
      pool: pooled(),
      validate: async () => {
        throw new VideoAssetError('VIDEO_UNAVAILABLE');
      }
    });
    const outcome = await factory(video(ID_A)).build(request());
    expect(outcome).toMatchObject({ ok: true, source: 'global', failures: ['VIDEO_UNAVAILABLE'] });
  });

  it('draws a second pool video when the first is known to be broken', async () => {
    const first = pooled('pool-video-0001');
    const second = pooled('pool-video-0002');
    const draws = [first, second];
    const { factory, drawPool } = setup({ refused: [first.contentId] });
    drawPool.mockImplementation(async () => draws.shift() ?? null);
    const outcome = await factory(null).build(request());
    expect(outcome).toMatchObject({ ok: true, source: 'global' });
    expect(drawPool).toHaveBeenCalledTimes(2);
  });

  it('gives up without a throw when the pool has nothing, and says why', async () => {
    const { factory } = setup({ pool: null });
    expect(await factory(null).build(request())).toEqual({
      ok: false,
      cancelled: false,
      failures: ['TAIL_POOL_UNAVAILABLE']
    });
  });

  it('keeps the reader failure as the reason a pool video could not be read', async () => {
    const { factory } = setup({
      pool: pooled(),
      build: async () => ({ ok: false, error: 'TAIL_VIDEO_FETCH_FAILED' })
    });
    expect(await factory(null).build(request())).toMatchObject({
      ok: false,
      failures: ['TAIL_VIDEO_FETCH_FAILED']
    });
  });

  it('stops at once when cancelled, and lets go of what it had registered', async () => {
    const controller = new AbortController();
    const { factory, released } = setup({
      pool: pooled(),
      build: async () => {
        controller.abort();
        return { ok: false, error: 'STITCH_CANCELLED' };
      }
    });
    const outcome = await factory(null).build({ ...request(), signal: controller.signal });
    expect(outcome).toMatchObject({ ok: false, cancelled: true });
    expect(released).toEqual(['pool-video-0001']);
  });

  it('asks the pool only with the page session, and reads the candidate off the answer', async () => {
    const session = new TailPoolSession();
    const answer = {
      ok: true,
      value: {
        video: {
          source: 'global',
          id: 'pool-video-0001',
          contentId: 'pool-video-0001',
          sizeBytes: 10,
          durationSeconds: 30,
          transfer: {
            transferUrl: 'https://example.test/functions/v1/space-storage/agent/tail',
            grant: {
              ticket: 'a'.repeat(43),
              purpose: 'tail',
              expiresAt: '2030-01-01T00:00:00.000Z',
              maxRangeBytes: 4194304,
              maxUses: 100
            }
          }
        }
      }
    };
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify(answer), { status: 200 }));
    const draw = createTailPoolDraw({
      backendOrigin: 'https://example.test',
      session,
      fetchImpl: fetchImpl as never
    });
    expect(await draw()).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
    session.set('jwt.value.here', 'anon');
    const drawn = await draw();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://example.test/functions/v1/space-storage/agent/tail-global');
    expect(init.headers).toMatchObject({ authorization: 'Bearer jwt.value.here', apikey: 'anon' });
    expect(drawn?.contentId).toBe('pool-video-0001');
    expect(drawn?.source).toBe('global');
  });

  it('treats a refusing or broken edge as an empty pool', async () => {
    const session = new TailPoolSession();
    session.set('jwt');
    for (const response of [
      () => new Response('{}', { status: 401 }),
      () => new Response('not json', { status: 200 }),
      () => new Response(JSON.stringify({ ok: true, value: { video: null } }), { status: 200 })
    ]) {
      const draw = createTailPoolDraw({
        backendOrigin: 'https://example.test',
        session,
        fetchImpl: (async () => response()) as never
      });
      expect(await draw()).toBeNull();
    }
    const down = createTailPoolDraw({
      backendOrigin: 'https://example.test',
      session,
      fetchImpl: (async () => {
        throw new Error('offline');
      }) as never
    });
    expect(await down()).toBeNull();
    const insecure = createTailPoolDraw({
      backendOrigin: 'http://example.test',
      session,
      fetchImpl: (async () => new Response('{}')) as never
    });
    expect(await insecure()).toBeNull();
  });
});
