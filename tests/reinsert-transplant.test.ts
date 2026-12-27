import { describe, expect, it } from 'vitest';
import {
  createBandFinder,
  createCaptionLayerer,
  createInkMasker,
  createStyleLearner,
  distance,
  distancePixels,
  doubtfulSlots,
  inkSampleFrames,
  captionCutFrames,
  persistenceCuts,
  shadowSampleFrames,
  LETTER,
  PLATE,
  type BurnedCaptions
} from '../packages/shared/src/reinsert/index.js';

const W = 1080;
const BAND = 80;
const WHITE: [number, number, number] = [255, 255, 255];

/** An RGB strip (W × h) of one colour. */
function strip(h: number, rgb: [number, number, number]): Uint8Array {
  const out = new Uint8Array(W * h * 3);
  for (let i = 0; i < out.length; i += 3) out.set(rgb, i);
  return out;
}
const put = (s: Uint8Array, x: number, y: number, rgb: readonly number[]) =>
  s.set(rgb, (y * W + x) * 3);
function rect(s: Uint8Array, x0: number, y0: number, w: number, h: number, rgb: readonly number[]) {
  for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) put(s, x, y, rgb);
}
/** A letter: a white bar with a black outline of `ring` pixels (as `distance` counts them), drawn over whatever is there. */
function letter(s: Uint8Array, x0: number, y0: number, w: number, h: number, ring = 3) {
  for (let y = y0 - ring; y < y0 + h + ring; y++) {
    for (let x = x0 - ring; x < x0 + w + ring; x++) {
      const dx = Math.max(x0 - x, 0, x - (x0 + w - 1));
      const dy = Math.max(y0 - y, 0, y - (y0 + h - 1));
      const thirds = 3 * Math.max(dx, dy) + Math.min(dx, dy);
      if (thirds > 0 && distancePixels(thirds) <= ring) put(s, x, y, [0, 0, 0]);
    }
  }
  rect(s, x0, y0, w, h, WHITE);
}
const lightPicture = (): Uint8Array => {
  const s = strip(BAND, [200, 180, 160]);
  for (let y = 0; y < BAND; y++)
    for (let x = 0; x < W; x++) put(s, x, y, [190 + ((x + y) % 20), 180, 150 + (x % 30)]);
  return s;
};
const alphaAt = (out: Uint8ClampedArray, x: number, y: number) => out[(y * W + x) * 4 + 3];

const over = (shadow: number[]): BurnedCaptions => ({
  top: 500,
  bottom: 500 + BAND,
  lineTop: 518,
  lineBottom: 562,
  kind: 'over',
  inks: [WHITE],
  boxes: [],
  shadow,
  ringLuma: 110
});

