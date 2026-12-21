import Fastify from 'fastify';
import { mkdtemp, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  AGENT_TOOL_CONTRACTS,
  CUT_FRAME_BYTES,
  reinsertSupported,
  type TeamTransferGrant
} from '@video-compressor/shared';
import type { MediaInfo } from '../apps/agent/src/ffmpeg/tools.js';
import { registerReinsertRoutes } from '../apps/agent/src/reinsert/routes.js';
import {
  ReinsertScanner,
  doubtFrames,
  gridRate,
  parseReinsertLabels,
  parseReinsertScanRequest,
  selectFrames,
  type ReinsertFrameTools,
  type ReinsertScanRequest,
  rawFrameArgs
} from '../apps/agent/src/reinsert/scan.js';
import { removeTemporaryDirectory } from './support/temp-dir';

const grant = (purpose: TeamTransferGrant['purpose'] = 'download_range'): TeamTransferGrant => ({
  ticket: 't'.repeat(32),
  purpose,
  expiresAt: '2027-01-01T00:00:00Z',
  maxRangeBytes: 8 * 1024 * 1024,
  maxUses: 100
});
const request = (contentKey = 'content-1'): ReinsertScanRequest => ({
  contentKey,
  transferUrl: 'https://x.test/a',
  grant: grant()
});
const media = (extra: Partial<MediaInfo> = {}) =>
  ({
    duration: 4,
    videoDuration: 4,
    width: 72,
    height: 128,
    frameRate: 30,
    nominalFrameRate: 30,
    hasAudio: true,
    ...extra
  }) as MediaInfo;

/** Main footage, an insert in the middle, main footage again: 40 frames each at 30 fps. */
const SHOTS = [40, 200, 40];
const FRAMES = 40 * SHOTS.length;

/** FFmpeg replaced: small frames from the three shots, anything else as black frames. */
function fakeTools() {
  const reads: string[] = [];
  const tools: ReinsertFrameTools = {
    async readFrames({ filter, frameBytes, each }) {
      reads.push(filter);
      if (filter.includes('scale=64:64')) {
        const frame = new Uint8Array(CUT_FRAME_BYTES);
        for (let n = 0; n < FRAMES; n++) {
          frame.fill(SHOTS[Math.floor(n / 40)]);
          each(frame, n);
        }
        return FRAMES;
      }
      const count = filter.match(/eq\(n/gu)?.length ?? 0;
      const frame = new Uint8Array(frameBytes);
      for (let i = 0; i < count; i++) each(frame, i);
      return count;
    },
    async stills({ frames }) {
      return frames.map(n => Buffer.from(`jpeg-${n}`));
    }
  };
  return { tools, reads };
}

async function scanner(extra: { probe?: () => Promise<MediaInfo>; askTtlMs?: number } = {}) {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'reinsert-scan-test-'));
  const cleanup = vi.fn(async () => undefined);
  const downloadSource = vi.fn(async () => ({
    workspace: tempRoot,
    file: path.join(tempRoot, 'video.mp4'),
    sizeBytes: 1,
    sourceVersion: null,
    sourceChecksum: null,
    cleanup
  }));
  const { tools, reads } = fakeTools();
  const stages: string[] = [];
  const instance = new ReinsertScanner({
    transfer: { downloadSource } as never,
    probe: extra.probe ?? (async () => media()),
    tools,
    tempRoot,
    onStage: stage => stages.push(stage),
    ...(extra.askTtlMs ? { askTtlMs: extra.askTtlMs } : {})
  });
  return { instance, tempRoot, cleanup, downloadSource, reads, stages };
}

/** Everything the scanner leaves in its scratch root. */
const leftovers = (root: string) => readdir(root);

