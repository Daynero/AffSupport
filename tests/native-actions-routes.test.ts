import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PlatformCapabilities } from '../apps/agent/src/platform/platform.js';
import type { AgentEntitlementStatus } from '../packages/shared/src/types.js';
import type { MediaInfo } from '../apps/agent/src/ffmpeg/tools.js';
import { removeTemporaryDirectory } from './support/temp-dir.js';

const platformMock = vi.hoisted(() => ({ capabilities: vi.fn() }));
/** Encodes the compressor was asked for; the encoder itself is replaced. */
const encodes = vi.hoisted(() => [] as { input: string; output: string }[]);

// The route guards gate on the declared capability, never on the OS, so the platform layer
// is the only thing stubbed for them.
vi.mock('../apps/agent/src/platform/platform.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../apps/agent/src/platform/platform.js')>();
  return { ...actual, capabilities: platformMock.capabilities };
});

// The real Finder compression path, down to the encoder: what reaches FFmpeg is
// finder-compression.test.ts's business, so here an encode just writes its output.
vi.mock('../apps/agent/src/ffmpeg/encoder.js', async importOriginal => {
  const original = await importOriginal<typeof import('../apps/agent/src/ffmpeg/encoder.js')>();
  const { writeFile: write } = await import('node:fs/promises');
  return {
    ...original,
    encodeVideo: (input: string, output: string) => {
      encodes.push({ input, output });
      return {
        child: { pid: 1, kill: () => true },
        done: write(output, 'encoded').then(() => ({
          code: 0,
          stderr: '',
          cancelled: false,
          spawnErrorCode: null
        }))
      };
    }
  };
});

const { registerNativeActivityRoutes } =
  await import('../apps/agent/src/native-activity/routes.js');
const { NativeActivity } = await import('../apps/agent/src/native-activity/activity.js');
const { FinderTranscriptions } =
  await import('../apps/agent/src/native-activity/finder-transcriptions.js');
const { registerMediaActionRoutes } = await import('../apps/agent/src/media-actions/routes.js');
const { MediaActionQueue } = await import('../apps/agent/src/media-actions/queue.js');
const { JobQueue } = await import('../apps/agent/src/queue/queue.js');
const { advertisedCapabilities } = await import('../apps/agent/src/server/capabilities.js');
const { optimalSettings } = await import('./helpers.js');
const { waitFor } = await import('./support/wait.js');

const probed: MediaInfo = {
  duration: 10,
  videoDuration: 10,
  width: 1920,
  height: 1080,
  frameRate: 30,
  nominalFrameRate: 30,
  bitrate: 8_000_000,
  codec: 'h264',
  formatName: 'mov,mp4,m4a,3gp,3g2,mj2',
  hasAudio: true,
  audioCodec: 'aac',
  audioDuration: 10,
  audioBitrate: 128_000,
  audioSampleRate: 48_000,
  audioChannels: 2,
  audioLayout: 'stereo'
};

const MACOS: PlatformCapabilities = {
  nativeFilePicker: true,
  directoryIntake: true,
  revealInFileManager: true,
  indexedFileSearch: true,
  shellContextMenuIntegration: true,
  fileManagerMediaActions: true,
  processPause: true
};
const WINDOWS: PlatformCapabilities = {
  ...MACOS,
  indexedFileSearch: false,
  shellContextMenuIntegration: false
};
const HEADLESS: PlatformCapabilities = {
  ...WINDOWS,
  fileManagerMediaActions: false
};

const apps: FastifyInstance[] = [];
let root = '';

afterEach(async () => {
  await Promise.all(apps.splice(0).map(app => app.close()));
  if (root) await removeTemporaryDirectory(root);
  root = '';
  encodes.length = 0;
  vi.clearAllMocks();
});

interface Options {
  platform?: PlatformCapabilities;
  accepting?: boolean;
  /** Which paths "exist" for the file manager; every one by default. */
  exists?: (target: string) => boolean;
}

