/**
 * The captions of a video, learned by the real scanner from drawn frames: which of their words
 * a new insert keeps, and what is said before anything is paid for. FFmpeg alone is replaced.
 */
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { MediaInfo } from '../apps/agent/src/ffmpeg/tools.js';
import {
  captionRows,
  doubtfulPlaces,
  lettersCarry,
  ReinsertScanner,
  type ReinsertFrameTools
} from '../apps/agent/src/reinsert/scan.js';
import { removeTemporaryDirectory } from './support/temp-dir';
import { CUT_SIDE } from '../packages/shared/src/reinsert/index.js';
import { createCaptionLayerer } from '../packages/shared/src/reinsert/transplant.js';
import type { BurnedCaptions } from '../packages/shared/src/reinsert/types.js';

type Rgb = readonly [number, number, number];
type Frame = Uint8Array;
const W = 540;
const H = 960;
const SHOT = 20;
const SHOTS = 13;
const FRAMES = SHOT * SHOTS;
const WHITE: Rgb = [255, 255, 255];
const YELLOW: Rgb = [255, 220, 0];
const BLACK: Rgb = [0, 0, 0];
const TOP = 600;

const rect = (f: Frame, x0: number, y0: number, x1: number, y1: number, c: Rgb) => {
  for (let y = Math.max(0, y0); y < Math.min(H, y1); y++)
    for (let x = Math.max(0, x0); x < Math.min(W, x1); x++) f.set(c, (y * W + x) * 3);
};
const INSERTS: readonly Rgb[] = [
  [100, 20, 10],
  [150, 145, 130],
  [10, 90, 30],
  [170, 120, 60],
  [30, 25, 120],
  [130, 160, 165]
];
/** Every other shot is the presenter, the same each time; the rest are all different. */
function picture(n: number, light: boolean): Frame {
  const shot = Math.floor(n / SHOT);
  const insert = shot % 2 === 1;
  const tint = insert ? INSERTS[shot >> 1] : light ? [185, 175, 180] : [65, 50, 85];
  const slope = insert ? (shot % 5) + 1 : 1;
  const move = insert ? n * 3 : n >> 2;
  const f = new Uint8Array(W * H * 3);
  for (let y = 0, q = 0; y < H; y++)
    for (let x = 0; x < W; x++, q += 3) {
      const at = ((x + y * slope + move) % 160) >> 3;
      f[q] = tint[0] + at;
      f[q + 1] = tint[1] + at;
      f[q + 2] = tint[2] + at;
    }
  return f;
}
const PARTS = [
  [0, 0, 6, 26],
  [15, 0, 21, 26],
  [6, 10, 15, 16]
] as const;
const at = (word: number, i: number) => 60 + word * 145 + i * 32;
/** Three words of four letters; the active one has its own colour, and a pause between phrases. */
const shown = (n: number) => (n % SHOT >= 2 && n % SHOT < SHOT - 2 ? Math.floor(n / 6) % 3 : -1);
function captions(
  f: Frame,
  n: number,
  ink: Rgb,
  active: Rgb,
  rim: Rgb | null,
  top = TOP,
  left = 0
) {
  const now = shown(n);
  if (now < 0) return;
  for (let word = 0; word < 3; word++)
    for (let i = 0; i < 4; i++) {
      const x = left + at(word, i);
      if (rim)
        for (const [a, b, c, d] of PARTS)
          rect(f, x + a - 5, top + b - 5, x + c + 5, top + d + 5, rim);
      for (const [a, b, c, d] of PARTS)
        rect(f, x + a, top + b, x + c, top + d, word === now ? active : ink);
    }
}

