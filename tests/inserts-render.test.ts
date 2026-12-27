import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { diagnostics } from '../apps/agent/src/server/diagnostics-log.js';
import type { runTool, ToolResult } from '../apps/agent/src/stitcher/run.js';
import { removeTemporaryDirectory } from './support/temp-dir';
import {
  CAPTION_FRAME_FILE,
  CAPTION_STYLES,
  captionConcatScript,
  captionCues,
  captionPlacement,
  captionSegments,
  cuesAt,
  encodeQoi
} from '@video-compressor/shared';
import {
  captionsProblem,
  encodeInserts,
  progressFraction,
  writeCaptionStream
} from '../apps/agent/src/inserts/render.js';
import {
  buildInsertsFfmpegArgs,
  buildInsertsFilterGraph,
  graphFromFile,
  zoomFilter,
  type InsertRenderOptions
} from '../apps/agent/src/inserts/render-args.js';

const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const hasFfmpeg = spawnSync(FFMPEG, ['-version']).status === 0;

const base: InsertRenderOptions = {
  mainPath: '/v/main.mp4',
  outputPath: '/v/out.mp4',
  width: 1080,
  height: 1920,
  frameRate: 30,
  hasAudio: true,
  crf: 23,
  inserts: [
    {
      slotIndex: 0,
      startMs: 1000,
      endMs: 4000,
      folder: 'гроші',
      kind: 'wish',
      clipKey: 'гроші/a.mp4',
      clipOffsetMs: 500,
      loop: false,
      reused: false,
      zoom: 'in',
      clipPath: '/c/гроші/a.mp4'
    },
    {
      slotIndex: 1,
      startMs: 6000,
      endMs: 9000,
      folder: 'ліки',
      kind: 'theme',
      clipKey: 'ліки/b.mp4',
      clipOffsetMs: 0,
      loop: true,
      reused: false,
      zoom: 'out',
      clipPath: '/c/ліки/b.mp4'
    }
  ]
};