async function server(options: Options = {}) {
  platformMock.capabilities.mockReturnValue(options.platform ?? MACOS);
  const app = Fastify();
  // A converter that writes nothing: these tests are about the routes, not the encoder.
  const mediaActions = new MediaActionQueue(
    () => {},
    async (_input, outputPath) => ({ outputPath, width: 1, height: 1, size: 1 })
  );
  const transcriptionQueue = {
    addLocalTracked: vi.fn(async () => ({ jobId: 't1', warning: null })),
    jobSnapshot: () => ({ id: 't1', status: 'ready', progress: null }),
    speechModelStatus: () => ({ present: true, downloading: false }),
    toolsAvailable: () => true,
    startModelDownload: vi.fn(),
    start: vi.fn(async () => true),
    cancel: () => false,
    stopSideWork: () => {},
    document: async () => null,
    onChange: () => () => {}
  };
  // The compressor's own queue, with only the probe and the encoder stood in.
  const compressor = new JobQueue(
    { ffmpeg: true, ffprobe: true },
    () => {},
    [],
    { ...optimalSettings },
    null,
    undefined,
    Math.random,
    { probeMedia: async () => ({ ...probed }) }
  );
  const activity = new NativeActivity({
    mediaActions,
    compressor,
    transcriptions: new FinderTranscriptions(transcriptionQueue as never)
  });
  let accepting = options.accepting ?? true;
  let reason: AgentEntitlementStatus['reason'] = 'active';
  const exists = options.exists ?? (() => true);
  // Counts the windows instead of opening them.
  const reveal = vi.fn((target: string) => exists(target));
  registerMediaActionRoutes(app, {
    mediaActions,
    acceptingNewTasks: () => accepting,
    compressorState: () => ({}) as never,
    onConversionsAccepted: jobs => activity.trackMediaActions(jobs)
  });
  registerNativeActivityRoutes(app, {
    activity,
    acceptingNewTasks: () => accepting,
    entitlement: () => ({ entitled: reason === 'active', reason }),
    reveal
  });
  await app.ready();
  apps.push(app);
  const holdForUpdate = () => {
    accepting = false;
  };
  const lapseEntitlement = (to: 'missing' | 'expired' = 'expired') => {
    reason = to;
  };
  return {
    app,
    mediaActions,
    transcriptionQueue,
    compressor,
    reveal,
    holdForUpdate,
    lapseEntitlement
  };
}

// The first Fastify instance in a fresh worker pays its compile cost (seconds on a loaded
// machine); paid here, under the hook's budget, so no single test's timeout absorbs it.
beforeAll(async () => {
  await server();
}, 30_000);

const post = (app: FastifyInstance, payload: unknown) =>
  app.inject({ method: 'POST', url: '/native/actions', payload: payload as object });

/**
 * The route answers as soon as the files are listed, before the compressor has started them,
 * so an idle queue says nothing yet. The feed says when they are done.
 */
const settled = (app: FastifyInstance) =>
  waitFor(
    async () =>
      (await app.inject({ method: 'GET', url: '/native/activity' })).json().summary.state ===
      'done',
    { describe: 'the compression to finish' }
  );

