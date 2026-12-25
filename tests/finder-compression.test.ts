import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CRF, type AgentSettings } from '../packages/shared/src/types.js';
import type { MediaInfo } from '../apps/agent/src/ffmpeg/tools.js';
import { buildFfmpegArgs } from '../apps/agent/src/ffmpeg/presets.js';
import { optimalSettings } from './helpers.js';
import { waitFor } from './support/wait.js';
import { removeTemporaryDirectory } from './support/temp-dir.js';

/**
 * "Compress" and "Compress and trim" from the file manager's context menu.
 *
 * The encoder and the static-edge scan are replaced: what is under test is what the queue
 * asks them for — which settings, which output name, which window — not FFmpeg itself.
 */
const encodes = vi.hoisted(
  () =>
    [] as {
      input: string;
      output: string;
      settings: unknown;
      embedding: unknown;
      window: unknown;
      onChild: unknown;
    }[]
);
const detect = vi.hoisted(() => vi.fn());
/** Set to hold the next encode open until it resolves. */
const hold = vi.hoisted(() => ({ next: null as Promise<void> | null }));

vi.mock('../apps/agent/src/ffmpeg/encoder.js', async importOriginal => {
  const original = await importOriginal<typeof import('../apps/agent/src/ffmpeg/encoder.js')>();
  const { writeFile: write } = await import('node:fs/promises');
  return {
    ...original,
    encodeVideo: (
      input: string,
      output: string,
      _duration: number | null,
      settings: unknown,
      _transcodeAudio: boolean,
      _onProgress: unknown,
      embedding: unknown,
      _governor: unknown,
      onChild: unknown,
      _sourceFrameRate: unknown,
      window: unknown
    ) => {
      encodes.push({ input, output, settings, embedding, window: window ?? null, onChild });
      const wait = hold.next ?? Promise.resolve();
      hold.next = null;
      return {
        child: { pid: 1, kill: () => true, once: () => {} },
        done: wait
          .then(() => write(output, 'encoded'))
          .then(() => ({
            code: 0,
            stderr: '',
            cancelled: false,
            spawnErrorCode: null
          }))
      };
    }
  };
});

vi.mock('../apps/agent/src/images/static-edges.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../apps/agent/src/images/static-edges.js')>()),
  detectStaticEdgeTrims: detect
}));

const { JobQueue, FINDER_TRIMMED_SUFFIX } = await import('../apps/agent/src/queue/queue.js');
const { pathGrants } = await import('../apps/agent/src/files/path-grants.js');