type Draw = (f: Frame, n: number) => void;
function tools(draw: Draw, light: boolean) {
  const cache = new Map<number, Frame>();
  const frameAt = (n: number) => {
    const known = cache.get(n);
    if (known) return known;
    const f = picture(n, light);
    draw(f, n);
    if (cache.size > 40) cache.clear();
    cache.set(n, f);
    return f;
  };
  const read: ReinsertFrameTools = {
    async readFrames({ filter, frameBytes, each }) {
      if (filter.includes('scale=64:64')) {
        const small = new Uint8Array(CUT_SIDE * CUT_SIDE * 3);
        for (let n = 0; n < FRAMES; n++) {
          const f = frameAt(n);
          for (let y = 0, o = 0; y < CUT_SIDE; y++)
            for (let x = 0; x < CUT_SIDE; x++, o += 3) {
              const q =
                (Math.floor(((y + 0.5) * H) / CUT_SIDE) * W +
                  Math.floor(((x + 0.5) * W) / CUT_SIDE)) *
                3;
              small[o] = f[q];
              small[o + 1] = f[q + 1];
              small[o + 2] = f[q + 2];
            }
          each(small, n);
        }
        return FRAMES;
      }
      const wanted = [...filter.matchAll(/eq\(n\\?,(\d+)\)/gu)].map(m => Number(m[1]));
      const crop = /crop=\d+:(\d+):0:(\d+)/u.exec(filter);
      const top = crop ? Number(crop[2]) : 0;
      wanted.forEach((n, i) => each(frameAt(n).subarray(top * W * 3, top * W * 3 + frameBytes), i));
      return wanted.length;
    },
    async stills({ frames }) {
      return frames.map(n => Buffer.from(`jpeg-${n}`));
    }
  };
  return { read, frameAt };
}

/** The whole search; the answer of the paid step is true: every other shot is an insert. */
async function scan(draw: Draw, light = false) {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'reinsert-captions-'));
  const { read, frameAt } = tools(draw, light);
  const instance = new ReinsertScanner({
    transfer: {
      downloadSource: async () => ({
        workspace: tempRoot,
        file: path.join(tempRoot, 'video.mp4'),
        sizeBytes: 1,
        sourceVersion: null,
        sourceChecksum: null,
        cleanup: async () => undefined
      })
    } as never,
    probe: async () =>
      ({
        duration: FRAMES / 30,
        videoDuration: FRAMES / 30,
        width: W,
        height: H,
        frameRate: 30,
        nominalFrameRate: 30,
        hasAudio: true
      }) as MediaInfo,
    tools: read,
    tempRoot,
    freeBytes: async () => Infinity
  });
  try {
    const { id } = instance.start({
      contentKey: 'content',
      transferUrl: 'https://x.test/a',
      grant: {
        ticket: 't'.repeat(32),
        purpose: 'download_range',
        expiresAt: '2027-01-01T00:00:00Z',
        maxRangeBytes: 1024,
        maxUses: 100
      }
    });
    const until = async (name: 'asking' | 'done') => {
      await vi.waitFor(() => expect(instance.status(id)?.state).toBe(name), {
        timeout: 60_000,
        interval: 50
      });
      return instance.status(id)!;
    };
    const asking = await until('asking');
    if (asking.state !== 'asking') throw new Error('not asking');
    const labels = asking.frames.map(({ n }) => ({ n, kind: n % 2 ? 'insert' : 'main' }));
    expect(instance.labels(id, { labels })).toBe('accepted');
    const done = await until('done');
    if (done.state !== 'done') throw new Error('not done');
    return { asked: asking.captions, found: done.found, frameAt };
  } finally {
    await removeTemporaryDirectory(tempRoot);
  }
}

