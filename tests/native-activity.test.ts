import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  CompressionJob,
  MediaActionJob,
  SelectionWarning,
  TranscriptionDocument,
  TranscriptionJob,
  TranscriptionModelInfo
} from '../packages/shared/src/types.js';
import {
  extrapolateEta,
  NativeActivity,
  type NativeCompressorSource,
  type NativeMediaActionSource
} from '../apps/agent/src/native-activity/activity.js';
import {
  FinderTranscriptions,
  type FinderTranscriptionQueue
} from '../apps/agent/src/native-activity/finder-transcriptions.js';
import type { FinderCompressionRejectionCode } from '../apps/agent/src/queue/queue.js';
import { removeTemporaryDirectory } from './support/temp-dir.js';

let root = '';

afterEach(async () => {
  if (root) await removeTemporaryDirectory(root);
  root = '';
});

/** A clock the test moves by hand, so elapsed time and estimates are exact. */
function clock(start = 1_000_000) {
  let now = start;
  return { now: () => now, advance: (ms: number) => (now += ms) };
}

/** Just the TranscriptionQueue surface the bridge drives, held in memory. */
class FakeTranscriptionQueue implements FinderTranscriptionQueue {
  jobs = new Map<string, TranscriptionJob>();
  documents = new Map<string, TranscriptionDocument>();
  model: TranscriptionModelInfo = {
    present: true,
    downloading: false,
    progress: 100,
    sizeBytes: 1,
    downloadedBytes: 1,
    label: 'fast',
    error: null
  };
  tools = true;
  starts: unknown[] = [];
  downloads = 0;
  private listeners = new Set<() => void>();
  private next = 0;

