// @vitest-environment jsdom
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
      if (sharpness.counting) sharpness.busy(own);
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

describe('the uploads of the wall pictures', () => {
  let uploads = 0;
  beforeEach(() => {
    uploads = 0;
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
