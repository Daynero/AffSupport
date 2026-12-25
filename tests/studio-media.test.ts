// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FolderPage, TeamMaterialRow } from '@video-compressor/shared';
import type { SpaceClipFacts } from '../apps/web/src/api/space-storage';
import { loadLibraryFolder, type LibraryClient } from '../apps/web/src/inserts/library';
import {
  createSpaceMedia,
  PICTURE_ATTEMPTS,
  PICTURE_RETRY_MS,
  PEAKS_RETRY_MS,
  PICTURE_LOADS_AT_ONCE,
  type SpaceMediaDeps
} from '../apps/web/src/studio/media/library';
import type { PartRead } from '../apps/web/src/studio/media/copies';
import { spriteFrameAt } from '../apps/web/src/studio/media/sprites';
import { storedPeaks, storePeaks } from '../apps/web/src/studio/media/peaks';
import type { ClipFacts, SpaceMedia } from '../apps/web/src/studio/montage/types';
import { MemoryStudioDatabase, replaceStudioDatabase } from '../apps/web/src/studio/store/db';
import { clearSpaceMediaUrls } from '../apps/web/src/team/storage/spaceMediaUrls';
import { setPrivateCacheScope } from '../apps/web/src/team/private-cache-scope';

/*
 * The media library (087): answers stay the same object until they change, a picture gets one
 * second chance, sound is read once per file and kept, and a folder of clips costs one call.
 */

