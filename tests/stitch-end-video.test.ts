import Fastify, { type FastifyInstance } from 'fastify';
import { mkdir, mkdtemp, readdir, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AGENT_CAPABILITIES,
  STITCHER_END_VIDEO_CAPABILITY,
  defaultImageEmbeddingSettings,
  type ImageEmbeddingSettings,
  type VideoAsset
} from '../packages/shared/src/types.js';
import {
  drawFinalDurationSeconds,
  parseStitchFinalChoice,
  parseStitchSettingsPatch,
  planStitch,
  type SourceProfile,
  type StitchFinalChoice,
  type StitchVerification
} from '../packages/shared/src/stitcher.js';
import type {
  EndVideoTailFactory,
  EndVideoTailOutcome,
  EndVideoTailRequest
} from '../apps/agent/src/compressor/end-video-tail.js';
import { stitchEndVideo } from '../apps/agent/src/stitcher/end-video.js';
import type { StitchPipeline, TailVideoRequest } from '../apps/agent/src/stitcher/pipeline.js';
import { screensFromEmbedding } from '../apps/agent/src/stitcher/plan.js';
import { StitchQueue } from '../apps/agent/src/stitcher/queue.js';
import { registerStitcherRoutes } from '../apps/agent/src/stitcher/routes.js';
import { loadStitcherState, stitcherStatePath } from '../apps/agent/src/stitcher/store.js';
import { waitFor } from './support/wait.js';
import { removeTemporaryDirectory } from './support/temp-dir.js';

/**
 * The local stitcher's own final part: a video instead of the picture, and an exact or ranged
 * length. What a video is turned into is proven on real media in stitch-end-video-encode; here it
 * is the choice, what is refused, what is remembered, and what happens when no video can be used.
 */

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const GONE = '33333333-3333-4333-8333-333333333333';

const video = (id: string): VideoAsset => ({
  id,
  fileName: `${id}.mp4`,
  size: 1000,
  durationSeconds: 5,
  width: 640,
  height: 360,
  extension: '.mp4'
});

const photo = {
  id: 'photo',
  fileName: 'promo.png',
  width: 1080,
  height: 1080,
  size: 1024,
  mimeType: 'image/png' as const,
  extension: '.png' as const
};

const library = (overrides: Partial<ImageEmbeddingSettings> = {}): ImageEmbeddingSettings => ({
  ...defaultImageEmbeddingSettings(),
  enabled: true,
  endImages: [photo],
  endVideos: [video(A), video(B)],
  finalDurationMode: 'custom',
  customFinalDurationSeconds: 45 * 60,
  ...overrides
});

const profile = (source = '/media/creative.mp4'): SourceProfile => ({
  path: source,
  sizeBytes: 1_000,
  modifiedAtMs: 1_700_000_000,
  container: 'mov,mp4,m4a,3gp,3g2,mj2',
  videoCodec: 'h264',
  profile: 'High',
  level: 32,
  width: 1080,
  height: 1920,
  pixelFormat: 'yuv420p',
  colorRange: 'tv',
  frameRate: 30,
  variableFrameRate: false,
  videoTimescale: 15360,
  durationSeconds: 20,
  hasAudio: true,
  audioCodec: 'aac',
  audioSampleRate: 48000,
  audioChannels: 2,
  audioBitrateKbps: 96,
  keyframeTimes: [0]
});

const PASSING: StitchVerification = {
  durationSeconds: 20,
  frameCount: 600,
  videoTrackSeconds: 20,
  audioTrackSeconds: 20,
  videoCodec: 'h264',
  audioCodec: 'aac',
  width: 1080,
  height: 1920,
  pixelFormat: 'yuv420p',
  withinTolerance: true,
  mismatches: []
};

const NOTHING_FOUND = { startSeconds: 0, endSeconds: 0, adjustedByUser: false };

let workspace = '';
beforeEach(async () => {
  workspace = await mkdtemp(path.join(os.tmpdir(), 'stitch-end-video-'));
});
afterEach(async () => {
  await removeTemporaryDirectory(workspace);
});