/** The share of letters whose own pixels the layer carries in the colour they were drawn in. */
function carried(
  style: BurnedCaptions,
  frameAt: (n: number) => Frame,
  ink: Rgb,
  active: Rgb,
  top = TOP,
  inShot: (shot: number) => boolean = () => true
) {
  const layerer = createCaptionLayerer(W, style);
  const out = new Uint8ClampedArray(W * layerer.height * 4);
  let whole = 0;
  let all = 0;
  for (let n = 10; n < FRAMES; n += 23) {
    const now = shown(n);
    if (now < 0 || !inShot(Math.floor(n / SHOT))) continue;
    layerer.layer(frameAt(n).subarray(style.top * W * 3, style.bottom * W * 3), 3, out);
    for (let word = 0; word < 3; word++)
      for (let i = 0; i < 4; i++) {
        const want = word === now ? active : ink;
        let same = 0;
        let own = 0;
        for (const [a, b, c, d] of PARTS)
          for (let y = top + b; y < top + d; y++)
            for (let x = at(word, i) + a; x < at(word, i) + c; x++, own++) {
              const o = ((y - style.top) * W + x) * 4;
              const far =
                Math.abs(out[o] - want[0]) +
                Math.abs(out[o + 1] - want[1]) +
                Math.abs(out[o + 2] - want[2]);
              if (out[o + 3] > 230 && far < 40) same++;
            }
        all++;
        if (same >= own * 0.9) whole++;
      }
  }
  expect(all).toBeGreaterThan(20);
  return whole / all;
}