const TEAM = '08700000-0000-4000-8000-000000000001';
const hex = (digit: string) => digit.repeat(64);
/** A file's content address: one hex digit repeated, so numbers up to 15 are all valid. */
const contentOf = (n: number) => hex((n % 16).toString(16));
const idOf = (n: number) => `08700000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const PEAKS = { values: new Uint8Array([10, 200, 30]), perSecond: 40 };

const clip = (n: number, patch: Partial<ClipFacts> = {}): ClipFacts => ({
  key: idOf(n),
  contentId: contentOf(n),
  name: `clip ${n}.mp4`,
  folder: 'Folder',
  durationMs: 5000,
  width: 1080,
  height: 1920,
  ...patch
});

const row = (n: number, patch: Partial<SpaceClipFacts> = {}): SpaceClipFacts => ({
  id: idOf(n),
  contentId: contentOf(n),
  name: `clip ${n}.mp4`,
  durationMs: 5000,
  width: 1080,
  height: 1920,
  note: null,
  spriteSpanMs: null,
  ...patch
});

let unrestore: () => void;
const opened: SpaceMedia[] = [];

function open(overrides: Partial<SpaceMediaDeps> = {}) {
  const deps = {
    readGrant: vi.fn(async () => ({
      grant: 'grant-one',
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
      filesOrigin: 'https://files.test'
    })),
    clipFacts: vi.fn(async (): Promise<SpaceClipFacts[] | null> => []),
    readMaterials: vi.fn(async () => [] as { id: string; lifecycle: string }[]),
    materialOf: vi.fn(() => null),
    loadImage: vi.fn(async () => ({ width: 500, height: 360 })),
    readPeaks: vi.fn(async () => ({ state: 'peaks' as const, peaks: PEAKS })),
    readPart: vi.fn(async (): Promise<PartRead> => ({ state: 'failed' })),
    measure: vi.fn(async () => null),
    now: vi.fn(() => Date.now()),
    ...overrides
  } satisfies SpaceMediaDeps;
  const media = createSpaceMedia(TEAM, deps);
  opened.push(media);
  return { media, deps };
}

/** Stored arrays come from another realm in jsdom; compare what they hold. */
const plain = (peaks: { values: Uint8Array; perSecond: number } | null | undefined) =>
  peaks ? { values: [...peaks.values], perSecond: peaks.perSecond } : peaks;
const PLAIN = plain(PEAKS);

const settle = async () => {
  for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();
};

beforeEach(() => {
  unrestore = replaceStudioDatabase(new MemoryStudioDatabase());
  clearSpaceMediaUrls();
});
afterEach(() => {
  for (const media of opened.splice(0)) media.dispose();
  unrestore();
  vi.useRealTimers();
});

describe('a copy held by the page', () => {
  it('is what a player gets once the file is here, and the space’s address until then', async () => {
    URL.createObjectURL = vi.fn(() => 'blob:copy');
    URL.revokeObjectURL = vi.fn();
    const readPart = vi
      .fn(async (): Promise<PartRead> => ({ state: 'part', blob: new Blob(['ab']), total: 2 }))
      .mockResolvedValueOnce({ state: 'failed', status: 403 });
    const { media, deps } = open({ readPart });
    media.remember([clip(1)]);
    const listener = vi.fn();
    media.subscribe(listener);
    await settle();
    expect(media.url(idOf(1))).toContain('https://files.test/');
    listener.mockClear();
    media.hold([
      { key: idOf(1), maxBytes: 100 },
      { key: 'unknown', maxBytes: 100 }
    ]);
    for (let turn = 0; turn < 4; turn += 1) await settle();
    expect(media.url(idOf(1))).toBe('blob:copy');
    expect(listener).toHaveBeenCalled();
    // The refused grant was renewed once, and the file asked for again.
    expect(readPart).toHaveBeenCalledTimes(2);
    expect(deps.readGrant).toHaveBeenLastCalledWith(TEAM, { refresh: true });
    media.dispose();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:copy');
  });
});

describe('answers that hold still', () => {
  it('gives the same object until the facts change, and tells once for a burst', async () => {
    const { media } = open();
    const listener = vi.fn();
    media.subscribe(listener);
    media.remember([clip(1), clip(2)]);
    media.remember([clip(3)]);
    await settle();
    expect(listener).toHaveBeenCalledTimes(1);

    const first = media.facts(idOf(1));
    media.remember([clip(1)]);
    await settle();
    expect(media.facts(idOf(1))).toBe(first);
    expect(listener).toHaveBeenCalledTimes(1);

    media.remember([clip(1, { durationMs: 6000 })]);
    await settle();
    expect(media.facts(idOf(1))).not.toBe(first);
    expect(listener).toHaveBeenCalledTimes(2);
    expect(media.facts('unknown')).toBeNull();
  });

  it('answers a sprite with one object, and a new one when the length arrives', async () => {
    const { media } = open();
    media.remember([clip(1, { durationMs: 0 })]);
    expect(media.sprite(idOf(1))).toBeNull();
    await settle();
    const first = media.sprite(idOf(1));
    expect(first).toMatchObject({ columns: 5, rows: 2, frames: 10, durationMs: 0 });
    expect(first!.aspect).toBeCloseTo(500 / 5 / (360 / 2));
    expect(media.sprite(idOf(1))).toBe(first);
    media.remember([clip(1, { durationMs: 8000 })]);
    expect(media.sprite(idOf(1))).not.toBe(first);
    expect(media.sprite(idOf(1))!.durationMs).toBe(8000);
  });
});

describe('which frame of the sprite a moment is', () => {
  const sprite = (patch: Record<string, number> = {}) => ({
    url: 'x',
    columns: 5,
    rows: 2,
    frames: 10,
    aspect: 1,
    durationMs: 470_000,
    ...patch
  });

  it('spreads the frames over the whole length when no span is recorded', () => {
    expect(spriteFrameAt(sprite(), 0)).toBe(0);
    expect(spriteFrameAt(sprite(), 235_000)).toBe(5);
    expect(spriteFrameAt(sprite(), 469_000)).toBe(9);
  });

  it('spreads them over the span, and the last frame stands after it', () => {
    const held = sprite({ spanMs: 235_000 });
    expect(spriteFrameAt(held, 0)).toBe(0);
    expect(spriteFrameAt(held, 117_500)).toBe(5);
    expect(spriteFrameAt(held, 234_000)).toBe(9);
    expect(spriteFrameAt(held, 235_000)).toBe(9);
    expect(spriteFrameAt(held, 400_000)).toBe(9);
  });

  it('hands the span from the clip facts to the sprite, and drops one past the length', async () => {
    const { media } = open();
    media.remember([clip(1, { durationMs: 470_000, spriteSpanMs: 235_000 })]);
    media.sprite(idOf(1));
    await settle();
    expect(media.sprite(idOf(1))!.spanMs).toBe(235_000);
    media.remember([clip(1, { durationMs: 470_000, spriteSpanMs: 470_000 })]);
    expect(media.sprite(idOf(1))!.spanMs).toBeUndefined();
  });
});

describe('the grant and the address', () => {
  it('has no address until the grant comes, then tells', async () => {
    const { media, deps } = open();
    media.remember([clip(1)]);
    expect(media.url(idOf(1))).toBeNull();
    const listener = vi.fn();
    media.subscribe(listener);
    await settle();
    expect(deps.readGrant).toHaveBeenCalledTimes(1);
    const url = media.url(idOf(1))!;
    expect(url).toContain(`https://files.test/`);
    expect(url).toContain(hex('1'));
    expect(url).toContain('g=grant-one');
    expect(listener).toHaveBeenCalled();
    expect(media.url('nobody')).toBeNull();
  });

  it('renews before it runs out, and one renewal serves every caller', async () => {
    vi.useFakeTimers();
    let n = 0;
    const { media, deps } = open({
      readGrant: vi.fn(async () => ({
        grant: `grant-${(n += 1)}`,
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
        filesOrigin: 'https://files.test'
      }))
    });
    media.remember([clip(1)]);
    media.subscribe(() => undefined);
    await vi.advanceTimersByTimeAsync(0);
    expect(media.url(idOf(1))).toContain('g=grant-1');
    await vi.advanceTimersByTimeAsync(600_000 - 120_000 + 1000);
    expect(deps.readGrant).toHaveBeenLastCalledWith(TEAM, { refresh: true });
    expect(media.url(idOf(1))).toContain('g=grant-2');
    await Promise.all([media.renew(), media.renew(), media.renew()]);
    expect(deps.readGrant).toHaveBeenCalledTimes(3);
  });

  it('is renewed when an address is asked for after a sleep, and not again at once', async () => {
    let clock = 1_000_000;
    const { media, deps } = open({
      now: () => clock,
      readGrant: vi.fn(async () => ({
        grant: `grant-${clock}`,
        expiresAt: new Date(1_600_000).toISOString(),
        filesOrigin: 'https://files.test'
      }))
    });
    media.remember([clip(1)]);
    media.subscribe(() => undefined);
    await settle();
    media.url(idOf(1));
    expect(deps.readGrant).toHaveBeenCalledTimes(1);
    // No timer ran while the computer slept, and no focus came back to the page.
    clock = 2_000_000;
    media.url(idOf(1));
    media.url(idOf(1));
    await settle();
    expect(deps.readGrant).toHaveBeenCalledTimes(2);
    expect(media.url(idOf(1))).toContain('grant-2000000');
    expect(deps.readGrant).toHaveBeenCalledTimes(2);
  });

  it('asks for nothing while nobody uses it', async () => {
    vi.useFakeTimers();
    const { media, deps } = open();
    media.remember([clip(1)]);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(deps.readGrant).not.toHaveBeenCalled();
    const stop = media.subscribe(() => undefined);
    stop();
    const calls = (deps.readGrant as ReturnType<typeof vi.fn>).mock.calls.length;
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    expect((deps.readGrant as ReturnType<typeof vi.fn>).mock.calls.length).toBe(calls);
  });
});