describe('the choice a page may send', () => {
  it('takes a kind, ids and a range of whole minutes, and leaves out what was not named', () => {
    expect(parseStitchFinalChoice({})).toEqual({ ok: true, value: {} });
    expect(
      parseStitchSettingsPatch({
        endKind: 'video',
        endVideoIds: [A, A, B],
        finalDurationRangeSeconds: [60, 3600]
      })
    ).toEqual({
      ok: true,
      value: { endKind: 'video', endVideoIds: [A, B], finalDurationRangeSeconds: [60, 3600] }
    });
    expect(parseStitchFinalChoice({ endVideoIds: null, finalDurationRangeSeconds: null })).toEqual({
      ok: true,
      value: { endVideoIds: null, finalDurationRangeSeconds: null }
    });
  });

  it.each([[[600, 300]], [[0, 60]], [[60, 3660]], [[90, 120]], [[60]], ['60-120'], [600]])(
    'refuses %j as a length',
    range => {
      expect(parseStitchFinalChoice({ finalDurationRangeSeconds: range })).toEqual({
        ok: false,
        error: 'STITCH_DURATION_INVALID'
      });
    }
  );

  it.each([{ endKind: 'gif' }, { endVideoIds: A }, { endVideoIds: [1] }, { endVideoIds: [''] }])(
    'refuses %j',
    choice => {
      expect(parseStitchFinalChoice(choice)).toEqual({
        ok: false,
        error: 'STITCH_SETTINGS_INVALID'
      });
    }
  );

  it('is announced by a capability of the closed list', () => {
    expect(AGENT_CAPABILITIES).toContain(STITCHER_END_VIDEO_CAPABILITY);
  });
});

describe('the length', () => {
  it('is exact when both ends are the same minute, and never leaves the range', () => {
    for (const roll of [0, 0.5, 1])
      expect(drawFinalDurationSeconds([420, 420], () => roll)).toBe(420);
    expect(drawFinalDurationSeconds([60, 180], () => 0)).toBe(60);
    expect(drawFinalDurationSeconds([60, 180], () => 1)).toBe(180);
  });

  it('holds for a picture too, and gives way to a length the preview already drew', () => {
    const final: StitchFinalChoice = { finalDurationRangeSeconds: [120, 120] };
    expect(screensFromEmbedding(library(), { final })).toMatchObject({
      endImageId: 'photo',
      endDurationSeconds: 120
    });
    expect(screensFromEmbedding(library(), { final, endDurationSeconds: 77 })).toMatchObject({
      endDurationSeconds: 77
    });
    // No range: the compressor's preset, as before.
    expect(screensFromEmbedding(library(), { final: {} }).endDurationSeconds).toBe(45 * 60);
  });

  it('holds the picture chosen in the settings while it can still be used', () => {
    const [photo] = library().endImages;
    const endImages = [photo!, { ...photo!, id: 'second' }];
    const held = (patch: Partial<ImageEmbeddingSettings>) =>
      screensFromEmbedding(library({ endImages, ...patch }), {}, () => 0).endImageId;
    expect(held({})).toBe('photo');
    expect(held({ selectedEndImageId: 'second' })).toBe('second');
    expect(held({ selectedEndImageId: 'second', disabledImageIds: ['second'] })).toBe('photo');
    expect(held({ selectedEndImageId: 'deleted' })).toBe('photo');
  });
});

