import { mkdir, mkdtemp, readdir, stat, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseInsertsRunOptions, type InsertsRunMontage } from '@video-compressor/shared';
import { InsertsCaptionsStore } from '../apps/agent/src/inserts/captions-store.js';
import { createInsertsDelegate } from '../apps/agent/src/inserts/delegate.js';
import { KEPT_MOVIE_TTL_MS, KeptMovies } from '../apps/agent/src/inserts/kept-movies.js';
import { registerInsertsRoutes } from '../apps/agent/src/inserts/routes.js';
import type { MediaInfo } from '../apps/agent/src/ffmpeg/tools.js';
import type { TeamProcessDelegateInput } from '../apps/agent/src/team-bridge/process.js';
import { removeTemporaryDirectory } from './support/temp-dir';

const MONTAGE: InsertsRunMontage = { id: 'project-1', variation: 0 };
const [KEY, OTHER] = ['a'.repeat(64), 'b'.repeat(64)];

let base: string;
let root: string;
beforeEach(async () => {
  base = await mkdtemp(path.join(os.tmpdir(), 'kept-movies-'));
  root = path.join(base, 'finished');
});
afterEach(() => removeTemporaryDirectory(base));

const names = () => readdir(root).catch(() => [] as string[]);
let made = 0;
async function movie(bytes = 5): Promise<string> {
  const file = path.join(base, `made-${(made += 1)}.mp4`);
  await writeFile(file, 'x'.repeat(bytes));
  return file;
}

describe('KeptMovies', () => {
  it('gives the same run its video back, and moves it instead of copying', async () => {
    const kept = new KeptMovies(root);
    const file = await movie();
    await kept.keep(MONTAGE, KEY, file);
    await expect(stat(file)).rejects.toThrow('ENOENT');
    const taken = await kept.take(MONTAGE, KEY);
    expect(taken).toEqual({
      file: path.join(root, `project-1.0.${KEY}.mp4`),
      sizeBytes: 5
    });
    // It is being uploaded: neither a second run nor the broom gets it.
    expect(await kept.take(MONTAGE, KEY)).toBeNull();
    await kept.forget(MONTAGE.id);
    expect(await names()).toHaveLength(1);
    // That upload failed too: it waits in its place. Then it is in the space, and gone from here.
    await kept.keep(MONTAGE, KEY, taken!.file);
    expect(await kept.take(MONTAGE, KEY)).not.toBeNull();
    kept.release(taken!.file);
    await kept.drop(MONTAGE);
    expect(await names()).toEqual([]);
  });

  it('keeps one file of a variation: an edited montage throws the earlier one away', async () => {
    const kept = new KeptMovies(root);
    await kept.keep(MONTAGE, KEY, await movie());
    await kept.keep({ ...MONTAGE, variation: 1 }, KEY, await movie());
    expect(await kept.take(MONTAGE, OTHER)).toBeNull();
    expect(await names()).toEqual([`project-1.1.${KEY}.mp4`]);
  });

  it('keeps a file for a day, and finds the old ones when Soty starts', async () => {
    let now = Date.now();
    await new KeptMovies(root, { now: () => now }).keep(MONTAGE, KEY, await movie());
    now += KEPT_MOVIE_TTL_MS + 5_000;
    const started = new KeptMovies(root, { now: () => now });
    expect(await started.take(MONTAGE, KEY)).toBeNull();
    expect(await names()).toEqual([]);

    await started.keep(MONTAGE, KEY, await movie());
    // Somebody else's file is not ours to remove.
    await writeFile(path.join(root, 'notes.txt'), 'mine');
    now += KEPT_MOVIE_TTL_MS + 5_000;
    await new KeptMovies(root, { now: () => now }).sweep();
    expect(await names()).toEqual(['notes.txt']);
  });

  it('never holds more than its limit, and lets the oldest go first', async () => {
    const kept = new KeptMovies(root, { maxBytes: 10 });
    for (const variation of [0, 1]) {
      await kept.keep({ id: 'p', variation }, KEY, await movie(5));
      const at = new Date(Date.now() - (2 - variation) * 60_000);
      await utimes(path.join(root, `p.${variation}.${KEY}.mp4`), at, at);
    }
    await kept.keep({ id: 'p', variation: 2 }, KEY, await movie(5));
    expect((await names()).sort()).toEqual([`p.1.${KEY}.mp4`, `p.2.${KEY}.mp4`]);
    await kept.keep({ id: 'p', variation: 3 }, KEY, await movie(11));
    expect(await names()).toHaveLength(2);
  });

  it('forgets a montage with all its variations, or one of them', async () => {
    const kept = new KeptMovies(root);
    for (const id of ['p', 'p-2'])
      for (const variation of [0, 1]) await kept.keep({ id, variation }, KEY, await movie());
    const app = Fastify();
    registerInsertsRoutes(app, {
      analyzer: {} as never,
      captions: {} as never,
      kept,
      acceptingNewTasks: () => true
    });
    const forget = (payload: object) =>
      app.inject({ method: 'POST', url: '/api/inserts/kept/forget', payload });
    expect((await forget({ id: 'p', variation: 1 })).statusCode).toBe(200);
    expect(await names()).toHaveLength(3);
    expect((await forget({ id: 'p' })).statusCode).toBe(200);
    expect((await names()).every(name => name.startsWith('p-2.'))).toBe(true);
    for (const wrong of [{}, { id: '../x' }, { id: 'p-2', variation: -1 }])
      expect((await forget(wrong)).statusCode).toBe(400);
    expect(await names()).toHaveLength(2);
    await app.close();
  });
});