describe('still pictures', () => {
  it('takes a second try with a new address, then gives up for good', async () => {
    let attempts = 0;
    const loadImage = vi.fn(async () => {
      attempts += 1;
      if (attempts <= 1) throw new Error('refused');
      return { width: 400, height: 300 };
    });
    const { media } = open({ loadImage });
    media.remember([clip(1)]);
    expect(media.tile(idOf(1))).toBeNull();
    await settle();
    expect(loadImage).toHaveBeenCalledTimes(2);
    expect(media.tile(idOf(1))).toContain(hex('1'));

    const refused = vi.fn(async () => {
      throw new Error('refused');
    });
    const other = open({ loadImage: refused });
    other.media.remember([clip(2)]);
    other.media.tile(idOf(2));
    await settle();
    expect(refused).toHaveBeenCalledTimes(2);
    expect(other.media.tile(idOf(2))).toBeNull();
    other.media.tile(idOf(2));
    await settle();
    expect(refused).toHaveBeenCalledTimes(2);
  });

  it('tries a failed picture again after a while, tells once, and stops after five', async () => {
    vi.useFakeTimers();
    let ready = false;
    const loadImage = vi.fn(async () => {
      if (!ready) throw new Error('not made yet');
      return { width: 400, height: 300 };
    });
    const { media } = open({ loadImage });
    const listener = vi.fn();
    media.subscribe(listener);
    media.remember([clip(1)]);
    media.tile(idOf(1));
    await vi.advanceTimersByTimeAsync(0);
    expect(loadImage).toHaveBeenCalledTimes(2);
    // Asked again too soon: nothing. The timer tells once when the time has come.
    media.tile(idOf(1));
    await vi.advanceTimersByTimeAsync(0);
    expect(loadImage).toHaveBeenCalledTimes(2);
    const told = listener.mock.calls.length;
    await vi.advanceTimersByTimeAsync(PICTURE_RETRY_MS);
    expect(listener.mock.calls.length).toBe(told + 1);
    await vi.advanceTimersByTimeAsync(5 * PICTURE_RETRY_MS);
    expect(listener.mock.calls.length).toBe(told + 1);
    ready = true;
    media.tile(idOf(1));
    await vi.advanceTimersByTimeAsync(0);
    expect(media.tile(idOf(1))).toContain(hex('1'));

    // A picture that never comes: five rounds, then no more.
    ready = false;
    media.remember([clip(2)]);
    for (let round = 0; round < PICTURE_ATTEMPTS + 2; round += 1) {
      media.tile(idOf(2));
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(PICTURE_RETRY_MS);
    }
    const loads = loadImage.mock.calls.length;
    media.tile(idOf(2));
    await vi.advanceTimersByTimeAsync(0);
    expect(loadImage.mock.calls.length).toBe(loads);
    expect(media.tile(idOf(2))).toBeNull();
  });

  it('keeps the first address of a picture, so the browser reads it from its cache', async () => {
    setPrivateCacheScope('actor-one', 'access');
    try {
      let n = 0;
      const { media } = open({
        readGrant: vi.fn(async () => ({
          grant: `grant-${(n += 1)}`,
          expiresAt: new Date(Date.now() + 600_000).toISOString(),
          filesOrigin: 'https://files.test'
        }))
      });
      media.remember([clip(1)]);
      media.tile(idOf(1));
      await settle();
      const first = media.tile(idOf(1));
      expect(first).toContain('g=grant-1');
      await media.renew();
      expect(media.tile(idOf(1))).toBe(first);
    } finally {
      setPrivateCacheScope(null, 'none');
    }
  });

  it('loads six at once and the one asked last first', async () => {
    const started: string[] = [];
    const release: (() => void)[] = [];
    const loadImage = vi.fn(
      (url: string) =>
        new Promise<{ width: number; height: number }>(resolve => {
          started.push(url);
          release.push(() => resolve({ width: 10, height: 10 }));
        })
    );
    const { media } = open({ loadImage });
    const keys = Array.from({ length: 10 }, (_, n) => idOf(n + 1));
    media.remember(keys.map((_, n) => clip(n + 1)));
    for (const key of keys) media.tile(key);
    await settle();
    expect(started).toHaveLength(PICTURE_LOADS_AT_ONCE);
    // Of those still waiting, the one asked last starts next.
    const waiting = keys
      .map((_, n) => n + 1)
      .filter(n => !started.some(url => url.includes(contentOf(n))));
    expect(waiting).toHaveLength(4);
    release[0]!();
    await settle();
    expect(started).toHaveLength(PICTURE_LOADS_AT_ONCE + 1);
    expect(started.at(-1)).toContain(contentOf(Math.max(...waiting)));
  });

  it('looks unknown files up together, once', async () => {
    const known = new Map<string, string>();
    const readMaterials = vi.fn(async (_team: string, ids: readonly string[]) => {
      ids.forEach((id, n) => known.set(id, hex(String(n + 1))));
      return ids.map(id => ({ id, lifecycle: 'active' }));
    });
    const { media } = open({
      readMaterials,
      materialOf: vi.fn((_team: string, id: string) =>
        known.has(id)
          ? {
              contentId: known.get(id)!,
              mimeType: null,
              name: null,
              materialRevision: null,
              thumbnailReady: false,
              sizeBytes: null
            }
          : null
      )
    });
    for (let n = 1; n <= 30; n += 1) media.tile(idOf(n));
    await settle();
    expect(readMaterials).toHaveBeenCalledTimes(1);
    expect(readMaterials.mock.calls[0]![1]).toHaveLength(30);
    expect(media.tile(idOf(1))).not.toBeNull();
  });
});