describe('POST /native/actions', () => {
  it('refuses a malformed request with one stable code', async () => {
    const { app } = await server();
    const bad = [
      {},
      { kind: 'delete', paths: ['/a.mp4'] },
      { kind: 'transcription' },
      { kind: 'transcription', paths: [] },
      { kind: 'transcription', paths: ['relative/a.mp4'] },
      { kind: 'transcription', paths: ['/a\0.mp4'] },
      { kind: 'transcription', paths: [`/${'a'.repeat(4_096)}`] },
      { kind: 'transcription', paths: Array.from({ length: 101 }, (_, i) => `/f${i}.mp4`) },
      { kind: 'transcription', paths: [42] },
      // A format belongs to a conversion only, and a conversion needs one it knows.
      { kind: 'transcription', paths: ['/a.mp4'], format: 'png' },
      { kind: 'image-conversion', paths: ['/a.png'] },
      { kind: 'image-conversion', paths: ['/a.png'], format: 'heic' }
    ];
    for (const payload of bad) {
      const response = await post(app, payload);
      expect(response.statusCode, JSON.stringify(payload).slice(0, 80)).toBe(400);
      expect(response.json()).toEqual({ error: 'INVALID_NATIVE_ACTION' });
    }
  });

  it('answers 409 while an update is pending', async () => {
    const { app, transcriptionQueue } = await server({ accepting: false });
    const response = await post(app, { kind: 'transcription', paths: ['/a.mp4'] });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ error: 'UPDATE_PENDING' });
    expect(transcriptionQueue.addLocalTracked).not.toHaveBeenCalled();
  });

  it('answers 501 for an action this host does not offer', async () => {
    const { app } = await server({ platform: HEADLESS });
    for (const [kind, error] of [
      ['transcription', 'TRANSCRIPTION_UNSUPPORTED'],
      ['compress', 'COMPRESS_UNSUPPORTED'],
      ['compress-trim', 'COMPRESS_TRIM_UNSUPPORTED'],
      ['image-conversion', 'IMAGE_CONVERSION_UNSUPPORTED']
    ] as const) {
      const response = await post(app, { kind, paths: ['/a.mp4'], format: 'png' });
      expect(response.statusCode).toBe(501);
      expect(response.json()).toEqual({ error });
    }
  });

  it('offers transcription on Windows, where the host decides about the menu', async () => {
    const { app } = await server({ platform: WINDOWS });
    expect((await post(app, { kind: 'transcription', paths: ['/a.mp4'] })).statusCode).toBe(202);
    expect(
      (await post(app, { kind: 'image-conversion', paths: ['/a.png'], format: 'png' })).statusCode
    ).toBe(501);
  });

  it('compresses beside the original, and lists what it could not take', async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'soty native actions '));
    const video = path.join(root, 'clip.mov');
    const notes = path.join(root, 'notes.txt');
    await writeFile(video, 'video');
    await writeFile(notes, 'text');
    const { app } = await server();

    const response = await post(app, { kind: 'compress', paths: [video, notes] });

    expect(response.statusCode).toBe(202);
    const body = response.json();
    expect(body.accepted).toBe(2);
    expect(body.items.map((item: { kind: string }) => item.kind)).toEqual(['compress', 'compress']);
    expect(body.items[1].status).toBe('skipped');
    await settled(app);

    const feed = (await app.inject({ method: 'GET', url: '/native/activity' })).json();
    expect(feed.items).toEqual([
      expect.objectContaining({
        id: body.items[0].id,
        name: 'clip.mov',
        status: 'completed',
        outputPath: path.join(root, 'clip_compressed.mp4'),
        progress: 100
      }),
      expect.objectContaining({
        name: 'notes.txt',
        inputPath: notes,
        status: 'skipped',
        errorCode: 'UNSUPPORTED_FORMAT',
        error: expect.any(String)
      })
    ]);
    expect(feed.summary).toMatchObject({ total: 2, finished: 2, running: 0, progress: 100 });
    expect(encodes.map(encode => encode.input)).toEqual([video]);
  });

  it('answers 409 when an update begins after the guard, from the compressor itself', async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'soty native actions '));
    const video = path.join(root, 'clip.mov');
    await writeFile(video, 'video');
    const { app, compressor } = await server();
    compressor.holdNewTasksForNativeUpdate(true);

    const response = await post(app, { kind: 'compress-trim', paths: [video] });

    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ error: 'UPDATE_PENDING' });
    expect(compressor.state().jobs).toHaveLength(0);
    expect((await app.inject({ method: 'GET', url: '/native/activity' })).json().items).toEqual([]);
  });

  it('accepts a transcription, de-duplicating the paths', async () => {
    const { app, transcriptionQueue } = await server();
    const response = await post(app, {
      kind: 'transcription',
      paths: ['/v/a.mp4', '/v/./a.mp4']
    });
    expect(response.statusCode).toBe(202);
    expect(response.json()).toEqual({
      accepted: 1,
      items: [{ id: expect.any(String), kind: 'transcription', status: 'queued' }]
    });
    expect(transcriptionQueue.addLocalTracked).toHaveBeenCalledTimes(1);
    expect(transcriptionQueue.start).toHaveBeenCalledWith(['t1'], 'fast', 'auto');
  });

  it('accepts a conversion and lists it in the activity feed', async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'soty native actions '));
    const source = path.join(root, 'photo.png');
    await writeFile(source, 'png');
    const { app, mediaActions } = await server();
    const response = await post(app, { kind: 'image-conversion', paths: [source], format: 'jpeg' });
    expect(response.statusCode).toBe(202);
    const [accepted] = response.json().items;
    expect(accepted.kind).toBe('image-conversion');
    await mediaActions.shutdown();

    const feed = (await app.inject({ method: 'GET', url: '/native/activity' })).json();
    expect(feed.items).toEqual([
      expect.objectContaining({
        id: accepted.id,
        kind: 'image-conversion',
        name: 'photo.png',
        inputPath: source,
        status: 'completed',
        outputPath: path.join(root, 'photo.jpg'),
        progress: 100
      })
    ]);
    expect(feed.summary).toEqual({
      total: 1,
      finished: 1,
      running: 0,
      progress: 100,
      etaSec: null,
      state: 'done'
    });
  });
});

