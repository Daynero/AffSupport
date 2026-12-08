import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { SourceProfile, StitchScreenSegmentPlan } from '@video-compressor/shared';
import { buildScreenStillArgs } from '../apps/agent/src/ffmpeg/stitch-presets.js';
import { ffmpegPath } from '../apps/agent/src/ffmpeg/tools.js';
import { imageOrientation } from '../apps/agent/src/stitcher/exif.js';
import { FittedFrameCache, type FitStep } from '../apps/agent/src/stitcher/fitted-frames.js';
import { runTool, toolSucceeded } from '../apps/agent/src/stitcher/run.js';
import { buildScreenSegment } from '../apps/agent/src/stitcher/segments.js';
import { describeRequiring } from './support/requires.js';
import { removeTemporaryDirectory } from './support/temp-dir.js';
import { ffmpegBinaries } from './support/toolchain.js';

/*
 * The fitted picture of a screen is kept between runs. The promise is that nothing about a
 * result changes: a frame taken from the cache is the frame the tool would have written, a
 * screen built from it is the screen built without it byte for byte, and whatever the cache
 * cannot name, read or write is fitted the way it always was.
 */

const roots: string[] = [];
async function root(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'soty-fitted-frames-'));
  roots.push(directory);
  return directory;
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map(directory => removeTemporaryDirectory(directory)));
});

const sha256 = async (file: string) =>
  createHash('sha256')
    .update(await readFile(file))
    .digest('hex');

const stillArgs = (picture: string, frame: string, fit = 'cover') => [
  '-y',
  '-i',
  picture,
  '-vf',
  `scale=1080:1080:${fit}`,
  '-f',
  'rawvideo',
  frame
];

async function picture(directory: string, name: string, bytes: string): Promise<string> {
  const file = path.join(directory, name);
  await writeFile(file, bytes);
  return file;
}

/** A fit that writes `bytes` and counts how often it was asked to. */
function fitting(destination: string, bytes: string, step: FitStep = 'ok') {
  const fit = Object.assign(
    async (): Promise<FitStep> => {
      fit.calls += 1;
      if (step === 'ok') await writeFile(destination, bytes);
      return step;
    },
    { calls: 0 }
  );
  return fit;
}

describe('the name of a fitted frame', () => {
  it('is the picture, the tool and the arguments — not where a run happens to work', async () => {
    const directory = await root();
    const cache = new FittedFrameCache({ root: directory, tool: async () => 'tool-1' });
    const one = await picture(directory, 'one.png', 'picture-a');
    const copy = await picture(directory, 'copy-of-one.png', 'picture-a');
    const other = await picture(directory, 'other.png', 'picture-b');
    const frame = path.join(directory, 'run-1', 'outro-v-frame.raw');
    const elsewhere = path.join(directory, 'run-2', 'intro-v-frame.raw');

    const key = await cache.keyFor(one, stillArgs(one, frame), frame);
    expect(key).toMatch(/^[0-9a-f]{64}$/u);
    expect(await cache.keyFor(copy, stillArgs(copy, elsewhere), elsewhere)).toBe(key);

    expect(await cache.keyFor(other, stillArgs(other, frame), frame)).not.toBe(key);
    expect(await cache.keyFor(one, stillArgs(one, frame, 'contain'), frame)).not.toBe(key);
    expect(await cache.keyFor(one, [...stillArgs(one, frame), '-threads', '2'], frame)).not.toBe(
      key
    );
    const newer = new FittedFrameCache({ root: directory, tool: async () => 'tool-2' });
    expect(await newer.keyFor(one, stillArgs(one, frame), frame)).not.toBe(key);
  });

  it('is nothing when the tool or the picture cannot be told apart from another', async () => {
    const directory = await root();
    const one = await picture(directory, 'one.png', 'picture-a');
    const frame = path.join(directory, 'frame.raw');
    const cache = new FittedFrameCache({ root: directory, tool: async () => 'tool-1' });

    const unnamed = new FittedFrameCache({ root: directory, tool: async () => null });
    expect(await unnamed.keyFor(one, stillArgs(one, frame), frame)).toBeNull();
    const absent = path.join(directory, 'absent.png');
    expect(await cache.keyFor(absent, stillArgs(absent, frame), frame)).toBeNull();
    // Arguments that do not read this picture or write this frame are not this frame's.
    expect(await cache.keyFor(one, stillArgs('elsewhere.png', frame), frame)).toBeNull();
    expect(await cache.keyFor(one, stillArgs(one, 'elsewhere.raw'), frame)).toBeNull();
    const failing = new FittedFrameCache({
      root: directory,
      tool: async () => {
        throw new Error('no tool');
      }
    });
    expect(await failing.keyFor(one, stillArgs(one, frame), frame)).toBeNull();
  });

  it('is nothing for a tool found on the PATH, whose build cannot be read', async () => {
    const directory = await root();
    const one = await picture(directory, 'one.png', 'picture-a');
    const frame = path.join(directory, 'frame.raw');
    const cache = new FittedFrameCache({ root: directory });
    const key = await cache.keyFor(one, stillArgs(one, frame), frame);
    expect(key === null).toBe(!path.isAbsolute(ffmpegPath));
  });
});