describe('ink mask', () => {
  it('takes a letter with an outline and refuses a bright spot without one', () => {
    const band = lightPicture();
    letter(band, 100, 25, 6, 30);
    rect(band, 300, 25, 8, 30, WHITE); // a white object of the old picture: no dark ring around it
    const masker = createInkMasker(W, BAND, [WHITE], 44);
    const found = masker.run(band, 3, 110);
    expect(found).toEqual({ kept: 1, dropped: 1, unsure: 0 });
    expect(masker.mask[30 * W + 102]).toBe(LETTER);
    expect(masker.mask[30 * W + 303]).toBe(0);
  });

  it('keeps a thin piece standing in a line of letters and refuses the same piece alone', () => {
    const withLine = lightPicture();
    letter(withLine, 100, 25, 6, 30);
    // a thin stroke next to the letter with an outline too weak to pass alone: dark on one side only
    rect(withLine, 130, 30, 2, 20, WHITE);
    for (let y = 30; y < 50; y++) for (const x of [127, 128, 129]) put(withLine, x, y, [0, 0, 0]);
    const masker = createInkMasker(W, BAND, [WHITE], 44);
    expect(masker.run(withLine, 3, 110).dropped).toBe(0);
    expect(masker.mask[40 * W + 130]).toBe(LETTER);

    const alone = lightPicture();
    rect(alone, 130, 30, 2, 20, WHITE);
    for (let y = 30; y < 50; y++) for (const x of [127, 128, 129]) put(alone, x, y, [0, 0, 0]);
    const second = createInkMasker(W, BAND, [WHITE], 44);
    expect(second.run(alone, 3, 110)).toEqual({ kept: 0, dropped: 0, unsure: 1 });
  });

  it('refuses a piece taller than the caption rows', () => {
    const band = lightPicture();
    letter(band, 100, 8, 6, 64, 3);
    expect(createInkMasker(W, BAND, [WHITE], 30).run(band, 3, 110)).toEqual({
      kept: 0,
      dropped: 1,
      unsure: 0
    });
  });

  it('fills a plate row by row, whatever is written on it, and reads RGBA the same as RGB', () => {
    const red: [number, number, number] = [200, 30, 30];
    const band = lightPicture();
    rect(band, 200, 20, 300, 40, red);
    rect(band, 220, 30, 8, 20, [20, 20, 120]); // a dark letter on the plate: not an ink colour
    const masker = createInkMasker(W, BAND, [WHITE, red], 44);
    masker.run(band, 3, 110);
    expect(masker.mask[40 * W + 224]).toBe(PLATE);
    expect(masker.mask[40 * W + 199]).toBe(0);
    const rgb = Uint8Array.from(masker.mask);
    const rgba = new Uint8Array(W * BAND * 4);
    for (let i = 0; i < W * BAND; i++) {
      rgba.set(band.subarray(i * 3, i * 3 + 3), i * 4);
      rgba[i * 4 + 3] = 255;
    }
    masker.run(rgba, 4, 110);
    expect(masker.mask).toEqual(rgb);
  });

  it('measures the distance to the letters in thirds of a pixel, a diagonal step as 4', () => {
    const mask = new Uint8Array(10 * 5);
    mask[2 * 10 + 4] = LETTER;
    const d = distance(mask, 10, 5, new Uint8Array(50));
    expect(d[2 * 10 + 4]).toBe(0);
    expect(d[2 * 10 + 7]).toBe(9);
    expect(d[1 * 10 + 5]).toBe(4);
    // one across and two up: 7 thirds, where a grid walk would say 3 pixels
    expect(d[0 * 10 + 5]).toBe(7);
    expect(d[0 * 10 + 0]).toBe(2 * 4 + 2 * 3);
    expect(distance(new Uint8Array(50), 10, 5, new Uint8Array(50))[0]).toBe(255);
    expect([3, 4, 5, 7, 8, 9, 255].map(distancePixels)).toEqual([1, 1, 2, 2, 3, 3, 85]);
  });
});