describe('the older conversion route', () => {
  it('still answers as before, and its conversions reach the feed', async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'soty native actions '));
    const source = path.join(root, 'photo.png');
    await writeFile(source, 'png');
    const { app } = await server();
    const response = await app.inject({
      method: 'POST',
      url: '/native/media-actions/images/convert',
      payload: { paths: [source], format: 'webp' }
    });
    expect(response.statusCode).toBe(202);
    const body = response.json();
    expect(body).toEqual({ accepted: 1, jobs: [{ id: expect.any(String), status: 'queued' }] });
    const feed = (await app.inject({ method: 'GET', url: '/native/activity' })).json();
    expect(feed.items.map((item: { id: string }) => item.id)).toEqual([body.jobs[0].id]);

    const invalid = await app.inject({
      method: 'POST',
      url: '/native/media-actions/images/convert',
      payload: { paths: ['relative.png'], format: 'webp' }
    });
    expect(invalid.statusCode).toBe(400);
  });
});

describe('activity actions', () => {
  it('cancels an unknown item with 404 and answers every action with the snapshot', async () => {
    const { app } = await server();
    const missing = await app.inject({
      method: 'POST',
      url: '/native/activity/items/nope/cancel'
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ error: 'NATIVE_ACTIVITY_ITEM_NOT_FOUND' });
    for (const action of ['cancel-all', 'finish-after-current', 'clear']) {
      const response = await app.inject({ method: 'POST', url: `/native/activity/${action}` });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        items: [],
        summary: { total: 0, finished: 0, running: 0, progress: 0, etaSec: null, state: 'idle' }
      });
    }
  });

  it('cancels a known item and reports it', async () => {
    const { app } = await server();
    const accepted = (await post(app, { kind: 'transcription', paths: ['/v/a.mp4'] })).json();
    const response = await app.inject({
      method: 'POST',
      url: `/native/activity/items/${accepted.items[0].id}/cancel`
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().items).toHaveLength(1);
  });
});

describe('capabilities', () => {
  it('advertises Finder transcription and compression on macOS and Windows only', () => {
    for (const platform of [MACOS, WINDOWS]) {
      expect(advertisedCapabilities(platform)).toEqual(
        expect.arrayContaining(['finder-transcription', 'finder-compression'])
      );
    }
    expect(advertisedCapabilities(HEADLESS)).not.toContain('finder-transcription');
    expect(advertisedCapabilities(HEADLESS)).not.toContain('finder-compression');
  });
});

/** Files in a fresh folder per name, so each lands in a folder of its own when asked. */
async function filesIn(layout: Record<string, string[]>) {
  root = await mkdtemp(path.join(os.tmpdir(), 'soty native feed '));
  const paths: string[] = [];
  for (const [folder, names] of Object.entries(layout)) {
    const dir = path.join(root, folder);
    await mkdir(dir, { recursive: true });
    for (const name of names) {
      const file = path.join(dir, name);
      await writeFile(file, 'x');
      paths.push(file);
    }
  }
  return paths;
}

const FEEDS = ['/native/activity', '/api/native-activity'] as const;

describe("the widget page's mirror of the feed", () => {
  it("answers the same snapshot as the host's feed, never cached", async () => {
    const [notes] = await filesIn({ a: ['notes.txt'] });
    const { app } = await server();
    await post(app, { kind: 'compress', paths: [notes] });
    const [native, page] = await Promise.all(FEEDS.map(url => app.inject({ method: 'GET', url })));
    expect(page.statusCode).toBe(200);
    expect(page.headers['cache-control']).toBe('no-store');
    expect(page.json()).toEqual(native.json());
    expect(page.json().summary).toMatchObject({ total: 1, state: 'done' });
  });

  it('offers every action under both prefixes', async () => {
    const { app } = await server();
    for (const prefix of FEEDS) {
      for (const action of ['cancel-all', 'finish-after-current', 'clear']) {
        const response = await app.inject({ method: 'POST', url: `${prefix}/${action}` });
        expect(response.statusCode, `${prefix}/${action}`).toBe(200);
      }
      const missing = await app.inject({ method: 'POST', url: `${prefix}/items/nope/cancel` });
      expect(missing.statusCode).toBe(404);
    }
  });
});