describe('what the space did to a file since', () => {
  it('marks a missing file as gone and learns the facts of a replaced one', async () => {
    const clipFacts = vi.fn(async () => [row(1, { contentId: hex('9'), durationMs: 7000 })]);
    const { media } = open({ clipFacts });
    media.remember([clip(1), clip(2), clip(3)]);
    await media.refresh([idOf(1), idOf(2)]);
    expect(clipFacts).toHaveBeenCalledTimes(1);
    expect(media.facts(idOf(1))).toMatchObject({ contentId: hex('9'), durationMs: 7000 });
    expect(media.facts(idOf(1))!.gone).toBeUndefined();
    expect(media.facts(idOf(2))!.gone).toBe(true);
    // Not asked for: untouched.
    expect(media.facts(idOf(3))!.gone).toBeUndefined();
    expect(media.url(idOf(2))).toBeNull();
  });

  it('forgets the pictures of a replaced file', async () => {
    const { media } = open({ clipFacts: vi.fn(async () => [row(1, { contentId: hex('9') })]) });
    media.remember([clip(1)]);
    media.tile(idOf(1));
    await settle();
    expect(media.tile(idOf(1))).toContain(hex('1'));
    await media.refresh([idOf(1)]);
    await settle();
    expect(media.tile(idOf(1))).toBeNull();
    await settle();
    expect(media.tile(idOf(1))).toContain(hex('9'));
  });

  it('measures in the browser a file the server has no length for', async () => {
    const measure = vi.fn(async () => ({ durationMs: 4321.4, width: 640, height: 360 }));
    const { media } = open({
      clipFacts: vi.fn(async () => [row(1, { durationMs: null, width: null, height: null })]),
      measure
    });
    media.subscribe(() => undefined);
    await media.refresh([idOf(1)]);
    expect(measure).toHaveBeenCalledTimes(1);
    expect(media.facts(idOf(1))).toMatchObject({ durationMs: 4321, width: 640, height: 360 });
  });

  it('asks the space the old way when the server has no facts call', async () => {
    const readMaterials = vi.fn(async () => [{ id: idOf(1), lifecycle: 'active' }]);
    const { media } = open({
      clipFacts: vi.fn(async () => null),
      readMaterials,
      materialOf: vi.fn((_team: string, id: string) =>
        id === idOf(1)
          ? {
              contentId: hex('1'),
              mimeType: null,
              name: 'x.mp4',
              materialRevision: null,
              thumbnailReady: false,
              sizeBytes: null
            }
          : null
      )
    });
    media.remember([clip(1), clip(2)]);
    await media.refresh([idOf(1), idOf(2)]);
    expect(readMaterials).toHaveBeenCalledTimes(1);
    expect(media.facts(idOf(1))!.gone).toBeUndefined();
    expect(media.facts(idOf(2))!.gone).toBe(true);
  });

  it('never throws when the space cannot be reached', async () => {
    const { media } = open({
      clipFacts: vi.fn(async () => {
        throw new Error('offline');
      })
    });
    media.remember([clip(1)]);
    await expect(media.refresh([idOf(1)])).resolves.toBeUndefined();
    expect(media.facts(idOf(1))!.gone).toBeUndefined();
  });
});