describe('an export asked for again after its upload failed', () => {
  const grant = {
    ticket: 't'.repeat(32),
    purpose: 'download_range',
    expiresAt: '2100-01-01T00:00:00Z',
    maxRangeBytes: 8 * 1024 * 1024,
    maxUses: 100
  };
  const options = (over: Record<string, unknown> = {}) => ({
    placements: [
      {
        slotIndex: 0,
        startMs: 1000,
        endMs: 2500,
        folder: 'гроші',
        kind: 'theme',
        clipKey: 'a',
        clipOffsetMs: 0,
        loop: false,
        reused: false,
        zoom: 'in'
      }
    ],
    // Every run comes with permits of its own.
    clips: [
      {
        key: 'a',
        transfer: {
          transferUrl: 'https://x.test/functions/v1/space-storage/agent/source',
          grant: { ...grant, ticket: `${(made += 1)}`.padStart(32, 't') }
        }
      }
    ],
    hook: null,
    music: null,
    voiceVolume: 1,
    musicVolume: 0.2,
    crf: 23,
    captionsId: null,
    montage: MONTAGE,
    ...over
  });

  async function setup() {
    const workspace = path.join(base, 'work');
    await mkdir(workspace);
    const content = { clip: 'clip-content', voice: 'voice-content' };
    const render = vi.fn(async (request: { outputPath: string }) => {
      await writeFile(request.outputPath, 'rendered video');
      return { ok: true, result: {} as never, elapsedMs: 1 };
    });
    const delegate = createInsertsDelegate({
      transfer: {
        downloadSource: async () => {
          const file = path.join(workspace, 'clip.mp4');
          await writeFile(file, 'clip');
          return {
            workspace,
            file,
            sizeBytes: 4,
            sourceVersion: null,
            sourceChecksum: content.clip,
            cleanup: async () => undefined
          };
        }
      } as never,
      captions: new InsertsCaptionsStore(),
      kept: new KeptMovies(root),
      probe: async () =>
        ({
          duration: 10,
          videoDuration: 10,
          width: 1080,
          height: 1920,
          frameRate: 30,
          hasAudio: true
        }) as MediaInfo,
      render: render as never
    });
    const run = async (again: boolean, over: Record<string, unknown> = {}) => {
      const controller = new AbortController();
      const result = await delegate({
        operationId: 'op-1',
        workspace,
        sourceFile: path.join(workspace, 'voice.mp4'),
        sourceSizeBytes: 1,
        sourceVersion: null,
        sourceChecksum: content.voice,
        options: options(over),
        signal: controller.signal,
        onProgress: () => undefined,
        pausable: () => undefined
      } satisfies TeamProcessDelegateInput);
      const { size } = await stat(result.file);
      expect(result.sizeBytes).toBe(size);
      await result.settle?.(again);
      await result.cleanup?.();
    };
    return { render, run, content, delegate, workspace };
  }

  it('does not render a second time, and leaves nothing behind once it is in the space', async () => {
    const { render, run } = await setup();
    await run(true);
    expect(await names()).toHaveLength(1);
    await run(true);
    await run(false);
    expect(render).toHaveBeenCalledTimes(1);
    expect(await names()).toEqual([]);
    await run(false);
    expect(render).toHaveBeenCalledTimes(2);
    expect(await names()).toEqual([]);
  });

  it('renders when anything the video is made from is another one', async () => {
    const { render, run, content } = await setup();
    await run(true);
    await run(true, { musicVolume: 0.3 });
    expect(render).toHaveBeenCalledTimes(2);
    content.clip = 'replaced';
    await run(true, { musicVolume: 0.3 });
    expect(render).toHaveBeenCalledTimes(3);
    content.voice = 'replaced';
    await run(true, { musicVolume: 0.3 });
    expect(render).toHaveBeenCalledTimes(4);
    expect(await names()).toHaveLength(1);
  });

  it('keeps nothing for a run that does not say whose it is', async () => {
    const { render, run } = await setup();
    await run(true, { montage: undefined });
    await run(true, { montage: { id: '../x', variation: 0 } });
    expect(render).toHaveBeenCalledTimes(2);
    expect(await names()).toEqual([]);
    expect(parseInsertsRunOptions(options())?.montage).toEqual(MONTAGE);
  });

  it('lets go of the video when the person stops the repeat', async () => {
    const { run, delegate, workspace } = await setup();
    await run(true);
    const stopped = AbortSignal.abort(new Error('PROCESS_CANCELED'));
    await expect(
      delegate({
        operationId: 'op-2',
        workspace,
        sourceFile: path.join(workspace, 'voice.mp4'),
        sourceSizeBytes: 1,
        sourceVersion: null,
        sourceChecksum: 'voice-content',
        options: options(),
        signal: stopped,
        onProgress: () => undefined,
        pausable: () => undefined
      })
    ).rejects.toThrow('PROCESS_CANCELED');
    expect(await names()).toEqual([]);
  });
});