describe('retry', () => {
  it('replaces a settled item with a new one in its place, under both prefixes', async () => {
    const [a, notes, b] = await filesIn({ v: ['a.txt', 'notes.txt', 'b.txt'] });
    const { app } = await server();
    await post(app, { kind: 'compress', paths: [a, notes, b] });
    let ids: string[] = (await app.inject({ method: 'GET', url: '/native/activity' }))
      .json()
      .items.map((item: { id: string }) => item.id);

    for (const prefix of FEEDS) {
      const response = await app.inject({
        method: 'POST',
        url: `${prefix}/items/${ids[1]}/retry`
      });
      expect(response.statusCode, prefix).toBe(200);
      const items = response.json().items as Array<{ id: string; inputPath: string }>;
      expect(items.map(item => item.inputPath)).toEqual([a, notes, b]);
      expect(items[1].id).not.toBe(ids[1]);
      expect(items.map(item => item.id)).not.toContain(ids[1]);
      ids = items.map(item => item.id);
    }
  });

  it('answers 409 for an item still running, 404 for one never listed', async () => {
    const { app } = await server();
    const accepted = (await post(app, { kind: 'transcription', paths: ['/v/a.mp4'] })).json();
    for (const prefix of FEEDS) {
      const running = await app.inject({
        method: 'POST',
        url: `${prefix}/items/${accepted.items[0].id}/retry`
      });
      expect(running.statusCode).toBe(409);
      expect(running.json()).toEqual({ error: 'NATIVE_ACTIVITY_ITEM_NOT_SETTLED' });
      const missing = await app.inject({ method: 'POST', url: `${prefix}/items/nope/retry` });
      expect(missing.statusCode).toBe(404);
      expect(missing.json()).toEqual({ error: 'NATIVE_ACTIVITY_ITEM_NOT_FOUND' });
    }
  });

  it('answers 409 while an update is pending, and starts nothing', async () => {
    const [notes] = await filesIn({ v: ['notes.txt'] });
    const { app, holdForUpdate } = await server();
    const [item] = (await post(app, { kind: 'compress', paths: [notes] })).json().items;
    holdForUpdate();
    const response = await app.inject({
      method: 'POST',
      url: `/api/native-activity/items/${item.id}/retry`
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ error: 'UPDATE_PENDING' });
    const feed = (await app.inject({ method: 'GET', url: '/native/activity' })).json();
    expect(feed.items.map((entry: { id: string }) => entry.id)).toEqual([item.id]);
  });
});

describe('reveal', () => {
  it("shows an item's result in the file manager once", async () => {
    const [video] = await filesIn({ v: ['clip.mov'] });
    const { app, reveal } = await server();
    const [item] = (await post(app, { kind: 'compress', paths: [video] })).json().items;
    await settled(app);

    for (const prefix of FEEDS) {
      reveal.mockClear();
      const response = await app.inject({
        method: 'POST',
        url: `${prefix}/items/${item.id}/reveal`
      });
      expect(response.statusCode).toBe(200);
      expect(response.json().items).toHaveLength(1);
      expect(reveal.mock.calls).toEqual([[path.join(path.dirname(video), 'clip_compressed.mp4')]]);
    }
  });

  it('falls back to the source when the result is gone, and says when neither is there', async () => {
    const [notes] = await filesIn({ v: ['notes.txt'] });
    let present = true;
    const { app, reveal } = await server({ exists: target => present && target === notes });
    const [item] = (await post(app, { kind: 'compress', paths: [notes] })).json().items;
    const url = `/api/native-activity/items/${item.id}/reveal`;

    expect((await app.inject({ method: 'POST', url })).statusCode).toBe(200);
    expect(reveal.mock.calls).toEqual([[notes]]);

    present = false;
    const gone = await app.inject({ method: 'POST', url });
    expect(gone.statusCode).toBe(409);
    expect(gone.json()).toEqual({ error: 'NATIVE_ACTIVITY_NOTHING_TO_REVEAL' });

    const missing = await app.inject({
      method: 'POST',
      url: '/api/native-activity/items/nope/reveal'
    });
    expect(missing.statusCode).toBe(404);
  });

  it('shows the whole list with one window per folder, at most three', async () => {
    const files = await filesIn({
      a: ['1.txt', '2.txt'],
      b: ['3.txt'],
      c: ['4.txt'],
      d: ['5.txt'],
      e: ['6.txt']
    });
    const { app, reveal } = await server();
    await post(app, { kind: 'compress', paths: files });

    for (const prefix of FEEDS) {
      reveal.mockClear();
      const response = await app.inject({ method: 'POST', url: `${prefix}/reveal` });
      expect(response.statusCode).toBe(200);
      expect(response.json().summary.total).toBe(6);
      // Folders a, b and c — one file each, the first listed in it.
      expect(reveal.mock.calls).toEqual([[files[0]], [files[2]], [files[3]]]);
    }
  });

  it('skips a folder whose files are all gone, and says when nothing can be shown', async () => {
    const files = await filesIn({ a: ['1.txt'], b: ['2.txt'], c: ['3.txt'], d: ['4.txt'] });
    let gone = new Set([files[1]]);
    const { app, reveal } = await server({ exists: target => !gone.has(target) });
    await post(app, { kind: 'compress', paths: files });

    expect((await app.inject({ method: 'POST', url: '/native/activity/reveal' })).statusCode).toBe(
      200
    );
    // b's one file is gone: it costs a check, not one of the three windows.
    expect(reveal.mock.calls).toEqual([[files[0]], [files[1]], [files[2]], [files[3]]]);

    gone = new Set(files);
    const nothing = await app.inject({ method: 'POST', url: '/native/activity/reveal' });
    expect(nothing.statusCode).toBe(409);
    expect(nothing.json()).toEqual({ error: 'NATIVE_ACTIVITY_NOTHING_TO_REVEAL' });
  });
});