describe('captions learned from a video cut between its phrases', () => {
  it('carries the white words beside the yellow one', async () => {
    const { asked, found, frameAt } = await scan((f, n) => captions(f, n, WHITE, YELLOW, BLACK));
    expect(asked).toBe('sure');
    expect(found.carry).toBe('sure');
    expect(found.doubtful).toEqual([]);
    expect(found.slots).toHaveLength(6);
    expect(carried(found.captions!, frameAt, WHITE, YELLOW)).toBe(1);
  }, 120_000);

  it('carries black words with a white outline on a light picture', async () => {
    const { asked, found, frameAt } = await scan(
      (f, n) => captions(f, n, BLACK, [200, 20, 30], WHITE),
      true
    );
    expect(asked).toBe('sure');
    expect(found.captions?.rim).toBe('light');
    expect(carried(found.captions!, frameAt, BLACK, [200, 20, 30])).toBe(1);
  }, 120_000);

  it('carries grey and cream words beside the yellow one', async () => {
    for (const ink of [
      [185, 185, 185],
      [240, 215, 180]
    ] as Rgb[]) {
      const { asked, found, frameAt } = await scan((f, n) => captions(f, n, ink, YELLOW, BLACK));
      expect(asked).toBe('sure');
      expect(carried(found.captions!, frameAt, ink, YELLOW)).toBe(1);
    }
  }, 120_000);

  it('does not trust a style when the captions stand higher in a few shots', async () => {
    const { asked } = await scan((f, n) =>
      captions(f, n, WHITE, YELLOW, BLACK, [3, 7].includes(Math.floor(n / SHOT)) ? 300 : TOP)
    );
    expect(asked).toBe('unsure');
  }, 120_000);

  it('does not trust a soft shadow that is lost on light shots', async () => {
    const shade = (f: Frame, n: number) => {
      const now = shown(n);
      for (let word = 0; now >= 0 && word < 3; word++)
        for (let i = 0; i < 4; i++)
          for (let r = 6; r > 0; r--)
            for (const [a, b, c, d] of PARTS)
              for (let y = TOP + b - r; y < TOP + d + r; y++)
                for (let x = at(word, i) + a - r; x < at(word, i) + c + r; x++) {
                  const q = (y * W + x) * 3;
                  for (let k = 0; k < 3; k++) f[q + k] *= 0.95;
                }
    };
    const { asked, found, frameAt } = await scan((f, n) => {
      shade(f, n);
      captions(f, n, WHITE, YELLOW, null);
    }, true);
    const whole = found.captions ? carried(found.captions, frameAt, WHITE, YELLOW) : 0;
    expect(whole).toBeLessThan(0.9);
    expect(asked).toBe('unsure');
  }, 120_000);

  it('takes no picture of the colour of the plate along with it', async () => {
    const { asked, found, frameAt } = await scan((f, n) => {
      if (Math.floor(n / SHOT) % 4 === 1) rect(f, 0, 400, 50, H, [8, 8, 10]);
      if (shown(n) >= 0) rect(f, 34, TOP - 16, 493, TOP + 42, BLACK);
      captions(f, n, WHITE, YELLOW, null);
    });
    expect(asked).toBe('sure');
    const style = found.captions!;
    expect(style.boxes).toHaveLength(1);
    const layerer = createCaptionLayerer(W, style);
    const out = new Uint8ClampedArray(W * layerer.height * 4);
    layerer.layer(frameAt(30).subarray(style.top * W * 3, style.bottom * W * 3), 3, out);
    const alpha = (x: number, y: number) => out[((y - style.top) * W + x) * 4 + 3];
    expect([alpha(10, TOP), alpha(28, TOP), alpha(48, TOP), alpha(468, TOP)]).toEqual([
      0, 0, 255, 255
    ]);
    expect(carried(style, frameAt, WHITE, YELLOW)).toBe(1);
  }, 120_000);

  it.each([
    ['grey 70', [70, 70, 70]],
    ['grey 90', [90, 90, 90]],
    ['grey 115', [115, 115, 115]],
    ['dark red', [150, 60, 60]],
    ['dark blue', [40, 90, 150]]
  ] as [string, Rgb][])(
    'loses no %s words in silence',
    async (_, ink) => {
      const { asked, found, frameAt } = await scan((f, n) => captions(f, n, ink, YELLOW, BLACK));
      const whole = found.captions ? carried(found.captions, frameAt, ink, YELLOW) : 0;
      expect([asked, whole === 1]).not.toEqual(['sure', false]);
      expect(asked).not.toBe('none');
    },
    120_000
  );

  it('loses no words that the picture shines through in silence', async () => {
    const { asked } = await scan((f, n) => {
      const under = f.slice();
      captions(f, n, [1, 2, 3], YELLOW, BLACK);
      for (let i = 0; i < f.length; i += 3)
        if (f[i] === 1 && f[i + 1] === 2 && f[i + 2] === 3)
          for (let k = 0; k < 3; k++) f[i + k] = 0.45 * 255 + 0.55 * under[i + k];
    });
    expect(asked).toBe('unsure');
  }, 120_000);

  it.each([
    [215, 165, 135],
    [160, 130, 95],
    [150, 152, 158]
  ] as Rgb[])(
    'takes pieces of the picture level with the words for no ink: %i %i %i',
    async (...c) => {
      const { asked, found } = await scan((f, n) => {
        if ([3, 7].includes(Math.floor(n / SHOT)))
          for (let i = 0; i < 4; i++) {
            rect(f, 395 + i * 32, TOP - 5, 423 + i * 32, TOP + 31, [30, 28, 30]);
            rect(f, 400 + i * 32, TOP + 4, 418 + i * 32, TOP + 26, c);
            rect(f, 404 + i * 32, TOP, 414 + i * 32, TOP + 26, c);
          }
        const now = shown(n);
        for (let word = 0; now >= 0 && word < 2; word++)
          for (let i = 0; i < 4; i++) {
            const x = at(word, i);
            for (const [a, b, d, e] of PARTS)
              rect(f, x + a - 5, TOP + b - 5, x + d + 5, TOP + e + 5, BLACK);
            for (const [a, b, d, e] of PARTS)
              rect(f, x + a, TOP + b, x + d, TOP + e, word === now % 2 ? YELLOW : WHITE);
          }
      });
      expect(asked).toBe('sure');
      expect(found.captions!.inks).toHaveLength(2);
    },
    120_000
  );

  it.each([
    ['in the middle', 40, 500, 110, 430],
    ['from the left', 40, 500, 40, 360]
  ])(
    'does not cut the longer line of a plate, lines %s',
    async (_, a0, a1, b0, b1) => {
      const { asked, found, frameAt } = await scan((f, n) => {
        if (shown(n) >= 0) {
          rect(f, a0, TOP - 16, a1, TOP + 42, BLACK);
          rect(f, b0, TOP + 42, b1, TOP + 90, BLACK);
          captions(f, n, WHITE, YELLOW, null);
          for (let i = 0; i < 6; i++)
            for (const [a, b, c, d] of PARTS)
              rect(
                f,
                b0 + 25 + i * 32 + a,
                TOP + 48 + b,
                b0 + 25 + i * 32 + c,
                TOP + 48 + d,
                WHITE
              );
        }
      });
      const style = found.captions!;
      const layerer = createCaptionLayerer(W, style);
      const out = new Uint8ClampedArray(W * layerer.height * 4);
      layerer.layer(frameAt(30).subarray(style.top * W * 3, style.bottom * W * 3), 3, out);
      const row = TOP - 8 - style.top;
      let left = W;
      let right = 0;
      for (let x = 0; x < W; x++)
        if (out[(row * W + x) * 4 + 3] > 200) [left, right] = [Math.min(left, x), x + 1];
      const intact = Math.abs(left - a0) <= 2 && Math.abs(right - a1) <= 2;
      expect([asked, intact]).not.toEqual(['sure', false]);
    },
    120_000
  );

  it('asks nothing about a logo in a video with no captions', async () => {
    for (const second of [YELLOW, WHITE]) {
      const { asked } = await scan(f => {
        rect(f, 400, 40, 500, 90, second === YELLOW ? YELLOW : [220, 20, 30]);
        if (second === WHITE) rect(f, 430, 55, 470, 75, WHITE);
      });
      expect(asked).not.toBe('unsure');
    }
  }, 120_000);

  it('does not trust a logo when what may be captions stands below it', async () => {
    const logo = (f: Frame) => {
      rect(f, 400, 40, 500, 90, [220, 20, 30]);
      rect(f, 430, 55, 470, 75, WHITE);
    };
    // A script that joins its letters: every word is one piece.
    const joined = await scan((f, n) => {
      logo(f);
      const said = n % SHOT >= 4 && n % SHOT < SHOT - 4;
      for (let w = 0; said && w < 2; w++) {
        const x = 80 + w * 190 - ((Math.floor(n / SHOT) * 11) % 41);
        const colour = w === Math.floor(n / 6) % 2 ? YELLOW : WHITE;
        for (const [grow, c] of [
          [5, BLACK],
          [0, colour]
        ] as const) {
          rect(f, x - grow, TOP + 16 - grow, x + 120 + grow, TOP + 22 + grow, c);
          for (let i = 0; i < 5; i++)
            rect(f, x + i * 28 - grow, TOP - grow, x + i * 28 + 7 + grow, TOP + 22 + grow, c);
        }
      }
    });
    expect(joined.asked).toBe('unsure');
    const few = await scan((f, n) => {
      logo(f);
      const nth = [2, 7].indexOf(Math.floor(n / SHOT));
      if (nth >= 0) captions(f, n, WHITE, YELLOW, BLACK, TOP, nth * 9 - 14);
    });
    expect(few.asked).toBe('unsure');
  }, 120_000);

  it('says so when a title that sways in some of the shots would be lost', async () => {
    const { asked } = await scan((f, n) => {
      captions(f, n, WHITE, YELLOW, BLACK);
      const y = 200 + Math.round(7 * Math.sin(n / 9));
      for (const [grow, c] of [
        [5, BLACK],
        [0, WHITE]
      ] as const)
        for (let i = 0; i < 7 && Math.floor(n / SHOT) < 8; i++)
          for (const [a, b, x, d] of PARTS)
            rect(
              f,
              120 + i * 32 + a - grow,
              y + b - grow,
              120 + i * 32 + x + grow,
              y + d + grow,
              c
            );
    });
    expect(asked).toBe('unsure');
  }, 120_000);

  it('does not take for sure a colour of the picture that stands level with the captions', async () => {
    const { asked } = await scan((f, n) => {
      captions(f, n, WHITE, YELLOW, BLACK, TOP, -45);
      // Fingers on a dark cup, in five shots of thirteen.
      if ([1, 3, 5, 8, 10].includes(Math.floor(n / SHOT)))
        for (let i = 0; i < 3; i++) {
          const x = 435 + i * 32;
          rect(f, x, TOP - 5, x + 28, TOP + 31, [30, 28, 30]);
          rect(f, x + 5, TOP + 4, x + 23, TOP + 26, [215, 165, 135]);
          rect(f, x + 9, TOP, x + 19, TOP + 26, [215, 165, 135]);
        }
    });
    expect(asked).toBe('unsure');
  }, 120_000);

  it('asks nothing about a print on the shirt before a hand-held camera', async () => {
    const { asked } = await scan((f, n) => {
      const shot = Math.floor(n / SHOT);
      if (shot % 2 === 0) {
        const dx = ((shot * 5) % 13) - 6;
        const dy = ((shot * 3) % 7) - 3;
        rect(f, 100 + dx, 520 + dy, 440 + dx, H, [120, 60, 70]);
        for (let i = 0; i < 6; i++)
          for (const [a, b, c, d] of PARTS)
            rect(
              f,
              170 + i * 32 + a + dx,
              600 + b + dy,
              170 + i * 32 + c + dx,
              600 + d + dy,
              WHITE
            );
      }
    });
    expect(asked).toBe('none');
  }, 120_000);

  it('does not trust a strip below when words without an outline stand above it', async () => {
    const { asked } = await scan((f, n) => {
      captions(f, n, WHITE, WHITE, null);
      rect(f, 0, 860, W, H, [20, 20, 90]);
      rect(f, 100, 890, 400, 920, YELLOW);
    }, true);
    expect(asked).toBe('unsure');
  }, 120_000);

  it('says so when only a few shots have captions', async () => {
    const { asked } = await scan((f, n) => {
      // Every phrase is another one: it does not begin where the last one did.
      const nth = [2, 5, 8, 11].indexOf(Math.floor(n / SHOT));
      if (nth >= 0) captions(f, n, WHITE, YELLOW, BLACK, TOP, nth * 9 - 14);
    });
    expect(asked).toBe('unsure');
  }, 120_000);

  it('carries the second line that only some phrases have', async () => {
    const two = (shot: number) => shot % 4 === 1;
    const { asked, found, frameAt } = await scan((f, n) => {
      captions(f, n, WHITE, YELLOW, BLACK);
      if (two(Math.floor(n / SHOT))) captions(f, n, WHITE, YELLOW, BLACK, TOP + 44);
    });
    expect(asked).toBe('sure');
    expect(carried(found.captions!, frameAt, WHITE, YELLOW)).toBe(1);
    expect(carried(found.captions!, frameAt, WHITE, YELLOW, TOP + 44, two)).toBe(1);
  }, 120_000);

  it('carries a plate whole, with every word on it', async () => {
    const plate: Rgb = [250, 200, 20];
    const { asked, found, frameAt } = await scan((f, n) => {
      if (shown(n) >= 0) rect(f, 40, TOP - 16, W - 40, TOP + 42, plate);
      captions(f, n, BLACK, [255, 255, 255], null);
    });
    expect(asked).toBe('sure');
    const style = found.captions!;
    expect(style.boxes).toHaveLength(1);
    expect(carried(style, frameAt, BLACK, [255, 255, 255])).toBe(1);
    const layerer = createCaptionLayerer(W, style);
    const out = new Uint8ClampedArray(W * layerer.height * 4);
    const strip = frameAt(30).subarray(style.top * W * 3, style.bottom * W * 3);
    layerer.layer(strip, 3, out);
    const alpha = (x: number, y: number) => out[((y - style.top) * W + x) * 4 + 3];
    expect([alpha(44, TOP - 12), alpha(W - 44, TOP + 38), alpha(20, TOP)]).toEqual([255, 255, 0]);
  }, 120_000);

  it('trusts a bar under the picture, which is carried with all that is written on it', async () => {
    const { asked, found } = await scan((f, n) => {
      // Not flat: a flat strip at the edge is the black of the picture.
      for (let x = 0; x < W; x += 12) rect(f, x, H - 100, x + 12, H, [10 + (x % 96), 14, 40]);
      captions(f, n, WHITE, YELLOW, null, H - 60);
    });
    expect(found.captions?.kind).toBe('bar');
    expect(asked).toBe('sure');
    expect(found.doubtful).toEqual([]);
  }, 120_000);

  it('says so before the question when the letters have no edge to be told by', async () => {
    const { asked, found } = await scan((f, n) => captions(f, n, WHITE, WHITE, null), true);
    expect(asked).toBe('unsure');
    expect(found.carry).toBe('unsure');
  }, 120_000);

  it('takes a white shirt, a bright sky and a logo for no captions', async () => {
    const { asked, found } = await scan((f, n) => {
      const shot = Math.floor(n / SHOT);
      // The presenter's shirt, in every shot of them; the sky of some inserts; a logo of one.
      if (shot % 2 === 0) rect(f, 120, 520, 420, H, [250, 250, 250]);
      else if (shot % 4 === 1) rect(f, 0, 0, W, 420, [235, 244, 255]);
      if (shot === 3)
        for (let i = 0; i < 5; i++)
          for (const [a, b, c, d] of PARTS)
            rect(f, 180 + i * 32 + a, 700 + b, 180 + i * 32 + c, 700 + d, WHITE);
    });
    expect(asked).toBe('none');
    expect(found.captions).toBeNull();
    expect(found.doubtful).toEqual([]);
  }, 120_000);

  it('takes no white of the shirt for the ink of yellow captions', async () => {
    const { found } = await scan((f, n) => {
      if (Math.floor(n / SHOT) % 2 === 0) rect(f, 0, 560, W, H, [250, 250, 250]);
      captions(f, n, YELLOW, YELLOW, BLACK);
    });
    const white = found.captions!.inks.filter(ink => Math.min(...ink) > 200);
    expect(white).toEqual([]);
  }, 120_000);
});