describe('caption layer', () => {
  const SHADOW = [0.6, 0.5, 0.4, 0.3, 0.2, 0.1, 0, 0, 0, 0, 0, 0, 0, 0];

  it('makes the fill opaque, the shadow black with the opacity of its distance, the rest clear', () => {
    const band = lightPicture();
    letter(band, 100, 25, 6, 30);
    const layerer = createCaptionLayerer(W, over(SHADOW));
    const out = new Uint8ClampedArray(W * BAND * 4).fill(7);
    const stats = layerer.layer(band, 3, out);
    expect(stats).toEqual({ kept: 1, dropped: 0, unsure: 0 });
    // fill
    expect(Array.from(out.subarray((40 * W + 102) * 4, (40 * W + 102) * 4 + 4))).toEqual([
      255, 255, 255, 255
    ]);
    // 1, 3 and 6 pixels to the left of the letter
    expect(alphaAt(out, 99, 40)).toBe(Math.round(0.6 * 255));
    expect(alphaAt(out, 97, 40)).toBe(Math.round(0.4 * 255));
    expect(alphaAt(out, 94, 40)).toBe(Math.round(0.1 * 255));
    // beyond the shadow, and far away: clear, with no colour left over from the last frame
    expect(Array.from(out.subarray((40 * W + 93) * 4, (40 * W + 93) * 4 + 4))).toEqual([
      0, 0, 0, 0
    ]);
    expect(Array.from(out.subarray(0, 4))).toEqual([0, 0, 0, 0]);
    // the shadow is black
    const shadowPixel = (40 * W + 97) * 4;
    expect(Array.from(out.subarray(shadowPixel, shadowPixel + 3))).toEqual([0, 0, 0]);
  });

  it('copies the ring next to the fill when the outline is solid', () => {
    const band = lightPicture();
    letter(band, 100, 25, 6, 30);
    const layerer = createCaptionLayerer(
      W,
      over([0.9, 0.95, 0.9, 0.5, 0.2, 0, 0, 0, 0, 0, 0, 0, 0, 0])
    );
    const out = new Uint8ClampedArray(W * BAND * 4);
    layerer.layer(band, 3, out);
    // distance 1 is copied from the band (the black outline of the old picture), opaque
    expect(Array.from(out.subarray((40 * W + 99) * 4, (40 * W + 99) * 4 + 4))).toEqual([
      0, 0, 0, 255
    ]);
    // distance 2 takes the second step of the shadow
    expect(alphaAt(out, 98, 40)).toBe(Math.round(0.95 * 255));
  });

  it('carries the edge of a letter as its share of the ink over the shadow, not as a step', () => {
    const band = lightPicture();
    letter(band, 100, 25, 6, 30);
    // The column beside the fill is half ink, half outline, as a renderer leaves it.
    rect(band, 99, 25, 1, 30, [128, 128, 128]);
    const out = new Uint8ClampedArray(W * BAND * 4);
    createCaptionLayerer(W, over(SHADOW)).layer(band, 3, out);
    const edge = (40 * W + 99) * 4;
    // half of the ink over a shadow of 0.6: 1 - 0.5 * 0.4 opaque, and as bright as half the ink
    expect(out[edge + 3]).toBeGreaterThanOrEqual(202);
    expect(out[edge + 3]).toBeLessThanOrEqual(206);
    const lit = (out[edge] * out[edge + 3]) / 255;
    expect(lit).toBeGreaterThan(120);
    expect(lit).toBeLessThan(136);
    // one more pixel out is the outline alone
    expect(Array.from(out.subarray(edge - 4, edge))).toEqual([0, 0, 0, Math.round(0.5 * 255)]);
  });

  it('does not take the old picture beside a letter for its edge', () => {
    const band = lightPicture();
    // No outline in the old frame here: the pixels beside the fill are the old picture.
    rect(band, 100, 25, 6, 30, WHITE);
    rect(band, 94, 20, 6, 40, [20, 20, 20]);
    rect(band, 106, 20, 6, 40, [20, 20, 20]);
    rect(band, 99, 25, 1, 30, [230, 200, 40]);
    const out = new Uint8ClampedArray(W * BAND * 4);
    createCaptionLayerer(W, over(SHADOW)).layer(band, 3, out);
    const edge = (40 * W + 99) * 4;
    // a yellow thing is not on the way from the dark surround to white: mostly shadow, little of it
    expect(out[edge + 3]).toBeLessThan(Math.round(0.6 * 255) + 60);
  });

  it('closes the gap a profile leaves beside the fill, where the ink was what was bright', () => {
    const band = lightPicture();
    letter(band, 100, 25, 6, 30, 6);
    const learned = [0.03, 0.74, 0.85, 0.8, 0.7, 0.6, 0.5, 0.4, 0.3, 0.2, 0.1, 0, 0, 0];
    const out = new Uint8ClampedArray(W * BAND * 4);
    createCaptionLayerer(W, over(learned)).layer(band, 3, out);
    // 1 and 2 pixels out take the strongest step up to just past the edge, not 0.03 and 0.74
    expect(alphaAt(out, 99, 40)).toBe(Math.round(0.85 * 255));
    expect(alphaAt(out, 98, 40)).toBe(Math.round(0.85 * 255));
    expect(alphaAt(out, 97, 40)).toBe(Math.round(0.85 * 255));
    expect(alphaAt(out, 96, 40)).toBe(Math.round(0.8 * 255));
  });

  it('reads the shadow between its steps and lets one cut at the last step fade out', () => {
    const band = lightPicture();
    letter(band, 100, 25, 6, 30);
    const cut = [0.9, 0.9, 0.9, 0.84, 0.78, 0.72, 0.66, 0.6, 0.54, 0.48, 0.42, 0.36, 0.3, 0.24];
    const out = new Uint8ClampedArray(W * BAND * 4);
    createCaptionLayerer(W, over(cut)).layer(band, 3, out);
    // 14 pixels out is the last step; then it falls as it fell (0.06 a pixel) to nothing
    expect(alphaAt(out, 86, 40)).toBe(Math.round(0.24 * 255));
    expect(alphaAt(out, 85, 40)).toBe(Math.round(0.18 * 255));
    expect(alphaAt(out, 83, 40)).toBe(Math.round(0.06 * 255));
    expect(alphaAt(out, 82, 40)).toBe(0);
    // off the axis the distance is not whole: two up from the corner and four out is 4⅔ pixels
    const between = alphaAt(out, 96, 23);
    expect(between).toBeLessThan(Math.round(0.84 * 255));
    expect(between).toBeGreaterThan(Math.round(0.78 * 255));
  });

  it('carries a plate whole and leaves no shadow around it', () => {
    const red: [number, number, number] = [200, 30, 30];
    const band = lightPicture();
    rect(band, 200, 20, 300, 40, red);
    rect(band, 220, 30, 8, 20, [20, 20, 120]);
    const captions: BurnedCaptions = { ...over(SHADOW), inks: [WHITE, red] };
    const out = new Uint8ClampedArray(W * BAND * 4);
    createCaptionLayerer(W, captions).layer(band, 3, out);
    expect(Array.from(out.subarray((40 * W + 224) * 4, (40 * W + 224) * 4 + 4))).toEqual([
      20, 20, 120, 255
    ]);
    expect(alphaAt(out, 199, 40)).toBe(0);
    expect(alphaAt(out, 250, 19)).toBe(0);
  });

  it('draws nothing where there is no caption, and counts a refused piece', () => {
    const band = lightPicture();
    rect(band, 300, 25, 8, 30, WHITE);
    const out = new Uint8ClampedArray(W * BAND * 4).fill(9);
    const stats = createCaptionLayerer(W, over(SHADOW)).layer(band, 3, out);
    expect(stats).toEqual({ kept: 0, dropped: 1, unsure: 0 });
    expect(out.every(v => v === 0)).toBe(true);
  });

  it('carries the box behind the active word whole, with its letters', () => {
    const violet: [number, number, number] = [120, 60, 200];
    const band = lightPicture();
    rect(band, 200, 20, 200, 40, violet);
    letter(band, 230, 28, 6, 24); // a word standing in the box
    letter(band, 300, 28, 6, 24);
    const captions: BurnedCaptions = { ...over(SHADOW), boxes: [violet] };
    const out = new Uint8ClampedArray(W * BAND * 4);
    createCaptionLayerer(W, captions).layer(band, 3, out);
    expect(Array.from(out.subarray((25 * W + 210) * 4, (25 * W + 210) * 4 + 4))).toEqual([
      120, 60, 200, 255
    ]);
    expect(alphaAt(out, 199, 40)).toBe(0);
    // without the box colour the box is not carried
    const plain = new Uint8ClampedArray(W * BAND * 4);
    createCaptionLayerer(W, over(SHADOW)).layer(band, 3, plain);
    expect(alphaAt(plain, 210, 25)).toBe(0);
  });

  it('makes the whole strip opaque for a bar', () => {
    const bar: BurnedCaptions = {
      top: 900,
      bottom: 900 + BAND,
      lineTop: 900,
      lineBottom: 900 + BAND,
      kind: 'bar',
      inks: [],
      boxes: [],
      shadow: [],
      ringLuma: 110
    };
    const band = lightPicture();
    const out = new Uint8ClampedArray(W * BAND * 4);
    expect(createCaptionLayerer(W, bar).layer(band, 3, out)).toEqual({
      kept: 0,
      dropped: 0,
      unsure: 0
    });
    let wrong = 0;
    for (let i = 0; i < W * BAND; i++)
      if (
        out[i * 4 + 3] !== 255 ||
        out[i * 4] !== band[i * 3] ||
        out[i * 4 + 2] !== band[i * 3 + 2]
      )
        wrong++;
    expect(wrong).toBe(0);
  });

  it('reuses its buffers: the same frame twice gives the same layer', () => {
    const band = lightPicture();
    letter(band, 100, 25, 6, 30);
    letter(band, 140, 25, 6, 30);
    const layerer = createCaptionLayerer(W, over(SHADOW));
    const a = new Uint8ClampedArray(W * BAND * 4);
    const b = new Uint8ClampedArray(W * BAND * 4);
    layerer.layer(band, 3, a);
    layerer.layer(lightPicture(), 3, b); // a different frame in between
    layerer.layer(band, 3, b);
    expect(b).toEqual(a);
  });

  it('refuses buffers that are too small', () => {
    const layerer = createCaptionLayerer(W, over(SHADOW));
    expect(() =>
      layerer.layer(new Uint8Array(10), 3, new Uint8ClampedArray(W * BAND * 4))
    ).toThrow();
    expect(() => layerer.layer(lightPicture(), 3, new Uint8ClampedArray(10))).toThrow();
  });
});

