/**
 * A long montage as it really is exported: hundreds of inserts, more different clips than one
 * FFmpeg can hold open, made in pieces and joined. What is asked is that nobody can tell: the
 * frames are the ones of a single pass, no frame is lost or doubled at a joint, and the sound
 * stands where it stood.
 */
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { encodeQoi, type BurnedCaptions } from '@video-compressor/shared';
import {
  buildCaptionReaderArgs,
  buildInsertsFfmpegArgs,
  frameAt,
  graphFromFile,
  insertPieces,
  pieceCaptionRefs,
  type InsertRenderInput,
  type InsertRenderOptions
} from '../apps/agent/src/inserts/render-args.js';
import { encodeInserts, renderInsertsVariation } from '../apps/agent/src/inserts/render.js';
import type { runTool, ToolResult } from '../apps/agent/src/stitcher/run.js';
import { removeTemporaryDirectory } from './support/temp-dir';

const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const FFPROBE = process.env.FFPROBE_PATH || 'ffprobe';
const hasFfmpeg =
  spawnSync(FFMPEG, ['-version']).status === 0 && spawnSync(FFPROBE, ['-version']).status === 0;

const insertAt = (
  index: number,
  startMs: number,
  endMs: number,
  extra: Partial<InsertRenderInput> = {}
): InsertRenderInput => ({
  slotIndex: index,
  startMs,
  endMs,
  folder: 'f',
  kind: 'fill',
  clipKey: `k${index}`,
  clipOffsetMs: 0,
  loop: false,
  reused: false,
  zoom: 'none',
  clipPath: `/c/${index}.mp4`,
  ...extra
});

const base = (inserts: InsertRenderInput[]): InsertRenderOptions => ({
  mainPath: '/v/main.mp4',
  outputPath: '/v/out.mp4',
  width: 1080,
  height: 1920,
  frameRate: 30,
  hasAudio: true,
  crf: 23,
  inserts
});

const many = (count: number, everyMs = 4000, lengthMs = 3010) =>
  Array.from({ length: count }, (_, i) =>
    insertAt(i, i * everyMs + 500, i * everyMs + 500 + lengthMs)
  );