describe('a fitted frame kept between runs', () => {
  it('is fitted once and copied the next time', async () => {
    const directory = await root();
    const cache = new FittedFrameCache({ root: directory });
    const first = path.join(directory, 'first.raw');
    const second = path.join(directory, 'second.raw');
    const fitFirst = fitting(first, 'fitted-frame');
    const fitSecond = fitting(second, 'never-written');

    expect(await cache.frame('a'.repeat(64), first, fitFirst)).toBe('ok');
    expect(await cache.frame('a'.repeat(64), second, fitSecond)).toBe('ok');

    expect(fitFirst.calls).toBe(1);
    expect(fitSecond.calls).toBe(0);
    expect(await readFile(second, 'utf8')).toBe('fitted-frame');
    // Another instance over the same directory — the next start of the agent — finds it too.
    const third = path.join(directory, 'third.raw');
    const fitThird = fitting(third, 'never-written');
    expect(
      await new FittedFrameCache({ root: directory }).frame('a'.repeat(64), third, fitThird)
    ).toBe('ok');
    expect(fitThird.calls).toBe(0);
    expect(await readFile(third, 'utf8')).toBe('fitted-frame');
  });

  it('fits a frame without a name every time and keeps none of it', async () => {
    const directory = await root();
    const cache = new FittedFrameCache({ root: directory });
    const frame = path.join(directory, 'frame.raw');
    const fit = fitting(frame, 'fitted-frame');

    expect(await cache.frame(null, frame, fit)).toBe('ok');
    expect(await cache.frame(null, frame, fit)).toBe('ok');

    expect(fit.calls).toBe(2);
    expect(await readdir(directory)).toEqual(['frame.raw']);
  });

  it('fits one frame for the runs that ask for it at the same moment', async () => {
    const directory = await root();
    const cache = new FittedFrameCache({ root: directory });
    let calls = 0;
    const ask = (name: string) => {
      const destination = path.join(directory, name);
      return cache.frame('b'.repeat(64), destination, async () => {
        calls += 1;
        await new Promise(resolve => setTimeout(resolve, 40));
        await writeFile(destination, `fitted-by-${name}`);
        return 'ok';
      });
    };

    expect(await Promise.all([ask('one.raw'), ask('two.raw'), ask('three.raw')])).toEqual([
      'ok',
      'ok',
      'ok'
    ]);

    expect(calls).toBe(1);
    const frames = await Promise.all(
      ['one.raw', 'two.raw', 'three.raw'].map(name => readFile(path.join(directory, name), 'utf8'))
    );
    expect(new Set(frames).size).toBe(1);
  });

  it('keeps nothing of a fit that failed or was cancelled, and fits again', async () => {
    const directory = await root();
    const cache = new FittedFrameCache({ root: directory });
    const frame = path.join(directory, 'frame.raw');

    expect(await cache.frame('c'.repeat(64), frame, fitting(frame, '', 'failed'))).toBe('failed');
    expect(await cache.frame('c'.repeat(64), frame, fitting(frame, '', 'cancelled'))).toBe(
      'cancelled'
    );
    const fit = fitting(frame, 'fitted-frame');
    expect(await cache.frame('c'.repeat(64), frame, fit)).toBe('ok');
    expect(fit.calls).toBe(1);
  });

  it('lets a run that waited for a failed fit make its own', async () => {
    const directory = await root();
    const cache = new FittedFrameCache({ root: directory });
    const failed = cache.frame('d'.repeat(64), path.join(directory, 'one.raw'), async () => {
      await new Promise(resolve => setTimeout(resolve, 40));
      return 'failed';
    });
    const second = path.join(directory, 'two.raw');
    const fit = fitting(second, 'fitted-frame');
    const waited = cache.frame('d'.repeat(64), second, fit);

    expect(await failed).toBe('failed');
    expect(await waited).toBe('ok');
    expect(fit.calls).toBe(1);
  });

  it('does not wait for ever for a fit that hangs: it fits its own', async () => {
    const directory = await root();
    const cache = new FittedFrameCache({ root: directory, waitMs: 30 });
    let release: (step: FitStep) => void = () => undefined;
    const hung = cache.frame(
      'a'.repeat(64),
      path.join(directory, 'hung.raw'),
      () =>
        new Promise<FitStep>(resolve => {
          release = resolve;
        })
    );
    const frame = path.join(directory, 'frame.raw');
    const fit = fitting(frame, 'fitted-frame');

    expect(await cache.frame('a'.repeat(64), frame, fit)).toBe('ok');

    expect(fit.calls).toBe(1);
    expect(await readFile(frame, 'utf8')).toBe('fitted-frame');
    release('cancelled');
    expect(await hung).toBe('cancelled');
    // The frame the second run fitted is kept: the next run copies it.
    const next = path.join(directory, 'next.raw');
    const never = fitting(next, 'never-written');
    expect(await cache.frame('a'.repeat(64), next, never)).toBe('ok');
    expect(never.calls).toBe(0);
  });

  it('never takes a file that is not the frame it kept, and fits it again', async () => {
    const directory = await root();
    const kept = path.join(directory, 'stitcher', 'frames');
    const key = 'e'.repeat(64);
    const file = path.join(kept, `${key}.raw`);
    const cache = new FittedFrameCache({ root: directory });
    const first = path.join(directory, 'first.raw');
    expect(await cache.frame(key, first, fitting(first, 'fitted-frame'))).toBe('ok');
    const whole = await readFile(file);
    // What a disk can leave behind: nothing, the right length full of zeroes, one byte turned,
    // the end cut off, and a file with no digest at all.
    const damaged = [
      Buffer.alloc(0),
      Buffer.alloc(whole.length),
      Buffer.concat([Buffer.from('F'), whole.subarray(1)]),
      whole.subarray(0, whole.length - 1),
      Buffer.from('fitted-frame')
    ];
    for (const [index, bytes] of damaged.entries()) {
      await writeFile(file, bytes);
      const frame = path.join(directory, `again-${index}.raw`);
      const fit = fitting(frame, 'fitted-frame');

      expect(await cache.frame(key, frame, fit)).toBe('ok');

      expect(fit.calls).toBe(1);
      expect(await readFile(frame, 'utf8')).toBe('fitted-frame');
      // And what is kept afterwards is whole again.
      expect((await readFile(file)).equals(whole)).toBe(true);
    }
    const taken = path.join(directory, 'taken.raw');
    const fit = fitting(taken, 'never-written');
    expect(await cache.frame(key, taken, fit)).toBe('ok');
    expect(fit.calls).toBe(0);
    expect(await readFile(taken, 'utf8')).toBe('fitted-frame');
  });

  it('keeps nothing of a fit that wrote an empty frame', async () => {
    const directory = await root();
    const cache = new FittedFrameCache({ root: directory });
    const frame = path.join(directory, 'frame.raw');

    expect(await cache.frame('9'.repeat(64), frame, fitting(frame, ''))).toBe('ok');

    const fit = fitting(frame, 'fitted-frame');
    expect(await cache.frame('9'.repeat(64), frame, fit)).toBe('ok');
    expect(fit.calls).toBe(1);
  });

  it('still fits when it has nowhere to keep the frame', async () => {
    const directory = await root();
    // The place the frames would go is a file: nothing can be kept or taken.
    await writeFile(path.join(directory, 'stitcher'), 'in the way');
    const cache = new FittedFrameCache({ root: directory });
    const frame = path.join(directory, 'frame.raw');
    const fit = fitting(frame, 'fitted-frame');

    expect(await cache.frame('f'.repeat(64), frame, fit)).toBe('ok');
    expect(await cache.frame('f'.repeat(64), frame, fit)).toBe('ok');

    expect(fit.calls).toBe(2);
    expect(await readFile(frame, 'utf8')).toBe('fitted-frame');
  });

  it('clears away what a crash left half written, and nothing that is being written', async () => {
    const directory = await root();
    const kept = path.join(directory, 'stitcher', 'frames');
    await mkdir(kept, { recursive: true });
    const abandoned = path.join(kept, `${'7'.repeat(64)}.left-behind.partial`);
    const live = path.join(kept, `${'7'.repeat(64)}.being-written.partial`);
    await writeFile(abandoned, 'half a frame');
    await writeFile(live, 'half a frame');
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
    await utimes(abandoned, yesterday, yesterday);
    const cache = new FittedFrameCache({ root: directory });
    const frame = path.join(directory, 'frame.raw');

    expect(await cache.frame('8'.repeat(64), frame, fitting(frame, 'fitted-frame'))).toBe('ok');

    expect((await readdir(kept)).sort()).toEqual(
      [`${'7'.repeat(64)}.being-written.partial`, `${'8'.repeat(64)}.raw`].sort()
    );
  });

  it('drops the frames used longest ago once it holds more than its share', async () => {
    const directory = await root();
    // A kept frame of ten bytes is forty-two with its digest: room for three, not for four.
    const cache = new FittedFrameCache({ root: directory, maxBytes: 130 });
    const kept = path.join(directory, 'stitcher', 'frames');
    const keys = ['1', '2', '3'].map(digit => digit.repeat(64));
    for (const [index, key] of keys.entries()) {
      const frame = path.join(directory, `${index}.raw`);
      expect(await cache.frame(key, frame, fitting(frame, '0123456789'))).toBe('ok');
      // Each a minute older than the next, whatever the clock's resolution.
      const usedAt = new Date(Date.now() - (keys.length - index) * 60_000);
      await utimes(path.join(kept, `${key}.raw`), usedAt, usedAt);
    }
    // Taking the oldest makes it the most recently used…
    const again = path.join(directory, 'again.raw');
    expect(await cache.frame(keys[0]!, again, fitting(again, 'never-written'))).toBe('ok');
    // …so the fourth frame pushes out the second, not the first.
    const fourth = path.join(directory, 'fourth.raw');
    expect(await cache.frame('4'.repeat(64), fourth, fitting(fourth, '0123456789'))).toBe('ok');

    expect((await readdir(kept)).sort()).toEqual([
      `${keys[0]}.raw`,
      `${keys[2]}.raw`,
      `${'4'.repeat(64)}.raw`
    ]);
  });
});