describe('reinsert scan contract', () => {
  it('is an agent capability', () => {
    expect(AGENT_TOOL_CONTRACTS.reinsert).toBe(1);
    expect(reinsertSupported(AGENT_TOOL_CONTRACTS)).toBe(true);
    expect(reinsertSupported({ inserts: 1 })).toBe(false);
    expect(reinsertSupported(null)).toBe(false);
  });

  it('reads the request as strictly as the voiceover is read, with no language', () => {
    expect(parseReinsertScanRequest(request())).toEqual(request());
    expect(parseReinsertScanRequest({ ...request(), extra: 1 })).toEqual(request());
    for (const bad of [
      null,
      [],
      { ...request(), contentKey: '../x' },
      { ...request(), transferUrl: 5 },
      { ...request(), grant: grant('finalize') }
    ])
      expect(parseReinsertScanRequest(bad)).toBeNull();
  });

  it('stops reading at the last frame a filter can give, when told how many', () => {
    const all = rawFrameArgs('in.mp4', 'fps=30,scale=64:64');
    expect(all).not.toContain('-frames:v');
    const some = rawFrameArgs('in.mp4', "fps=30,select='(eq(n\\,4)+eq(n\\,9))'", 2);
    // An output option: after the filter, before the output itself.
    expect(some.slice(some.indexOf('-vf') + 2, some.indexOf('-vf') + 4)).toEqual([
      '-frames:v',
      '2'
    ]);
    expect(some.at(-1)).toBe('-');
    expect(rawFrameArgs('in.mp4', 'x', 0)).toEqual(
      all.map(arg => (arg === 'fps=30,scale=64:64' ? 'x' : arg))
    );
  });

  it('groups a long select so the filter parser takes it', () => {
    expect(selectFrames([1, 2])).toBe("select='(eq(n\\,1)+eq(n\\,2))'");
    const long = selectFrames(Array.from({ length: 85 }, (_, i) => i));
    expect(long.match(/\(eq/gu)).toHaveLength(3);
    expect(long.split('+(').length).toBe(3);
  });

  it('counts frames on the rate of the moving part, not a header average', () => {
    expect(gridRate(media({ frameRate: 2, nominalFrameRate: 30 }))).toBe(30);
    expect(gridRate(media({ measuredBodyFrameRate: 29.97, nominalFrameRate: 30 }))).toBe(29.97);
    expect(gridRate(media({ nominalFrameRate: null, frameRate: null }))).toBeNull();
  });

  it('keeps a declared 30000/1001 to the last digit, in every way it can be reached', () => {
    const exact = 30000 / 1001;
    expect(gridRate(media({ nominalFrameRate: 29.97, exactFrameRate: exact }))).toBe(exact);
    expect(
      gridRate(media({ frameRate: 29.97, nominalFrameRate: 29.97, exactFrameRate: exact }))
    ).toBe(exact);
    // A cadence measured as a share of the declared rate (a 60 header over a 30 body)
    expect(
      gridRate(
        media({
          measuredBodyFrameRate: 29.97,
          nominalFrameRate: 59.94,
          exactFrameRate: 60000 / 1001
        })
      )
    ).toBe(exact);
    // ...but a rate that only looks close is left alone: 29.97 is not 30.
    expect(
      gridRate(media({ measuredBodyFrameRate: 29.97, nominalFrameRate: 30, exactFrameRate: 30 }))
    ).toBe(29.97);
  });

  it('looks at a few frames inside each place, never at its edges', () => {
    const picks = doubtFrames([
      { start: 10, end: 13 },
      { start: 100, end: 400 }
    ]);
    expect(picks[0]).toEqual([11]);
    expect(picks[1]).toHaveLength(6);
    expect(Math.min(...picks[1])).toBeGreaterThan(100);
    expect(Math.max(...picks[1])).toBeLessThan(399);
  });

  it('wants exactly one label for each shot that was asked about', () => {
    const asked = new Set([0, 1, 2]);
    const ok = { labels: [0, 1, 2].map(n => ({ n, kind: 'main' })) };
    expect([...(parseReinsertLabels(ok, asked) ?? [])]).toEqual([
      [0, 'main'],
      [1, 'main'],
      [2, 'main']
    ]);
    for (const bad of [
      null,
      {},
      { labels: ok.labels.slice(1) },
      { labels: [...ok.labels, { n: 3, kind: 'main' }] },
      { labels: [ok.labels[0], ok.labels[0], ok.labels[2]] },
      { labels: [ok.labels[0], ok.labels[1], { n: 7, kind: 'main' }] },
      { labels: [ok.labels[0], ok.labels[1], { n: 2, kind: 'logo' }] },
      { labels: [ok.labels[0], ok.labels[1], { n: '2', kind: 'main' }] }
    ])
      expect(parseReinsertLabels(bad, asked)).toBeNull();
  });
});

describe('ReinsertScanner', () => {
  const asked = async (instance: ReinsertScanner, id: string) => {
    await vi.waitFor(() => expect(instance.status(id)?.state).toBe('asking'));
    const state = instance.status(id)!;
    if (state.state !== 'asking') throw new Error('not asking');
    return state;
  };
  const answer = (frames: { n: number }[], insertAt = 1) => ({
    labels: frames.map(({ n }) => ({ n, kind: n === insertAt ? 'insert' : 'main' }))
  });

  it('goes through its states, asks with a picture of each shot, and keeps the answer', async () => {
    const { instance, tempRoot, cleanup, downloadSource, stages } = await scanner();
    try {
      const { id } = instance.start(request());
      expect(instance.status(id)?.state).toBe('running');
      const state = await asked(instance, id);
      expect(state.grid).toEqual({ fps: 30, frames: FRAMES, width: 72, height: 128 });
      expect(state.durationMs).toBe(4000);
      expect(state.frames.map(f => f.n)).toEqual([0, 1, 2]);
      // The picture of each shot is the frame 40 % into it, as base64 of what FFmpeg wrote.
      expect(state.frames.map(f => Buffer.from(f.jpeg, 'base64').toString())).toEqual([
        'jpeg-16',
        'jpeg-56',
        'jpeg-96'
      ]);
      // The video is held while the answer is awaited, and the scratch folder with it.
      expect(cleanup).not.toHaveBeenCalled();
      expect(await leftovers(tempRoot)).toHaveLength(1);

      expect(instance.labels(id, answer(state.frames))).toBe('accepted');
      expect(instance.status(id)).toMatchObject({ state: 'running', stage: 'measuring' });
      // A second answer for the same question is refused.
      expect(instance.labels(id, answer(state.frames))).toBe('not_asking');
      await vi.waitFor(() => expect(instance.status(id)?.state).toBe('done'));
      const done = instance.status(id)!;
      if (done.state !== 'done') throw new Error('not done');
      expect(done.found.version).toBe(1);
      expect(done.found.grid).toEqual(state.grid);
      expect(done.found.slots).toEqual([{ start: 40, end: 80 }]);
      expect(stages).toEqual(
        expect.arrayContaining([
          'download',
          'look',
          'stills',
          'refine',
          'band',
          'style',
          'doubtful'
        ])
      );

      // Nothing is left behind, and the video is let go — a moment after the answer is there:
      // the scan says «done» and then clears up.
      await vi.waitFor(() => expect(cleanup).toHaveBeenCalledTimes(1));
      await vi.waitFor(async () => expect(await leftovers(tempRoot)).toEqual([]));

      // The same video again: answered at once, from memory, without a second download.
      const again = instance.start(request());
      expect(again.id).not.toBe(id);
      expect(instance.status(again.id)).toEqual(done);
      expect(downloadSource).toHaveBeenCalledTimes(1);
    } finally {
      await removeTemporaryDirectory(tempRoot);
    }
  });

  it('gives the same question, with the same pictures, to the one who asks again while it waits', async () => {
    const { instance, tempRoot, downloadSource } = await scanner();
    try {
      const { id } = instance.start(request());
      const first = await asked(instance, id);
      const again = instance.start(request());
      expect(again.id).toBe(id);
      expect(instance.status(again.id)).toEqual(first);
      expect(downloadSource).toHaveBeenCalledTimes(1);
      instance.cancel(id);
      await vi.waitFor(() => expect(instance.status(id)?.state).toBe('failed'));
    } finally {
      await removeTemporaryDirectory(tempRoot);
    }
  });

  it('refuses labels that do not fit the question and goes on waiting', async () => {
    const { instance, tempRoot } = await scanner();
    try {
      const { id } = instance.start(request());
      const state = await asked(instance, id);
      expect(instance.labels(id, { labels: [{ n: 0, kind: 'main' }] })).toBe('invalid');
      expect(
        instance.labels(id, { labels: [...answer(state.frames).labels, { n: 9, kind: 'main' }] })
      ).toBe('invalid');
      expect(instance.labels('nobody', answer(state.frames))).toBe('not_found');
      expect(instance.status(id)?.state).toBe('asking');
      expect(instance.labels(id, answer(state.frames))).toBe('accepted');
      await vi.waitFor(() => expect(instance.status(id)?.state).toBe('done'));
    } finally {
      await removeTemporaryDirectory(tempRoot);
    }
  });

  it('can be cancelled while it waits for labels, and cleans up', async () => {
    const { instance, tempRoot, cleanup } = await scanner();
    try {
      const { id } = instance.start(request());
      await asked(instance, id);
      expect(instance.cancel(id)).toBe(true);
      await vi.waitFor(() => expect(instance.status(id)?.state).toBe('failed'));
      expect(instance.status(id)).toEqual({ state: 'failed', errorCode: 'REINSERT_SCAN_CANCELED' });
      await vi.waitFor(() => expect(cleanup).toHaveBeenCalledTimes(1));
      expect(await leftovers(tempRoot)).toEqual([]);
      // Nothing running any more: a second cancel finds nothing to stop, and a retry starts afresh.
      expect(instance.cancel(id)).toBe(false);
      expect(instance.start(request()).id).not.toBe(id);
    } finally {
      await removeTemporaryDirectory(tempRoot);
    }
  });

  it('lets go of a video nobody answers for', async () => {
    const { instance, tempRoot, cleanup } = await scanner({ askTtlMs: 400 });
    try {
      const { id } = instance.start(request());
      await asked(instance, id);
      await vi.waitFor(() => expect(instance.status(id)?.state).toBe('failed'));
      expect(instance.status(id)).toEqual({ state: 'failed', errorCode: 'REINSERT_ASK_TIMEOUT' });
      await vi.waitFor(() => expect(cleanup).toHaveBeenCalledTimes(1));
      expect(await leftovers(tempRoot)).toEqual([]);
    } finally {
      await removeTemporaryDirectory(tempRoot);
    }
  });

  it('fails with a code, and cleans up, for what is not a video', async () => {
    const { instance, tempRoot, cleanup } = await scanner({
      probe: async () => media({ width: null, height: null })
    });
    try {
      const { id } = instance.start(request());
      await vi.waitFor(() => expect(instance.status(id)?.state).toBe('failed'));
      expect(instance.status(id)).toEqual({
        state: 'failed',
        errorCode: 'REINSERT_SOURCE_NOT_VIDEO'
      });
      expect(cleanup).toHaveBeenCalledTimes(1);
      expect(await leftovers(tempRoot)).toEqual([]);
    } finally {
      await removeTemporaryDirectory(tempRoot);
    }
  });

  it('refuses a video longer than six hours', async () => {
    const { instance, tempRoot } = await scanner({
      probe: async () => media({ duration: 6 * 3600 + 1 })
    });
    try {
      const { id } = instance.start(request());
      await vi.waitFor(() => expect(instance.status(id)?.state).toBe('failed'));
      expect(instance.status(id)).toEqual({ state: 'failed', errorCode: 'REINSERT_TOO_LONG' });
    } finally {
      await removeTemporaryDirectory(tempRoot);
    }
  });
});

describe('reinsert routes', () => {
  const fake = () => ({
    start: vi.fn(() => ({ id: 'abc' })),
    status: vi.fn((id: string) => (id === 'abc' ? { state: 'failed', errorCode: 'X_Y' } : null)),
    cancel: vi.fn((id: string) => id === 'abc'),
    labels: vi.fn((id: string) =>
      id === 'abc'
        ? 'accepted'
        : id === 'late'
          ? 'not_asking'
          : id === 'bad'
            ? 'invalid'
            : 'not_found'
    )
  });
  async function app(accepting = true) {
    const scanner = fake();
    const server = Fastify();
    registerReinsertRoutes(server, {
      scanner: scanner as never,
      acceptingNewTasks: () => accepting
    });
    return { server, scanner };
  }

  it('starts, reads, labels and cancels', async () => {
    const { server, scanner } = await app();
    const post = (url: string, payload?: unknown) =>
      server.inject({ method: 'POST', url, ...(payload ? { payload: payload as never } : {}) });
    const started = await post('/api/reinsert/scan', request());
    expect([started.statusCode, started.json()]).toEqual([200, { id: 'abc' }]);
    expect(scanner.start).toHaveBeenCalledWith(request());
    expect((await post('/api/reinsert/scan', { contentKey: '../' })).statusCode).toBe(400);
    expect((await server.inject({ url: '/api/reinsert/scan/abc' })).json()).toEqual({
      state: 'failed',
      errorCode: 'X_Y'
    });
    expect((await server.inject({ url: '/api/reinsert/scan/zzz' })).statusCode).toBe(404);
    const labelled = await post('/api/reinsert/scan/abc/labels', { labels: [] });
    expect([labelled.statusCode, labelled.json()]).toEqual([200, { accepted: true }]);
    expect((await post('/api/reinsert/scan/late/labels', { labels: [] })).json()).toEqual({
      error: 'NOT_ASKING'
    });
    expect((await post('/api/reinsert/scan/late/labels', { labels: [] })).statusCode).toBe(409);
    expect((await post('/api/reinsert/scan/bad/labels', { labels: [] })).statusCode).toBe(400);
    expect((await post('/api/reinsert/scan/zzz/labels', { labels: [] })).statusCode).toBe(404);
    expect((await post('/api/reinsert/scan/abc/cancel')).json()).toEqual({ canceled: true });
    expect((await post('/api/reinsert/scan/zzz/cancel')).statusCode).toBe(404);
    await server.close();
  });

  it('starts nothing while an update waits', async () => {
    const { server, scanner } = await app(false);
    const answer = await server.inject({
      method: 'POST',
      url: '/api/reinsert/scan',
      payload: request() as never
    });
    expect([answer.statusCode, answer.json()]).toEqual([409, { error: 'UPDATE_PENDING' }]);
    expect(scanner.start).not.toHaveBeenCalled();
    await server.close();
  });
});