describe('which video a file ends with', () => {
  const drawn = (final: StitchFinalChoice, settings = library(), roll = 0) =>
    screensFromEmbedding(settings, { final }, () => roll);

  it('never follows the compressor on its own', () => {
    const screens = screensFromEmbedding(library({ endKind: 'video' }));
    expect(screens).not.toHaveProperty('endKind');
    expect(drawn({ endKind: 'image', endVideoIds: [A] })).not.toHaveProperty('endVideo');
  });

  it('draws among the chosen, or among those switched on when none were named', () => {
    const chosen = { endKind: 'video' as const, endVideoIds: [A, B] };
    expect(drawn(chosen, library(), 0).endVideo?.id).toBe(A);
    expect(drawn(chosen, library(), 1).endVideo?.id).toBe(B);
    expect(drawn({ endKind: 'video' }, library({ disabledImageIds: [A] })).endVideo?.id).toBe(B);
  });

  it('is the shared pool with no video of its own, and keeps the picture to fall back to', () => {
    for (const final of [
      { endKind: 'video' as const, endVideoIds: [] },
      { endKind: 'video' as const, endVideoIds: [GONE] }
    ])
      expect(drawn(final)).toMatchObject({
        endKind: 'video',
        endVideo: null,
        endImageId: 'photo'
      });
  });

  it('plans a final part without any picture, and none when it is being removed', () => {
    const screens = drawn(
      { endKind: 'video', finalDurationRangeSeconds: [60, 60] },
      library({ endImages: [] })
    );
    const planned = planStitch(profile(), NOTHING_FOUND, screens, 'stitch');
    expect(planned).toMatchObject({ ok: true, value: { endScreen: { frames: 1800 } } });
    const removed = planStitch(profile(), { ...NOTHING_FOUND, endSeconds: 5 }, screens, 'unstitch');
    expect(removed).toMatchObject({ ok: true, value: { endScreen: null } });
  });

  it('has no final part at all when the final one is switched off', () => {
    const screens = drawn({ endKind: 'video' }, library({ endEnabled: false }));
    expect(planStitch(profile(), NOTHING_FOUND, screens, 'stitch')).toEqual({
      ok: false,
      error: 'no-screens'
    });
  });
});

describe('the saved state', () => {
  const load = async (settings: unknown, jobs: unknown[] = []) => {
    const file = stitcherStatePath(workspace);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify({ settings, jobs }));
    return loadStitcherState(workspace);
  };

  it('reads what an older build wrote', async () => {
    const saved = { destination: { kind: 'overwrite' }, outputSuffix: '_x' };
    expect((await load(saved)).settings).toEqual(saved);
  });

  it('drops a field it cannot read without losing the others', async () => {
    const { settings } = await load({
      destination: { kind: 'overwrite' },
      outputSuffix: '',
      endKind: 'video',
      endVideoIds: [A],
      finalDurationRangeSeconds: [5, 1]
    });
    expect(settings).toEqual({
      destination: { kind: 'overwrite' },
      outputSuffix: '',
      endKind: 'video',
      endVideoIds: [A]
    });
  });

  it('keeps why a run without a video failed', async () => {
    const { jobs } = await load({}, [
      {
        id: 'one',
        sourcePath: '/media/a.mp4',
        status: 'failed',
        error: 'STITCH_VIDEO_UNAVAILABLE',
        errorCode: 'STITCH_VIDEO_UNAVAILABLE',
        tail: { kind: 'image', failures: ['VIDEO_UNAVAILABLE', 7] }
      }
    ]);
    expect(jobs[0]).toMatchObject({
      errorCode: 'STITCH_VIDEO_UNAVAILABLE',
      tail: { kind: 'image', failures: ['VIDEO_UNAVAILABLE'] }
    });
  });
});

/** The compressor's factory, answering what a test says. */
function tails(outcome: EndVideoTailOutcome) {
  const asked: { own: VideoAsset | null; request: EndVideoTailRequest }[] = [];
  const factory: EndVideoTailFactory = own => ({
    build: async request => {
      asked.push({ own, request });
      return outcome;
    }
  });
  return { factory, asked };
}