  async addLocalTracked(
    inputPath: string
  ): Promise<{ jobId: string | null; warning: SelectionWarning | null }> {
    const fileName = path.basename(inputPath);
    if (!/\.(mp4|mov|m4a|mp3)$/u.test(fileName)) {
      return {
        jobId: null,
        warning: { id: 'w', fileName, reason: 'unsupported-format', message: 'Not supported.' }
      };
    }
    const existing = [...this.jobs.values()].find(job => job.inputPath === inputPath);
    if (existing) {
      return {
        jobId: existing.id,
        warning: { id: 'w', fileName, reason: 'duplicate', message: 'Already queued.' }
      };
    }
    const id = `t${++this.next}`;
    this.jobs.set(id, {
      id,
      inputPath,
      fileName,
      status: 'ready',
      progress: null,
      error: null,
      errorCode: null,
      startedAt: null
    } as unknown as TranscriptionJob);
    return { jobId: id, warning: null };
  }
  jobSnapshot(id: string) {
    const job = this.jobs.get(id);
    return job ? { ...job } : null;
  }
  /** Reads of the model's state; the real one can `stat` the model file. */
  modelReads = 0;
  speechModelStatus() {
    this.modelReads += 1;
    return { ...this.model };
  }
  toolsAvailable() {
    return this.tools;
  }
  startModelDownload() {
    this.downloads += 1;
    this.model = { ...this.model, downloading: true, progress: 0 };
    this.emit();
  }
  async start(ids: string[], quality?: string, language?: string) {
    this.starts.push([ids, quality, language]);
    for (const id of ids) this.set(id, { status: 'queued' });
    return true;
  }
  cancel(id: string) {
    const job = this.jobs.get(id);
    if (!job || (job.status !== 'queued' && job.status !== 'processing')) return false;
    this.set(id, { status: 'cancelled' });
    return true;
  }
  /** Files whose side work (the language guess) was stopped without a run to cancel. */
  stopped: string[] = [];
  stopSideWork(id: string) {
    this.stopped.push(id);
  }
  async document(id: string) {
    return this.documents.get(id) ?? null;
  }
  onChange(listener: () => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  set(id: string, patch: Partial<TranscriptionJob>) {
    Object.assign(this.jobs.get(id) as TranscriptionJob, patch);
    this.emit();
  }
  setModel(patch: Partial<TranscriptionModelInfo>) {
    this.model = { ...this.model, ...patch };
    this.emit();
  }
  emit() {
    for (const listener of this.listeners) listener();
  }
}

class FakeMediaActions implements NativeMediaActionSource {
  jobs: MediaActionJob[] = [];
  cancelled: string[] = [];
  private next = 0;
  async addImageConversions(paths: string[], targetFormat: 'png' | 'jpeg' | 'webp') {
    const added = paths.map(
      inputPath =>
        ({
          id: `m${++this.next}`,
          kind: 'image-conversion',
          inputPath,
          outputPath: null,
          targetFormat,
          status: 'queued',
          errorCode: null,
          error: null,
          createdAt: 0,
          startedAt: null,
          finishedAt: null
        }) satisfies MediaActionJob
    );
    this.jobs.push(...added);
    return added.map(job => ({ ...job }));
  }
  jobsView() {
    return this.jobs;
  }
  async cancel(id: string) {
    const job = this.jobs.find(candidate => candidate.id === id);
    if (!job || (job.status !== 'queued' && job.status !== 'processing')) return false;
    this.cancelled.push(id);
    job.status = 'cancelled';
    return true;
  }
  set(id: string, patch: Partial<MediaActionJob>) {
    Object.assign(this.jobs.find(job => job.id === id) as MediaActionJob, patch);
  }
}

class FakeCompressor implements NativeCompressorSource {
  jobs: CompressionJob[] = [];
  cancelled: string[] = [];
  trims: boolean[] = [];
  /** Paths the fake refuses, with the code the real queue would give. */
  refuse = new Map<string, FinderCompressionRejectionCode>();
  private next = 0;
  async addFinderCompressions(paths: string[], options: { trimStaticEdges: boolean }) {
    this.trims.push(options.trimStaticEdges);
    const rejected = paths
      .filter(inputPath => this.refuse.has(inputPath))
      .map(inputPath => ({
        inputPath,
        code: this.refuse.get(inputPath) as FinderCompressionRejectionCode,
        message: `refused ${path.basename(inputPath)}`
      }));
    const added = paths
      .filter(inputPath => !this.refuse.has(inputPath))
      .map(
        inputPath =>
          ({
            id: `c${++this.next}`,
            inputPath,
            outputPath: inputPath.replace(/\.mp4$/u, '_compressed.mp4'),
            status: 'queued',
            progress: null,
            error: null,
            errorCode: null,
            startedAt: null
          }) as unknown as CompressionJob
      );
    this.jobs.push(...added);
    return { jobs: added.map(job => ({ ...job })), rejected };
  }
  finderJobs() {
    return this.jobs.map(job => ({ ...job }));
  }
  async cancel(id: string) {
    const job = this.jobs.find(candidate => candidate.id === id);
    if (!job || (job.status !== 'queued' && job.status !== 'processing')) return false;
    this.cancelled.push(id);
    job.status = 'cancelled';
    return true;
  }
  set(id: string, patch: Partial<CompressionJob>) {
    Object.assign(this.jobs.find(job => job.id === id) as CompressionJob, patch);
  }
}

function setup() {
  const time = clock();
  const transcriptionQueue = new FakeTranscriptionQueue();
  const transcriptions = new FinderTranscriptions(transcriptionQueue, time.now);
  const mediaActions = new FakeMediaActions();
  const compressor = new FakeCompressor();
  const activity = new NativeActivity({ mediaActions, compressor, transcriptions }, time.now);
  return { time, transcriptionQueue, transcriptions, mediaActions, compressor, activity };
}

const documentOf = (jobId: string, lines: string[]): TranscriptionDocument => ({
  jobId,
  sourceLanguage: 'en',
  modelVersion: 'test',
  segments: lines.map((sourceText, index) => ({
    id: `${index}`,
    startMs: index * 1_000,
    endMs: index * 1_000 + 900,
    sourceText,
    words: []
  }))
});

describe('remaining-time extrapolation', () => {
  it('needs at least 5% and a start time', () => {
    expect(extrapolateEta(4, 0, 10_000)).toBeNull();
    expect(extrapolateEta(50, null, 10_000)).toBeNull();
    expect(extrapolateEta(100, 0, 10_000)).toBeNull();
    // 25% in after 10 s: 30 s to go.
    expect(extrapolateEta(25, 0, 10_000)).toBe(30);
  });
});

describe('native activity feed', () => {
  it('lists every action it started, in order, with one summary', async () => {
    const { time, activity, mediaActions, compressor } = setup();
    await activity.submit('compress', ['/v/a.mp4']);
    time.advance(1);
    await activity.submit('image-conversion', ['/i/b.png', '/i/c.png'], 'jpeg');
    expect(compressor.trims).toEqual([false]);

    time.advance(10_000);
    compressor.set('c1', { status: 'processing', progress: 50, startedAt: time.now() - 10_000 });
    mediaActions.set('m1', { status: 'completed', outputPath: '/i/b.jpg' });

    const { items, summary } = activity.snapshot();
    expect(items.map(item => [item.id, item.kind, item.name, item.status, item.progress])).toEqual([
      ['c1', 'compress', 'a.mp4', 'processing', 50],
      ['m1', 'image-conversion', 'b.png', 'completed', 100],
      ['m2', 'image-conversion', 'c.png', 'queued', 0]
    ]);
    expect(items[0]).toMatchObject({ stage: 'work', etaSec: 10, outputPath: null });
    expect(items[1]).toMatchObject({ outputPath: '/i/b.jpg', etaSec: null, stage: null });
    // (50 + 100 + 0) / 3, over a burst that began 10.001 s ago.
    expect(summary).toEqual({
      total: 3,
      finished: 1,
      running: 1,
      progress: 50,
      etaSec: 10,
      state: 'running'
    });
  });

  it('passes the trim choice to the compressor', async () => {
    const { activity, compressor } = setup();
    const accepted = await activity.submit('compress-trim', ['/v/a.mp4']);
    expect(compressor.trims).toEqual([true]);
    expect(accepted).toEqual({
      accepted: 1,
      items: [{ id: 'c1', kind: 'compress-trim', status: 'queued' }]
    });
  });

  it('reads an interrupted compression as failed and a forgotten one as removed', async () => {
    const { activity, compressor } = setup();
    await activity.submit('compress', ['/v/a.mp4', '/v/b.mp4']);
    compressor.set('c1', { status: 'interrupted' });
    compressor.jobs = compressor.jobs.filter(job => job.id !== 'c2');
    const [first, second] = activity.snapshot().items;
    expect(first).toMatchObject({ status: 'failed', errorCode: 'INTERRUPTED', progress: 100 });
    expect(second).toMatchObject({ status: 'cancelled', errorCode: 'REMOVED', name: 'b.mp4' });
  });

  it('lists every path the compressor took no job for, settled, in the order asked', async () => {
    const { activity, compressor } = setup();
    // Whole paths, as the queue answers with them: on Windows `/v/a.mp4` is not one.
    const notes = path.resolve('/v/notes.txt');
    const locked = path.resolve('/v/locked.mp4');
    compressor.refuse.set(notes, 'UNSUPPORTED_FORMAT');
    compressor.refuse.set(locked, 'PATH_NOT_GRANTED');

    const accepted = await activity.submit('compress-trim', [
      notes,
      path.resolve('/v/a.mp4'),
      locked
    ]);

    expect(accepted.items.map(item => [item.kind, item.status])).toEqual([
      ['compress-trim', 'skipped'],
      ['compress-trim', 'queued'],
      ['compress-trim', 'failed']
    ]);
    const { items, summary } = activity.snapshot();
    expect(items.map(item => [item.name, item.status, item.errorCode, item.error])).toEqual([
      ['notes.txt', 'skipped', 'UNSUPPORTED_FORMAT', 'refused notes.txt'],
      ['a.mp4', 'queued', null, null],
      ['locked.mp4', 'failed', 'PATH_NOT_GRANTED', 'refused locked.mp4']
    ]);
    expect(items[0]).toMatchObject({ inputPath: notes, outputPath: null, progress: 100 });
    expect(summary).toMatchObject({ total: 3, finished: 2, running: 0 });

    // Settled from the start: nothing to stop, and cleared like any other settled item.
    expect(await activity.cancelItem(items[2].id)).toBe(false);
    await activity.cancelAll();
    expect(compressor.cancelled).toEqual(['c1']);
    activity.clear();
    expect(activity.snapshot().items).toEqual([]);
  });

  it('answers with settled items even when no path became a job', async () => {
    const { activity, compressor } = setup();
    compressor.refuse.set('/v/notes.txt', 'UNSUPPORTED_FORMAT');
    const accepted = await activity.submit('compress', ['/v/notes.txt']);
    expect(accepted).toEqual({
      accepted: 1,
      items: [{ id: expect.any(String), kind: 'compress', status: 'skipped' }]
    });
  });

  it('reads a compression that was never started as failed, not queued for ever', async () => {
    const { activity, compressor } = setup();
    await activity.submit('compress', ['/v/a.mp4', '/v/b.mp4']);
    // Start refused (no media engine), or put back when the engine stopped mid-batch.
    compressor.set('c1', { status: 'ready' });
    compressor.set('c2', {
      status: 'analyzing',
      errorCode: 'MEDIA_TOOL_UNAVAILABLE',
      error: 'tools missing'
    });
    const [first, second] = activity.snapshot().items;
    expect(first).toMatchObject({ status: 'failed', errorCode: 'NOT_STARTED' });
    expect(first.error).toEqual(expect.any(String));
    expect(second).toMatchObject({
      status: 'failed',
      errorCode: 'MEDIA_TOOL_UNAVAILABLE',
      error: 'tools missing'
    });
  });

  it('follows a compression that is run again from the window', async () => {
    const { activity, compressor } = setup();
    await activity.submit('compress', ['/v/a.mp4']);
    compressor.set('c1', {
      status: 'failed',
      errorCode: 'OUTPUT_VALIDATION_FAILED',
      error: 'boom'
    });
    expect(activity.snapshot().items[0]).toMatchObject({ status: 'failed' });

    compressor.set('c1', { status: 'processing', progress: 30, errorCode: null, error: null });
    expect(activity.snapshot().items).toEqual([
      expect.objectContaining({ id: 'c1', status: 'processing', progress: 30, errorCode: null })
    ]);
  });

  it("adopts a live Finder compression it did not start, as after the agent's restart", async () => {
    const { activity, compressor } = setup();
    compressor.jobs.push(
      {
        id: 'r1',
        origin: 'finder',
        inputPath: '/v/restored.mp4',
        outputPath: '/v/restored_trimmed_compressed.mp4',
        status: 'processing',
        progress: 40,
        sourceTrim: { startSeconds: 0, endSeconds: 0 },
        error: null,
        errorCode: null,
        startedAt: null
      } as unknown as CompressionJob,
      // Settled before the restart: not brought back on every start of the agent.
      {
        id: 'r2',
        origin: 'finder',
        inputPath: '/v/old.mp4',
        status: 'completed',
        error: null,
        errorCode: null,
        startedAt: null
      } as unknown as CompressionJob
    );

    expect(activity.snapshot().items).toEqual([
      expect.objectContaining({
        id: 'r1',
        kind: 'compress-trim',
        name: 'restored.mp4',
        status: 'processing',
        progress: 40
      })
    ]);

    // Once the host clears it, a later run from the window does not bring it back.
    compressor.set('r1', { status: 'completed' });
    activity.clear();
    compressor.set('r1', { status: 'processing', progress: 5 });
    expect(activity.snapshot().items).toEqual([]);
  });

  it('is empty, at zero, before anything is asked', () => {
    expect(setup().activity.snapshot()).toEqual({
      items: [],
      summary: { total: 0, finished: 0, running: 0, progress: 0, etaSec: null, state: 'idle' }
    });
  });

  it('finish-after-current stops the queued items and leaves the running ones', async () => {
    const { activity, compressor, mediaActions } = setup();
    await activity.submit('compress', ['/v/a.mp4', '/v/b.mp4']);
    await activity.submit('image-conversion', ['/i/c.png'], 'png');
    compressor.set('c1', { status: 'processing', progress: 10 });

    await activity.finishAfterCurrent();

    expect(compressor.cancelled).toEqual(['c2']);
    expect(mediaActions.cancelled).toEqual(['m1']);
    expect(activity.snapshot().items.map(item => item.status)).toEqual([
      'processing',
      'cancelled',
      'cancelled'
    ]);
  });

  it('cancel-all stops queued and running alike', async () => {
    const { activity, compressor } = setup();
    await activity.submit('compress', ['/v/a.mp4', '/v/b.mp4']);
    compressor.set('c1', { status: 'processing' });
    await activity.cancelAll();
    // Queued first, so the running one cannot hand over to it while it is being stopped.
    expect(compressor.cancelled).toEqual(['c2', 'c1']);
    expect(activity.snapshot().summary).toMatchObject({ finished: 2, running: 0, progress: 100 });
  });

  it('cancels one item, and knows an id it never listed', async () => {
    const { activity, compressor } = setup();
    await activity.submit('compress', ['/v/a.mp4', '/v/b.mp4']);
    expect(await activity.cancelItem('nope')).toBeNull();
    expect(await activity.cancelItem('c2')).toBe(true);
    expect(compressor.cancelled).toEqual(['c2']);
    // Already settled: there is nothing left to stop, but the item exists.
    expect(await activity.cancelItem('c2')).toBe(false);
  });

  it('clear drops only settled items', async () => {
    const { activity, compressor } = setup();
    await activity.submit('compress', ['/v/a.mp4', '/v/b.mp4', '/v/c.mp4']);
    compressor.set('c1', { status: 'completed', progress: 100 });
    compressor.set('c2', { status: 'processing', progress: 20 });
    compressor.set('c3', { status: 'failed', error: 'boom' });
    activity.clear();
    expect(activity.snapshot().items.map(item => item.id)).toEqual(['c2']);
  });

  it('times a new burst from its own start, not from the cleared one', async () => {
    const { time, activity, compressor } = setup();
    await activity.submit('compress', ['/v/a.mp4']);
    compressor.set('c1', { status: 'completed' });
    time.advance(3_600_000);
    await activity.submit('compress', ['/v/b.mp4']);
    time.advance(20_000);
    compressor.set('c2', { status: 'processing', progress: 50, startedAt: time.now() - 20_000 });
    // The finished file counts toward progress (75%), but the clock started 20 s ago, not
    // an hour ago — and the burst on its own is at 50%, so 20 s remain.
    expect(activity.snapshot().summary).toMatchObject({ progress: 75, etaSec: 20 });
  });
});

describe('Finder transcriptions', () => {
  async function sourceFile(name = 'clip.mp4') {
    root = await mkdtemp(path.join(os.tmpdir(), 'soty finder transcribe '));
    const source = path.join(root, name);
    await writeFile(source, 'video');
    return source;
  }

  it('runs on the fast model with automatic language, then writes clip.txt beside it', async () => {
    const { time, activity, transcriptionQueue, transcriptions } = setup();
    const source = await sourceFile();
    await writeFile(path.join(root, 'clip.txt'), 'notes the person already had');

    const accepted = await activity.submit('transcription', [source]);
    expect(accepted.items).toEqual([
      { id: expect.any(String), kind: 'transcription', status: 'queued' }
    ]);
    expect(transcriptionQueue.starts).toEqual([[['t1'], 'fast', 'auto']]);

    time.advance(40_000);
    transcriptionQueue.set('t1', {
      status: 'processing',
      progress: 40,
      startedAt: time.now() - 40_000
    });
    expect(activity.snapshot().items[0]).toMatchObject({
      status: 'processing',
      stage: 'work',
      progress: 40,
      etaSec: 60
    });

    transcriptionQueue.documents.set('t1', documentOf('t1', ['First line.', 'Second line.']));
    transcriptionQueue.set('t1', { status: 'completed', progress: 100 });
    await transcriptions.idle();

    const [item] = activity.snapshot().items;
    expect(item).toMatchObject({
      status: 'completed',
      progress: 100,
      outputPath: path.join(root, 'clip (2).txt')
    });
    expect(await readFile(path.join(root, 'clip (2).txt'), 'utf8')).toBe(
      'First line.\nSecond line.\n'
    );
    expect(await readFile(path.join(root, 'clip.txt'), 'utf8')).toBe(
      'notes the person already had'
    );
  });

  it('downloads a missing model first, reports it as the model stage, then starts', async () => {
    const { activity, transcriptionQueue } = setup();
    transcriptionQueue.model = { ...transcriptionQueue.model, present: false, progress: null };
    const source = await sourceFile();

    await activity.submit('transcription', [source]);
    expect(transcriptionQueue.downloads).toBe(1);
    expect(transcriptionQueue.starts).toEqual([]);

    transcriptionQueue.setModel({ progress: 30 });
    expect(activity.snapshot().items[0]).toMatchObject({
      status: 'queued',
      stage: 'model',
      progress: 30
    });

    transcriptionQueue.setModel({ present: true, downloading: false, progress: 100 });
    expect(transcriptionQueue.starts).toEqual([[['t1'], 'fast', 'auto']]);
    expect(activity.snapshot().items[0]).toMatchObject({ status: 'queued', stage: null });
  });

  it('fails the item when the model download fails', async () => {
    const { activity, transcriptionQueue } = setup();
    transcriptionQueue.model = { ...transcriptionQueue.model, present: false };
    await activity.submit('transcription', [await sourceFile()]);
    transcriptionQueue.setModel({ downloading: false, error: 'network down' });
    expect(activity.snapshot().items[0]).toMatchObject({
      status: 'failed',
      errorCode: 'MODEL_DOWNLOAD_FAILED',
      error: 'network down'
    });
    expect(transcriptionQueue.starts).toEqual([]);
  });

  it('skips a file it cannot transcribe and reports a failed run', async () => {
    const { activity, transcriptionQueue } = setup();
    const accepted = await activity.submit('transcription', ['/docs/readme.pdf', '/v/a.mp4']);
    expect(accepted.items.map(item => item.status)).toEqual(['skipped', 'queued']);
    transcriptionQueue.set('t1', {
      status: 'failed',
      errorCode: 'AUDIO_EXTRACT_FAILED',
      error: 'The audio track could not be prepared.'
    });
    expect(activity.snapshot().items.map(item => [item.status, item.errorCode])).toEqual([
      ['skipped', 'UNSUPPORTED_FORMAT'],
      ['failed', 'AUDIO_EXTRACT_FAILED']
    ]);
  });

  it('follows a file the window already has instead of starting it twice', async () => {
    const { activity, transcriptionQueue } = setup();
    await transcriptionQueue.addLocalTracked('/v/a.mp4');
    transcriptionQueue.set('t1', { status: 'processing', progress: 10 });
    await activity.submit('transcription', ['/v/a.mp4']);
    expect(transcriptionQueue.starts).toEqual([]);
    expect(activity.snapshot().items[0]).toMatchObject({ status: 'processing', progress: 10 });
  });

  it('fails at once when whisper is unavailable', async () => {
    const { activity, transcriptionQueue } = setup();
    transcriptionQueue.tools = false;
    const accepted = await activity.submit('transcription', ['/v/a.mp4']);
    expect(accepted.items[0].status).toBe('failed');
    expect(activity.snapshot().items[0].errorCode).toBe('TRANSCRIPTION_ENGINE_UNAVAILABLE');
  });

  it('finish-after-current drops a file still waiting for the model; cancel stops a run', async () => {
    const { activity, transcriptionQueue } = setup();
    transcriptionQueue.model = { ...transcriptionQueue.model, present: false };
    await activity.submit('transcription', ['/v/a.mp4']);
    await activity.finishAfterCurrent();
    expect(activity.snapshot().items[0].status).toBe('cancelled');

    transcriptionQueue.setModel({ present: true, downloading: false });
    // The cancelled item is never started once the model lands.
    expect(transcriptionQueue.starts).toEqual([]);

    await activity.submit('transcription', ['/v/b.mp4']);
    transcriptionQueue.set('t2', { status: 'processing' });
    const running = activity.snapshot().items[1];
    expect(await activity.cancelItem(running.id)).toBe(true);
    expect(transcriptionQueue.jobs.get('t2')?.status).toBe('cancelled');
    expect(activity.snapshot().items[1].status).toBe('cancelled');
  });
});

describe('the summary state', () => {
  it('is idle when empty, running while anything is unsettled, done once all settled', async () => {
    const { activity, compressor } = setup();
    expect(activity.snapshot().summary.state).toBe('idle');
    await activity.submit('compress', ['/v/a.mp4', '/v/b.mp4']);
    expect(activity.snapshot().summary.state).toBe('running');
    compressor.set('c1', { status: 'completed' });
    expect(activity.snapshot().summary.state).toBe('running');
    compressor.set('c2', { status: 'failed', error: 'boom' });
    expect(activity.snapshot().summary.state).toBe('done');
    activity.clear();
    expect(activity.snapshot().summary.state).toBe('idle');
  });
});

describe('one code for a file of the wrong type', () => {
  it("reads every kind's refusal as UNSUPPORTED_FORMAT, skipped", async () => {
    const { activity, compressor, mediaActions } = setup();
    compressor.refuse.set('/v/notes.txt', 'UNSUPPORTED_FORMAT');
    await activity.submit('compress', ['/v/notes.txt']);
    await activity.submit('image-conversion', ['/i/notes.png'], 'jpeg');
    // The converter's own word for it.
    mediaActions.set('m1', { status: 'failed', errorCode: 'INPUT_UNSUPPORTED', error: 'no' });
    await activity.submit('transcription', ['/docs/readme.pdf']);

    expect(activity.snapshot().items.map(item => [item.kind, item.status, item.errorCode])).toEqual(
      [
        ['compress', 'skipped', 'UNSUPPORTED_FORMAT'],
        ['image-conversion', 'skipped', 'UNSUPPORTED_FORMAT'],
        ['transcription', 'skipped', 'UNSUPPORTED_FORMAT']
      ]
    );
  });
});

describe('retrying an item', () => {
  it("runs the same file and action again, in the old item's place", async () => {
    const { activity, compressor } = setup();
    await activity.submit('compress-trim', ['/v/a.mp4', '/v/b.mp4', '/v/c.mp4']);
    compressor.set('c2', {
      status: 'failed',
      errorCode: 'OUTPUT_VALIDATION_FAILED',
      error: 'boom'
    });

    const result = await activity.retry('c2');

    expect(result).toEqual({
      outcome: 'retried',
      accepted: { accepted: 1, items: [{ id: 'c4', kind: 'compress-trim', status: 'queued' }] }
    });
    expect(compressor.trims).toEqual([true, true]);
    expect(compressor.jobs.at(-1)?.inputPath).toBe('/v/b.mp4');
    expect(activity.snapshot().items.map(item => [item.id, item.kind, item.status])).toEqual([
      ['c1', 'compress-trim', 'queued'],
      ['c4', 'compress-trim', 'queued'],
      ['c3', 'compress-trim', 'queued']
    ]);
  });

  it('refuses an item still in progress, and knows an id it never listed', async () => {
    const { activity, compressor } = setup();
    await activity.submit('compress', ['/v/a.mp4']);
    expect(await activity.retry('c1')).toEqual({ outcome: 'not-settled' });
    compressor.set('c1', { status: 'processing', progress: 20 });
    expect(await activity.retry('c1')).toEqual({ outcome: 'not-settled' });
    expect(await activity.retry('nope')).toEqual({ outcome: 'not-found' });
    expect(compressor.jobs).toHaveLength(1);
  });

  it('starts the file once when Retry is pressed twice in a row', async () => {
    const { activity, compressor } = setup();
    await activity.submit('compress', ['/v/a.mp4']);
    compressor.set('c1', { status: 'cancelled' });
    const [first, second] = await Promise.all([activity.retry('c1'), activity.retry('c1')]);
    expect([first.outcome, second.outcome]).toEqual(['retried', 'not-settled']);
    expect(compressor.jobs).toHaveLength(2);
    expect(activity.snapshot().items.map(item => item.id)).toEqual(['c2']);
  });

  it('converts to the same format again', async () => {
    const { activity, mediaActions } = setup();
    await activity.submit('image-conversion', ['/i/a.png'], 'webp');
    mediaActions.set('m1', { status: 'failed', errorCode: 'OUTPUT_INVALID', error: 'bad' });
    await activity.retry('m1');
    expect(mediaActions.jobs.map(job => [job.id, job.inputPath, job.targetFormat])).toEqual([
      ['m1', '/i/a.png', 'webp'],
      ['m2', '/i/a.png', 'webp']
    ]);
    expect(activity.snapshot().items.map(item => item.id)).toEqual(['m2']);
  });

  it('starts a failed transcription again as a new item', async () => {
    const { activity, transcriptionQueue } = setup();
    const [first] = (await activity.submit('transcription', ['/v/a.mp4'])).items;
    transcriptionQueue.set('t1', { status: 'failed', errorCode: 'TRANSCRIBE_FAILED', error: 'x' });
    const result = await activity.retry(first.id);
    expect(result.outcome).toBe('retried');
    // The window's one job for this file is started again, not a second one beside it.
    expect(transcriptionQueue.starts).toEqual([
      [['t1'], 'fast', 'auto'],
      [['t1'], 'fast', 'auto']
    ]);
    const { items } = activity.snapshot();
    expect(items).toHaveLength(1);
    expect(items[0].id).not.toBe(first.id);
    expect(items[0]).toMatchObject({ kind: 'transcription', status: 'queued', errorCode: null });
  });

  it('times a retried item from its own start, not from the batch', async () => {
    const { time, activity, compressor } = setup();
    await activity.submit('compress', ['/v/a.mp4', '/v/b.mp4']);
    compressor.set('c1', { status: 'failed', error: 'boom' });
    time.advance(600_000);
    await activity.retry('c1');
    time.advance(10_000);
    compressor.set('c3', { status: 'processing', progress: 50, startedAt: time.now() - 10_000 });
    compressor.set('c2', { status: 'processing', progress: 20, startedAt: time.now() - 40_000 });
    const [retried, other] = activity.snapshot().items;
    expect(retried).toMatchObject({ id: 'c3', etaSec: 10 });
    expect(other).toMatchObject({ id: 'c2', etaSec: 160 });
  });
});

describe('showing results in the file manager', () => {
  it('offers the result first, then the source', async () => {
    const { activity, compressor } = setup();
    await activity.submit('compress', ['/v/a.mp4', '/v/b.mp4']);
    compressor.set('c1', { status: 'completed' });
    expect(activity.revealCandidates('c1')).toEqual(['/v/a_compressed.mp4', '/v/a.mp4']);
    expect(activity.revealCandidates('c2')).toEqual(['/v/b.mp4']);
    expect(activity.revealCandidates('nope')).toBeNull();
  });

  it('groups the results by folder, in list order', async () => {
    const { activity, compressor } = setup();
    await activity.submit('compress', ['/x/a.mp4', '/y/b.mp4', '/x/c.mp4', '/z/d.mp4']);
    for (const id of ['c1', 'c2', 'c3']) compressor.set(id, { status: 'completed' });
    compressor.set('c4', { status: 'failed', error: 'boom' });
    expect(activity.revealFolders()).toEqual([
      ['/x/a_compressed.mp4', '/x/c_compressed.mp4'],
      ['/y/b_compressed.mp4']
    ]);
  });

  it('falls back to the sources when nothing has a result', async () => {
    const { activity, compressor } = setup();
    await activity.submit('compress', ['/x/a.mp4', '/y/b.mp4']);
    compressor.set('c1', { status: 'failed', error: 'boom' });
    expect(activity.revealFolders()).toEqual([['/x/a.mp4'], ['/y/b.mp4']]);
  });
});

describe('the poll path', () => {
  it('does not read the speech model, whose presence check touches the disk', async () => {
    const { activity, transcriptionQueue } = setup();
    transcriptionQueue.model = { ...transcriptionQueue.model, present: false, progress: null };
    await activity.submit('transcription', ['/v/a.mp4']);
    transcriptionQueue.setModel({ progress: 30 });
    const reads = transcriptionQueue.modelReads;
    for (let poll = 0; poll < 5; poll += 1) {
      expect(activity.snapshot().items[0]).toMatchObject({ stage: 'model', progress: 30 });
    }
    expect(transcriptionQueue.modelReads).toBe(reads);
  });
});

/** The compressor as it really behaves: jobs listed at once, probed and started later. */
class SlowCompressor extends FakeCompressor {
  skip: (jobId: string) => boolean = () => false;
  finish: (rejected?: string[]) => void = () => {};
  override addFinderCompressions(
    paths: string[],
    options: Parameters<NativeCompressorSource['addFinderCompressions']>[1]
  ) {
    this.skip = options.skip ?? this.skip;
    const jobs = paths.map(
      (inputPath, index) =>
        ({
          id: `s${index + 1}`,
          inputPath,
          outputPath: '',
          status: 'analyzing',
          progress: null,
          error: null,
          errorCode: null,
          startedAt: null
        }) as unknown as CompressionJob
    );
    this.jobs.push(...jobs);
    options.onQueued?.({ jobs: jobs.map(job => ({ ...job })), rejected: [] });
    return new Promise<Awaited<ReturnType<FakeCompressor['addFinderCompressions']>>>(resolve => {
      this.finish = (refused = []) =>
        resolve({
          jobs: jobs.filter(job => !refused.includes(job.inputPath)),
          rejected: refused.map(inputPath => ({
            inputPath,
            code: 'INACCESSIBLE' as const,
            message: 'gone'
          }))
        });
    });
  }
}

describe('a compression acknowledged before its probe', () => {
  function slowSetup() {
    const compressor = new SlowCompressor();
    const activity = new NativeActivity({
      mediaActions: new FakeMediaActions(),
      compressor,
      transcriptions: new FinderTranscriptions(new FakeTranscriptionQueue())
    });
    const statuses = () => activity.snapshot().items.map(item => [item.status, item.errorCode]);
    return { compressor, activity, statuses };
  }

  it('answers at once, reads as waiting until started, then says what the probe refused', async () => {
    const { compressor, activity, statuses } = slowSetup();
    const accepted = await activity.submit('compress', ['/v/a.mp4', '/v/b.mp4']);
    expect(accepted.items.map(item => [item.id, item.status])).toEqual([
      ['s1', 'queued'],
      ['s2', 'queued']
    ]);
    expect(activity.busy()).toBe(true);

    // Probed, and waiting for the rest of the batch: not a failed start.
    compressor.set('s1', { status: 'ready' });
    expect(statuses()).toEqual([
      ['queued', null],
      ['queued', null]
    ]);

    compressor.set('s1', { status: 'queued' });
    compressor.finish(['/v/b.mp4']);
    await new Promise(resolve => setImmediate(resolve));
    expect(activity.busy()).toBe(false);
    expect(statuses()).toEqual([
      ['queued', null],
      ['failed', 'INACCESSIBLE']
    ]);
  });

  it('does not start a file stopped while it was still being probed', async () => {
    const { compressor, activity, statuses } = slowSetup();
    await activity.submit('compress', ['/v/a.mp4']);
    expect(await activity.cancelItem('s1')).toBe(true);
    expect(compressor.skip('s1')).toBe(true);
    compressor.set('s1', { status: 'ready' });
    compressor.finish();
    await new Promise(resolve => setImmediate(resolve));
    expect(statuses()).toEqual([['cancelled', null]]);
  });
});

describe('the background previews in the feed', () => {
  it('ride beside the files without moving their summary', () => {
    const time = clock();
    let previews: { done: number; total: number | null } | null = { done: 2, total: 9 };
    const activity = new NativeActivity(
      {
        mediaActions: new FakeMediaActions(),
        compressor: new FakeCompressor(),
        transcriptions: new FinderTranscriptions(new FakeTranscriptionQueue(), time.now),
        previews: () => previews
      },
      time.now
    );
    expect(activity.snapshot().previews).toEqual({ done: 2, total: 9 });
    expect(activity.snapshot().summary).toMatchObject({ total: 0, state: 'idle' });
    previews = null;
    expect(activity.snapshot()).not.toHaveProperty('previews');
  });
});