const profile = {
  path: '/unused',
  sizeBytes: 1,
  modifiedAtMs: 0,
  container: 'mov,mp4,m4a,3gp,3g2,mj2',
  videoCodec: 'h264',
  profile: 'High',
  level: 40,
  width: 1280,
  height: 720,
  pixelFormat: 'yuv420p',
  colorRange: 'tv',
  frameRate: 30,
  variableFrameRate: false,
  videoTimescale: 15360,
  durationSeconds: 60,
  hasAudio: false,
  audioCodec: null,
  audioSampleRate: null,
  audioChannels: null,
  audioBitrateKbps: null,
  keyframeTimes: [0]
} as SourceProfile;

const screen = {
  frameRate: 30,
  durationSeconds: 4,
  frames: 120,
  aacFrames: 0
} as unknown as StitchScreenSegmentPlan;

let media = '';
let photo = '';

describeRequiring(ffmpegBinaries, 'a screen built from a kept frame', () => {
  beforeAll(async () => {
    media = await mkdtemp(path.join(os.tmpdir(), 'soty-fitted-frames-media-'));
    photo = path.join(media, 'photo.jpg');
    const made = await runTool(
      ffmpegPath,
      [
        ...['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi'],
        ...['-i', 'testsrc2=size=2400x1800:rate=1', '-frames:v', '1', '-q:v', '3', photo]
      ],
      {}
    );
    if (!toolSucceeded(made)) throw new Error(made.stderr);
  }, 60_000);
  afterAll(async () => {
    await removeTemporaryDirectory(media);
  });

  for (const fitMode of ['cover', 'contain'] as const) {
    it(`is the screen built without it, byte for byte (${fitMode})`, async () => {
      const directory = await root();
      const cache = new FittedFrameCache({ root: directory, tool: async () => 'this-build' });
      let children = 0;
      const build = async (name: string, frames: FittedFrameCache | null) => {
        const workDir = path.join(directory, name);
        await mkdir(workDir);
        const before = children;
        const built = await buildScreenSegment({
          imagePath: photo,
          profile,
          screen,
          fitMode,
          workDir,
          name: 'outro',
          silenceBankPath: null,
          frames,
          onChild: () => {
            children += 1;
          }
        });
        if (!built.ok) throw new Error(built.error);
        return { digest: await sha256(built.path), tools: children - before };
      };

      const plain = await build('plain', null);
      const cold = await build('cold', cache);
      const warm = await build('warm', cache);

      expect(cold.digest).toBe(plain.digest);
      expect(warm.digest).toBe(plain.digest);
      // The warm run is the same run less one tool: the fit.
      expect(cold.tools).toBe(plain.tools);
      expect(warm.tools).toBe(plain.tools - 1);

      // And what is kept is the frame the tool writes from this picture with these arguments.
      expect(await readdir(path.join(directory, 'stitcher', 'frames'))).toHaveLength(1);
      const fresh = path.join(directory, 'fresh.raw');
      const args = buildScreenStillArgs({
        imagePath: photo,
        output: path.join(directory, 'unused.mp4'),
        profile,
        screen,
        fitMode,
        threads: undefined,
        orientation: await imageOrientation(photo),
        frameOutput: fresh
      });
      expect(toolSucceeded(await runTool(ffmpegPath, args, {}))).toBe(true);
      const taken = path.join(directory, 'taken.raw');
      const never = fitting(taken, 'never-written');
      expect(await cache.frame(await cache.keyFor(photo, args, fresh), taken, never)).toBe('ok');
      expect(never.calls).toBe(0);
      expect(await sha256(taken)).toBe(await sha256(fresh));
    }, 120_000);
  }

  it('keeps a frame for each way of fitting the same picture', async () => {
    const directory = await root();
    const cache = new FittedFrameCache({ root: directory, tool: async () => 'this-build' });
    for (const fitMode of ['cover', 'contain'] as const) {
      const workDir = path.join(directory, fitMode);
      await mkdir(workDir);
      const built = await buildScreenSegment({
        imagePath: photo,
        profile,
        screen,
        fitMode,
        workDir,
        name: 'intro',
        silenceBankPath: null,
        frames: cache
      });
      expect(built.ok).toBe(true);
    }
    expect(await readdir(path.join(directory, 'stitcher', 'frames'))).toHaveLength(2);
  }, 120_000);
});