describe('the pieces of a long video', () => {
  it('makes a video of up to forty inserts in one pass, as before', () => {
    expect(insertPieces(base(many(40)))).toHaveLength(1);
  });

  it('cuts only where an insert begins, and loses none', () => {
    const inserts = many(450);
    const pieces = insertPieces(base(inserts));
    expect(pieces.length).toBe(Math.ceil(450 / 24));
    expect(pieces.flatMap(piece => piece.inserts)).toEqual(inserts);
    expect(pieces[0]!.first).toBe(0);
    expect(pieces.at(-1)!.last).toBeNull();
    pieces.slice(1).forEach((piece, index) => {
      expect(piece.first).toBe(pieces[index]!.last);
      expect(piece.first).toBe(frameAt(piece.inserts[0]!.startMs, 30));
      const before = pieces[index]!.inserts.at(-1)!;
      expect(frameAt(before.endMs, 30)).toBeLessThanOrEqual(piece.first);
    });
  });

  it('never cuts under the hook', () => {
    const options = {
      ...base(many(60, 100, 90)),
      hook: { path: '/c/hook.mp4', durationMs: 5000, offsetMs: 0 }
    };
    const pieces = insertPieces(options);
    expect(pieces[1]!.first).toBeGreaterThanOrEqual(150);
  });

  /** Every part of a command as Windows writes it on the one line it takes. */
  const lineLength = (args: readonly string[]) =>
    args.reduce((sum, arg) => sum + arg.length + 3 + (arg.match(/["\\]/g)?.length ?? 0), 260);

  it.each([22, 40, 41, 400, 3600])(
    'keeps every command of %i inserts far below the longest one Windows takes',
    async count => {
      // The longest path Windows gives a file unless told otherwise, and all that lengthens a graph.
      const folder = `C:\\Users\\${'к'.repeat(150)}\\AppData`;
      const options: InsertRenderOptions = {
        ...base(
          many(count, 3000, 3000).map((insert, i) => ({
            ...insert,
            zoom: 'combo' as const,
            frame: { scale: 1.25, x: 0.123, y: -0.321 },
            clipPath: `${folder}\\${`${i}`.padStart(259 - folder.length - 5, 'a')}.mp4`,
            hasAudio: true,
            volume: 0.5
          }))
        ),
        hook: { path: `${folder}\\hook.mp4`, durationMs: 3000, offsetMs: 100 },
        music: { path: `${folder}\\music.mp3`, offsetMs: 0, volume: 0.2, outputMs: count * 3000 },
        captionsScript: 'captions.ffconcat',
        captionRefs: []
      };
      const cwd = await mkdtemp(path.join(os.tmpdir(), 'soty-line-'));
      try {
        const lengths: number[] = [];
        const run = vi.fn<typeof runTool>().mockImplementation(async (_, args) => {
          lengths.push(lineLength(args));
          expect(args).not.toContain('-filter_complex');
          return { code: 0, cancelled: false, spawnErrorCode: null, stdout: '', stderr: '' };
        });
        await encodeInserts(options, { totalMs: count * 3000 }, cwd, false, run);
        expect(Math.max(...lengths)).toBeLessThan(24_000);
      } finally {
        await removeTemporaryDirectory(cwd);
      }
    }
  );

  it('gives a piece its own part of the captions, counted from its beginning', () => {
    const options = {
      ...base([]),
      captionRefs: [
        { startMs: 0, endMs: 900, frame: 0 },
        { startMs: 900, endMs: 1500, frame: 1 },
        { startMs: 1500, endMs: 2500, frame: 2 },
        { startMs: 2500, endMs: 3000, frame: 3 }
      ]
    };
    expect(pieceCaptionRefs(options, { first: 30, last: 60 })).toEqual([
      { startMs: 0, endMs: 500, frame: 1 },
      { startMs: 500, endMs: 1000, frame: 2 }
    ]);
    expect(pieceCaptionRefs(options, { first: 60, last: null })).toEqual([
      { startMs: 0, endMs: 500, frame: 2 },
      { startMs: 500, endMs: 1000, frame: 3 }
    ]);
  });

  it('reads the old captions of a replaced video for the piece alone, frame for frame', () => {
    const captions: BurnedCaptions = {
      top: 700,
      bottom: 1000,
      lineTop: 720,
      lineBottom: 980,
      kind: 'over',
      inks: [[255, 255, 255]],
      boxes: [],
      shadow: [1, 0.5],
      ringLuma: 60
    };
    const fps = 59.94005994005994;
    const options = { ...base(many(50)), frameRate: fps, reinsert: { fps, captions } };
    const args = buildCaptionReaderArgs(options, { first: 600, last: 900 });
    expect(args[args.indexOf('-ss') + 1]).toBe('8');
    expect(args[args.indexOf('-vf') + 1]).toBe(
      `setpts=round(PTS+8/TB),scale=1080:1920,fps=${fps}:start_time=10.010000,` +
        'trim=end_frame=300,crop=1080:300:0:700:exact=1'
    );
  });
});

describe('the runs of a long video', () => {
  const ok: ToolResult = {
    code: 0,
    cancelled: false,
    spawnErrorCode: null,
    stdout: '',
    stderr: ''
  };
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'soty-pieces-'));
  });
  afterAll(() => removeTemporaryDirectory(dir));
  const long = base(many(60));
  const job = { totalMs: 240_000 };

  it('goes forward through the pieces and ends with the joining', async () => {
    const seen: number[] = [];
    const run = vi.fn<typeof runTool>().mockImplementation(async (_, __, hooks) => {
      hooks?.onLine?.('out_time_us=40000000');
      return ok;
    });
    await encodeInserts(long, { ...job, onProgress: share => seen.push(share) }, dir, false, run);
    expect(run.mock.calls.map(call => call[1].at(-1))).toEqual([
      'piece-0.mp4',
      'piece-1.mp4',
      'piece-2.mp4',
      '/v/out.mp4'
    ]);
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
    expect(seen.at(-1)).toBe(1);
    expect(seen[0]).toBeLessThan(0.4);
  });

  /** Which piece every run made, and with what. */
  const runsOf = (run: { mock: { calls: Parameters<typeof runTool>[] } }) =>
    run.mock.calls.map(([, args]) => [args.at(-1), args[args.indexOf('-c:v') + 1]]);
  const HARD = 'h264_videotoolbox';
  const boom: ToolResult = { ...ok, code: 1, stderr: 'boom' };

  it('makes only the piece that failed once more, and goes on', async () => {
    const seen: number[] = [];
    const answers = [ok, boom];
    const run = vi.fn<typeof runTool>().mockImplementation(async (_, __, hooks) => {
      hooks?.onLine?.('out_time_us=40000000');
      return answers.shift() ?? ok;
    });
    const result = await encodeInserts(
      long,
      { ...job, onProgress: share => seen.push(share) },
      dir,
      true,
      run
    );
    expect(result.code).toBe(0);
    expect(runsOf(run)).toEqual([
      ['piece-0.mp4', HARD],
      ['piece-1.mp4', HARD],
      ['piece-1.mp4', HARD],
      ['piece-2.mp4', HARD],
      ['/v/out.mp4', 'copy']
    ]);
    // The bar does not go back for it.
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
  });

  it('starts over with the software encoder when the same piece fails twice', async () => {
    const run = vi
      .fn<typeof runTool>()
      .mockResolvedValueOnce(ok)
      .mockResolvedValueOnce(boom)
      .mockResolvedValueOnce(boom)
      .mockResolvedValue(ok);
    expect((await encodeInserts(long, job, dir, true, run)).code).toBe(0);
    expect(runsOf(run)).toEqual([
      ['piece-0.mp4', HARD],
      ['piece-1.mp4', HARD],
      ['piece-1.mp4', HARD],
      ['piece-0.mp4', 'libx264'],
      ['piece-1.mp4', 'libx264'],
      ['piece-2.mp4', 'libx264'],
      ['/v/out.mp4', 'copy']
    ]);
  });

  it('makes a piece again after FFmpeg has crashed, then goes over to the software encoder', async () => {
    const crash = { ...ok, code: null, signal: 'SIGSEGV' as const };
    const once = vi.fn<typeof runTool>().mockResolvedValueOnce(crash).mockResolvedValue(ok);
    expect((await encodeInserts(long, job, dir, true, once)).code).toBe(0);
    expect(runsOf(once).slice(0, 3)).toEqual([
      ['piece-0.mp4', HARD],
      ['piece-0.mp4', HARD],
      ['piece-1.mp4', HARD]
    ]);
    const twice = vi
      .fn<typeof runTool>()
      .mockResolvedValueOnce(crash)
      .mockResolvedValueOnce(crash)
      .mockResolvedValue(ok);
    expect((await encodeInserts(long, job, dir, true, twice)).code).toBe(0);
    expect(runsOf(twice)[2]).toEqual(['piece-0.mp4', 'libx264']);
  });

  it.each([
    ['a full disk', { ...boom, stderr: 'No space left on device' }],
    ['an app that is closing', { ...ok, code: 255, stderr: 'Exiting, received signal 15.' }],
    ['a stall', { ...boom, stalled: true }],
    ['a kill from outside', { ...ok, code: null, signal: 'SIGTERM' as const }]
  ])('does not repeat a piece after %s', async (_, failure) => {
    const run = vi.fn<typeof runTool>().mockResolvedValue(failure);
    expect((await encodeInserts(long, job, dir, false, run)).code).toBe(failure.code);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('does not repeat a video made in one pass', async () => {
    const run = vi.fn<typeof runTool>().mockResolvedValue(boom);
    expect((await encodeInserts(base(many(3)), job, dir, false, run)).code).toBe(1);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('does not make the pieces again when only the join has failed', async () => {
    const run = vi
      .fn<typeof runTool>()
      .mockImplementation(async (_command, args) =>
        args.at(-1) === '/v/out.mp4' ? { ...ok, code: 1, stderr: 'boom' } : ok
      );
    expect((await encodeInserts(long, job, dir, true, run)).code).toBe(1);
    expect(run).toHaveBeenCalledTimes(4);
  });

  it('runs nothing more after a stop', async () => {
    const controller = new AbortController();
    const run = vi.fn<typeof runTool>().mockImplementation(async () => {
      controller.abort();
      return { ...ok, cancelled: true };
    });
    const result = await encodeInserts(long, { ...job, signal: controller.signal }, dir, true, run);
    expect(result.cancelled).toBe(true);
    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe.skipIf(!hasFfmpeg)('a long video, really made', () => {
  const FPS = 10;
  const SIDE = 64;
  const COUNT = 420;
  const CLIPS = 170;
  /** An insert every 0.7 s of 0.5 s: each second one stands right against the next. */
  const EVERY_MS = 700;
  const totalMs = COUNT * EVERY_MS + 1300;
  let dir: string;
  const run = (args: string[]) => {
    const done = spawnSync(FFMPEG, ['-hide_banner', '-v', 'error', '-y', ...args], {
      maxBuffer: 1 << 28
    });
    expect(done.stderr.toString()).toBe('');
    expect(done.status).toBe(0);
    return done.stdout;
  };
  const grey = (index: number) => 40 + (index % CLIPS);

  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'soty-long-'));
    await mkdir(path.join(dir, 'clips'));
    // The voiceover's picture is black, with a tone that begins at 100 s.
    run([
      ...['-f', 'lavfi', '-i', `color=black:s=${SIDE}x${SIDE}:r=${FPS}:d=${totalMs / 1000}`],
      ...['-f', 'lavfi', '-i', `sine=f=440:r=48000:d=${totalMs / 1000}`],
      ...['-af', "volume='if(gte(t,100),1,0)':eval=frame", '-pix_fmt', 'yuv420p'],
      ...['-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', path.join(dir, 'main.mp4')]
    ]);
    // Every clip is one shade of grey of its own.
    const pictures = Buffer.alloc(SIDE * SIDE * CLIPS);
    for (let i = 0; i < CLIPS; i += 1)
      pictures.fill(grey(i), i * SIDE * SIDE, (i + 1) * SIDE * SIDE);
    for (let i = 0; i < CLIPS; i += 1) {
      const made = spawnSync(
        FFMPEG,
        [
          ...['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'gray', '-s', `${SIDE}x${SIDE}`],
          ...['-r', '1', '-i', 'pipe:0', '-vf', `tpad=stop_mode=clone:stop_duration=1,fps=${FPS}`],
          ...['-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-preset', 'ultrafast', '-qp', '4'],
          path.join(dir, 'clips', `${i}.mp4`)
        ],
        { input: pictures.subarray(i * SIDE * SIDE, (i + 1) * SIDE * SIDE) }
      );
      expect(made.status).toBe(0);
    }
  }, 180_000);
  afterAll(() => removeTemporaryDirectory(dir));

  const inserts = () =>
    Array.from({ length: COUNT }, (_, i) =>
      insertAt(i, i * EVERY_MS + 300, i * EVERY_MS + 300 + (i % 2 ? EVERY_MS : 500), {
        clipPath: path.join(dir, 'clips', `${i % CLIPS}.mp4`),
        zoom: 'combo'
      })
    );

  /** The middle pixel of every frame. */
  const shades = (file: string) =>
    [...run(['-i', file, '-vf', 'crop=2:2:31:31,format=gray', '-f', 'rawvideo', 'pipe:1'])].filter(
      (_, i) => i % 4 === 0
    );

  it('exports over 160 clips in over 400 inserts, every frame where it belongs', async () => {
    const outputPath = path.join(dir, 'long.mp4');
    const placed = inserts();
    const blank = encodeQoi(SIDE, SIDE, new Uint8Array(0));
    const result = await renderInsertsVariation({
      ...base(placed),
      mainPath: path.join(dir, 'main.mp4'),
      outputPath,
      width: SIDE,
      height: SIDE,
      frameRate: FPS,
      preset: 'ultrafast',
      command: FFMPEG,
      captions: { frames: [blank], segments: [{ startMs: 1000, endMs: 200_000, frame: 0 }] },
      totalMs
    });
    // The lines themselves: a report cuts a long value, and a failure in the cloud was left unread.
    const complaints = result.result.stderr
      .split('\n')
      .filter(line => /DTS|timestamps|error/i.test(line));
    expect(complaints, complaints.slice(0, 5).join('\n')).toEqual([]);
    expect(result.ok).toBe(true);
    // Nothing of the pieces is left beside the result.
    expect((await readdir(dir)).sort()).toEqual(['clips', 'long.mp4', 'main.mp4']);

    const seen = shades(outputPath);
    expect(seen).toHaveLength(totalMs / (1000 / FPS));
    const wrong: string[] = [];
    seen.forEach((shade, frame) => {
      const insert = placed.find(
        entry => frame >= frameAt(entry.startMs, FPS) && frame < frameAt(entry.endMs, FPS)
      );
      const wanted = insert ? grey(insert.slotIndex) : 16;
      // Black and grey pass through two encodings and two ranges; the next clip is told apart by
      // its neighbour's frames, not by one shade.
      if (insert ? Math.abs(shade - wanted) > 14 : shade > 24)
        wrong.push(`${frame}: ${shade}, not ${wanted}`);
    });
    expect(wrong).toEqual([]);

    // The voice is whole: its tone begins where it began.
    const sound = run([
      '-i',
      outputPath,
      '-vn',
      '-ac',
      '1',
      '-ar',
      '1000',
      '-f',
      's16le',
      'pipe:1'
    ]);
    const samples = new Int16Array(sound.buffer, sound.byteOffset, sound.length >> 1);
    const first = samples.findIndex(sample => Math.abs(sample) > 500);
    expect(Math.abs(first - 100_000)).toBeLessThan(60);
    expect(Math.abs(samples.length - totalMs)).toBeLessThan(150);
  }, 300_000);

  it('gives the frames of a single pass', async () => {
    const options: InsertRenderOptions = {
      ...base(inserts().slice(0, 60)),
      mainPath: path.join(dir, 'main.mp4'),
      outputPath: path.join(dir, 'one.mp4'),
      width: SIDE,
      height: SIDE,
      frameRate: FPS,
      preset: 'ultrafast'
    };
    const graphPath = path.join(dir, 'one.graph');
    const { args, graph } = graphFromFile(buildInsertsFfmpegArgs(options), graphPath);
    await writeFile(graphPath, graph!);
    run(args.filter(arg => !['-hide_banner', '-y'].includes(arg)));
    const outputPath = path.join(dir, 'joined.mp4');
    const { ok } = await renderInsertsVariation({
      ...options,
      outputPath,
      command: FFMPEG,
      totalMs
    });
    expect(ok).toBe(true);
    const [one, joined] = [shades(options.outputPath), shades(outputPath)];
    expect(joined).toHaveLength(one.length);
    expect(joined.filter((shade, i) => Math.abs(shade - one[i]!) > 3)).toEqual([]);
  }, 180_000);

  it('makes a montage of forty zoomed inserts in one pass', async () => {
    const outputPath = path.join(dir, 'forty.mp4');
    const placed = inserts().slice(0, 40);
    const { ok, result } = await renderInsertsVariation({
      ...base(placed),
      mainPath: path.join(dir, 'main.mp4'),
      outputPath,
      width: SIDE,
      height: SIDE,
      frameRate: FPS,
      preset: 'ultrafast',
      command: FFMPEG,
      totalMs
    });
    expect([ok, result.spawnErrorCode]).toEqual([true, null]);
    const seen = shades(outputPath);
    for (const entry of placed)
      expect(Math.abs(seen[frameAt(entry.startMs, FPS)]! - grey(entry.slotIndex))).toBeLessThan(15);
  }, 180_000);

  it('plays a clip’s own sound at its moment, from whichever piece it stands in', async () => {
    const beep = path.join(dir, 'beep.mp4');
    run([
      ...['-f', 'lavfi', '-i', `color=white:s=${SIDE}x${SIDE}:r=${FPS}:d=1`],
      ...['-f', 'lavfi', '-i', 'sine=f=300:r=48000:d=1', '-pix_fmt', 'yuv420p'],
      ...['-c:v', 'libx264', '-c:a', 'aac', '-shortest', beep]
    ]);
    const at = 50;
    const placed = inserts()
      .slice(0, 60)
      .map((entry, i) =>
        i === at ? { ...entry, clipPath: beep, hasAudio: true, volume: 1 } : entry
      );
    const outputPath = path.join(dir, 'sound.mp4');
    const { ok } = await renderInsertsVariation({
      ...base(placed),
      mainPath: path.join(dir, 'main.mp4'),
      outputPath,
      width: SIDE,
      height: SIDE,
      frameRate: FPS,
      preset: 'ultrafast',
      command: FFMPEG,
      totalMs
    });
    expect(ok).toBe(true);
    const sound = run([
      '-i',
      outputPath,
      '-vn',
      '-ac',
      '1',
      '-ar',
      '1000',
      '-f',
      's16le',
      'pipe:1'
    ]);
    const samples = new Int16Array(sound.buffer, sound.byteOffset, sound.length >> 1);
    const first = samples.findIndex(sample => Math.abs(sample) > 500);
    expect(Math.abs(first - placed[at]!.startMs)).toBeLessThan(60);
  }, 180_000);
});