const media: MediaInfo = {
  duration: 10,
  videoDuration: 10,
  width: 1920,
  height: 1080,
  frameRate: 60,
  nominalFrameRate: 60,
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

/** Everything the person could have changed on the compressor screen, changed. */
function customSettings(chosen: string): AgentSettings {
  return {
    ...optimalSettings,
    mode: 'custom',
    crf: 35,
    frameRate: 30,
    resolutionLimit: 720,
    outputMode: 'chosen-folder',
    outputFolder: chosen,
    outputSuffix: '_small'
  };
}

let directory = '';

beforeEach(async () => {
  encodes.length = 0;
  hold.next = null;
  detect.mockReset();
  directory = await mkdtemp(path.join(os.tmpdir(), 'finder-compression-'));
});

afterEach(async () => {
  if (directory) await removeTemporaryDirectory(directory);
  directory = '';
});

async function source(name: string) {
  const file = path.join(directory, name);
  await writeFile(file, 'source');
  return file;
}

function queueWith(settings: AgentSettings) {
  return new JobQueue(
    { ffmpeg: true, ffprobe: true },
    () => {},
    [],
    settings,
    null,
    undefined,
    Math.random,
    { probeMedia: async () => ({ ...media }) }
  );
}

async function drained(queue: InstanceType<typeof JobQueue>) {
  await waitFor(() => !queue.state().running, { describe: 'the queue to go idle' });
}

describe('compressing from the file manager', () => {
  it('runs the optimal profile beside the original whatever the person set, and leaves their settings alone', async () => {
    const chosen = path.join(directory, 'chosen');
    await mkdir(chosen);
    const settings = customSettings(chosen);
    const queue = queueWith(settings);
    const input = await source('clip.mov');

    const { jobs, rejected } = await queue.addFinderCompressions([input], {
      trimStaticEdges: false
    });

    expect(jobs).toHaveLength(1);
    expect(rejected).toEqual([]);
    expect(jobs[0]).toMatchObject({
      origin: 'finder',
      inputPath: input,
      outputPath: path.join(directory, 'clip_compressed.mp4'),
      encoding: {
        mode: 'optimal',
        crf: DEFAULT_CRF,
        frameRate: null,
        resolutionLimit: null,
        stripMetadata: true,
        rateControl: 'crf'
      },
      imageEmbedding: null
    });
    // Started by the same call: Finder has no Compress button to press afterwards.
    expect(['queued', 'processing']).toContain(jobs[0].status);
    expect(jobs[0].sourceTrim).toBeUndefined();
    await drained(queue);

    const [done] = queue.state().jobs;
    expect(done.status).toBe('completed');
    expect(done.outputPath).toBe(path.join(directory, 'clip_compressed.mp4'));
    expect(encodes).toHaveLength(1);
    expect(encodes[0]).toMatchObject({ embedding: undefined, window: null });
    expect(detect).not.toHaveBeenCalled();
    // The person's own settings are exactly what they were.
    expect(queue.state().settings).toEqual(settings);
  });

  it('keeps a Finder job on its own settings when the person changes theirs', async () => {
    const queue = queueWith({ ...optimalSettings });
    const input = await source('clip.mov');
    const {
      jobs: [job]
    } = await queue.addFinderCompressions([input], { trimStaticEdges: false });
    await drained(queue);

    const chosen = path.join(directory, 'chosen');
    await mkdir(chosen);
    await queue.updateSettings(customSettings(chosen));
    await queue.repeat(job.id);
    await drained(queue);

    const [again] = queue.state().jobs;
    expect(again.status).toBe('completed');
    expect(again.encoding).toMatchObject({ mode: 'optimal', crf: DEFAULT_CRF });
    // Beside the original, with the collision counter against the first result.
    expect(again.outputPath).toBe(path.join(directory, 'clip_compressed_2.mp4'));
  });

  it('names results with the compressor collision rule for both actions', async () => {
    const queue = queueWith(customSettings(directory));
    const input = await source('clip.mp4');
    await writeFile(path.join(directory, 'clip_compressed.mp4'), 'taken');
    await writeFile(path.join(directory, `clip${FINDER_TRIMMED_SUFFIX}.mp4`), 'taken');
    detect.mockResolvedValue({ startSeconds: 0, endSeconds: 0 });

    const {
      jobs: [plain]
    } = await queue.addFinderCompressions([input], { trimStaticEdges: false });
    await drained(queue);
    const {
      jobs: [trimmed]
    } = await queue.addFinderCompressions([input], { trimStaticEdges: true });
    await drained(queue);
    const {
      jobs: [third]
    } = await queue.addFinderCompressions([input], { trimStaticEdges: true });
    await drained(queue);

    expect(path.basename(plain.outputPath)).toBe('clip_compressed_2.mp4');
    expect(path.basename(trimmed.outputPath)).toBe('clip_trimmed_compressed_2.mp4');
    expect(path.basename(third.outputPath)).toBe('clip_trimmed_compressed_3.mp4');
    expect(queue.state().jobs.map(job => job.status)).toEqual([
      'completed',
      'completed',
      'completed'
    ]);
  });

  it('kills an FFmpeg pass that only starts after the job was stopped', async () => {
    let release = () => {};
    hold.next = new Promise<void>(resolve => {
      release = resolve;
    });
    const queue = queueWith({ ...optimalSettings });
    const {
      jobs: [job]
    } = await queue.addFinderCompressions([await source('clip.mov')], { trimStaticEdges: false });
    await waitFor(() => encodes.length === 1, { describe: 'the encode to start' });

    expect(await queue.cancel(job.id)).toBe(true);
    // A held final image is built in several passes; the next one reports itself late.
    const late = { kill: vi.fn(() => true) };
    (encodes[0].onChild as (child: unknown) => void)(late);

    expect(late.kill).toHaveBeenCalledWith('SIGTERM');
    release();
    await drained(queue);
    expect(queue.state().jobs[0].status).toBe('cancelled');
  });

  it('cuts the static edges without embedding anything', async () => {
    const queue = queueWith({ ...optimalSettings });
    const input = await source('clip.mov');
    detect.mockResolvedValue({ startSeconds: 1.5, endSeconds: 2 });

    const {
      jobs: [job]
    } = await queue.addFinderCompressions([input], { trimStaticEdges: true });
    expect(job.sourceTrim).toEqual({ startSeconds: 0, endSeconds: 0 });
    expect(job.imageEmbedding).toBeNull();
    await drained(queue);

    const [done] = queue.state().jobs;
    expect(done.status).toBe('completed');
    expect(done.imageEmbedding).toBeNull();
    expect(done.sourceTrim).toEqual({ startSeconds: 1.5, endSeconds: 2 });
    expect(detect).toHaveBeenCalledTimes(1);
    expect(detect.mock.calls[0][0]).toBe(input);
    expect(encodes).toHaveLength(1);
    expect(encodes[0]).toMatchObject({
      output: path.join(directory, 'clip_trimmed_compressed.mp4'),
      embedding: undefined,
      window: { startSeconds: 1.5, durationSeconds: 6.5 }
    });
  });

  it('compresses a source that is still from end to end whole instead of failing it', async () => {
    const queue = queueWith({ ...optimalSettings });
    const input = await source('still.mov');
    detect.mockResolvedValue({ startSeconds: 6, endSeconds: 4 });

    await queue.addFinderCompressions([input], { trimStaticEdges: true });
    await drained(queue);

    expect(queue.state().jobs[0].status).toBe('completed');
    expect(encodes[0].window).toBeNull();
  });

  it('joins a batch that is already running instead of being refused', async () => {
    const queue = queueWith({ ...optimalSettings });
    const first = await source('first.mov');
    const second = await source('second.mov');
    let finishFirst = () => {};
    hold.next = new Promise<void>(resolve => {
      finishFirst = resolve;
    });
    await queue.add([first]);
    expect(await queue.start([queue.state().jobs[0].id])).toBe(true);
    const batchId = queue.state().batch?.id;

    const {
      jobs: [joined]
    } = await queue.addFinderCompressions([second], { trimStaticEdges: false });

    expect(joined.status).toBe('queued');
    expect(joined.batchId).toBe(batchId);
    finishFirst();
    await drained(queue);
    expect(queue.state().jobs.map(job => job.status)).toEqual(['completed', 'completed']);
    expect(queue.state().batch?.jobIds).toHaveLength(2);
  });

  it('refuses before adding anything while an update is pending', async () => {
    const queue = queueWith({ ...optimalSettings });
    queue.holdNewTasksForNativeUpdate(true);
    const input = await source('clip.mov');

    await expect(queue.addFinderCompressions([input], { trimStaticEdges: false })).rejects.toThrow(
      'UPDATE_PENDING'
    );
    expect(queue.state().jobs).toHaveLength(0);
  });

  it('names every path it took no job for, with the reason, and keeps the rest', async () => {
    const queue = queueWith({ ...optimalSettings });
    const video = await source('clip.mov');
    const text = await source('notes.txt');
    const missing = path.join(directory, 'gone.mov');

    const { jobs, rejected } = await queue.addFinderCompressions([text, video, video, missing], {
      trimStaticEdges: false
    });

    expect(jobs.map(job => job.inputPath)).toEqual([video]);
    expect(rejected).toEqual([
      { inputPath: text, code: 'UNSUPPORTED_FORMAT', message: expect.any(String) },
      { inputPath: missing, code: 'INACCESSIBLE', message: expect.any(String) }
    ]);
    await drained(queue);
  });

  it('reports a path the grant ledger refuses instead of dropping it', async () => {
    const queue = queueWith({ ...optimalSettings });
    const video = await source('clip.mov');
    const mint = vi.spyOn(pathGrants, 'mint').mockReturnValue(null);
    const check = vi.spyOn(pathGrants, 'check').mockReturnValue(false);
    try {
      const { jobs, rejected } = await queue.addFinderCompressions([video], {
        trimStaticEdges: false
      });
      expect(jobs).toEqual([]);
      expect(rejected).toEqual([
        { inputPath: video, code: 'PATH_NOT_GRANTED', message: expect.any(String) }
      ]);
      expect(queue.state().jobs).toHaveLength(0);
    } finally {
      mint.mockRestore();
      check.mockRestore();
    }
  });

  it('lists its Finder jobs, and only those', async () => {
    const queue = queueWith({ ...optimalSettings });
    await queue.add([await source('window.mov')]);
    const {
      jobs: [finder]
    } = await queue.addFinderCompressions([await source('finder.mov')], {
      trimStaticEdges: false
    });

    expect(queue.finderJobs().map(job => job.id)).toEqual([finder.id]);
    await drained(queue);
  });

  it('leaves a job from the compressor screen without the Finder fields', async () => {
    const queue = queueWith({ ...optimalSettings });
    await queue.add([await source('clip.mov')]);

    const [job] = queue.state().jobs;
    expect('origin' in job).toBe(false);
    expect('sourceTrim' in job).toBe(false);
  });
});

describe('the plain encode window', () => {
  it('reads only the window, and adds nothing without one', () => {
    const settings = {
      mode: 'optimal',
      stripMetadata: true,
      frameRate: null,
      resolutionLimit: null,
      rateControl: 'crf',
      crf: DEFAULT_CRF,
      videoBitrateKbps: null
    } as const;
    const plain = buildFfmpegArgs('in.mov', 'out.mp4', settings);
    expect(plain).not.toContain('-ss');
    expect(plain).not.toContain('-t');

    const windowed = buildFfmpegArgs('in.mov', 'out.mp4', settings, false, null, null, {
      startSeconds: 1.5,
      durationSeconds: 6.5
    });
    const input = windowed.indexOf('-i');
    expect(windowed.slice(input - 4, input)).toEqual(['-ss', '1.5', '-t', '6.5']);
    expect(
      windowed.filter(
        value => value !== '-ss' && value !== '1.5' && value !== '-t' && value !== '6.5'
      )
    ).toEqual(plain);
  });
});

describe('answering the file manager before the files are probed', () => {
  it('hands the queued jobs over while the first probe is still running, and honours a skip', async () => {
    let release = () => {};
    const probing = new Promise<void>(resolve => {
      release = resolve;
    });
    const queue = new JobQueue(
      { ffmpeg: true, ffprobe: true },
      () => {},
      [],
      { ...optimalSettings },
      null,
      undefined,
      Math.random,
      { probeMedia: () => probing.then(() => ({ ...media })) }
    );
    const inputs = [await source('one.mov'), await source('two.mov')];
    const queued: string[] = [];
    let finished = false;

    const run = queue
      .addFinderCompressions(inputs, {
        trimStaticEdges: false,
        onQueued: result => queued.push(...result.jobs.map(job => job.id)),
        skip: id => id === queued[1]
      })
      .finally(() => {
        finished = true;
      });
    await waitFor(() => queued.length === 2, { describe: 'both files to be queued' });
    expect(finished).toBe(false);
    expect(queue.finderJobs().map(job => job.status)).toEqual(['analyzing', 'analyzing']);

    release();
    await run;
    await drained(queue);
    expect(queue.finderJobs().map(job => job.status)).toEqual(['completed', 'ready']);
  });
});