describe('sound', () => {
  it('answers from the store without touching the network', async () => {
    await storePeaks(hex('1'), PEAKS);
    const { media, deps } = open();
    media.remember([clip(1)]);
    const peaks = await media.peaks(idOf(1));
    expect(plain(peaks)).toEqual(PLAIN);
    expect(deps.readPeaks).not.toHaveBeenCalled();
  });

  it('reads a file once, keeps it, and a second library finds it stored', async () => {
    const first = open();
    first.media.remember([clip(1)]);
    const [a, b] = await Promise.all([first.media.peaks(idOf(1)), first.media.peaks(idOf(1))]);
    expect(plain(a)).toEqual(PLAIN);
    expect(plain(b)).toEqual(PLAIN);
    expect(first.deps.readPeaks).toHaveBeenCalledTimes(1);
    expect(plain(await storedPeaks(hex('1')))).toEqual(PLAIN);

    const second = open();
    second.media.remember([clip(1)]);
    expect(plain(await second.media.peaks(idOf(1)))).toEqual(PLAIN);
    expect(second.deps.readPeaks).not.toHaveBeenCalled();
  });

  it('remembers a file without sound, and does not remember a network failure', async () => {
    const silent = open({ readPeaks: vi.fn(async () => ({ state: 'silent' as const })) });
    silent.media.remember([clip(1)]);
    expect(await silent.media.peaks(idOf(1))).toBeNull();
    expect(await storedPeaks(hex('1'))).toBeNull();
    const again = open({ readPeaks: vi.fn(async () => ({ state: 'failed' as const })) });
    again.media.remember([clip(1)]);
    expect(await again.media.peaks(idOf(1))).toBeNull();
    expect(again.deps.readPeaks).not.toHaveBeenCalled();

    let clock = 1_000_000;
    let answers = 0;
    const flaky = open({
      now: () => clock,
      readPeaks: vi.fn(async () =>
        (answers += 1) === 1
          ? { state: 'failed' as const }
          : { state: 'peaks' as const, peaks: PEAKS }
      )
    });
    flaky.media.remember([clip(2)]);
    expect(await flaky.media.peaks(idOf(2))).toBeNull();
    expect(await storedPeaks(hex('2'))).toBeUndefined();
    // Asked again at once: no new read. After the pause: read, and kept.
    expect(await flaky.media.peaks(idOf(2))).toBeNull();
    expect(flaky.deps.readPeaks).toHaveBeenCalledTimes(1);
    clock += PEAKS_RETRY_MS + 1;
    expect(plain(await flaky.media.peaks(idOf(2)))).toEqual(PLAIN);
    expect(plain(await storedPeaks(hex('2')))).toEqual(PLAIN);
  });

  it('renews a refused grant once and reads again', async () => {
    let answers = 0;
    const { media, deps } = open({
      readPeaks: vi.fn(async () =>
        (answers += 1) === 1
          ? { state: 'failed' as const, status: 401 }
          : { state: 'peaks' as const, peaks: PEAKS }
      )
    });
    media.remember([clip(1)]);
    expect(plain(await media.peaks(idOf(1)))).toEqual(PLAIN);
    expect(deps.readPeaks).toHaveBeenCalledTimes(2);
    expect(deps.readGrant).toHaveBeenLastCalledWith(TEAM, { refresh: true });
  });

  it('answers null for a file the space no longer has', async () => {
    const { media, deps } = open();
    media.remember([clip(1, { gone: true })]);
    expect(await media.peaks(idOf(1))).toBeNull();
    expect(deps.readPeaks).not.toHaveBeenCalled();
  });

  it('reads one file at a time, the one asked last first', async () => {
    const order: string[] = [];
    const release: (() => void)[] = [];
    const { media } = open({
      readPeaks: vi.fn(
        (url: string) =>
          new Promise<{ state: 'peaks'; peaks: typeof PEAKS }>(resolve => {
            order.push(url);
            release.push(() => resolve({ state: 'peaks', peaks: PEAKS }));
          })
      )
    });
    media.remember([clip(1), clip(2), clip(3), clip(4)]);
    const all = [1, 2, 3, 4].map(n => media.peaks(idOf(n)));
    await vi.waitFor(() => expect(order).toHaveLength(1));
    // The first started alone; of the three waiting, the last asked goes next.
    release[0]!();
    await vi.waitFor(() => expect(order).toHaveLength(2));
    expect(order[1]).toContain(hex('4'));
    expect(order).toHaveLength(2);
    release[1]!();
    await vi.waitFor(() => expect(order).toHaveLength(3));
    release[2]!();
    await vi.waitFor(() => expect(order).toHaveLength(4));
    release[3]!();
    await Promise.all(all);
  });
});