describe('the final part made from a video', () => {
  const request = (): TailVideoRequest => ({
    profile: profile(),
    screen: { frames: 1800, frameRate: 30, durationSeconds: 60, aacFrames: 2813 },
    fitMode: 'cover',
    workDir: workspace,
    name: 'outro',
    silenceBankPath: null,
    threads: 2,
    signal: new AbortController().signal,
    onChild: () => {}
  });

  it('asks for the shape and the frames of the plan, and joins the muxed segment', async () => {
    const { factory, asked } = tails({ ok: true, path: '/w/v.mp4', source: 'own', failures: [] });
    const mux = vi.fn(async () => ({ ok: true as const, path: '/w/outro.mp4' }));
    const end = stitchEndVideo(factory, video(A), mux);
    expect(end.summary()).toBeNull();
    expect(await end.provider(request())).toEqual({ ok: true, path: '/w/outro.mp4' });
    expect(asked[0]?.own?.id).toBe(A);
    expect(asked[0]?.request).toMatchObject({
      frames: 1800,
      target: { width: 1080, height: 1920, frameRate: 30, videoTimescale: 15360 }
    });
    expect(mux.mock.calls[0]?.[0 as never]).toBe('/w/v.mp4');
    expect(end.summary()).toEqual({ kind: 'video', source: 'own', failures: [] });
  });

  it('says what was passed over, and that a stop is not a failure', async () => {
    const failed = stitchEndVideo(
      tails({ ok: false, cancelled: false, failures: ['VIDEO_UNAVAILABLE'] }).factory,
      video(A)
    );
    expect(await failed.provider(request())).toEqual({ ok: false, cancelled: false });
    expect(failed.summary()).toEqual({ kind: 'image', failures: ['VIDEO_UNAVAILABLE'] });
    const stopped = stitchEndVideo(
      tails({ ok: false, cancelled: true, failures: [] }).factory,
      null
    );
    expect(await stopped.provider(request())).toEqual({ ok: false, cancelled: true });
    expect(stopped.summary()).toBeNull();
  });
});