describe('entitlement', () => {
  it('refuses to start compression or transcription without one, and starts nothing', async () => {
    const { app, transcriptionQueue, compressor, lapseEntitlement } = await server();
    // The host words the two differently: nobody signed in, or a sign-in to confirm.
    for (const reason of ['missing', 'expired'] as const) {
      lapseEntitlement(reason);
      for (const kind of ['transcription', 'compress', 'compress-trim']) {
        const response = await post(app, { kind, paths: ['/v/a.mp4'] });
        expect(response.statusCode, kind).toBe(403);
        expect(response.json()).toEqual({ error: 'ENTITLEMENT_REQUIRED', reason });
      }
    }
    expect(transcriptionQueue.addLocalTracked).not.toHaveBeenCalled();
    expect(compressor.state().jobs).toHaveLength(0);
    expect((await app.inject({ method: 'GET', url: '/api/native-activity' })).json().items).toEqual(
      []
    );
  });

  it('refuses a retry of an entitled kind on both prefixes, and keeps the old item', async () => {
    const [notes] = await filesIn({ v: ['notes.txt'] });
    const { app, lapseEntitlement } = await server();
    const [item] = (await post(app, { kind: 'compress', paths: [notes] })).json().items;
    lapseEntitlement();
    for (const prefix of FEEDS) {
      const response = await app.inject({
        method: 'POST',
        url: `${prefix}/items/${item.id}/retry`
      });
      expect(response.statusCode, prefix).toBe(403);
      expect(response.json()).toEqual({ error: 'ENTITLEMENT_REQUIRED', reason: 'expired' });
    }
    const feed = (await app.inject({ method: 'GET', url: '/api/native-activity' })).json();
    expect(feed.items.map((entry: { id: string }) => entry.id)).toEqual([item.id]);
  });

  it('leaves image conversion free: started and retried without one', async () => {
    const [source] = await filesIn({ i: ['photo.png'] });
    const { app, mediaActions, lapseEntitlement } = await server();
    lapseEntitlement();
    const response = await post(app, { kind: 'image-conversion', paths: [source], format: 'jpeg' });
    expect(response.statusCode).toBe(202);
    await waitFor(() => !mediaActions.workActive(), { describe: 'the conversion to finish' });
    const [item] = response.json().items;
    const retried = await app.inject({
      method: 'POST',
      url: `/api/native-activity/items/${item.id}/retry`
    });
    expect(retried.statusCode).toBe(200);
    expect(retried.json().items).toEqual([
      expect.objectContaining({ kind: 'image-conversion', inputPath: source })
    ]);
    expect(retried.json().items[0].id).not.toBe(item.id);
    await mediaActions.shutdown();
  });
});
