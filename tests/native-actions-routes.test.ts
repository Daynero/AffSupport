import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PlatformCapabilities } from '../apps/agent/src/platform/platform.js';
import { removeTemporaryDirectory } from './support/temp-dir.js';

const platformMock = vi.hoisted(() => ({ capabilities: vi.fn() }));

// The route guards gate on the declared capability, never on the OS, so the platform layer
// is the only thing stubbed for them.
vi.mock('../apps/agent/src/platform/platform.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../apps/agent/src/platform/platform.js')>();
  return { ...actual, capabilities: platformMock.capabilities };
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
  vi.clearAllMocks();
});

interface Options {
  platform?: PlatformCapabilities;
  accepting?: boolean;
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
    document: async () => null,
    onChange: () => () => {}
  };
  const activity = new NativeActivity({
    mediaActions,
    compressor: {
      // The real stub, until ft/compress replaces it.
      addFinderCompressions: (paths, trim) =>
        JobQueue.prototype.addFinderCompressions.call(null, paths, trim),
      state: () => ({ jobs: [] }),
      cancel: async () => false
    },
    transcriptions: new FinderTranscriptions(transcriptionQueue as never)
  });
  const accepting = options.accepting ?? true;
  registerMediaActionRoutes(app, {
    mediaActions,
    acceptingNewTasks: () => accepting,
    compressorState: () => ({}) as never,
    onConversionsAccepted: jobs => activity.trackMediaActions(jobs)
  });
  registerNativeActivityRoutes(app, { activity, acceptingNewTasks: () => accepting });
  await app.ready();
  apps.push(app);
  return { app, mediaActions, transcriptionQueue };
}

// The first Fastify instance in a fresh worker pays its compile cost (seconds on a loaded
// machine); paid here, under the hook's budget, so no single test's timeout absorbs it.
beforeAll(async () => {
  await server();
}, 30_000);

const post = (app: FastifyInstance, payload: unknown) =>
  app.inject({ method: 'POST', url: '/native/actions', payload: payload as object });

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

  it('answers 501 while Finder compression is not wired yet', async () => {
    const { app } = await server();
    const response = await post(app, { kind: 'compress', paths: ['/a.mp4'] });
    expect(response.statusCode).toBe(501);
    expect(response.json()).toEqual({ error: 'FINDER_COMPRESSION_NOT_READY' });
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
      etaSec: null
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
        summary: { total: 0, finished: 0, running: 0, progress: 0, etaSec: null }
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