describe('a run, from the request to the row', () => {
  const apps: FastifyInstance[] = [];
  const queues: StitchQueue[] = [];
  afterEach(async () => {
    while (queues.length) await queues.pop()?.shutdown();
    while (apps.length) await apps.pop()?.close();
  });

  /** Runs only the final part of the real pipeline, which is what these tests steer. */
  const finalPartOnly =
    (seen: string[]): StitchPipeline =>
    async context => {
      seen.push(context.workDir);
      const plan = context.request.plan;
      const tail = await context.tailVideo?.({
        profile: context.request.profile,
        screen: plan.endScreen!,
        fitMode: 'cover',
        workDir: context.workDir,
        name: 'outro',
        silenceBankPath: null,
        threads: null,
        signal: context.signal,
        onChild: context.onChild
      });
      if (tail && !tail.ok && tail.cancelled) return { ok: false, error: 'STITCH_CANCELLED' };
      if (tail && !tail.ok && !context.request.screens.endImageId)
        return { ok: false, error: 'STITCH_VIDEO_UNAVAILABLE' };
      const stagedPath = path.join(context.workDir, 'result.mp4');
      await writeFile(stagedPath, 'stitched');
      return { ok: true, stagedPath, verification: PASSING };
    };

  async function harness(
    options: { settings?: ImageEmbeddingSettings; factory?: EndVideoTailFactory } = {}
  ) {
    const source = path.join(workspace, 'creative.mp4');
    await writeFile(source, 'not really a video');
    const workDirs: string[] = [];
    const failing = tails({ ok: false, cancelled: false, failures: ['VIDEO_UNAVAILABLE'] });
    let embedding = options.settings ?? library();
    const queue = new StitchQueue({
      imagePathFor: async () => null,
      onChange: () => {},
      tailVideos: options.factory ?? failing.factory,
      pipeline: finalPartOnly(workDirs),
      detect: async () => NOTHING_FOUND
    });
    queues.push(queue);
    const [row] = queue.add([{ profile: profile(source) }]);
    const app = Fastify({ logger: false });
    apps.push(app);
    registerStitcherRoutes(app, {
      queue,
      events: { handler: async (_request, reply) => reply.send('') },
      acceptingNewTasks: () => true,
      tools: () => ({ ffmpeg: true, ffprobe: true }),
      embedding: () => embedding
    });
    const post = (url: string, payload: object = {}) =>
      app.inject({ method: 'POST', url: `/api/stitcher/${url}`, payload });
    const id = row!.id;
    return {
      queue,
      post,
      source,
      workDirs,
      asked: failing.asked,
      job: () => queue.state().jobs[0]!,
      setLibrary: (next: ImageEmbeddingSettings) => (embedding = next),
      start: (choice: object = {}) => post('start', { ids: [id], operation: 'stitch', ...choice }),
      repeat: () => post(`jobs/${id}/repeat`),
      id
    };
  }

  it('refuses an unknown video and a wrong range by name, and saves neither', async () => {
    const { post, start, source, queue } = await harness();
    const wrong: [object, string][] = [
      [{ endKind: 'video', endVideoIds: [GONE] }, 'STITCH_VIDEO_UNKNOWN'],
      [{ finalDurationRangeSeconds: [120, 60] }, 'STITCH_DURATION_INVALID'],
      [{ endKind: 'gif' }, 'STITCH_SETTINGS_INVALID']
    ];
    for (const [choice, error] of wrong) {
      for (const response of [
        await post('settings', choice),
        await start(choice),
        await post('inspect', { path: source, ...choice })
      ]) {
        expect(response.statusCode).toBe(400);
        expect(response.json()).toEqual({ error });
      }
    }
    expect(queue.currentSettings()).not.toHaveProperty('endKind');
    expect(queue.state().jobs[0]?.status).toBe('ready');
  });

  it('runs by the saved choice, with the request over it, and repeats by the same', async () => {
    const own = tails({ ok: false, cancelled: false, failures: [] });
    const { post, start, repeat, job, setLibrary } = await harness({ factory: own.factory });
    await post('settings', { endKind: 'video', endVideoIds: [A] });
    await start({ finalDurationRangeSeconds: [120, 120] });
    await waitFor(() => job().status === 'done');
    expect(own.asked[0]?.own?.id).toBe(A);
    expect(job().plan?.endScreen?.frames).toBe(120 * 30);
    // The library lost the video since: the repeat goes to the pool instead of failing.
    setLibrary(library({ endVideos: [] }));
    await repeat();
    await waitFor(() => own.asked.length === 2 && job().status === 'done');
    expect(own.asked[1]?.own).toBeNull();
    expect(job().plan?.endScreen?.frames).toBe(120 * 30);
  });

  it('holds the picture when no video could be used, and says why', async () => {
    const { start, job } = await harness();
    await start({ endKind: 'video' });
    await waitFor(() => job().status === 'done');
    expect(job().tail).toEqual({ kind: 'image', failures: ['VIDEO_UNAVAILABLE'] });
  });

  it('fails by name with neither a video nor a picture', async () => {
    const { start, job } = await harness({ settings: library({ endImages: [] }) });
    expect((await start({ endKind: 'video' })).json().failures).toEqual([]);
    await waitFor(() => job().status === 'failed');
    expect(job()).toMatchObject({
      error: 'STITCH_VIDEO_UNAVAILABLE',
      errorCode: 'STITCH_VIDEO_UNAVAILABLE'
    });
  });

  it('repeats such a failure by what is chosen now, not by what failed', async () => {
    const { post, start, repeat, job, setLibrary } = await harness({
      settings: library({ endImages: [] })
    });
    await start({ endKind: 'video' });
    await waitFor(() => job().status === 'failed');
    setLibrary(library());
    await post('settings', { endKind: 'image' });
    await repeat();
    await waitFor(() => job().status === 'done');
    expect(job().tail ?? null).toBeNull();
  });

  it('asks for no video when the page never mentioned one', async () => {
    const { start, job, asked } = await harness({ settings: library({ endKind: 'video' }) });
    await start();
    await waitFor(() => job().status === 'done');
    expect(asked).toEqual([]);
    expect(job().tail ?? null).toBeNull();
  });

  it('leaves nothing behind when it is stopped while the video is being prepared', async () => {
    let entered = false;
    const factory: EndVideoTailFactory = () => ({
      build: async request => {
        await writeFile(path.join(request.workDir, 'outro-v.mp4'), 'half');
        entered = true;
        await new Promise<void>(resolve =>
          request.signal!.addEventListener('abort', () => resolve(), { once: true })
        );
        return { ok: false, cancelled: true, failures: [] };
      }
    });
    const { start, queue, id, job, workDirs, source } = await harness({ factory });
    await start({ endKind: 'video' });
    await waitFor(() => entered);
    await queue.cancel(id);
    await waitFor(() => job().status === 'cancelled' && !queue.workActive());
    await waitFor(async () => !(await stat(workDirs[0]!).catch(() => null)));
    expect(await readdir(path.dirname(source))).toEqual(['creative.mp4']);
  });
});
