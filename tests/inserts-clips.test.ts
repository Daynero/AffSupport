import { describe, expect, it } from 'vitest';
import {
  adjustInsertPlacement,
  INSERTS_MIN_SLOT_MS,
  insertHookPool,
  parseClipNote,
  pickHookClip,
  pickInsertClips,
  rerollInsertPlacement,
  usableWindow,
  type InsertClip,
  type InsertPlace,
  type InsertPlacement
} from '../packages/shared/src/inserts.js';

function clipsOf(folder: string, count: number, durationMs = 5000): InsertClip[] {
  return Array.from({ length: count }, (_, i) => ({
    key: `${folder}/clip${i + 1}.mp4`,
    folder,
    durationMs
  }));
}

/** Places of 3 s, 2 s apart. */
const placesOf = (count: number, folder = 'ліки'): InsertPlace[] =>
  Array.from({ length: count }, (_, index) => ({
    index,
    startMs: index * 5000,
    endMs: index * 5000 + 3000,
    folder,
    kind: 'wish'
  }));
const options = { seed: 3, zoom: 'none', history: [], now: 1 } as const;

describe('picking clips', () => {
  it('does not repeat a clip within one video while unused ones remain', () => {
    const { placements } = pickInsertClips(placesOf(4), clipsOf('ліки', 4), {
      ...options,
      zoom: 'alternate'
    });
    expect(new Set(placements.map(p => p.clipKey)).size).toBe(4);
    expect(placements.map(p => p.zoom)).toEqual(['in', 'out', 'in', 'out']);
  });

  it('never shows one clip twice in a row while its folder has another', () => {
    const { placements } = pickInsertClips(placesOf(7), clipsOf('ліки', 2), options);
    expect(placements).toHaveLength(7);
    for (const [at, { clipKey }] of placements.entries())
      expect(clipKey).not.toBe(placements[at - 1]?.clipKey);
  });

  it('draws a parent’s inserts from every folder under it, but for those kept out', () => {
    const clips = [
      ...clipsOf('Вставки / Природа / Гори', 2),
      ...clipsOf('Вставки / Природа / Море', 2),
      ...clipsOf('Вставки / Місто', 4)
    ];
    const { placements } = pickInsertClips(placesOf(4, 'Природа'), clips, options);
    expect(new Set(placements.map(p => p.clipKey)).size).toBe(4);
    expect(placements.every(p => p.clipKey.includes('Природа'))).toBe(true);
    // Another clip for one of them comes from the same pool too.
    const rerolled = rerollInsertPlacement(placements, 0, clips, { seed: 9, now: 2 });
    expect(rerolled[0].clipKey).toMatch(/Природа/u);

    const without = placesOf(4, 'Природа').map(place => ({ ...place, without: ['Море'] }));
    const kept = pickInsertClips(without, clips, options).placements;
    expect(kept.every(p => p.clipKey.includes('Гори'))).toBe(true);
  });

  it('takes a clip long enough for the place, and ends the insert with it when there is none', () => {
    const [long] = clipsOf('довгі', 1, 9000);
    const mixed = [...clipsOf('ліки', 3, 1000), { ...long, folder: 'ліки' }];
    const [place] = placesOf(1);
    expect(pickInsertClips([place], mixed, options).placements[0].clipKey).toBe(long.key);
    const [short] = pickInsertClips([place], clipsOf('ліки', 1, 1000), options).placements;
    expect(short).toMatchObject({ loop: false, zoom: 'none' });
    expect(short.endMs - short.startMs).toBe(1000);
  });

  it('keeps the clips of the same video when its places change', () => {
    const clips = clipsOf('ліки', 8, 9000);
    const picked = (count: number) =>
      pickInsertClips(placesOf(count), clips, options).placements.map(p => p.clipKey);
    expect(picked(6).slice(0, 4)).toEqual(picked(4));
  });
});

describe('the hook', () => {
  it('rotates hooks so the next variation opens differently', () => {
    const hooks = clipsOf('хуки', 2);
    const first = pickHookClip(hooks, [], 1)!;
    const used = [{ key: first.clip.key, startMs: 0, endMs: 3000, usedAt: 1 }];
    const second = pickHookClip(hooks, used, 1)!;
    expect(second.clip.key).not.toBe(first.clip.key);
    expect(second.reused).toBe(false);
  });

  it('comes from the hooks folder and from clips whose note calls them a hook', () => {
    const hooks = clipsOf('хуки', 2);
    const noted = { ...clipsOf('гроші', 1)[0], hints: { hook: true } };
    const plain = clipsOf('ліки', 1);
    const pool = insertHookPool(hooks, [noted, ...plain, { ...hooks[0], hints: { hook: true } }]);
    expect(pool.map(clip => clip.key)).toEqual([
      'хуки/clip1.mp4',
      'хуки/clip2.mp4',
      'гроші/clip1.mp4'
    ]);
  });
});