describe('inserts encoder selection', () => {
  let work: string;
  beforeAll(async () => {
    work = await mkdtemp(path.join(os.tmpdir(), 'soty-encoder-'));
  });
  afterAll(() => removeTemporaryDirectory(work));
  const ok: ToolResult = {
    code: 0,
    cancelled: false,
    spawnErrorCode: null,
    stdout: '',
    stderr: ''
  };
  const failed = { ...ok, code: 1, stderr: 'Unknown encoder h264_videotoolbox' };
  const job = { totalMs: 10_000, operationId: 'run-1' };
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps the direction of the quality setting on the hardware scale', () => {
    const quality = (crf: number) => {
      const args = buildInsertsFfmpegArgs({ ...base, crf }, 'h264_videotoolbox');
      return Number(args[args.indexOf('-q:v') + 1]);
    };
    expect([quality(14), quality(18), quality(28), quality(40)]).toEqual([80, 72, 52, 35]);
  });

  it('requests hardware H.264 only on eligible hosts and keeps the original software settings', async () => {
    for (const capable of [true, false]) {
      const run = vi.fn<typeof runTool>().mockResolvedValue(ok);
      await encodeInserts(base, job, work, capable, run);
      expect(run).toHaveBeenCalledTimes(1);
      const args = run.mock.calls[0]![1];
      expect(args.filter(arg => arg === '-c:v')).toHaveLength(1);
      expect(args.filter(arg => arg === '-/filter_complex')).toHaveLength(1);
      expect(args).not.toContain('-threads');
      if (capable) {
        expect(args[args.indexOf('-c:v') + 1]).toBe('h264_videotoolbox');
        expect(args[args.indexOf('-allow_sw') + 1]).toBe('0');
        expect(args[args.indexOf('-q:v') + 1]).toBe('62');
        expect(args[args.indexOf('-g') + 1]).toBe('240');
        expect(args).not.toContain('-b:v');
        expect(args).not.toContain('-preset');
        expect(args).not.toContain('-crf');
      } else {
        expect(args).toEqual(graphFromFile(buildInsertsFfmpegArgs(base), 'graph.txt').args);
        expect(args).not.toContain('-allow_sw');
      }
    }
  });

  it('retries once in place, reuses the graph, and records no paths or stderr', async () => {
    const record = vi.spyOn(diagnostics, 'record').mockReturnValue(true);
    const onProgress = vi.fn();
    const run = vi
      .fn<typeof runTool>()
      .mockImplementationOnce(async (_, __, hooks) => {
        hooks?.onLine?.('out_time_us=9000000');
        return failed;
      })
      .mockImplementationOnce(async (_, __, hooks) => {
        hooks?.onLine?.('out_time_us=500000');
        return ok;
      });
    const options = { ...base, captionsScript: 'captions.ffconcat', threads: 2 };
    const result = await encodeInserts(options, { ...job, onProgress }, work, true, run);
    expect(result).toBe(ok);
    expect(run).toHaveBeenCalledTimes(2);
    const [first, second] = run.mock.calls;
    // The graph is read from a file of the working folder: see `graphFromFile`.
    const written = graphFromFile(buildInsertsFfmpegArgs(options), 'graph.txt');
    expect(second![1]).toEqual(written.args);
    expect(await readFile(path.join(work, 'graph.txt'), 'utf8')).toBe(written.graph);
    for (const call of [first!, second!]) {
      expect(call[2]?.cwd).toBe(work);
      expect(call[1].at(-1)).toBe(base.outputPath);
      expect(call[1]).toContain('-y');
      expect(call[1][call[1].indexOf('-threads') + 1]).toBe('2');
      expect(call[1]).not.toContain('-filter_complex');
    }
    expect(onProgress.mock.calls.flat()).toEqual([0.9, 1]);
    expect(
      record.mock.calls.map(([, code, props]) => [
        code,
        props?.operationId,
        props?.encoder,
        props?.stage
      ])
    ).toEqual([
      ['inserts_encode', 'run-1', 'h264_videotoolbox', 'started'],
      ['inserts_encode', 'run-1', 'h264_videotoolbox', 'fallback'],
      ['inserts_encode', 'run-1', 'libx264', 'started'],
      ['inserts_encode', 'run-1', 'libx264', 'done']
    ]);
    expect(record.mock.calls[1]![2]?.reason).toBe('encoder_unavailable');
    expect(JSON.stringify(record.mock.calls)).not.toContain(failed.stderr);
    expect(JSON.stringify(record.mock.calls)).not.toContain(base.outputPath);
  });

  it.each([
    { cancelled: true },
    { stalled: true },
    { spawnErrorCode: 'ENOENT' },
    { code: null },
    { stderr: 'No space left on device' },
    { stderr: 'Permission denied' }
  ])('does not retry terminal failures %o', async patch => {
    const run = vi.fn<typeof runTool>().mockResolvedValue({ ...failed, ...patch });
    await encodeInserts(base, job, work, true, run);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('stops if the user aborts between encoder attempts', async () => {
    const controller = new AbortController();
    const run = vi.fn<typeof runTool>().mockImplementation(async () => {
      controller.abort();
      return failed;
    });
    const result = await encodeInserts(
      base,
      { ...job, signal: controller.signal },
      work,
      true,
      run
    );
    expect(result.cancelled).toBe(true);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('returns the software failure and never starts a third encode', async () => {
    const last = { ...failed, code: 2 };
    const run = vi.fn<typeof runTool>().mockResolvedValueOnce(failed).mockResolvedValueOnce(last);
    expect(await encodeInserts(base, job, work, true, run)).toBe(last);
    expect(run).toHaveBeenCalledTimes(2);
  });
});

describe('inserts FFmpeg command', () => {
  it('overlays each insert only over its own window, keeping the voiceover audio', () => {
    const args = buildInsertsFfmpegArgs(base);
    expect(args.filter(arg => arg === '-i')).toHaveLength(3);
    expect(args).not.toContain('-stream_loop');
    const graph = args[args.indexOf('-filter_complex') + 1]!;
    // Frames 30–119 and 180–269 of 30 a second: the edges stand half a frame before each.
    expect(graph).toContain("enable='between(t,0.9833,3.9833)'");
    expect(graph).toContain("enable='between(t,5.9833,8.9833)'");
    expect(graph).toContain('eval=frame');
    expect(args).toContain('0:a:0');
    expect(args).toContain('libx264');
    expect(args[args.indexOf('-crf') + 1]).toBe('23');
    expect(args.at(-1)).toBe('/v/out.mp4');
  });

  it.each(['none', 'in', 'out', 'combo'] as const)('fits %s with one scale', zoom => {
    const { graph } = buildInsertsFilterGraph({
      ...base,
      inserts: base.inserts.map(insert => ({ ...insert, zoom })),
      hook: { path: '/hook.mp4', durationMs: 2000, offsetMs: 0 }
    });
    const video = graph.split(';').filter(chain => /^\[[123]:v\]/u.test(chain));
    expect(video).toHaveLength(3);
    for (const chain of video) {
      expect(chain.match(/scale=/gu)).toHaveLength(1);
      expect(chain.match(/crop=1080:1920/gu)).toHaveLength(1);
      expect(chain).toContain('setsar=1');
      expect(chain).not.toContain('zoompan');
      const moving = zoom !== 'none' && !chain.startsWith('[3:v]');
      expect(chain.includes('eval=frame')).toBe(moving);
      expect(chain.includes('force_original_aspect_ratio=increase')).toBe(!moving);
      expect(chain.includes('exp(')).toBe(moving && zoom === 'combo');
    }
  });

  it.skipIf(!hasFfmpeg).each(['in', 'out', 'combo'] as const)(
    'keeps the centre of a clip in the centre of the frame through the zoom: %s',
    zoom => {
      // A tall picture with a white cross on its centre, shown in a square frame.
      const cross =
        'color=c=black:s=270x480:r=15:d=1,' +
        'drawbox=x=0:y=238:w=270:h=4:color=white:t=fill,' +
        'drawbox=x=133:y=0:w=4:h=480:color=white:t=fill,format=yuv420p';
      const filter = `${zoomFilter(zoom, 160, 160, 1000)},format=gray`;
      const made = spawnSync(
        FFMPEG,
        ['-v', 'error', '-f', 'lavfi', '-i', cross, '-vf', filter, '-f', 'rawvideo', '-'],
        { maxBuffer: 1 << 24 }
      );
      expect(made.stderr.toString()).toBe('');
      const size = 160 * 160;
      expect(made.stdout.length).toBe(15 * size);
      /** Where the white line crosses a row or a column that the other line is not on. */
      const centre = (line: number[]) => {
        const bright = line.map(value => (value > 60 ? value : 0));
        const sum = bright.reduce((all, value) => all + value, 0);
        return bright.reduce((all, value, at) => all + value * (at + 0.5), 0) / sum;
      };
      for (let frame = 0; frame < 15; frame += 1) {
        const at = (x: number, y: number) => made.stdout[frame * size + y * 160 + x]!;
        const steps = Array.from({ length: 160 }, (_, index) => index);
        expect(Math.abs(centre(steps.map(x => at(x, 4))) - 80)).toBeLessThan(0.6);
        expect(Math.abs(centre(steps.map(y => at(4, y))) - 80)).toBeLessThan(0.6);
      }
    }
  );

  it('cuts inserts and the hook to the frames they are seen on, before scaling them', () => {
    const args = buildInsertsFfmpegArgs({
      ...base,
      hook: { path: '/h/1.mp4', durationMs: 1750, offsetMs: 0 }
    });
    const graph = args[args.indexOf('-filter_complex') + 1]!;
    expect(graph).toContain(
      '[1:v]setpts=PTS+1.000/TB,fps=30:start_time=1.000000,trim=end_frame=90,crop='
    );
    expect(graph).toContain('[3:v]fps=30:start_time=0.000000,trim=end_frame=53,scale=');
    // The fps filter can still look ahead beyond the cut.
    expect(args).toContain('3.500');
    expect(args).toContain('2.250');
  });

  it.skipIf(!hasFfmpeg).each([24, 29.97, 30, 59.94])(
    'shows no frame of the speaker between two inserts in a row, at %d frames a second',
    frameRate => {
      // A white speaker; inserts of other rates, from between their frames to between its own.
      const times = [377, 1411, 2093, 2718, 3333];
      const clips = [25, 50, 23.976, 30];
      const inserts = clips.map((_, at) => ({
        ...base.inserts[0]!,
        startMs: times[at]!,
        endMs: times[at + 1]!,
        zoom: 'none' as const
      }));
      const { graph, videoLabel } = buildInsertsFilterGraph({
        ...base,
        width: 16,
        height: 16,
        frameRate,
        inserts
      });
      const input = (color: string, rate: number, seconds: number, offset = 0) => [
        ...(offset ? ['-ss', String(offset)] : []),
        ...['-f', 'lavfi', '-i', `color=c=${color}:s=16x16:r=${rate}:d=${seconds}`]
      ];
      const made = spawnSync(FFMPEG, [
        ...['-v', 'error'],
        ...input('white', frameRate, 4),
        // The last one runs out a tenth of a second before its slot ends.
        ...clips.flatMap((rate, at) => input('black', rate, at === 3 ? 0.53 : 3, 0.013)),
        ...['-filter_complex', `${graph};[${videoLabel}]format=gray[out]`],
        ...['-map', '[out]', '-f', 'rawvideo', '-']
      ]);
      expect(made.stderr.toString()).toBe('');
      const frames = Math.floor(made.stdout.length / 256);
      expect(frames).toBe(Math.round(4 * frameRate));
      for (let frame = 0; frame < frames; frame += 1) {
        const at = (frame * 1000) / frameRate;
        const covered = at >= times[0]! && at < times.at(-1)!;
        expect([frame, made.stdout[frame * 256]! < 128]).toEqual([frame, covered]);
      }
    }
  );

  it('lays the hook over the opening, on top of the inserts, without moving the voiceover', () => {
    const options = { ...base, hook: { path: '/h/1.mp4', durationMs: 3000, offsetMs: 1500 } };
    const { graph, videoLabel, audioLabel } = buildInsertsFilterGraph(options);
    expect(graph).not.toContain('concat');
    // Input 3: after the main video and two inserts; laid over last, from 0.
    expect(graph).toContain('[3:v]fps=30:start_time=0.000000,trim=end_frame=90,');
    expect(graph).toMatch(
      /\[i1o\]\[hookv\]overlay=eof_action=repeat:enable='between\(t,-0.0167,2.9833\)'/u
    );
    expect(videoLabel).toBe('hookvo');
    expect(audioLabel).toBe('0:a:0');
    // Only its picture is read, from its note's start.
    const args = buildInsertsFfmpegArgs(options);
    const at = args.indexOf('/h/1.mp4');
    expect(args.slice(at - 6, at)).toEqual(['-ss', '1.500', '-t', '3.500', '-an', '-i']);
  });

  it('lays the caption pictures over last, read from a relative concat script', () => {
    const args = buildInsertsFfmpegArgs({ ...base, captionsScript: 'captions.ffconcat' });
    const at = args.indexOf('captions.ffconcat');
    expect(args.slice(at - 3, at)).toEqual(['-f', 'concat', '-i']);
    const graph = args[args.indexOf('-filter_complex') + 1]!;
    // Input 3: after the main video and two inserts.
    expect(graph).toContain('[3:v]scale=1080:1920,format=rgba[caps]');
    expect(graph).toMatch(/overlay=0:0:format=auto:eof_action=repeat,format=yuv420p\[captioned\]$/);
    expect(args[args.indexOf('-map') + 1]).toBe('[captioned]');
  });

  it('counts the hook and the music before the caption input', () => {
    const { graph } = buildInsertsFilterGraph({
      ...base,
      hook: { path: '/h/1.mp4', durationMs: 3000, offsetMs: 0 },
      music: { path: '/m/t.mp3', volume: 0.2, offsetMs: 0, outputMs: 20_000 },
      captionsScript: 'captions.ffconcat'
    });
    expect(graph).toContain('[5:v]scale=1080:1920,format=rgba[caps]');
  });

  it('mixes the sound of audible inserts at their volume and leaves the rest silent', () => {
    const inserts = base.inserts.map((insert, index) => ({
      ...insert,
      hasAudio: true,
      volume: index === 0 ? 0.5 : 0
    }));
    const args = buildInsertsFfmpegArgs({ ...base, inserts });
    const graph = args[args.indexOf('-filter_complex') + 1]!;
    expect(graph).toContain('[1:a:0]atrim=duration=3.000');
    expect(graph).toContain('volume=0.500,adelay=1000|1000[ia0]');
    expect(graph).not.toContain('[2:a:0]');
    expect(graph).toContain('amix=inputs=2:duration=first');
    const first = args.indexOf('/c/гроші/a.mp4');
    expect(args.slice(first - 3, first)).toEqual(['-t', '3.500', '-i']);
    // The silent insert still opens with -an.
    expect(
      args.slice(args.indexOf(inserts[1]!.clipPath) - 3, args.indexOf(inserts[1]!.clipPath))
    ).toContain('-an');
  });

  it('keeps an insert without a sound track or without a volume out of the mix', () => {
    const noTrack = base.inserts.map(insert => ({ ...insert, hasAudio: false, volume: 1 }));
    const noVolume = base.inserts.map(insert => ({ ...insert, hasAudio: true }));
    for (const inserts of [noTrack, noVolume]) {
      const { graph, audioLabel } = buildInsertsFilterGraph({ ...base, inserts });
      expect(graph).not.toContain(':a:0]atrim');
      expect(audioLabel).toBe('0:a:0');
    }
  });

  it('plays the inserts alone under a silent voiceover', () => {
    const inserts = base.inserts.map(insert => ({ ...insert, hasAudio: true, volume: 1 }));
    const { graph, audioLabel } = buildInsertsFilterGraph({ ...base, hasAudio: false, inserts });
    expect(graph).toContain('amix=inputs=2:duration=longest');
    expect(audioLabel).toBe('[clipmix]');
  });

  it('renders a silent voiceover without an audio map', () => {
    const args = buildInsertsFfmpegArgs({ ...base, hasAudio: false });
    expect(args).not.toContain('aac');
  });

  const music = { path: '/m/track.mp3', volume: 0.25, offsetMs: 0, outputMs: 23_000 };

  it('loops background music, cuts it to the output and mixes it under the voice', () => {
    const args = buildInsertsFfmpegArgs({ ...base, music, voiceVolume: 1.2 });
    const musicAt = args.indexOf('/m/track.mp3');
    expect(args.slice(musicAt - 4, musicAt)).toEqual(['-stream_loop', '-1', '-vn', '-i']);
    const graph = args[args.indexOf('-filter_complex') + 1]!;
    // Input 3: after the main video and two inserts.
    expect(graph).toContain('[3:a:0]atrim=duration=23.000');
    expect(graph).toContain('volume=0.250');
    expect(graph).toContain('afade=t=out:st=21.800');
    expect(graph).toContain('[0:a:0]volume=1.200[voice]');
    expect(graph).toContain('amix=inputs=2:duration=first:dropout_transition=0:normalize=0[mixed]');
    expect(args[args.indexOf('-map', args.indexOf('-map') + 1) + 1]).toBe('[mixed]');
  });

  it('puts the music after the hook and under the voice, which plays from the start', () => {
    const { graph, audioLabel } = buildInsertsFilterGraph({
      ...base,
      hook: { path: '/h/1.mp4', durationMs: 3000, offsetMs: 0 },
      music
    });
    expect(graph).toContain('[4:a:0]atrim');
    expect(graph).toContain('[0:a:0]aresample=48000');
    expect(audioLabel).toBe('[mixed]');
  });

  it('plays the music alone under a silent voiceover', () => {
    const { graph, audioLabel } = buildInsertsFilterGraph({ ...base, hasAudio: false, music });
    expect(graph).not.toContain('amix');
    expect(audioLabel).toBe('[music]');
  });

  it('leaves the voice alone at gain 1 and clamps a wild gain', () => {
    expect(buildInsertsFilterGraph(base).graph).not.toContain('volume=');
    const { graph } = buildInsertsFilterGraph({ ...base, voiceVolume: 9 });
    expect(graph).toContain('volume=2.000');
  });
});

describe('captions', () => {
  const words = [
    { text: 'я', startMs: 0, endMs: 200 },
    { text: 'заробив', startMs: 250, endMs: 600 },
    { text: 'перші', startMs: 650, endMs: 900 },
    { text: 'гроші', startMs: 950, endMs: 1300 },
    { text: 'вдома', startMs: 1350, endMs: 1700 },
    { text: 'і', startMs: 3000, endMs: 3100 },
    { text: 'потім', after: '.', startMs: 3150, endMs: 3300 },
    { text: 'так', after: '!', startMs: 3350, endMs: 3600 },
    { text: 'кінець', startMs: 3650, endMs: 3900 }
  ];

  it('gives one cue per spoken word for karaoke, at the voiceover’s own time under the hook', () => {
    const cues = captionCues(words, 'karaoke', {
      hookText: '  секрет   лікаря ',
      hookDurationMs: 3000
    });
    expect(cues[0]).toEqual({
      kind: 'hook',
      startMs: 0,
      endMs: 3000,
      words: ['СЕКРЕТ', 'ЛІКАРЯ'],
      highlight: null
    });
    const captions = cues.filter(cue => cue.kind === 'caption');
    expect(captions).toHaveLength(words.length);
    expect(captions[1]).toMatchObject({
      startMs: 250,
      endMs: 650,
      words: ['Я', 'ЗАРОБИВ', 'ПЕРШІ', 'ГРОШІ', 'ВДОМА'],
      highlight: 1
    });
    // The last word of a line stays a little when no line comes soon.
    expect(captions[4]!.endMs).toBe(1950);
  });

  it('gives one cue per line otherwise, and only the hook when captions are off', () => {
    const classic = captionCues(words, 'classic');
    expect(classic).toHaveLength(2);
    expect(classic[0]).toMatchObject({
      words: ['я', 'заробив', 'перші', 'гроші', 'вдома'],
      highlight: null
    });
    expect(captionCues(words, 'none')).toEqual([]);
    expect(captionCues(words, 'none', { hookText: 'хук' })).toEqual([
      { kind: 'hook', startMs: 0, endMs: 3000, words: ['ХУК'], highlight: null }
    ]);
  });

  it('cuts the output where the picture changes, merging gaps and stacking a hook on top', () => {
    const cues = captionCues(words.slice(0, 2), 'classic', {
      hookText: 'хук',
      hookDurationMs: 100
    });
    const segments = captionSegments(cues, 5000);
    expect(segments.map(segment => [segment.startMs, segment.endMs, segment.cues.length])).toEqual([
      [0, 100, 2],
      [100, 850, 1],
      [850, 5000, 0]
    ]);
    expect(segments[0]!.cues[0]!.kind).toBe('hook');
    expect(cuesAt(cues, 900)).toEqual([]);
    expect(captionSegments([], 0)).toEqual([]);
  });

  it('moves and resizes captions as the timeline sets them', () => {
    const spec = CAPTION_STYLES.karaoke;
    expect(captionPlacement(spec, 1080, 1080, undefined)).toEqual({
      fontSize: Math.round(1080 * spec.size),
      bottom: Math.round(1080 * spec.bottom)
    });
    // In a frame for a phone the letters go by its width: a few words have to fit across it.
    expect(captionPlacement(spec, 1080, 1920, { y: 0.2, scale: 0.5 })).toEqual({
      fontSize: Math.round(1080 * 1.35 * spec.size * 0.5),
      bottom: Math.round(1920 * 0.2)
    });
    // Off the frame or absurd sizes are pulled back.
    const clamped = captionPlacement(spec, 1920, 1080, { y: -3, scale: 40 });
    expect(clamped.fontSize).toBe(Math.round(1080 * spec.size * 2));
    expect(clamped.bottom).toBeGreaterThan(clamped.fontSize);
  });

  it('writes a concat script that fills gaps with a clear picture and ends on one', () => {
    const script = captionConcatScript([
      { startMs: 500, endMs: 1500, frame: 0 },
      { startMs: 1500, endMs: 2000, frame: 1 },
      { startMs: 3000, endMs: 3000, frame: 2 }
    ]);
    expect(script.split('\n')).toEqual([
      'ffconcat version 1.0',
      "file 'blank.qoi'",
      'duration 0.500',
      "file 'c00000.qoi'",
      'duration 1.000',
      "file 'c00001.qoi'",
      'duration 0.500',
      "file 'blank.qoi'",
      'duration 0.040',
      "file 'blank.qoi'",
      ''
    ]);
    expect(CAPTION_FRAME_FILE(12)).toBe('c00012.qoi');
  });
});

/** A QOI decoder, from the format's specification, to check the encoder round-trips. */
function decodeQoi(bytes: Uint8Array): { width: number; height: number; rgba: Uint8Array } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(4);
  const height = view.getUint32(8);
  const rgba = new Uint8Array(width * height * 4);
  const index = new Uint8Array(256);
  let [r, g, b, a] = [0, 0, 0, 255];
  let p = 14;
  let run = 0;
  for (let at = 0; at < rgba.length; at += 4) {
    if (run > 0) {
      run -= 1;
    } else {
      const op = bytes[p++]!;
      if (op === 0xfe) {
        [r, g, b] = [bytes[p++]!, bytes[p++]!, bytes[p++]!];
      } else if (op === 0xff) {
        [r, g, b, a] = [bytes[p++]!, bytes[p++]!, bytes[p++]!, bytes[p++]!];
      } else if ((op & 0xc0) === 0x00) {
        const slot = op * 4;
        [r, g, b, a] = [index[slot]!, index[slot + 1]!, index[slot + 2]!, index[slot + 3]!];
      } else if ((op & 0xc0) === 0x40) {
        r = (r + ((op >> 4) & 3) - 2) & 0xff;
        g = (g + ((op >> 2) & 3) - 2) & 0xff;
        b = (b + (op & 3) - 2) & 0xff;
      } else if ((op & 0xc0) === 0x80) {
        const next = bytes[p++]!;
        const dg = (op & 0x3f) - 32;
        r = (r + dg - 8 + ((next >> 4) & 0x0f)) & 0xff;
        g = (g + dg) & 0xff;
        b = (b + dg - 8 + (next & 0x0f)) & 0xff;
      } else {
        run = op & 0x3f;
      }
      const slot = ((r * 3 + g * 5 + b * 7 + a * 11) % 64) * 4;
      index.set([r, g, b, a], slot);
    }
    rgba.set([r, g, b, a], at);
  }
  return { width, height, rgba };
}

describe('caption pictures', () => {
  it('encodes QOI that decodes back to the same pixels', () => {
    const width = 97;
    const height = 41;
    const rgba = new Uint8Array(width * height * 4);
    // Clear background, a soft-edged bar, a gradient and noise: every QOI op gets used.
    let seed = 7;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const at = (y * width + x) * 4;
        if (y > 10 && y < 30) {
          seed = (seed * 1103515245 + 12345) & 0x7fffffff;
          const noisy = x > 60;
          rgba.set(
            [
              noisy ? seed & 0xff : x * 2,
              noisy ? (seed >> 8) & 0xff : x * 2 + 1,
              noisy ? (seed >> 16) & 0xff : 255 - x,
              y === 11 || y === 29 ? 120 : 255
            ],
            at
          );
        }
      }
    }
    const qoi = encodeQoi(width, height, rgba);
    expect(String.fromCharCode(...qoi.subarray(0, 4))).toBe('qoif');
    expect([...qoi.subarray(-8)]).toEqual([0, 0, 0, 0, 0, 0, 0, 1]);
    const decoded = decodeQoi(qoi);
    expect([decoded.width, decoded.height]).toEqual([width, height]);
    expect(Buffer.from(decoded.rgba).equals(Buffer.from(rgba))).toBe(true);
    // Mostly clear pictures are tiny: one byte per 62 clear pixels.
    expect(encodeQoi(1080, 1920, new Uint8Array(1080 * 1920 * 4)).length).toBeLessThan(40_000);
  });

  it('writes the same file from the drawn rows alone as from the whole picture', () => {
    const [width, height] = [130, 40];
    const whole = new Uint8Array(width * height * 4);
    const rows = (from: number, to: number) =>
      whole.subarray(from * width * 4, to * width * 4) as Uint8Array;
    // Letters of two colours over rows 11 to 18, the last of them ending in the corner.
    for (let at = 11 * width; at < 19 * width; at += 1)
      if (at % 9 < 4 || at === 19 * width - 1) whole.set([255, at % 200, 0, 255], at * 4);
    const file = Buffer.from(encodeQoi(width, height, whole));
    for (const [from, to] of [
      [11, 19],
      [3, 30],
      [0, 19],
      [11, height]
    ] as const)
      expect(Buffer.from(encodeQoi(width, height, rows(from, to), from)).equals(file)).toBe(true);
    const blank = Buffer.from(encodeQoi(width, height, new Uint8Array(whole.length)));
    expect(Buffer.from(encodeQoi(width, height, new Uint8Array(0))).equals(blank)).toBe(true);
  });

  it('refuses pictures of the wrong size', () => {
    expect(() => encodeQoi(0, 1, new Uint8Array(0))).toThrow('QOI_SIZE');
    expect(() => encodeQoi(2, 2, new Uint8Array(3))).toThrow('QOI_LENGTH');
    // Half a row, and rows past the bottom edge.
    expect(() => encodeQoi(2, 2, new Uint8Array(4))).toThrow('QOI_LENGTH');
    expect(() => encodeQoi(2, 2, new Uint8Array(16), 1)).toThrow('QOI_LENGTH');
  });

  it('checks a caption track before writing it', () => {
    const frame = encodeQoi(2, 2, new Uint8Array(16));
    expect(
      captionsProblem({ frames: [frame], segments: [{ startMs: 0, endMs: 10, frame: 0 }] })
    ).toBeNull();
    expect(captionsProblem({ frames: [new Uint8Array(20)], segments: [] })).toBe(
      'CAPTIONS_NOT_QOI'
    );
    expect(
      captionsProblem({ frames: [frame], segments: [{ startMs: 0, endMs: 10, frame: 1 }] })
    ).toBe('CAPTIONS_SEGMENT_INVALID');
    expect(captionsProblem({ frames: [], segments: [{ startMs: 5, endMs: 1, frame: null }] })).toBe(
      'CAPTIONS_SEGMENT_INVALID'
    );
  });

  let dir: string | null = null;
  afterEach(async () => {
    if (dir) await removeTemporaryDirectory(dir);
    dir = null;
  });

  it('writes the pictures it uses, a clear one and the script, or nothing without captions', async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'inserts-captions-'));
    const frame = encodeQoi(4, 4, new Uint8Array(64).fill(200));
    expect(
      await writeCaptionStream(
        dir,
        { frames: [frame], segments: [{ startMs: 0, endMs: 9, frame: null }] },
        4,
        4
      )
    ).toBeNull();
    const name = await writeCaptionStream(
      dir,
      {
        frames: [frame, frame],
        segments: [
          { startMs: 0, endMs: 500, frame: 1 },
          { startMs: 500, endMs: 900, frame: 1 }
        ]
      },
      4,
      4
    );
    expect(name).toBe('captions.ffconcat');
    expect(await readFile(path.join(dir, 'c00001.qoi'))).toEqual(Buffer.from(frame));
    await expect(stat(path.join(dir, 'c00000.qoi'))).rejects.toThrow();
    expect((await readFile(path.join(dir, 'blank.qoi'))).subarray(0, 4).toString()).toBe('qoif');
    await expect(
      writeCaptionStream(
        dir,
        { frames: [new Uint8Array(30)], segments: [{ startMs: 0, endMs: 9, frame: 0 }] },
        4,
        4
      )
    ).rejects.toThrow('CAPTIONS_NOT_QOI');
  });
});

describe('progress', () => {
  it('reads FFmpeg -progress microseconds as a fraction', () => {
    expect(progressFraction('out_time_us=5000000', 10_000)).toBe(0.5);
    expect(progressFraction('out_time_ms=20000000', 10_000)).toBe(1);
    expect(progressFraction('frame=10', 10_000)).toBeNull();
  });
});
