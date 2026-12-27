import { PassThrough, Writable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import type { BurnedCaptions } from '@video-compressor/shared';
import { parseInsertsRunOptions } from '@video-compressor/shared';
import { pumpCaptionLayers, type CaptionReader } from '../apps/agent/src/inserts/caption-pump.js';
import { renderRequest } from '../apps/agent/src/inserts/delegate.js';
import {
  buildCaptionReaderArgs,
  buildInsertsFfmpegArgs,
  buildInsertsFilterGraph,
  frameAt,
  audioCopies,
  laidFrameSpans,
  reinsertFirstFrame,
  type InsertRenderOptions
} from '../apps/agent/src/inserts/render-args.js';
import { runTool } from '../apps/agent/src/stitcher/run.js';
import type { MediaInfo } from '../apps/agent/src/ffmpeg/tools.js';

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

const insert = (index: number, startMs: number, endMs: number, extra = {}) => ({
  slotIndex: index,
  startMs,
  endMs,
  folder: 'f',
  kind: 'fill' as const,
  clipKey: `k${index}`,
  clipOffsetMs: 0,
  loop: false,
  reused: false,
  zoom: 'none' as const,
  clipPath: `/c/${index}.mp4`,
  hasAudio: true,
  volume: 1,
  ...extra
});

const base: InsertRenderOptions = {
  mainPath: '/v/main.mp4',
  outputPath: '/v/out.mp4',
  width: 1080,
  height: 1080,
  frameRate: 59.94005994005994,
  hasAudio: true,
  crf: 18,
  inserts: [insert(0, 1000, 2000), insert(1, 5000, 5500)],
  reinsert: { fps: 59.94005994005994, captions }
};

describe('render arguments of a replaced video', () => {
  const args = buildInsertsFfmpegArgs(base);
  const graph = buildInsertsFilterGraph(base).graph;

  it('reads the caption layer from stdin as raw RGBA of the strip and keeps stdin open', () => {
    const i = args.indexOf('pipe:0');
    expect(args.slice(i - 9, i + 1)).toEqual([
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgba',
      '-video_size',
      '1080x300',
      '-framerate',
      '59.94005994005994',
      '-i',
      'pipe:0'
    ]);
    expect(args).not.toContain('-nostdin');
  });

  it('lays the layer last, at the strip’s top row, with no enable window', () => {
    const last = graph.split(';').at(-1)!;
    expect(last).toMatch(/^\[\w+\]\[3:v\]overlay=0:700:format=auto,format=yuv420p\[layered\]$/u);
    expect(last).not.toContain('enable');
  });

  it('runs the grid on the exact rate, not a rounded one', () => {
    expect(graph).toContain('fps=59.94005994005994');
    expect(graph).not.toMatch(/fps=60[,[]/u);
  });

  it('opens every clip without sound, whatever its volume', () => {
    const inputs = args.slice(0, args.indexOf('-filter_complex'));
    expect(inputs.filter(a => a === '-an')).toHaveLength(2);
    expect(graph).not.toContain('adelay');
  });

  it('copies the sound of the video when nothing touches it', () => {
    expect(args.slice(args.indexOf('-map', args.indexOf('-filter_complex') + 2))).toContain('copy');
    expect(args).toContain('0:a:0');
    expect(args).not.toContain('aac');
  });

  it('encodes the sound again when the voice gets a gain or music is added', () => {
    expect(buildInsertsFfmpegArgs({ ...base, voiceVolume: 0.5 })).toContain('aac');
    const music = { path: '/m.mp3', volume: 0.2, offsetMs: 0, outputMs: 9000 };
    expect(buildInsertsFfmpegArgs({ ...base, music })).toContain('aac');
  });

  it('copies the sound a mp4 holds as it is, and encodes the rest to AAC', () => {
    const withCodec = (audioCodec: string | null) =>
      buildInsertsFfmpegArgs({ ...base, reinsert: { fps: base.frameRate, captions, audioCodec } });
    for (const kept of ['aac', 'mp3', 'AAC', null]) {
      const out = withCodec(kept);
      expect(out).toContain('copy');
      expect(out).not.toContain('aac');
    }
    for (const changed of ['pcm_s16le', 'opus', 'vorbis', 'flac']) {
      const out = withCodec(changed);
      expect(out.slice(out.indexOf('-c:a'), out.indexOf('-c:a') + 4)).toEqual([
        '-c:a',
        'aac',
        '-b:a',
        '128k'
      ]);
    }
    expect(audioCopies(undefined)).toBe(true);
  });

  it('makes no sound stream for a video without one', () => {
    const silent = buildInsertsFfmpegArgs({ ...base, hasAudio: false });
    expect(silent).not.toContain('0:a:0');
    expect(silent).not.toContain('-c:a');
  });

  it('delays the layer when the first picture of the video is shown later', () => {
    const plain = buildInsertsFfmpegArgs(base);
    expect(plain).not.toContain('-itsoffset');
    expect(buildInsertsFilterGraph(base).graph).not.toContain('shortest');
    const late = { ...base, reinsert: { fps: base.frameRate, captions, startFrames: 2 } };
    const lateArgs = buildInsertsFfmpegArgs(late);
    const at = lateArgs.indexOf('-itsoffset');
    expect(lateArgs[at + 1]).toBe((2 / base.frameRate).toFixed(6));
    expect(lateArgs[at + 2]).toBe('-f');
    expect(buildInsertsFilterGraph(late).graph).toContain(':shortest=1,format=yuv420p[layered]');
    expect(reinsertFirstFrame(late)).toBe(2);
    expect(reinsertFirstFrame(base)).toBe(0);
  });

  it('uses the crf it is given', () => {
    expect(args[args.indexOf('-crf') + 1]).toBe('18');
  });

  it('leaves the command exactly as it was without a reinsert', () => {
    const { reinsert: _unused, ...plain } = base;
    void _unused;
    const plainArgs = buildInsertsFfmpegArgs(plain);
    expect(plainArgs).toContain('-nostdin');
    expect(plainArgs).not.toContain('pipe:0');
    expect(plainArgs).toContain('aac');
    expect(buildInsertsFilterGraph(plain).graph).not.toContain('layered');
  });

  it('puts no layer in the command when no captions were found', () => {
    const none = buildInsertsFfmpegArgs({
      ...base,
      reinsert: { fps: base.frameRate, captions: null }
    });
    expect(none).not.toContain('pipe:0');
    expect(none).toContain('-nostdin');
    expect(none).toContain('copy');
  });

  it('reads the strip with the graph’s own scale and grid', () => {
    const reader = buildCaptionReaderArgs(base);
    const vf = reader[reader.indexOf('-vf') + 1];
    expect(vf).toBe('scale=1080:1080,fps=59.94005994005994,crop=1080:300:0:700:exact=1');
    expect(reader.slice(-5)).toEqual(['-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1']);
  });

  it('counts the frames under the clips with the edges the overlay uses', () => {
    const fps = base.frameRate;
    expect(laidFrameSpans(base)).toEqual([
      { first: frameAt(1000, fps), last: frameAt(2000, fps) },
      { first: frameAt(5000, fps), last: frameAt(5500, fps) }
    ]);
    const hooked = laidFrameSpans({ ...base, hook: { path: '/h', durationMs: 500, offsetMs: 0 } });
    expect(hooked.at(-1)!.first + 0).toBe(0);
    expect(hooked.at(-1)!.last).toBe(frameAt(500, fps));
  });
});

describe('parse of the reinsert part of a run', () => {
  const grant = {
    ticket: 't'.repeat(32),
    purpose: 'download_range',
    expiresAt: '2027-01-01T00:00:00Z',
    maxRangeBytes: 1024,
    maxUses: 10
  };
  const run = (extra: Record<string, unknown> = {}) => ({
    placements: [
      {
        slotIndex: 0,
        startMs: 1000,
        endMs: 2000,
        folder: 'f',
        kind: 'fill',
        clipKey: 'a',
        clipOffsetMs: 0,
        loop: false,
        reused: false,
        zoom: 'none'
      }
    ],
    clips: [{ key: 'a', transfer: { transferUrl: 'https://x.test/s', grant } }],
    hook: null,
    music: null,
    voiceVolume: 1,
    musicVolume: 0.2,
    crf: 18,
    captionsId: null,
    ...extra
  });

  it('is absent unless sent, and then the options are as they were', () => {
    expect(parseInsertsRunOptions(run())?.reinsert).toBeUndefined();
    expect('reinsert' in parseInsertsRunOptions(run())!).toBe(false);
  });

  it('accepts a rate and a style, or a rate with no captions', () => {
    expect(parseInsertsRunOptions(run({ reinsert: { fps: 59.94, captions } }))?.reinsert).toEqual({
      fps: 59.94,
      captions
    });
    expect(
      parseInsertsRunOptions(run({ reinsert: { fps: 30, captions: null } }))?.reinsert
    ).toEqual({
      fps: 30,
      captions: null
    });
  });

  it('refuses the whole request for a bad rate or a style that does not parse', () => {
    for (const fps of [0, 0.5, 241, NaN, '30', null]) {
      expect(parseInsertsRunOptions(run({ reinsert: { fps, captions: null } }))).toBeNull();
    }
    expect(parseInsertsRunOptions(run({ reinsert: { fps: 30 } }))).toBeNull();
    expect(parseInsertsRunOptions(run({ reinsert: null }))).toBeNull();
    expect(
      parseInsertsRunOptions(run({ reinsert: { fps: 30, captions: { ...captions, kind: 'x' } } }))
    ).toBeNull();
    expect(
      parseInsertsRunOptions(run({ reinsert: { fps: 30, captions: { ...captions, top: -1 } } }))
    ).toBeNull();
  });
});

const media = (extra: Partial<MediaInfo> = {}): MediaInfo =>
  ({
    duration: 20,
    videoDuration: 20,
    width: 1080,
    height: 1080,
    frameRate: 60,
    hasAudio: true,
    ...extra
  }) as MediaInfo;

describe('the delegate of a replaced video', () => {
  const placement = (endMs: number) => ({
    slotIndex: 0,
    startMs: 1000,
    endMs,
    folder: 'f',
    kind: 'fill' as const,
    clipKey: 'a',
    clipOffsetMs: 500,
    loop: false,
    reused: false,
    zoom: 'none' as const
  });
  const options = (reinsert?: { fps: number; captions: BurnedCaptions | null }, endMs = 4000) => ({
    placements: [placement(endMs)],
    clips: [],
    hook: null,
    music: null,
    voiceVolume: 1,
    musicVolume: 0.2,
    crf: 18,
    captionsId: null,
    ...(reinsert ? { reinsert } : {})
  });
  const files = new Map([['a', '/c/a.mp4']]);
  const input = { workspace: '/w', sourceFile: '/v/main.mp4' };
  // The clip is 1.5 s long: 1 s after its offset, for a place of 3 s.
  const probe = async (file: string) =>
    media({ duration: file === '/c/a.mp4' ? 1.5 : 20, frameRate: 30 });

  it('keeps the place whole when the clip is shorter; the clip stands on its last frame', async () => {
    const request = await renderRequest(
      options({ fps: 60, captions: null }),
      files,
      media(),
      input,
      probe
    );
    expect(request.inserts).toHaveLength(1);
    expect(request.inserts[0]).toMatchObject({ startMs: 1000, endMs: 4000 });
    expect(request.frameRate).toBe(60);
    expect(request.reinsert).toEqual({ fps: 60, captions: null });
  });

  it('shortens the place as before without a reinsert', async () => {
    const request = await renderRequest(options(), files, media(), input, probe);
    expect(request.inserts[0]).toMatchObject({ endMs: 2000 });
    expect(request.reinsert).toBeUndefined();
  });

  it('passes the exact rate on, rounding nothing', async () => {
    const fps = 60000 / 1001;
    const request = await renderRequest(
      options({ fps, captions: null }),
      files,
      media({ frameRate: 59.94 }),
      input,
      probe
    );
    expect(request.frameRate).toBe(fps);
  });

  it('takes the grid rate of a variable-rate file, not its average', async () => {
    // A phone's file: 28.7 on average, 30 where it moves.
    const moving = media({ frameRate: 28.703, nominalFrameRate: 30, measuredBodyFrameRate: 30 });
    const request = await renderRequest(
      options({ fps: 30, captions: null }),
      files,
      moving,
      input,
      probe
    );
    expect(request.frameRate).toBe(30);
  });

  it('hands on what is known of the source: its sound codec, and where its first picture is', async () => {
    const request = await renderRequest(
      options({ fps: 30, captions: null }),
      files,
      media({ frameRate: 30, audioCodec: 'pcm_s16le', videoStartTime: 0.0333 }),
      input,
      probe
    );
    expect(request.reinsert).toMatchObject({ audioCodec: 'pcm_s16le', startFrames: 1 });
    // The places are counted from the first picture; the render's clock starts at 0.
    expect(request.inserts[0]).toMatchObject({
      startMs: 1000 + 1000 / 30,
      endMs: 4000 + 1000 / 30
    });
    const early = await renderRequest(
      options({ fps: 30, captions: null }),
      files,
      media({ frameRate: 30, videoStartTime: 0 }),
      input,
      probe
    );
    expect(early.reinsert).toEqual({ fps: 30, captions: null });
    expect(early.inserts[0]).toMatchObject({ startMs: 1000, endMs: 4000 });
  });

  it('refuses a rate more than a hundredth off the measured one', async () => {
    await expect(
      renderRequest(options({ fps: 30, captions: null }), files, media(), input, probe)
    ).rejects.toThrow('INSERTS_OPTIONS_INVALID');
    await expect(
      renderRequest(options({ fps: 60.5, captions: null }), files, media(), input, probe)
    ).resolves.toBeDefined();
  });

  it('refuses a strip that leaves the frame, and a clip with nothing left to show', async () => {
    await expect(
      renderRequest(
        options({ fps: 60, captions: { ...captions, bottom: 1200 } }),
        files,
        media(),
        input,
        probe
      )
    ).rejects.toThrow('INSERTS_OPTIONS_INVALID');
    await expect(
      renderRequest(options({ fps: 60, captions: null }), files, media(), input, async () =>
        media({ duration: 0.4, frameRate: 30 })
      )
    ).rejects.toThrow('INSERTS_CLIP_UNAVAILABLE');
  });
});

/** A reader whose stdout the test feeds by hand. */
function fakeReader() {
  const stdout = new PassThrough();
  let finish!: (value: {
    code: number | null;
    stderr: string;
    spawnErrorCode: string | null;
  }) => void;
  const done = new Promise<{ code: number | null; stderr: string; spawnErrorCode: string | null }>(
    resolve => (finish = resolve)
  );
  const kill = vi.fn(() => {
    stdout.destroy();
    finish({ code: null, stderr: '', spawnErrorCode: null });
  });
  const reader: CaptionReader = { stdout, kill, done };
  return {
    reader,
    stdout,
    kill,
    end: (code = 0, stderr = '') => {
      stdout.end();
      finish({ code, stderr, spawnErrorCode: null });
    }
  };
}

/** A sink that holds what it is given until `release` is called, as a slow encoder would. */
function slowSink(highWaterMark: number) {
  const written: Buffer[] = [];
  let pending: (() => void) | null = null;
  const sink = new Writable({
    highWaterMark,
    write(chunk: Buffer, _enc, callback) {
      written.push(chunk);
      pending = callback;
    }
  });
  return {
    sink,
    written,
    release: () => {
      const callback = pending;
      pending = null;
      callback?.();
    }
  };
}

describe('the caption pump', () => {
  const width = 2;
  const height = 2;
  const band = width * height * 3;
  const layerBytes = width * height * 4;
  const frameOf = (value: number) => Buffer.alloc(band, value);
  const layer = (strip: Uint8Array, out: Uint8ClampedArray) => out.fill(strip[0]!);

  it('writes one picture per frame: the layer under a clip, clear elsewhere, then ends', async () => {
    const { reader, stdout, end } = fakeReader();
    const chunks: Buffer[] = [];
    const sink = new Writable({
      write(chunk: Buffer, _e, cb) {
        chunks.push(chunk);
        cb();
      }
    });
    const ended = new Promise(resolve => sink.on('finish', resolve));
    const pumped = pumpCaptionLayers(reader, sink, {
      width,
      height,
      covered: n => n === 1 || n === 2,
      layer
    });
    // Frames arrive cut into odd pieces, as a pipe delivers them.
    const all = Buffer.concat([frameOf(10), frameOf(20), frameOf(30), frameOf(40)]);
    stdout.write(all.subarray(0, 5));
    stdout.write(all.subarray(5, 30));
    stdout.write(all.subarray(30));
    end();
    await pumped;
    await ended;
    const pictures = Buffer.concat(chunks);
    expect(pictures.length).toBe(4 * layerBytes);
    const at = (n: number) => pictures.subarray(n * layerBytes, (n + 1) * layerBytes);
    expect(at(0).every(b => b === 0)).toBe(true);
    expect(at(1).every(b => b === 20)).toBe(true);
    expect(at(2).every(b => b === 30)).toBe(true);
    expect(at(3).every(b => b === 0)).toBe(true);
  });

  it('stops reading while the encoder has not taken what was written', async () => {
    const { reader, stdout, end } = fakeReader();
    const { sink, written, release } = slowSink(layerBytes);
    const pumped = pumpCaptionLayers(reader, sink, { width, height, covered: () => false, layer });
    for (let i = 0; i < 6; i++) stdout.write(frameOf(i));
    await new Promise(resolve => setTimeout(resolve, 30));
    // One picture is held by the sink and one waits for it: no more were taken from the reader.
    expect(written.length).toBeLessThanOrEqual(2);
    const before = written.length;
    for (let i = 0; i < 6; i++) {
      release();
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    expect(written.length).toBeGreaterThan(before);
    end();
    for (let i = 0; i < 10; i++) {
      release();
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    await pumped;
    expect(written).toHaveLength(6);
  });

  it('fails, and stops the reader, when the reader ends with an error', async () => {
    const { reader, stdout, end, kill } = fakeReader();
    const sink = new Writable({ write: (_c, _e, cb) => cb() });
    const pumped = pumpCaptionLayers(reader, sink, { width, height, covered: () => false, layer });
    stdout.write(frameOf(1));
    end(1, 'boom');
    await expect(pumped).rejects.toThrow(/boom/u);
    expect(kill).toHaveBeenCalled();
    expect(sink.writableEnded).toBe(false);
  });

  it('stops the reader and settles when cancelled while waiting for the encoder', async () => {
    const { reader, stdout, kill } = fakeReader();
    const { sink } = slowSink(1);
    const stop = new AbortController();
    const pumped = pumpCaptionLayers(reader, sink, {
      width,
      height,
      covered: () => false,
      layer,
      signal: stop.signal
    });
    stdout.write(Buffer.concat([frameOf(1), frameOf(2), frameOf(3)]));
    await new Promise(resolve => setTimeout(resolve, 20));
    stop.abort();
    await expect(pumped).rejects.toThrow(/cancel/u);
    expect(kill).toHaveBeenCalled();
  });

  it('fails when the encoder closes its input early', async () => {
    const { reader, stdout, kill } = fakeReader();
    const { sink } = slowSink(1);
    const pumped = pumpCaptionLayers(reader, sink, { width, height, covered: () => false, layer });
    stdout.write(Buffer.concat([frameOf(1), frameOf(2)]));
    await new Promise(resolve => setTimeout(resolve, 10));
    sink.destroy(new Error('EPIPE'));
    await expect(pumped).rejects.toThrow();
    expect(kill).toHaveBeenCalled();
  });
});

describe('runTool with a stdin writer', () => {
  it('gives the child its input and returns its output', async () => {
    const result = await runTool(process.execPath, ['-e', 'process.stdin.pipe(process.stdout)'], {
      stdin: stream => {
        stream.end('hello');
      }
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toBe('hello');
  });

  it('stops the child when the writer fails', async () => {
    const result = await runTool(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      killAfterMs: 500,
      stdin: () => Promise.reject(new Error('writer failed'))
    });
    expect(result.code).not.toBe(0);
    expect(result.cancelled).toBe(false);
  });

  it('does not touch stdin without a writer', async () => {
    const result = await runTool(process.execPath, ['-e', 'process.stdout.write("ok")']);
    expect(result).toMatchObject({ code: 0, stdout: 'ok' });
  });
});
