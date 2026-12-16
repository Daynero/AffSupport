import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  NativeCompressorSource,
  NativeMediaActionSource
} from '../apps/agent/src/native-activity/activity.js';
import { removeTemporaryDirectory } from './support/temp-dir.js';
import { waitFor } from './support/wait.js';

/**
 * «Скасувати» has to stop the machine, not only the row (13.12.2026).
 *
 * The owner started «Транскрибувати» in Finder and pressed stop twelve seconds later, while
 * the run was still waiting for the quick language guess. The list said «cancelled», the run
 * started anyway, listened to the whole file, and could not be stopped a second time.
 *
 * The queue and the widget's feed are the real ones; whisper is replaced.
 */
const engine = vi.hoisted(() => ({
  /** Every transcription that was actually started, with how often it was told to stop. */
  runs: [] as { input: string; stops: number }[],
  /** Every language probe that was started. */
  probes: [] as { input: string; stops: number }[],
  /** While true, `probeDuration` waits for the test. */
  holdDuration: false,
  durations: [] as (() => void)[]
}));

vi.mock('../apps/agent/src/ffmpeg/tools.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../apps/agent/src/ffmpeg/tools.js')>()),
  probeDuration: () =>
    engine.holdDuration
      ? new Promise<number>(resolve => engine.durations.push(() => resolve(127)))
      : Promise.resolve(127)
}));

vi.mock('../apps/agent/src/whisper/transcriber.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../apps/agent/src/whisper/transcriber.js')>()),
  transcribe: (options: { inputPath: string }) => {
    const run = { input: path.basename(options.inputPath), stops: 0 };
    engine.runs.push(run);
    let finish: (value: unknown) => void = () => {};
    const done = new Promise(resolve => {
      finish = resolve;
    });
    return {
      cancel: () => {
        run.stops += 1;
        finish({ code: null, cancelled: true, words: [], text: '', stderr: '' });
      },
      setPaused: () => 'no-child',
      done
    };
  }
}));

vi.mock('../apps/agent/src/whisper/language-probe.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../apps/agent/src/whisper/language-probe.js')>()),
  probeQuality: () => 'fast',
  // Never answers on its own: only a stop ends it, as a probe the person outruns.
  probeLanguage: (options: { inputPath: string }) => {
    const probe = { input: path.basename(options.inputPath), stops: 0 };
    engine.probes.push(probe);
    let finish: (value: unknown) => void = () => {};
    const done = new Promise(resolve => {
      finish = resolve;
    });
    return {
      cancel: () => {
        probe.stops += 1;
        finish({ language: null, confidence: null, candidates: [], samples: 0, cancelled: true });
      },
      done
    };
  }
}));

const { TranscriptionQueue } = await import('../apps/agent/src/queue/transcription-queue.js');
const { FinderTranscriptions } =
  await import('../apps/agent/src/native-activity/finder-transcriptions.js');
const { NativeActivity } = await import('../apps/agent/src/native-activity/activity.js');

const ENVIRONMENT = [
  'AGENT_TRANSCRIBE_DOCUMENTS_PATH',
  'AGENT_TRANSLATION_CACHE_PATH',
  'AGENT_TRANSCRIBE_PREVIEWS_PATH',
  'WHISPER_MODEL_PATH'
] as const;

let directory = '';
let queue: InstanceType<typeof TranscriptionQueue>;

beforeEach(async () => {
  engine.runs.length = 0;
  engine.probes.length = 0;
  engine.durations.length = 0;
  engine.holdDuration = false;
  directory = await mkdtemp(path.join(os.tmpdir(), 'finder-cancel-'));
  process.env.AGENT_TRANSCRIBE_DOCUMENTS_PATH = path.join(directory, 'docs');
  process.env.AGENT_TRANSLATION_CACHE_PATH = path.join(directory, 'cache');
  process.env.AGENT_TRANSCRIBE_PREVIEWS_PATH = path.join(directory, 'previews');
  process.env.WHISPER_MODEL_PATH = path.join(directory, 'model.bin');
  await writeFile(process.env.WHISPER_MODEL_PATH, 'model');
  queue = new TranscriptionQueue({ ffmpeg: true, whisper: true }, () => {});
});

afterEach(async () => {
  await queue.shutdown();
  for (const name of ENVIRONMENT) delete process.env[name];
  await removeTemporaryDirectory(directory);
});

async function source(name: string) {
  const file = path.join(directory, name);
  await writeFile(file, 'video');
  return file;
}

/** The widget's feed over the real queue; the other two tools are never asked. */
function feed() {
  const transcriptions = new FinderTranscriptions(queue);
  const activity = new NativeActivity({
    mediaActions: { jobsView: () => [] } as unknown as NativeMediaActionSource,
    compressor: { finderJobs: () => [] } as unknown as NativeCompressorSource,
    transcriptions
  });
  return activity;
}

const statuses = () => queue.state().jobs.map(job => job.status);

/** Lets every queued microtask run: nothing on these roads waits on a timer or a disk. */
const settle = () => new Promise(done => setImmediate(done));

describe('stopping a Finder transcription', () => {
  it('never starts whisper for a run stopped while it waited for the language guess', async () => {
    const activity = feed();
    const { items } = await activity.submit('transcription', [await source('clip.mp4')]);
    await waitFor(() => statuses()[0] === 'queued' && engine.probes.length === 1, {
      describe: 'the run waiting on the probe'
    });

    expect(await activity.cancelItem(items[0].id)).toBe(true);
    await settle();

    expect(engine.runs).toEqual([]);
    expect(engine.probes[0].stops).toBeGreaterThan(0);
    expect(statuses()).toEqual(['cancelled']);
    // What the menu-bar icon spins on.
    expect(queue.workActive()).toBe(false);
    expect(activity.snapshot().summary.state).toBe('done');
  });

  it('stops the running file and starts none of the others on «cancel all»', async () => {
    const activity = feed();
    const files = [await source('a.mp4'), await source('b.mp4'), await source('c.mp4')];
    await activity.submit('transcription', files);
    // The first file's probe is let go by the run itself; the run is then under way.
    await waitFor(() => engine.probes.length === 1, { describe: 'the first probe' });
    await activity.cancelItem(activity.snapshot().items[0].id);
    await waitFor(() => engine.runs.length === 1, { describe: 'the next file to start' });

    await activity.cancelAll();
    await settle();

    expect(engine.runs).toEqual([{ input: 'b.mp4', stops: 1 }]);
    expect(statuses()).toEqual(['cancelled', 'cancelled', 'cancelled']);
    expect(queue.workActive()).toBe(false);
  });

  it('starts nothing when the agent is shutting down during the wait', async () => {
    const activity = feed();
    await activity.submit('transcription', [await source('clip.mp4')]);
    await waitFor(() => statuses()[0] === 'queued' && engine.probes.length === 1, {
      describe: 'the run waiting on the probe'
    });

    await queue.shutdown();
    // The probe's process dies with the agent, which is what releases the wait.
    queue.stopSideWork(queue.state().jobs[0].id);
    await settle();

    expect(engine.runs).toEqual([]);
  });

  it('guesses no language for a file stopped before it was probed', async () => {
    engine.holdDuration = true;
    const { jobId } = await queue.addLocalTracked(await source('clip.mp4'));
    await waitFor(() => engine.durations.length === 1, { describe: 'the duration probe' });

    queue.stopSideWork(jobId as string);
    engine.durations[0]();
    await waitFor(() => !queue.workActive(), { describe: 'the probe to finish' });
    await settle();

    expect(statuses()).toEqual(['ready']);
    expect(engine.probes).toEqual([]);
  });
});
