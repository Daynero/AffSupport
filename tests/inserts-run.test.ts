import Fastify from 'fastify';
import fastifyMultipart from '@fastify/multipart';
import { LocalMovieExports } from '../apps/agent/src/inserts/local-export.js';
import { SavedMovies } from '../apps/agent/src/inserts/saved-movies.js';
import { mkdir, mkdtemp, readdir, readFile, realpath, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { removeTemporaryDirectory } from './support/temp-dir';
import {
  AGENT_TOOL_CONTRACTS,
  INSERTS_TOOL_CONTRACT_VERSION,
  insertsExportSupported,
  parseInsertsCaptionsUpload,
  parseInsertsRunOptions,
  CAPTION_FRAME_FILE,
  encodeQoi,
  INSERTS_MAX_PLACEMENTS,
  INSERTS_RUN_MAX_BODY_BYTES,
  INSERTS_RUN_MAX_CLIPS,
  packCaptionPicture,
  unpackCaptionPicture,
  type InsertPlacement,
  type TeamTransferGrant
} from '@video-compressor/shared';
import {
  InsertsAnalyzer,
  parseInsertsAnalyzeRequest,
  writtenWords
} from '../apps/agent/src/inserts/analyze.js';
import { InsertsCaptionsStore } from '../apps/agent/src/inserts/captions-store.js';
import { registerInsertsRoutes } from '../apps/agent/src/inserts/routes.js';
import { writeCaptionStream } from '../apps/agent/src/inserts/render.js';
import { createInsertsDelegate } from '../apps/agent/src/inserts/delegate.js';
import type { MediaInfo } from '../apps/agent/src/ffmpeg/tools.js';
import type { TeamProcessDelegateInput } from '../apps/agent/src/team-bridge/process.js';
import { PROCESS_TOOL_RULES } from '../supabase/functions/drive-ops/handler.js';

const grant = (purpose: TeamTransferGrant['purpose'] = 'download_range'): TeamTransferGrant => ({
  ticket: 't'.repeat(32),
  purpose,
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
const placement = (slotIndex: number, startMs: number, endMs: number, clipKey: string) =>
  ({
    slotIndex,
    startMs,
    endMs,
    folder: 'гроші',
    kind: 'theme',
    clipKey,
    clipOffsetMs: 0,
    loop: false,
    reused: false,
    zoom: 'in'
  }) satisfies InsertPlacement;

const options = (extra: Record<string, unknown> = {}) => ({
  placements: [placement(0, 1000, 2500, 'a'), placement(1, 4000, 5000, 'b')],
  clips: [clip('a'), clip('b')],
  hook: null,
  music: null,
  voiceVolume: 1,
  musicVolume: 0.2,
  crf: 23,
  captionsId: null,
  ...extra
});

const video = (duration: number, extra: Partial<MediaInfo> = {}): MediaInfo =>
  ({
    duration,
    videoDuration: duration,
    width: 1080,
    height: 1920,
    frameRate: 30,
    hasAudio: true,
    ...extra
  }) as MediaInfo;

describe('inserts run contract', () => {
  it('is an agent capability and a tool a space may run', () => {
    expect(INSERTS_TOOL_CONTRACT_VERSION).toBe(AGENT_TOOL_CONTRACTS.inserts);
    expect(insertsExportSupported(AGENT_TOOL_CONTRACTS)).toBe(true);
    // Revision 1 cannot read the packed caption frames the page sends now.
    expect(insertsExportSupported({ inserts: 1 })).toBe(false);
    expect(insertsExportSupported({ compressor: 3 })).toBe(false);
    expect(insertsExportSupported(null)).toBe(false);
    // The space's own least revision: what the page and the agent say to each other passes it by.
    expect(PROCESS_TOOL_RULES.inserts).toEqual({
      categories: ['video'],
      contractVersion: 1,
      outputMimeType: 'video/mp4'
    });
  });
});

describe('parseInsertsRunOptions', () => {
  it('accepts a timeline whose clips are exactly the ones it plays', () => {
    const parsed = parseInsertsRunOptions(
      options({
        hook: { clipKey: 'h', durationMs: 3000, offsetMs: 0 },
        music: { clipKey: 'm', offsetMs: 500 },
        clips: [clip('a'), clip('b'), clip('h'), clip('m')]
      })
    );
    expect(parsed?.clips.map(item => item.key)).toEqual(['a', 'b', 'h', 'm']);
    expect(parsed?.hook).toEqual({ clipKey: 'h', durationMs: 3000, offsetMs: 0 });
  });

  it('refuses a hook shorter than half a second or past the cap', () => {
    const withHook = (durationMs: number) =>
      parseInsertsRunOptions(
        options({
          hook: { clipKey: 'h', durationMs, offsetMs: 0 },
          clips: [clip('a'), clip('b'), clip('h')]
        })
      );
    expect(withHook(500)?.hook?.durationMs).toBe(500);
    expect(withHook(499)).toBeNull();
    expect(withHook(10_001)).toBeNull();
  });

  it('refuses a clip nothing plays, a clip it lacks and overlapping inserts', () => {
    expect(
      parseInsertsRunOptions(options({ clips: [clip('a'), clip('b'), clip('c')] }))
    ).toBeNull();
    expect(parseInsertsRunOptions(options({ clips: [clip('a')] }))).toBeNull();
    expect(
      parseInsertsRunOptions(
        options({ placements: [placement(0, 1000, 3000, 'a'), placement(1, 2000, 4000, 'b')] })
      )
    ).toBeNull();
  });

  it('refuses a grant that is not a material download and out-of-range numbers', () => {
    expect(
      parseInsertsRunOptions(
        options({
          clips: [
            clip('a'),
            { ...clip('b'), transfer: { transferUrl: 'x', grant: grant('finalize') } }
          ]
        })
      )
    ).toBeNull();
    expect(parseInsertsRunOptions(options({ voiceVolume: 3 }))).toBeNull();
    expect(parseInsertsRunOptions(options({ crf: 60 }))).toBeNull();
    expect(parseInsertsRunOptions(options({ captionsId: '../x' }))).toBeNull();
    expect(parseInsertsRunOptions('x')).toBeNull();
  });
});

describe('a long montage', () => {
  /** As large as the space makes them: a ticket and an address at their limits. */
  const longest = (key: string) => ({
    key,
    transfer: {
      transferUrl: `https://x.test/${'a'.repeat(1_900)}`,
      grant: { ...grant(), ticket: 't'.repeat(2_048) }
    }
  });
  const montage = (inserts: number, clips: number) =>
    options({
      clips: Array.from({ length: clips }, (_, i) => longest(`clip-${i}`)),
      placements: Array.from({ length: inserts }, (_, i) => ({
        ...placement(i, i * 3000, i * 3000 + 3000, `clip-${i % clips}`),
        folder: 'п'.repeat(80),
        volume: 0.123456789,
        frame: { scale: 1.23456789, x: 0.123456789, y: -0.123456789 }
      }))
    });

  it('is a run the app takes, with all it may have', () => {
    const most = montage(INSERTS_MAX_PLACEMENTS, INSERTS_RUN_MAX_CLIPS);
    expect(parseInsertsRunOptions(most)?.placements).toHaveLength(3600);
    const body = Buffer.byteLength(JSON.stringify({ options: most }));
    expect(body).toBeLessThan(INSERTS_RUN_MAX_BODY_BYTES - 64 * 1024);
    expect(parseInsertsRunOptions(montage(501, INSERTS_RUN_MAX_CLIPS + 1))).toBeNull();
    expect(parseInsertsRunOptions(montage(INSERTS_MAX_PLACEMENTS + 1, 10))).toBeNull();
  });

  it('is let in by the route that saves it to this computer', async () => {
    const app = Fastify({ bodyLimit: 16_384 });
    const start = vi.fn(() => ({ state: 'running' }));
    registerInsertsRoutes(app, {
      analyzer: {} as never,
      captions: {} as never,
      local: { start } as never,
      acceptingNewTasks: () => true
    });
    const answer = await app.inject({
      method: 'POST',
      url: '/api/inserts/local/some-id',
      payload: { options: montage(420, 170) }
    });
    await app.close();
    expect(answer.statusCode).toBe(200);
    expect(start).toHaveBeenCalledTimes(1);
  });
});

describe('caption uploads', () => {
  const letter = encodeQoi(4, 4, new Uint8Array(16).fill(255), 1);
  const blank = encodeQoi(4, 4, new Uint8Array(0));
  const said = (extra: object = {}) => ({
    width: 4,
    height: 4,
    sizes: [letter.length, blank.length],
    segments: [
      { startMs: 0, endMs: 1000, frame: 1 },
      { startMs: 1000, endMs: 2000, frame: 0 },
      { startMs: 2000, endMs: 3000, frame: null }
    ],
    ...extra
  });

  /** The agent's route, posted to with the form as a browser writes it. */
  async function post(store: InsertsCaptionsStore, track: unknown, pictures: Uint8Array[]) {
    const app = Fastify();
    await app.register(fastifyMultipart);
    registerInsertsRoutes(app, {
      analyzer: {} as never,
      captions: store,
      acceptingNewTasks: () => true
    });
    const form = new FormData();
    form.append('track', typeof track === 'string' ? track : JSON.stringify(track));
    form.append('pictures', new Blob(pictures as BlobPart[]), 'captions');
    const sent = new Request('http://agent', { method: 'POST', body: form });
    const answer = await app.inject({
      method: 'POST',
      url: '/api/inserts/captions',
      headers: { 'content-type': sent.headers.get('content-type')! },
      payload: Buffer.from(await sent.arrayBuffer())
    });
    await app.close();
    return { status: answer.statusCode, body: answer.json<{ id?: string; error?: string }>() };
  }

  it('takes the pictures as one file, tells them apart, and keeps them for an hour', async () => {
    let now = 0;
    const store = new InsertsCaptionsStore({ now: () => now });
    const { status, body } = await post(store, said(), [letter, blank]);
    expect([status, body.id]).toEqual([200, expect.stringMatching(/^[a-f0-9]{32}$/u)]);
    const kept = store.get(body.id!)!;
    expect(kept.frames.map(frame => Buffer.from(frame))).toEqual([letter, blank].map(Buffer.from));
    expect(kept).toMatchObject({ width: 4, height: 4, segments: said().segments });
    now = 61 * 60 * 1000;
    expect(store.get(body.id!)).toBeNull();
  });

  it('takes packed pictures and lays them out whole', async () => {
    const side = 400;
    const rows = new Uint8Array(side * 4 * 3).fill(200);
    const picture = encodeQoi(side, side, rows, 300);
    const packed = packCaptionPicture(picture);
    expect(packed.length).toBeLessThan(picture.length / 10);
    expect(unpackCaptionPicture(packed, 1 << 20)).toEqual(picture);
    expect(unpackCaptionPicture(packed, 100)).toBeNull();
    for (const other of [letter, blank, new Uint8Array([1, 0xfd, 2, 0xfd, 0xfd, 3])])
      expect(unpackCaptionPicture(packCaptionPicture(other), 1 << 20)).toEqual(other);

    const store = new InsertsCaptionsStore();
    const track = {
      width: side,
      height: side,
      packed: true,
      sizes: [packed.length],
      segments: [{ startMs: 0, endMs: 1000, frame: 0 }]
    };
    const { status, body } = await post(store, track, [packed]);
    expect(status).toBe(200);
    const dir = await mkdtemp(path.join(os.tmpdir(), 'inserts-packed-'));
    try {
      await writeCaptionStream(dir, store.get(body.id!)!, side, side);
      expect(new Uint8Array(await readFile(path.join(dir, CAPTION_FRAME_FILE(0))))).toEqual(
        picture
      );
    } finally {
      await removeTemporaryDirectory(dir);
    }
    const broken = packed.slice();
    broken[4] = 0xff;
    expect(await post(store, track, [broken])).toMatchObject({
      body: { error: 'CAPTIONS_FRAME_TOO_BIG' }
    });
  });

  it('refuses what does not fit together', async () => {
    const store = new InsertsCaptionsStore();
    const missing = said({ segments: [{ startMs: 0, endMs: 1, frame: 2 }] });
    expect(parseInsertsCaptionsUpload(missing)).toBeNull();
    for (const [track, pictures, error] of [
      [missing, [letter, blank], 'INVALID_INPUT'],
      ['{', [letter, blank], 'INVALID_INPUT'],
      [said(), [letter], 'CAPTIONS_CUT_SHORT'],
      [said({ sizes: [3, 10] }), [new Uint8Array(13)], 'CAPTIONS_NOT_QOI']
    ] as const)
      expect(await post(store, track, [...pictures])).toEqual({ status: 400, body: { error } });
    expect(store.size).toBe(0);
  });
});

const never = () => Promise.reject(new Error('not asked for'));

describe('createInsertsDelegate', () => {
  const dirs: string[] = [];
  afterEach(async () => {
    await Promise.all(dirs.splice(0).map(dir => removeTemporaryDirectory(dir)));
  });

  async function setup() {
    const workspace = await mkdtemp(path.join(os.tmpdir(), 'inserts-run-'));
    dirs.push(workspace);
    const cleaned: string[] = [];
    const downloadSource = vi.fn(async (request: { operationId: string }) => {
      const file = path.join(workspace, `${request.operationId.replace(/:/gu, '_')}.mp4`);
      await writeFile(file, 'clip');
      return {
        workspace,
        file,
        sizeBytes: 4,
        sourceVersion: null,
        sourceChecksum: null,
        cleanup: async () => void cleaned.push(file)
      };
    });
    const render = vi.fn(async (request: { outputPath: string }) => {
      await writeFile(request.outputPath, 'rendered video');
      return { ok: true, result: {} as never, elapsedMs: 1 };
    });
    const progress: number[] = [];
    const input = (opts: unknown): TeamProcessDelegateInput => ({
      operationId: 'op-1',
      workspace,
      sourceFile: path.join(workspace, 'voice.mp4'),
      sourceSizeBytes: 1,
      sourceVersion: null,
      sourceChecksum: null,
      options: opts,
      signal: new AbortController().signal,
      onProgress: value => progress.push(value),
      pausable: () => undefined
    });
    return { workspace, cleaned, downloadSource, render, progress, input };
  }

  it('saves into one folder without a question, and never over a file that is there', async () => {
    const { workspace, downloadSource } = await setup();
    const [own, chosen] = [path.join(workspace, 'Soty'), path.join(workspace, 'Ролики')];
    await Promise.all([own, chosen].map(dir => mkdir(dir)));
    const memory = path.join(workspace, 'support', 'studio-movies.json');
    const saved = new SavedMovies(memory);
    const exportsOf = (saved: SavedMovies) =>
      new LocalMovieExports({
        actor: () => 'actor',
        saved,
        ownFolder: async () => own,
        transfer: { downloadSource },
        render: async input => {
          // It is made next to where it will be, under a name nobody sees.
          expect(path.basename(input.workspace)).toMatch(/^\.soty-/u);
          const file = path.join(input.workspace, 'inserts.mp4');
          await writeFile(file, 'movie');
          return { file, mimeType: 'video/mp4', sizeBytes: 5 };
        },
        stitch: never
      });
    const local = exportsOf(saved);
    const name = 'Відео — вставки 1.mp4';
    const body = (over: object = {}) => ({
      source: { contentKey: 'voice', ...clip('a').transfer },
      options: options(),
      name,
      ...over
    });
    const save = async (id: string, over?: object) => {
      expect(local.start(id.repeat(36), body(over))).not.toBeNull();
      await vi.waitFor(() => expect(local.busy()).toBe(false));
      return local.status(id.repeat(36));
    };
    expect(await save('a')).toEqual({ state: 'done', name });
    expect(await save('b')).toEqual({ state: 'done', name: 'Відео — вставки 1 (1).mp4' });
    // The same request again is the same job.
    expect(local.start('a'.repeat(36), body())).toEqual({ state: 'done', name });
    // A name is a name and not a path, and without one nothing is made.
    expect(await save('c', { name: '../../x/../y' })).toMatchObject({ name: '..-..-x-..-y.mp4' });
    for (const wrong of ['', ' . ', 5, undefined])
      expect(local.start('f'.repeat(36), body({ name: wrong }))).toBeNull();

    await saved.choose(chosen);
    expect(await save('d')).toEqual({ state: 'done', name });
    // A folder that is gone is said, and the video does not turn up somewhere else.
    await saved.choose(path.join(workspace, 'gone'));
    expect(await save('e')).toEqual({ state: 'failed', code: 'destination' });

    expect((await readdir(own)).sort()).toEqual(
      ['..-..-x-..-y.mp4', name, 'Відео — вставки 1 (1).mp4'].sort()
    );
    expect(await readdir(chosen)).toEqual([name]);
    // The next day, after a restart, each video is still where it was said to be.
    const later = new SavedMovies(memory);
    expect(await later.folder()).toBe(path.join(workspace, 'gone'));
    expect(await later.file('a'.repeat(36))).toBe(path.join(own, name));
    expect(await later.file('d'.repeat(36))).toBe(path.join(await realpath(chosen), name));
    // And the page that asks how an export of yesterday ended is told.
    const again = exportsOf(later);
    expect(await again.made('b'.repeat(36))).toMatchObject({ state: 'done' });
    expect(await again.made('e'.repeat(36))).toBeNull();
  });

  it('stitches a video it made, beside the clean one and by its number alone', async () => {
    const { workspace, downloadSource } = await setup();
    const own = path.join(workspace, 'Soty');
    await mkdir(own);
    const clean = path.join(own, 'Відео.mp4');
    await writeFile(clean, 'clean');
    const saved = new SavedMovies(path.join(workspace, 'studio-movies.json'));
    const [of, gone] = ['a'.repeat(36), 'b'.repeat(36)];
    await saved.add(of, clean);
    await saved.add(gone, path.join(own, 'gone.mp4'));
    const stitch = vi.fn(async (input: TeamProcessDelegateInput) => {
      expect(input.sourceFile).toBe(clean);
      expect(input.sourceSizeBytes).toBe(5);
      const file = path.join(input.workspace, 'out.mp4');
      await writeFile(file, 'stitched');
      return { file, mimeType: 'video/mp4', sizeBytes: 8 };
    });
    const local = new LocalMovieExports({
      actor: () => 'actor',
      saved,
      ownFolder: async () => own,
      transfer: { downloadSource },
      render: never,
      stitch
    });
    const stitchOptions = {
      teamId: 'team',
      prepared: null,
      screens: null,
      defaults: {
        configured: true,
        operation: 'restitch',
        startEnabled: false,
        endEnabled: true,
        fitMode: 'cover',
        finalDurationMode: 'custom',
        customFinalDurationSeconds: 60,
        startImageIds: [],
        endImageIds: [],
        startDurationMode: 'one-frame',
        customStartDurationMs: 100,
        sourceMode: 'drive',
        updatedAt: '',
        updatedBy: null
      }
    };
    const ends = async (source: string, id: string) => {
      expect(local.stitch(source, { id, options: stitchOptions })).not.toBeNull();
      await vi.waitFor(() => expect(local.busy()).toBe(false));
      return local.status(id);
    };
    const [first, second, third] = ['c', 'd', 'e'].map(letter => letter.repeat(36));
    expect(await ends(of, first!)).toEqual({ state: 'done', name: 'Відео restitched.mp4' });
    expect(await ends(of, second!)).toEqual({ state: 'done', name: 'Відео restitched (1).mp4' });
    expect(await saved.file(first!)).toBe(path.join(await realpath(own), 'Відео restitched.mp4'));
    expect(await readFile(clean, 'utf8')).toBe('clean');
    // The clean video was taken away, or was never made here: it is said, and nothing is made.
    for (const [at, source] of [gone, 'f'.repeat(36)].entries())
      expect(await ends(source, [third!, '1'.repeat(36)][at]!)).toMatchObject({
        state: 'failed',
        code: 'destination'
      });
    // A path is no number, and the request says nothing else about the file.
    for (const wrong of [clean, '../Відео.mp4', ''])
      expect(local.stitch(wrong, { id: '2'.repeat(36), options: stitchOptions })).toBeNull();
    expect(local.stitch(of, { id: of, options: stitchOptions })).toBeNull();
    expect(local.stitch(of, { id: '2'.repeat(36), options: 'x' })).toBeNull();
    expect(stitch).toHaveBeenCalledTimes(2);
    expect(downloadSource).not.toHaveBeenCalled();
    expect((await readdir(own)).sort()).toEqual(
      ['Відео.mp4', 'Відео restitched.mp4', 'Відео restitched (1).mp4'].sort()
    );
  });

  it('says one is stopped only when the next may start', async () => {
    const { workspace, downloadSource } = await setup();
    const own = path.join(workspace, 'Soty');
    await mkdir(own);
    const local = new LocalMovieExports({
      actor: () => 'actor',
      saved: new SavedMovies(path.join(workspace, 'studio-movies.json')),
      ownFolder: async () => own,
      transfer: { downloadSource },
      render: ({ signal }) =>
        new Promise((_, reject) =>
          signal.addEventListener('abort', () => reject(new Error('stopped')), { once: true })
        ),
      stitch: never
    });
    const body = {
      source: { contentKey: 'voice', ...clip('a').transfer },
      options: options(),
      name: 'Відео.mp4'
    };
    const [first, second] = ['a'.repeat(36), 'b'.repeat(36)];
    expect(local.start(first, body)).not.toBeNull();
    await vi.waitFor(() => expect(downloadSource).toHaveBeenCalled());
    local.cancel(first);
    while (local.status(first)?.state === 'running')
      await new Promise(resolve => setImmediate(resolve));
    expect(local.status(first)).toEqual({ state: 'canceled' });
    // Read before the next one starts: it makes a folder of its own at once.
    expect(await readdir(own)).toEqual([]);
    expect(local.start(second, body)).not.toBeNull();
    await local.stop();
  });

  it('removes what a run that was killed left, and nothing it did not make', async () => {
    const { downloadSource, workspace } = await setup();
    const own = path.join(workspace, 'Soty');
    await mkdir(own);
    const memory = path.join(workspace, 'studio-movies.json');
    const exports = (render: (dir: string) => Promise<never>) =>
      new LocalMovieExports({
        actor: () => 'actor',
        saved: new SavedMovies(memory),
        ownFolder: async () => own,
        transfer: { downloadSource },
        render: input => render(input.workspace),
        stitch: never
      });
    const body = {
      source: { contentKey: 'voice', ...clip('a').transfer },
      options: options(),
      name: 'Відео'
    };
    // The app goes away in the middle of a video: nothing after this line of its run happens.
    let made = '';
    exports(dir => {
      made = dir;
      return new Promise<never>(() => undefined);
    }).start('a'.repeat(36), body);
    await vi.waitFor(() => expect(made).not.toBe(''));
    await writeFile(path.join(made, 'inserts.mp4'), 'half a movie');
    // A folder of the same look that is not in its memory is somebody's.
    await mkdir(path.join(own, '.soty-theirs'));
    expect(await readdir(own)).toHaveLength(2);

    await exports(() => Promise.reject(new Error())).clear();
    expect(await readdir(own)).toEqual(['.soty-theirs']);

    // A list that was tampered with names no folder a run could not have made.
    await writeFile(memory, JSON.stringify({ work: [own, '.soty-abc123', `${own}/../Soty`] }));
    await exports(() => Promise.reject(new Error())).clear();
    expect(await readdir(own)).toEqual(['.soty-theirs']);
  });

  it('probes a reused clip once per export while keeping each slot and gain independent', async () => {
    const { downloadSource, render, input } = await setup();
    const probe = vi.fn(async (file: string) => video(file.endsWith('voice.mp4') ? 10 : 2));
    const delegate = createInsertsDelegate({
      transfer: { downloadSource } as never,
      captions: new InsertsCaptionsStore(),
      probe,
      render: render as never
    });
    const plan = options({
      hook: { clipKey: 'a', durationMs: 1500, offsetMs: 0 },
      placements: [
        { ...placement(0, 2000, 3500, 'a'), volume: 0.5 },
        { ...placement(1, 4000, 6000, 'a'), clipOffsetMs: 500, volume: 1, reused: true }
      ],
      clips: [clip('a')]
    });
    for (let run = 1; run <= 2; run++) {
      const result = await delegate(input(plan));
      await result.cleanup?.();
      expect(probe).toHaveBeenCalledTimes(run * 2); // Main and one clip, including the hook.
      expect(render.mock.calls[run - 1]![0]).toMatchObject({
        inserts: [
          { startMs: 2000, endMs: 3500, volume: 0.5, hasAudio: true },
          { startMs: 4000, endMs: 5500, volume: 1, hasAudio: true }
        ]
      });
    }
  });

  it('reads each clip once and renders the timeline with the hook over its start', async () => {
    const { cleaned, downloadSource, render, progress, input } = await setup();
    const probe = vi.fn(async (file: string) =>
      file.endsWith('voice.mp4') ? video(10) : video(2, { hasAudio: false })
    );
    const delegate = createInsertsDelegate({
      transfer: { downloadSource } as never,
      captions: new InsertsCaptionsStore(),
      probe,
      render: render as never
    });
    const result = await delegate(
      input(
        options({
          hook: { clipKey: 'h', durationMs: 3000, offsetMs: 0 },
          music: { clipKey: 'a', offsetMs: 0 },
          clips: [clip('a'), clip('b'), clip('h')]
        })
      )
    );
    expect(downloadSource).toHaveBeenCalledTimes(3);
    expect(downloadSource.mock.calls.map(call => call[0].operationId)).toEqual([
      'inserts:op-1:0',
      'inserts:op-1:1',
      'inserts:op-1:2'
    ]);
    const request = render.mock.calls[0]![0] as unknown as {
      hook: { durationMs: number };
      totalMs: number;
      music: { outputMs: number; volume: number };
      inserts: { clipPath: string }[];
    };
    // The hook clip is 2 s long, so a 3 s hook is cut to what it has; it moves nothing, so
    // the video is as long as the voiceover.
    expect(request.hook).toMatchObject({ path: expect.any(String), durationMs: 2000, offsetMs: 0 });
    expect(request.totalMs).toBe(10_000);
    expect(request.music).toMatchObject({ outputMs: 10_000, volume: 0.2 });
    expect(request.inserts).toHaveLength(2);
    expect(result).toMatchObject({ mimeType: 'video/mp4', sizeBytes: 14 });
    expect(progress.at(-1)).toBeLessThanOrEqual(100);
    expect(cleaned).toHaveLength(0);
    await result.cleanup?.();
    expect(cleaned).toHaveLength(3);
  });

  it('fails with a named code and frees the clips', async () => {
    const { cleaned, downloadSource, input } = await setup();
    const delegate = createInsertsDelegate({
      transfer: { downloadSource } as never,
      captions: new InsertsCaptionsStore(),
      probe: async () => video(10),
      render: async () => ({ ok: false, result: {} as never, elapsedMs: 1 })
    });
    await expect(delegate(input(options()))).rejects.toThrow('INSERTS_RENDER_FAILED');
    expect(cleaned).toHaveLength(2);
    await expect(delegate(input({}))).rejects.toThrow('INSERTS_OPTIONS_INVALID');
    await expect(delegate(input(options({ captionsId: 'a'.repeat(32) })))).rejects.toThrow(
      'INSERTS_CAPTIONS_EXPIRED'
    );
  });

  it("tells a full disk from a failed render, without FFmpeg's own words", async () => {
    const { workspace, downloadSource, input } = await setup();
    const full = async () => ({
      ok: false,
      result: { stderr: '/Users/x/out.mp4: No space left on device' } as never,
      elapsedMs: 1
    });
    const delegate = createInsertsDelegate({
      transfer: { downloadSource } as never,
      captions: new InsertsCaptionsStore(),
      probe: async () => video(10),
      render: full
    });
    await expect(delegate(input(options()))).rejects.toThrow(/^INSERTS_DISK_FULL$/u);

    // The video made on this computer says the same beside the code an older page reads.
    const local = new LocalMovieExports({
      actor: () => 'actor',
      saved: new SavedMovies(path.join(workspace, 'studio-movies.json')),
      ownFolder: async () => workspace,
      transfer: { downloadSource },
      render: delegate,
      stitch: never
    });
    const id = 'a'.repeat(36);
    local.start(id, {
      source: { contentKey: 'voice', ...clip('a').transfer },
      options: options(),
      name: 'Відео.mp4'
    });
    await vi.waitFor(() => expect(local.busy()).toBe(false));
    expect(local.status(id)).toEqual({
      state: 'failed',
      code: 'render',
      reason: 'INSERTS_DISK_FULL'
    });
  });

  it('says that the permits ran out, not that the person may not', async () => {
    const { input } = await setup();
    const delegate = createInsertsDelegate({
      transfer: {
        downloadSource: async () => {
          throw new Error('PERMISSION_DENIED');
        }
      } as never,
      captions: new InsertsCaptionsStore(),
      probe: async () => video(10)
    });
    const aged = (key: string, expiresAt: string) => {
      const made = clip(key);
      return { ...made, transfer: { ...made.transfer, grant: { ...grant(), expiresAt } } };
    };
    const run = (expiresAt: string) =>
      delegate(input(options({ clips: [aged('a', expiresAt), aged('b', expiresAt)] })));
    await expect(run('2020-01-01T00:00:00Z')).rejects.toThrow('INSERTS_CLIPS_EXPIRED');
    await expect(run('2100-01-01T00:00:00Z')).rejects.toThrow('PERMISSION_DENIED');
  });

  it('refuses an insert past the end of the voiceover', async () => {
    const { downloadSource, input } = await setup();
    const delegate = createInsertsDelegate({
      transfer: { downloadSource } as never,
      captions: new InsertsCaptionsStore(),
      probe: async () => video(3),
      render: vi.fn() as never
    });
    await expect(delegate(input(options()))).rejects.toThrow('INSERTS_PLACEMENT_PAST_END');
  });
});

describe('the words of a voiceover', () => {
  /** What Whisper times: bare runs of letters and digits, each with its place in the text. */
  const timed = (text: string, runs = /[\p{L}\p{N}]+/gu) =>
    [...text.matchAll(runs)].map(({ 0: run, index }, at) => ({
      text: run,
      leadingSpace: true,
      startMs: at * 100,
      endMs: at * 100 + 90,
      confidence: 0.9,
      canonicalStart: index,
      canonicalEnd: index + run.length
    }));
  const read = (text: string, runs?: RegExp) =>
    writtenWords(text, timed(text, runs)).map(word => word.text + (word.after ?? ''));

  it('are whole, with the mark after each kept beside it', () => {
    const text = "Він сказав: «Здоров'я коштує $50», 3.5 рази — на 50% більше, 5–7 днів.";
    expect(read(text)).toEqual(
      "Він|сказав:|Здоров'я|коштує|$50,|3.5|рази—|на|50%|більше,|5–7|днів.".split('|')
    );
    // Heard from its first piece to its last.
    const health = writtenWords(text, timed(text))[2];
    expect(health).toEqual({ text: "Здоров'я", startMs: 200, endMs: 390 });
  });

  it('are all there, the ones Whisper heard and found no time for too', () => {
    const text = 'Кінець.\nБо тут гроші, і так, і так.\nСубтитри зробила одна велика спільнота';
    const heard = timed(text).map((word, at) => ({
      ...word,
      startMs: at * 400,
      endMs: at * 400 + 300
    }));
    const lost = ['Бо', 'і', ...'Субтитри зробила одна велика спільнота'.split(' ')];
    const made = writtenWords(
      text,
      heard.filter(word => !lost.includes(word.text))
    );
    // «Бо» begins in the pause before «тут»; what there is no time to say was never said.
    expect(made.map(word => word.text)).toEqual('Кінець Бо тут гроші і так і так'.split(' '));
    expect(made[1].startMs).toBeGreaterThan(made[0].endMs);
    expect(made[1].startMs).toBeLessThan(heard[2].startMs);
    for (const [at, word] of made.entries()) {
      expect(word.endMs).toBeGreaterThan(word.startMs);
      if (at > 0) expect(word.startMs).toBeGreaterThanOrEqual(made[at - 1].endMs);
    }
  });

  it('stay as they were timed in a script without spaces, or without their places', () => {
    expect(read('你好，世界。', /\p{L}{2}/gu)).toEqual(['你好，', '世界。']);
    const bare = timed('Так! Ні').map(word => ({ ...word, canonicalStart: undefined }));
    expect(writtenWords('', bare).map(word => word.text)).toEqual(['Так', 'Ні']);
  });
});

describe('InsertsAnalyzer', () => {
  it('reads the voiceover, listens to it and answers from memory the second time', async () => {
    const workspace = await mkdtemp(path.join(os.tmpdir(), 'inserts-analyze-'));
    try {
      const downloadSource = vi.fn(async () => ({
        workspace,
        file: path.join(workspace, 'voice.mp4'),
        sizeBytes: 1,
        sourceVersion: null,
        sourceChecksum: null,
        cleanup: async () => undefined
      }));
      const listen = vi.fn(() => ({
        cancel: () => undefined,
        done: Promise.resolve({
          code: 0,
          cancelled: false,
          detectedLanguage: 'uk',
          words: [{ text: 'привіт', leadingSpace: true, startMs: 100, endMs: 400, confidence: 0.9 }]
        } as never)
      }));
      const analyzer = new InsertsAnalyzer({
        transfer: { downloadSource } as never,
        probe: async () => video(12.5),
        listen
      });
      const request = parseInsertsAnalyzeRequest({
        contentKey: 'content-1',
        transferUrl: 'https://x.test/a',
        grant: grant(),
        language: 'auto'
      });
      expect(request).not.toBeNull();
      const { id } = analyzer.start(request!);
      await vi.waitFor(() => expect(analyzer.status(id)?.state).toBe('done'));
      // One model load for the whole voiceover: the page is waiting for this.
      expect(listen).toHaveBeenCalledWith(expect.objectContaining({ windows: 'whole' }));
      expect(analyzer.status(id)).toEqual({
        state: 'done',
        analysis: {
          durationMs: 12_500,
          width: 1080,
          height: 1920,
          frameRate: 30,
          hasAudio: true,
          language: 'uk',
          words: [{ text: 'привіт', startMs: 100, endMs: 400 }]
        }
      });
      const again = analyzer.start(request!);
      expect(analyzer.status(again.id)?.state).toBe('done');
      expect(downloadSource).toHaveBeenCalledTimes(1);
      expect(
        parseInsertsAnalyzeRequest({ contentKey: 'x', transferUrl: 'y', grant: grant('finalize') })
      ).toBeNull();
    } finally {
      await removeTemporaryDirectory(workspace);
    }
  });
});