describe('what is said of the captions', () => {
  const check = (frame: number, kept: number, unsure: number, seen = 0, missed = 0) => ({
    frame,
    kept,
    unsure,
    seen,
    missed
  });

  it('takes the rows of letters over rows that only stayed put', () => {
    const rows = { top: 600, bottom: 660 };
    const stay = (top: number, bottom: number) => ({ top, bottom, persistence: 0.4 });
    expect(captionRows(null, { rows: null }, H)).toBeNull();
    expect(captionRows(stay(10, 60), { rows: null }, H)).toEqual(stay(10, 60));
    expect(captionRows(null, { rows }, H)).toMatchObject(rows);
    expect(captionRows(stay(10, 60), { rows }, H)).toMatchObject(rows);
    expect(captionRows(stay(590, 640), { rows }, H)).toMatchObject({ top: 590, bottom: 660 });
    // A bar along the edge is taken whole, however low the letters on it are.
    const bar = { top: 500, bottom: H, persistence: 0.95 };
    expect(captionRows(bar, { rows }, H)).toEqual(bar);
    // Letters half off the strip that stayed do not stand on a bar.
    expect(captionRows(stay(590, 640), { rows }, H)!.persistence).toBe(0);
    expect(captionRows(stay(590, 655), { rows }, H)!.persistence).toBe(0.4);
    // What stayed put down to the edge of the frame is a coat, not a caption.
    expect(captionRows(stay(610, H), { rows }, H)).toMatchObject(rows);
  });

  it('trusts a style only when it takes the letters that were seen', () => {
    expect(lettersCarry([check(1, 20, 0, 20, 0)])).toBe(true);
    expect(lettersCarry([check(1, 20, 0, 20, 8)])).toBe(false);
    expect(lettersCarry([check(1, 0, 0)])).toBe(false);
    // Nobody saw a letter, so nobody can say that none is lost.
    expect(lettersCarry([check(1, 20, 0, 0, 0)])).toBe(false);
  });

  it('marks every place when the style is not trusted, and only the bad ones when it is', () => {
    const slots = [
      { start: 0, end: 10 },
      { start: 20, end: 30 }
    ];
    const checks = [check(5, 20, 0), check(25, 5, 15)];
    expect(doubtfulPlaces(slots, checks, 'none')).toEqual([]);
    expect(doubtfulPlaces(slots, checks, 'sure')).toEqual([1]);
    expect(doubtfulPlaces(slots, checks, 'unsure')).toEqual([0, 1]);
  });
});
