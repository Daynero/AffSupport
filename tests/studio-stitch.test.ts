// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  defaults: vi.fn(),
  cancel: vi.fn(async () => undefined),
  folder: vi.fn(async () => ({ folderId: 'drive', materialId: 'folder' })),
  screens: vi.fn(),
  prepare: vi.fn(),
  health: vi.fn(),
  run: vi.fn()
}));
vi.mock('../apps/web/src/api/client', () => ({
  startTeamAgentProcess: mocks.run,
  request: mocks.health
}));
vi.mock('../apps/web/src/team/restitch/images', () => ({ ensureRestitchImages: vi.fn() }));
vi.mock('../apps/web/src/api/team', () => ({
  teamApi: {
    getRestitchDefaults: mocks.defaults,
    cancelOperation: mocks.cancel,
    ensureRestitchedFolder: mocks.folder
  }
}));
vi.mock('../apps/web/src/team/product-catalog/catalog-orchestration', () => ({
  prepareCatalogRestitch: mocks.prepare
}));
vi.mock('../apps/web/src/team/errors', () => ({
  teamErrorCodeOf: (error: { code?: string }) => error?.code ?? null
}));
vi.mock('../apps/web/src/team/restitch/screens', () => ({
  prepareRestitchScreens: mocks.screens,
  restitchScreensDeps: { draw: vi.fn() },
  restitchScreensFor: () => ({ draw: vi.fn() })
}));

import { drawUnused, stitchOptions, stitchVideo } from '../apps/web/src/studio/stitch/stitch';
import { noPictures } from '../apps/web/src/studio/stitch/terms';
import { askStitch, endStitch, takeStitches } from '../apps/web/src/studio/stitch/asks';

const empty = Object.assign(new Error('empty'), { code: 'RESTITCH_POOL_EMPTY' });
const settings = {
  startEnabled: true,
  endEnabled: true,
  endDurationMode: 'custom',
  customEndDurationSeconds: 3600
};
const request = (over: object = {}) => ({
  teamId: 'space',
  source: { id: 'm1', name: 'City.mp4' },
  ask: { duration: null },
  key: 'key',
  had: noPictures(),
  started: vi.fn(),
  signal: new AbortController().signal,
  ...over
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.defaults.mockResolvedValue(settings);
  mocks.screens.mockResolvedValue({
    kind: 'ready',
    screens: [
      { slot: 'start', materialId: 'a' },
      { slot: 'end', materialId: 'b' }
    ]
  });
  mocks.prepare.mockImplementation(async input => {
    await input.client.ensureRestitchedFolder('space');
    input.onOperationStarted('op');
  });
});

describe('the pictures of one batch', () => {
  it('are not repeated, and only the slot that ran out begins again', async () => {
    const pool = { start: ['only'], end: ['x', 'y', 'z'] };
    const draw = vi.fn(async (_team: string, options?: { exclude?: readonly string[] }) => {
      const free = (slot: 'start' | 'end') =>
        pool[slot].find(id => !options?.exclude?.includes(id));
      const [start, end] = [free('start'), free('end')];
      if (!start || !end) throw empty;
      return { start, end };
    });
    const had = noPictures();
    const ends: string[] = [];
    for (let at = 0; at < 3; at += 1) {
      const { start, end } = (await drawUnused(draw as never, had)('space')) as never as {
        start: string;
        end: string;
      };
      had.start.add(start);
      had.end.add(end);
      ends.push(end);
    }
    expect(ends).toEqual(['x', 'y', 'z']);
  });

  it('do not hide another failure', async () => {
    const draw = vi.fn().mockRejectedValue(new Error('NETWORK'));
    await expect(drawUnused(draw, noPictures())('space')).rejects.toThrow('NETWORK');
    expect(draw).toHaveBeenCalledTimes(1);
  });
});

describe('stitchVideo', () => {
  it('goes with the length of the space, or with the one set for this export', async () => {
    const failed = vi.fn();
    const plain = request();
    await stitchVideo(plain, failed);
    expect(mocks.prepare.mock.calls[0]![0]).toMatchObject({ processKey: 'key' });
    expect(plain.started).toHaveBeenCalledWith('op', 'folder');
    // Soty is told the video is whole, or it takes a still end for an old screen.
    await mocks.prepare.mock.calls[0]![0].client.runAgentProcess({ options: { screens: [] } });
    expect(mocks.run).toHaveBeenCalledWith({ options: { screens: [], fresh: true } });
    await stitchVideo(request({ ask: { duration: { low: 10, high: 30 } } }), failed);
    expect(mocks.prepare.mock.calls[1]![0]).toMatchObject({
      durationMode: 'random-centered',
      customSeconds: 1200,
      durationRangeSeconds: [600, 1800]
    });
    expect(failed).not.toHaveBeenCalled();
  });

  it('says the settings are off, and starts nothing', async () => {
    mocks.defaults.mockResolvedValue(null);
    const failed = vi.fn();
    await stitchVideo(request(), failed);
    expect(failed.mock.calls[0]![0].message).toBe('RESTITCH_NOT_CONFIGURED');
    expect(mocks.prepare).not.toHaveBeenCalled();
  });

  it('closes the operation it began when Soty could not do it', async () => {
    mocks.prepare.mockImplementation(async input => {
      input.onOperationStarted('op');
      throw new Error('DISK');
    });
    const failed = vi.fn(() => expect(mocks.cancel).not.toHaveBeenCalled());
    await stitchVideo(request(), failed);
    expect(failed).toHaveBeenCalledTimes(1);
    expect(mocks.cancel).toHaveBeenCalledWith('space', 'op');
  });
});

describe('stitchOptions', () => {
  it('is what a re-stitch of the space is told, with one exact length', async () => {
    mocks.health.mockResolvedValue({ toolContracts: { localStitch: 1 } });
    const options = (await stitchOptions(
      request({ ask: { duration: { low: 10, high: 12 } } })
    )) as { defaults: { customFinalDurationSeconds: number } };
    expect(options).toMatchObject({
      defaults: { operation: 'restitch', finalDurationMode: 'custom', startEnabled: true },
      prepared: null,
      screens: [{ slot: 'start' }, { slot: 'end' }],
      teamId: 'space'
    });
    const { customFinalDurationSeconds: length } = options.defaults;
    expect(length).toBeGreaterThanOrEqual(600);
    expect(length).toBeLessThanOrEqual(720);
  });

  it('does not draw a picture for an app that cannot stitch here', async () => {
    mocks.health.mockResolvedValue({ toolContracts: { inserts: 9 } });
    await expect(stitchOptions(request())).rejects.toThrow('AGENT_UPDATE_REQUIRED');
    expect(mocks.screens).not.toHaveBeenCalled();
  });
});

describe('«Stitch» on the shelf', () => {
  it('is taken by its own project once, and is gone at the end', () => {
    askStitch('p1', 'inserts', { id: 'm1', name: 'a.mp4' });
    askStitch('p1', 'inserts', { id: 'm1', name: 'a.mp4' });
    expect(takeStitches('p2')).toEqual([]);
    expect(takeStitches('p1')).toEqual([{ id: 'm1', name: 'a.mp4' }]);
    expect(takeStitches('p1')).toEqual([]);
    endStitch('p1', 'm1');
    askStitch('p1', 'inserts', { id: 'm1', name: 'a.mp4' });
    expect(takeStitches('p1')).toHaveLength(1);
    endStitch('p1');
  });
});