describe('notes as hints', () => {
  it('reads the phrases buyers actually write', () => {
    expect(parseClipNote('брати після 6сєк')).toEqual({ startMs: 6000 });
    expect(parseClipNote('не брати перші 10 сек')).toEqual({ startMs: 10_000 });
    expect(parseClipNote('from 0:12 until 0:40')).toEqual({ startMs: 12_000, endMs: 40_000 });
    expect(parseClipNote('Найкращий хук')).toEqual({ hook: true });
    expect(parseClipNote('не хук')).toBeUndefined();
    expect(parseClipNote('можна використати по декілька разів')).toEqual({ reusable: true });
    expect(parseClipNote('не використовувати')).toEqual({ avoid: true });
    expect(parseClipNote('лікар у халаті')).toBeUndefined();
    expect(parseClipNote(undefined)).toBeUndefined();
  });

  it('cuts only from the part a note allows', () => {
    const clip: InsertClip = {
      key: 'ліки/a.mp4',
      folder: 'ліки',
      durationMs: 20_000,
      hints: { startMs: 6000, endMs: 12_000 }
    };
    expect(usableWindow(clip)).toEqual({ startMs: 6000, endMs: 12_000 });
    for (let seed = 1; seed < 20; seed += 1) {
      const [placed] = pickInsertClips(placesOf(1), [clip], { ...options, seed }).placements;
      expect(placed.clipOffsetMs).toBeGreaterThanOrEqual(6000);
      expect(placed.clipOffsetMs + 3000).toBeLessThanOrEqual(12_000);
    }
  });

  it('cuts a reusable long clip several times before repeating a short one', () => {
    const long: InsertClip = {
      key: 'ліки/long.mp4',
      folder: 'ліки',
      durationMs: 30 * 60_000,
      hints: { reusable: true }
    };
    const short: InsertClip = { key: 'ліки/short.mp4', folder: 'ліки', durationMs: 4000 };
    const { placements } = pickInsertClips(placesOf(4), [long, short], options);
    const pieces = placements.filter(p => p.clipKey === long.key).map(p => p.clipOffsetMs);
    expect(pieces.length).toBeGreaterThanOrEqual(3);
    expect(new Set(pieces).size).toBe(pieces.length);
  });

  it('skips a clip marked not to use while its folder has others', () => {
    const [bad, good] = clipsOf('ліки', 2);
    const clips = [{ ...bad, hints: { avoid: true } }, good];
    for (const place of pickInsertClips(placesOf(3), clips, options).placements)
      expect(place.clipKey).toBe(good.key);
  });
});

describe('timeline edits', () => {
  const placement = (slotIndex: number, startMs: number, endMs: number, clipKey: string) =>
    ({
      slotIndex,
      startMs,
      endMs,
      folder: 'гроші',
      kind: 'wish',
      clipKey,
      clipOffsetMs: 0,
      loop: false,
      reused: false,
      zoom: 'in'
    }) satisfies InsertPlacement;
  const timeline = [
    placement(0, 1000, 4000, 'гроші/clip1.mp4'),
    placement(1, 6000, 9000, 'гроші/clip2.mp4'),
    placement(2, 11_000, 14_000, 'гроші/clip3.mp4')
  ];

  it('rerolls an insert into another clip of its folder, not one its neighbours use', () => {
    const next = rerollInsertPlacement(timeline, 1, clipsOf('гроші', 4), { seed: 3, now: 5 });
    const rerolled = next.find(p => p.slotIndex === 1)!;
    expect(rerolled.clipKey).toBe('гроші/clip4.mp4');
    expect(rerolled).toMatchObject({ startMs: 6000, endMs: 9000, zoom: 'in', folder: 'гроші' });
    expect(next.filter(p => p.slotIndex !== 1)).toEqual(timeline.filter(p => p.slotIndex !== 1));
  });

  it('rerolls a single-clip folder into another piece of the same clip', () => {
    const only = [{ key: 'гроші/clip2.mp4', folder: 'гроші', durationMs: 60_000 }];
    const next = rerollInsertPlacement(timeline, 1, only, { seed: 3, now: 5 });
    const rerolled = next.find(p => p.slotIndex === 1)!;
    expect(rerolled.clipKey).toBe('гроші/clip2.mp4');
    expect(rerolled.clipOffsetMs).not.toBe(0);
  });

  it('moves an insert but stops at its neighbours and the end of the video', () => {
    const clip = { key: 'гроші/clip2.mp4', folder: 'гроші', durationMs: 20_000 };
    const moved = adjustInsertPlacement(
      timeline,
      1,
      { startMs: 9000, endMs: 12_000 },
      { videoMs: 20_000, clip }
    );
    expect(moved[1]).toMatchObject({ startMs: 8000, endMs: 11_000 });
    const back = adjustInsertPlacement(
      timeline,
      1,
      { startMs: 0, endMs: 3000 },
      { videoMs: 20_000, clip }
    );
    expect(back[1]).toMatchObject({ startMs: 4000, endMs: 7000 });
  });

  it('keeps an insert after the hook, as after a neighbour', () => {
    const clip = { key: 'гроші/clip1.mp4', folder: 'гроші', durationMs: 20_000 };
    const early = adjustInsertPlacement(
      timeline,
      0,
      { startMs: 0, endMs: 3000 },
      { videoMs: 20_000, clip, floorMs: 2500 }
    );
    expect(early[0]).toMatchObject({ startMs: 2500 });
  });

  it('stretches an insert only as far as its clip allows', () => {
    const short = { key: 'гроші/clip2.mp4', folder: 'гроші', durationMs: 4000 };
    const stretched = adjustInsertPlacement(
      timeline,
      1,
      { startMs: 6000, endMs: 10_500 },
      { videoMs: 20_000, clip: short }
    );
    expect(stretched[1]).toMatchObject({ startMs: 6000, endMs: 10_000 });
    const tooShort = adjustInsertPlacement(
      timeline,
      1,
      { startMs: 6000, endMs: 6100 },
      { videoMs: 20_000, clip: short }
    );
    expect(tooShort[1]).toEqual(timeline[1]);
    expect(INSERTS_MIN_SLOT_MS).toBeGreaterThan(100);
  });
});