describe('doubtful places', () => {
  it('marks a place with more than 15 % unsure pieces, or all of them when the style is not learned', () => {
    const stats = [
      { kept: 90, unsure: 10 },
      { kept: 80, unsure: 20 },
      { kept: 0, unsure: 0 },
      { kept: 85, unsure: 15 }
    ];
    expect(doubtfulSlots(stats, true)).toEqual([1]);
    expect(doubtfulSlots(stats, false)).toEqual([0, 1, 2, 3]);
  });
});

describe('band and style', () => {
  it('finds the rows whose pixels stay put when the picture changes', () => {
    const w = 40;
    const h = 60;
    const finder = createBandFinder(w, h);
    for (let pair = 0; pair < 6; pair++) {
      const before = new Uint8Array(w * h * 3).fill(0);
      const after = new Uint8Array(w * h * 3).fill(255);
      for (let y = 40; y < 52; y++)
        for (let x = 5; x < 25; x++)
          for (const f of [before, after]) f.set([255, 255, 255], (y * w + x) * 3);
      finder.push(before, after);
    }
    const r = finder.finish();
    expect(r.used).toBe(6);
    expect(r.main).toMatchObject({ top: 40, bottom: 52 });
    expect(r.palette[0]).toEqual({ rgb: [255, 255, 255], share: 1 });
    expect(r.chromeShare).toBeCloseTo((12 * 20) / (w * h), 6);
    expect(createBandFinder(w, h).finish().main).toBeNull();
  });

  it('does not take the flat bars of a letterbox or a pillarbox for the caption band', () => {
    const w = 120;
    const h = 100;
    const finder = createBandFinder(w, h);
    for (let pair = 0; pair < 6; pair++) {
      // Black bars at the sides (columns 0-29 and 90-119); a picture in the middle that changes;
      // a white caption at rows 70-80 that stays.
      const frames = [30 + pair * 10, 150 + pair * 10].map(grey => {
        const f = new Uint8Array(w * h * 3);
        for (let y = 0; y < h; y++)
          for (let x = 30; x < 90; x++) f.set([grey, grey, (x * 3 + y) % 255], (y * w + x) * 3);
        for (let y = 70; y < 80; y++)
          for (let x = 40; x < 80; x += 2) f.set([255, 255, 255], (y * w + x) * 3);
        return f;
      });
      finder.push(frames[0], frames[1]);
    }
    const r = finder.finish();
    expect(r.main).toMatchObject({ top: 70, bottom: 80 });
    expect(r.palette[0].rgb).toEqual([255, 255, 255]);
  });

  it('reads only cuts where the picture changed completely and that are the edge of a place', () => {
    const segments = [
      { start: 0, jump: 0 },
      { start: 100, jump: 80 },
      { start: 200, jump: 12 },
      { start: 300, jump: 40 }
    ];
    expect(
      persistenceCuts(
        [
          { start: 100, end: 200 },
          { start: 300, end: 400 }
        ],
        segments,
        500
      )
    ).toEqual([100, 300]);
  });

  it('picks sample frames inside places and across the video', () => {
    const frames = inkSampleFrames([
      { start: 100, end: 110 },
      { start: 500, end: 3000 }
    ]);
    expect(frames.every(n => (n >= 102 && n < 108) || (n >= 502 && n < 2998))).toBe(true);
    expect(frames.length).toBeGreaterThan(100);
    expect(frames.length).toBeLessThan(330);
    const shadow = shadowSampleFrames([
      { start: 100, end: 110 },
      { start: 500, end: 3000 }
    ]);
    expect(shadow.every(n => (n >= 102 && n < 108) || (n >= 502 && n < 2998))).toBe(true);
    expect(shadow.length).toBeGreaterThan(100);
    expect(shadow.length).toBeLessThan(250);
  });

  it('picks the hard cuts to read pairs at', () => {
    expect(
      captionCutFrames(
        [
          { start: 0, jump: 0 },
          { start: 50, jump: 90 },
          { start: 80, jump: 10 },
          { start: 400, jump: 40 }
        ],
        400
      )
    ).toEqual([50]);
  });

  it('learns the ink and the outline from frames of old inserts', () => {
    const H = 300;
    const main = { top: 100, bottom: 160, persistence: 0.5 };
    const learner = createStyleLearner({
      width: W,
      height: H,
      main,
      palette: [{ rgb: WHITE, share: 0.5 }]
    });
    expect(learner.kind).toBe('over');
    expect([learner.bandTop, learner.bandBottom]).toEqual([82, 178]);
    const height = learner.bandBottom - learner.bandTop;
    const frame = (n: number) => {
      const s = new Uint8Array(W * height * 3);
      for (let y = 0; y < height; y++)
        for (let x = 0; x < W; x++) put(s, x, y, [200 + (n % 5), 190, 170]);
      for (let i = 0; i < 10; i++) letter(s, 60 + i * 90, 30 + (n % 3), 8, 36, 3);
      return s;
    };
    for (let n = 0; n < 12; n++) learner.pushInkSample(frame(n));
    expect(learner.finishInks()).toEqual([WHITE]);
    expect(learner.learned).toBe(false);
    for (let n = 0; n < 6; n++) learner.pushShadowSample(frame(n));
    expect(learner.learned).toBe(true);
    const captions = learner.finish()!;
    expect(captions).toMatchObject({
      kind: 'over',
      top: 82,
      bottom: 178,
      inks: [WHITE],
      ringLuma: 110
    });
    expect(captions.shadow).toHaveLength(14);
    // black outline up to 3 px: fully dark there, nothing beyond
    expect(captions.shadow.slice(0, 3).every(a => a > 0.95)).toBe(true);
    expect(captions.shadow[3]).toBeLessThan(0.05);
    expect(captions.shadow[8]).toBe(0);
  });

  it('counts captions on plates as learned: a plate has no shadow to learn', () => {
    const yellow: [number, number, number] = [255, 204, 17];
    const learner = createStyleLearner({
      width: W,
      height: 300,
      main: { top: 100, bottom: 160, persistence: 0.5 },
      palette: [{ rgb: yellow, share: 0.5 }]
    });
    const height = learner.bandBottom - learner.bandTop;
    const frame = (n: number) => {
      const s = new Uint8Array(W * height * 3);
      for (let y = 0; y < height; y++)
        for (let x = 0; x < W; x++) put(s, x, y, [90, 100 + (n % 7), 120]);
      rect(s, 300, 30, 400, 40, yellow);
      rect(s, 330, 40, 6, 20, [0, 0, 0]);
      return s;
    };
    for (let n = 0; n < 10; n++) learner.pushInkSample(frame(n));
    expect(learner.finishInks()).toEqual([yellow]);
    for (let n = 0; n < 4; n++) learner.pushShadowSample(frame(n));
    expect(learner.learned).toBe(false);
    learner.pushShadowSample(frame(5));
    expect(learner.learned).toBe(true);
    expect(learner.finish()?.shadow.every(a => a === 0)).toBe(true);
  });

  it('finds no captions when no colour is steady', () => {
    const learner = createStyleLearner({
      width: W,
      height: 300,
      main: { top: 100, bottom: 160, persistence: 0.5 },
      palette: []
    });
    expect(learner.finishInks()).toEqual([]);
    expect(learner.finish()).toBeNull();
  });

  it('treats a strip that stays and touches the edge as a bar, with nothing to learn', () => {
    const learner = createStyleLearner({
      width: W,
      height: 1080,
      main: { top: 960, bottom: 1080, persistence: 0.9 },
      palette: []
    });
    expect(learner.kind).toBe('bar');
    expect(learner.learned).toBe(true);
    expect(learner.finish()).toEqual({
      top: 960,
      bottom: 1080,
      lineTop: 960,
      lineBottom: 1080,
      kind: 'bar',
      inks: [],
      boxes: [],
      shadow: [],
      ringLuma: 110
    });
    // the same strip in the middle of the frame is not a bar
    expect(
      createStyleLearner({
        width: W,
        height: 1080,
        main: { top: 500, bottom: 620, persistence: 0.9 },
        palette: []
      }).kind
    ).toBe('over');
    // and an edge strip that does not stay is not a bar
    expect(
      createStyleLearner({
        width: W,
        height: 1080,
        main: { top: 960, bottom: 1080, persistence: 0.4 },
        palette: []
      }).kind
    ).toBe('over');
  });
});
