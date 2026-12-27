// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSharpness } from '../apps/web/src/hive/sharpness';
import { createTextures } from '../apps/web/src/hive/wall/textures';

vi.mock('../apps/web/src/hive/wall/scenes', () => ({
  REST: 0.5,
  SCENES: new Proxy({}, { get: () => () => undefined }),
  quietScene: () => undefined
}));
vi.mock('../apps/web/src/hive/wall/stills', () => ({
  stillsSettled: () => true,
  stillsReady: () => 0
}));

describe('the sharpness of the wall', () => {
  /** Runs frames of one length, `own` ms of each on the main thread; returns the steps taken. */
  const run = (length: number, own: number, frames = 400) => {
    const sharpness = createSharpness(2, () => 1);
    const steps: number[] = [];
    let dpr = 2;
    for (let index = 0; index < frames; index += 1) {
      sharpness.busy(own);
      const next = sharpness.frame(length, dpr);
      if (next !== null) steps.push((dpr = next));
    }
    return steps;
  };

  it('goes down when the graphics card is late', () => {
    expect(run(33, 5)[0]).toBeCloseTo(1.86);
  });

  it('is left alone when the main thread is what is late', () => {
    expect(run(33, 28)).toEqual([]);
  });

  it('is left alone on a smooth machine', () => {
    expect(run(16.7, 14)).toEqual([]);
  });
});

describe('a machine that cannot carry the wall', () => {
  /**
   * Gives frames until the wall is found hopeless or `seconds` are over. `length` may depend on
   * the sharpness, as it does where the graphics card is what is late.
   */
  const watch = (
    length: number | ((dpr: number, index: number) => number),
    { own = 5, seconds = 30, loading = false, dpr = 2 } = {}
  ) => {
    const sharpness = createSharpness(2, () => 1);
    const steps: number[] = [];
    let time = 0;
    for (let index = 0; time < seconds * 1000 && !sharpness.hopeless; index += 1) {
      const frame = typeof length === 'number' ? length : length(dpr, index);
      time += frame;
      sharpness.busy(own);
      const next = sharpness.frame(frame, dpr, loading);
      if (next !== null) steps.push((dpr = next));
    }
    return { hopeless: sharpness.hopeless, seconds: time / 1000, steps };
  };

  it.each([45, 60, 100, 250, 400])('is known within three seconds at %i ms a frame', length => {
    const { hopeless, seconds, steps } = watch(length);
    expect(hopeless).toBe(true);
    expect(seconds).toBeGreaterThanOrEqual(1.9);
    expect(seconds).toBeLessThanOrEqual(3);
    // The least sharpness was tried first, and at once.
    expect(steps).toEqual([1]);
  });

  it('is known when the processor is what is late, without a useless step', () => {
    const { hopeless, seconds, steps } = watch(70, { own: 65 });
    expect(hopeless).toBe(true);
    expect(seconds).toBeLessThanOrEqual(3);
    expect(steps).toEqual([]);
  });

  it('keeps the wall where the least sharpness is enough', () => {
    const { hopeless, steps } = watch(dpr => (dpr > 1.2 ? 60 : 16.7), { seconds: 4 });
    expect(hopeless).toBe(false);
    expect(steps[0]).toBe(1);
  });

  it('is not a sleeping tab, a computer that wakes for a moment, or a hitch', () => {
    expect(watch((_, index) => (index === 200 ? 600_000 : 16.7), { seconds: 640 }).hopeless).toBe(
      false
    );
    expect(
      watch((_, index) => (index === 200 || index === 201 ? 600_000 : 16.7), { seconds: 1240 })
        .hopeless
    ).toBe(false);
    expect(watch((_, index) => (index % 60 ? 16.7 : 200)).hopeless).toBe(false);
  });

  it('is known by uneven frames too', () => {
    const { hopeless, seconds } = watch((_, index) => (index % 2 ? 16.7 : 300));
    expect(hopeless).toBe(true);
    expect(seconds).toBeLessThan(4);
  });

  it('is known although new cells keep bringing pictures', () => {
    const sharpness = createSharpness(1, () => 1);
    sharpness.frame(16.7, 1, false);
    let time = 0;
    for (let index = 0; time < 30_000 && !sharpness.hopeless; index += 1) {
      time += 60;
      sharpness.frame(60, 1, index % 10 === 0);
    }
    expect(time).toBeLessThanOrEqual(3000);
  });

  it('is not a screen or a battery saver that gives thirty frames a second', () => {
    expect(watch(33.4).hopeless).toBe(false);
  });

  it('is given longer while the pictures are still coming', () => {
    const { hopeless, seconds, steps } = watch(100, { loading: true });
    expect(steps).toEqual([1]);
    expect(hopeless).toBe(true);
    expect(seconds).toBeGreaterThan(5);
    expect(seconds).toBeLessThan(7);
  });
});

describe('the uploads of the wall pictures', () => {
  let uploads = 0;
  beforeEach(() => {
    uploads = 0;
    // The start gives a frame a time limit; a busy computer would run out of it here.
    vi.spyOn(performance, 'now').mockReturnValue(0);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
      this: HTMLCanvasElement
    ) {
      const nothing = () => undefined;
      return {
        canvas: this,
        setTransform: nothing,
        clearRect: nothing,
        transform: nothing
      } as unknown as RenderingContext;
    } as typeof HTMLCanvasElement.prototype.getContext);
  });
  afterEach(() => vi.restoreAllMocks());

  it('lets a picture that waits for its size take turns with the one at play', () => {
    const gl = new Proxy({} as WebGL2RenderingContext, {
      get: (_, key) => (key === 'texImage2D' ? () => void (uploads += 1) : () => ({}))
    });
    const textures = createTextures(gl, {
      lang: () => 'uk',
      small: false,
      everyFrameComplete: false
    });
    let phase = 0;
    /** One frame with a picture at play and a resting one; returns pictures sent to the card. */
    const frame = (restRadius: number) => {
      uploads = 0;
      textures.beginFrame(performance.now(), 0.016, 1);
      textures.want('compress', 60);
      textures.want('transcribe', restRadius);
      textures.plan(true);
      // The picture at play is the nearer one, so it takes the frame first and the other waits.
      textures.get('compress', (phase += 0.01));
      const rest = textures.get('transcribe', null)!;
      textures.endFrame();
      return { sent: uploads / 2, size: rest.size };
    };
    frame(40);
    frame(40);
    const sizes = new Set<number>();
    for (let index = 0; index < 12; index += 1) {
      const { sent, size } = frame(200);
      expect(sent).toBe(1);
      sizes.add(size);
    }
    // It still gets its new size, only a frame or two later.
    expect(sizes.has(512)).toBe(true);
  });
});

it('gives the root its name back for the transitions of the whole page', () => {
  // HeroUI says `:root { view-transition-name: none }`: without a rule of ours nothing moves.
  const sheet = readFileSync('apps/web/src/styles/hive-home.css', 'utf8');
  const rule = /:root:is\(([^)]*)\) \{\s*view-transition-name: root;/u.exec(sheet)?.[1] ?? '';
  for (const name of ['data-hive-travel', 'data-hive-melt']) expect(rule).toContain(`[${name}]`);
});
