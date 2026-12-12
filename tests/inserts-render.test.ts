import { mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { removeTemporaryDirectory } from './support/temp-dir';
import {
  CAPTION_STYLES,
  assTime,
  buildAssSubtitles,
  captionLines,
  captionPlacement
} from '../apps/agent/src/inserts/captions.js';
import {
  INSERTS_JOURNAL_LIMIT,
  appendInsertsJournal,
  readInsertsJournal,
  scanClipFolders
} from '../apps/agent/src/inserts/library.js';
import { progressFraction } from '../apps/agent/src/inserts/render.js';
import {
  buildInsertsFfmpegArgs,
  buildInsertsFilterGraph,
  type InsertRenderOptions
} from '../apps/agent/src/inserts/render-args.js';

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

describe('inserts FFmpeg command', () => {
  it('overlays each insert only over its own window, keeping the voiceover audio', () => {
    const args = buildInsertsFfmpegArgs(base);
    expect(args.filter(arg => arg === '-i')).toHaveLength(3);
    expect(args).toContain('-stream_loop');
    const graph = args[args.indexOf('-filter_complex') + 1]!;
    expect(graph).toContain("enable='between(t,1.000,4.000)'");
    expect(graph).toContain("enable='between(t,6.000,9.000)'");
    expect(graph).toContain('eval=frame');
    expect(args).toContain('0:a:0');
    expect(args).toContain('libx264');
    expect(args[args.indexOf('-crf') + 1]).toBe('23');
    expect(args.at(-1)).toBe('/v/out.mp4');
  });

  it('prepends a hook and joins audio, so the voiceover starts after it', () => {
    const { graph, audioLabel } = buildInsertsFilterGraph({
      ...base,
      hook: { path: '/h/1.mp4', mode: 'prepend', durationMs: 3000, offsetMs: 0, hasAudio: true }
    });
    expect(graph).toContain('concat=n=2:v=1:a=1');
    expect(audioLabel).toBe('[joina]');
  });

  it('lays a covering hook over the opening without moving the voiceover', () => {
    const { graph, audioLabel } = buildInsertsFilterGraph({
      ...base,
      hook: { path: '/h/1.mp4', mode: 'cover', durationMs: 3000, offsetMs: 0, hasAudio: false }
    });
    expect(graph).not.toContain('concat');
    expect(graph).toContain('between(t,0.000,3.000)');
    expect(audioLabel).toBe('0:a:0');
  });

  it('burns captions by bare file name when asked', () => {
    const { graph } = buildInsertsFilterGraph({ ...base, subtitlesFile: 'subs.ass' });
    expect(graph).toContain('ass=subs.ass');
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

  it('puts the music after the hook and under the joined hook + voice', () => {
    const { graph, audioLabel } = buildInsertsFilterGraph({
      ...base,
      hook: { path: '/h/1.mp4', mode: 'prepend', durationMs: 3000, offsetMs: 0, hasAudio: true },
      music
    });
    expect(graph).toContain('[4:a:0]atrim');
    expect(graph).toContain('[joina]aresample=48000');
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
    { text: 'потім', startMs: 3000, endMs: 3300 }
  ];

  it('breaks lines at four words and at long pauses', () => {
    const lines = captionLines(words);
    expect(lines.map(line => line.length)).toEqual([4, 1, 1]);
  });

  it('formats ASS time as h:mm:ss.cc', () => {
    expect(assTime(3_723_450)).toBe('1:02:03.45');
    expect(assTime(-5)).toBe('0:00:00.00');
  });

  it('writes one event per word for karaoke, shifted past a prepended hook', () => {
    const ass = buildAssSubtitles(words, 'karaoke', 1080, 1920, {
      offsetMs: 3000,
      hookText: 'Секрет {лікаря}',
      hookDurationMs: 3000
    });
    const events = ass.split('\n').filter(line => line.startsWith('Dialogue:'));
    expect(events.filter(line => line.includes(',Caption,'))).toHaveLength(words.length);
    expect(events[0]).toContain(',Hook,');
    // Braces are stripped so the text cannot inject ASS override tags.
    expect(events[0]).toContain('СЕКРЕТ ЛІКАРЯ');
    expect(ass).toContain('0:00:03.00');
    expect(ass).toContain('PlayResY: 1920');
  });

  it('moves and resizes captions as the timeline sets them', () => {
    const spec = CAPTION_STYLES.karaoke;
    expect(captionPlacement(spec, 1920, undefined)).toEqual({
      fontSize: Math.round(1920 * spec.size),
      marginV: Math.round(1920 * spec.marginV)
    });
    // Near the top, half size.
    expect(captionPlacement(spec, 1920, { y: 0.2, scale: 0.5 })).toEqual({
      fontSize: Math.round(1920 * spec.size * 0.5),
      marginV: Math.round(1920 * 0.8)
    });
    // Off the frame or absurd sizes are pulled back.
    const clamped = captionPlacement(spec, 1920, { y: -3, scale: 40 });
    expect(clamped.fontSize).toBe(Math.round(1920 * spec.size * 2));
    expect(clamped.marginV).toBeLessThan(1920 - clamped.fontSize);
    const ass = buildAssSubtitles(words, 'classic', 1080, 1920, { layout: { y: 0.5, scale: 1 } });
    expect(ass).toMatch(/^Style: Caption,.*,960,1$/m);
  });

  it('writes nothing to burn when captions are off and there is no hook text', () => {
    const ass = buildAssSubtitles(words, 'none', 1080, 1920);
    expect(ass.split('\n').filter(line => line.startsWith('Dialogue:'))).toHaveLength(0);
  });
});

describe('progress', () => {
  it('reads FFmpeg -progress microseconds as a fraction', () => {
    expect(progressFraction('out_time_us=5000000', 10_000)).toBe(0.5);
    expect(progressFraction('out_time_ms=20000000', 10_000)).toBe(1);
    expect(progressFraction('frame=10', 10_000)).toBeNull();
  });
});

describe('journal of used clips', () => {
  let dir: string | null = null;
  afterEach(async () => {
    if (dir) await removeTemporaryDirectory(dir);
    dir = null;
  });

  it('appends, keeps the most recent and ignores a broken file', async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'inserts-journal-'));
    const file = path.join(dir, 'inserts', 'journal.json');
    expect(await readInsertsJournal(file)).toEqual([]);
    await appendInsertsJournal([{ key: 'a/1.mp4', startMs: 0, endMs: 1000, usedAt: 1 }], file);
    await appendInsertsJournal(
      Array.from({ length: INSERTS_JOURNAL_LIMIT }, (_, i) => ({
        key: `b/${i}.mp4`,
        startMs: 0,
        endMs: 1000,
        usedAt: 2 + i
      })),
      file
    );
    const uses = await readInsertsJournal(file);
    expect(uses).toHaveLength(INSERTS_JOURNAL_LIMIT);
    expect(uses.some(use => use.key === 'a/1.mp4')).toBe(false);
    await writeFile(file, '{not json');
    expect(await readInsertsJournal(file)).toEqual([]);
    expect(await readFile(file, 'utf8')).toBe('{not json');
  });
});

describe('clip library scan', () => {
  let dir: string | null = null;
  afterEach(async () => {
    if (dir) await removeTemporaryDirectory(dir);
    dir = null;
  });

  it('reads folder and clip notes as hints and reuses known durations', async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'inserts-library-'));
    const folder = path.join(dir, 'ліки');
    await mkdir(folder);
    const long = path.join(folder, 'long.mp4');
    const hook = path.join(folder, 'hook.mp4');
    await writeFile(long, 'not really a video');
    await writeFile(hook, 'not really a video either');
    await writeFile(path.join(folder, 'опис.txt'), 'аптека, таблетки\nбрати після 2 сек');
    await writeFile(path.join(folder, 'long.txt'), 'можна по декілька разів');
    // Durations already known, so no ffprobe runs: the scan trusts size + modification time.
    const cacheFile = path.join(dir, 'durations.json');
    const cache: Record<string, unknown> = {};
    for (const [file, durationMs] of [
      [long, 1_800_000],
      [hook, 8000]
    ] as const) {
      const info = await stat(file);
      cache[file] = { size: info.size, mtimeMs: info.mtimeMs, durationMs };
    }
    await writeFile(cacheFile, JSON.stringify(cache));

    const library = await scanClipFolders(
      [folder],
      { notes: { [hook]: 'найкращий хук' } },
      cacheFile
    );
    expect(library.folders).toEqual([
      { name: 'ліки', description: 'аптека, таблетки брати після 2 сек' }
    ]);
    const byName = Object.fromEntries(library.clips.map(clip => [path.basename(clip.key), clip]));
    expect(byName['long.mp4']).toMatchObject({
      durationMs: 1_800_000,
      hints: { startMs: 2000, reusable: true }
    });
    expect(byName['hook.mp4']).toMatchObject({ hints: { startMs: 2000, hook: true } });
    expect(library.unreadable).toEqual([]);
  });
});