describe('a folder of clips', () => {
  const rows = (count: number) =>
    Array.from(
      { length: count },
      (_, n) => ({ id: idOf(n + 1), name: `c${n + 1}.mp4`, kind: 'video' }) as TeamMaterialRow
    );
  const pagesOf = (all: TeamMaterialRow[]) => {
    const pages: TeamMaterialRow[][] = [];
    for (let at = 0; at < all.length; at += 100) pages.push(all.slice(at, at + 100));
    return pages;
  };
  const client = (count: number, withFacts: boolean) => {
    const pages = pagesOf(rows(count));
    const value: LibraryClient = {
      listFolderPage: vi.fn(async (_team, input): Promise<FolderPage> => {
        const index = input.after ? Number(input.after.id) : 0;
        return {
          rows: pages[index] ?? [],
          total: count,
          next: index + 1 < pages.length ? { sortKey: '', id: String(index + 1) } : null
        };
      }),
      getMaterialNote: vi.fn(async () => null),
      materialUrl: vi.fn(async (_team, id) => `https://files.test/${id}`),
      mediaDuration: vi.fn(async () => 4000),
      ...(withFacts
        ? {
            clipFacts: vi.fn(async (_team: string, ids: readonly string[]) =>
              ids.map(id => row(Number(id.slice(-12)), { id }))
            )
          }
        : {})
    };
    return value;
  };
  const calls = (value: LibraryClient) =>
    (['listFolderPage', 'getMaterialNote', 'materialUrl', 'mediaDuration'] as const).reduce(
      (sum, name) => sum + (value[name] as ReturnType<typeof vi.fn>).mock.calls.length,
      0
    ) + ((value.clipFacts as ReturnType<typeof vi.fn> | undefined)?.mock.calls.length ?? 0);
  const read = (value: LibraryClient, limit: number) =>
    loadLibraryFolder({
      client: value,
      teamId: TEAM,
      folderId: 'folder',
      folderName: 'Folder',
      accept: () => true,
      limit
    });

  it('asks for the facts of 250 clips once, not 250 times', async () => {
    const value = client(250, true);
    const folder = await read(value, 250);
    expect(folder.clips).toHaveLength(250);
    expect((value.clipFacts as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(1);
    expect(value.materialUrl).not.toHaveBeenCalled();
    expect(value.getMaterialNote).not.toHaveBeenCalled();
    expect(value.mediaDuration).not.toHaveBeenCalled();
  });

  it('costs one call to the server instead of three hundred for 82 clips', async () => {
    const before = client(82, false);
    await read(before, 120);
    const after = client(82, true);
    await read(after, 120);
    // The listing (one page) is the same in both; the rest was a url, a note and a measure each.
    expect(calls(before)).toBe(1 + 3 * 82);
    expect(calls(after)).toBe(1 + 1);
  });
});
