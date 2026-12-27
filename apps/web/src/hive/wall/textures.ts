import type { HiveCap, HiveCapId, HiveLang } from '../caps';
import type { Ctx } from './scene-kit';
import { REST, SCENES, quietScene } from './scenes';
import { stillsReady, stillsSettled } from './stills';

/** A feature's picture, or the quiet cell's. */
type PictureId = HiveCapId | 'quiet';

export const pictureId = (cap: HiveCap | null): PictureId => cap?.id ?? 'quiet';

export interface CellTexture {
  /** Order of creation: cells are drawn grouped by it. */
  readonly order: number;
  /** The backdrop and the objects. */
  readonly planes: readonly [WebGLTexture, WebGLTexture];
  /** Side of the drawing in pixels, 0 until it is painted. */
  size: number;
  phase: number;
  /** How many of its frames had come when it was painted. */
  stills: number;
  lang: HiveLang | null;
  /** Whether it was last painted in motion: then it is painted once more at rest. */
  moving: boolean;
}

export interface WallTextures {
  /** Pictures the last frame wanted and did not get yet. */
  readonly pending: number;
  /** `now` is the frame's own start, `dt` the time since the last one, seconds. */
  beginFrame(now: number, dt: number, dpr: number): void;
  /** Says how large, in CSS pixels of radius, a picture is on the screen in this frame. */
  want(id: PictureId, radius: number): void;
  /** Call it before the frame's first `get`: whether any picture is at play in it. */
  plan(anyAtPlay: boolean): void;
  /** The picture at `phase` (at rest without one), painted if the frame has room for it. */
  get(id: PictureId, phase: number | null): CellTexture | null;
  bind(texture: CellTexture | null): void;
  endFrame(): void;
  dispose(): void;
}

/** While the wall is starting, pictures are painted until the frame has spent this long, ms. */
const START_FRAME_LIMIT = 6;
const START_BUDGET = 64;
/** The backdrop is seen through depth; more pixels than this are never visible. */
const BACK_LIMIT = 512;

function context2d(size: number): Ctx {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('No 2D canvas for the wall pictures');
  return context;
}

export function createTextures(
  gl: WebGL2RenderingContext,
  options: { lang: () => HiveLang; small: boolean; everyFrameComplete: boolean }
): WallTextures {
  const cache = new Map<PictureId, CellTexture>();
  const wanted = new Map<PictureId, number>();
  const canvases = new Map<number, [Ctx, Ctx]>();
  let budget = 0;
  let pending = 0;
  let starting = true;
  let startedAt = 0;
  let dpr = 1;
  /** The last frame was quick: there is room to repaint a picture in another size. */
  let slack = true;
  /** Frames since a picture last changed its size. */
  let starved = 0;
  /** Some picture is at play, so a frame of it is uploaded anyway. */
  let playing = false;
  /** A picture waits for its other size or for a late frame. */
  let waiting = false;
  /** This frame belongs to that picture: the picture at play skips a step. */
  let yielding = false;
  const patience = () => (slack ? 1 : 5);

  const sizeFor = (radius: number) => {
    const pixels = radius * 2 * dpr;
    if (pixels > 660 && !options.small) return 1024;
    if (pixels > 230) return 512;
    return pixels > 100 ? 256 : 128;
  };

  const paint = (id: PictureId, size: number, phase: number, lang: HiveLang): [Ctx, Ctx] => {
    let planes = canvases.get(size);
    if (!planes) {
      planes = [context2d(Math.min(BACK_LIMIT, size)), context2d(size)];
      canvases.set(size, planes);
    }
    for (const plane of planes) {
      const side = plane.canvas.width;
      plane.setTransform(1, 0, 0, 1, 0, 0);
      plane.clearRect(0, 0, side, side);
      plane.setTransform(side / 2, 0, 0, side / 2, side / 2, side / 2);
    }
    planes[1].transform(0.89, 0, 0, 0.89, 0, -0.012);
    const scene = id === 'quiet' ? quietScene : SCENES[id];
    scene(phase, planes[0], planes[1], lang);
    return planes;
  };

  const upload = (
    id: PictureId,
    texture: CellTexture,
    size: number,
    phase: number,
    lang: HiveLang
  ) => {
    paint(id, size, phase, lang).forEach((plane, i) => {
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(gl.TEXTURE_2D, texture.planes[i]);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, plane.canvas);
      gl.generateMipmap(gl.TEXTURE_2D);
    });
    texture.size = size;
    texture.phase = phase;
    texture.stills = id === 'quiet' ? 0 : stillsReady(id);
    texture.lang = lang;
  };

  const newPlane = (): WebGLTexture => {
    const plane = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, plane);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return plane;
  };

  const newTexture = (order: number): CellTexture => ({
    order,
    planes: [newPlane(), newPlane()],
    size: 0,
    phase: REST,
    stills: 0,
    lang: null,
    moving: false
  });

  /** Stands in for a picture that is not painted yet: a dark case instead of a neighbour's. */
  const blank = newTexture(0);
  for (const plane of blank.planes) {
    gl.bindTexture(gl.TEXTURE_2D, plane);
    const dark = new Uint8Array([0, 0, 0, 0]);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, dark);
  }
  blank.size = 1;

  return {
    get pending() {
      return pending;
    },
    beginFrame(now, dt, nextDpr) {
      startedAt = now;
      dpr = nextDpr;
      budget = starting ? START_BUDGET : 1;
      pending = 0;
      slack = dt < 0.0205;
      starved++;
      wanted.clear();
    },
    want(id, radius) {
      wanted.set(id, Math.max(wanted.get(id) ?? 0, radius));
    },
    plan(anyAtPlay) {
      playing = anyAtPlay;
      yielding =
        playing && waiting && !starting && !options.everyFrameComplete && starved > patience();
      waiting = false;
    },
    get(id, phase) {
      const wantedSize = sizeFor(wanted.get(id) ?? 0);
      let texture = cache.get(id);
      if (!texture) {
        texture = newTexture(cache.size + 1);
        cache.set(id, texture);
      }
      // At least one picture per frame, and at the start as many as the frame has time for.
      if (
        starting &&
        budget > 0 &&
        budget < START_BUDGET &&
        performance.now() - startedAt > START_FRAME_LIMIT
      ) {
        budget = 0;
      }
      const room = budget > 0 || options.everyFrameComplete;
      if (!texture.size && (!room || (id !== 'quiet' && !stillsSettled(id)))) {
        pending++;
        return null;
      }
      const nextPhase = phase ?? REST;
      const lang = options.lang();
      const otherSize = wantedSize > texture.size || wantedSize * 2 < texture.size;
      // A new size is taken when the frame has time to spare, and more rarely on a slow machine,
      // so that the motion does not break. Beside a picture at play it takes turns with it: a slow
      // machine has no time for two uploads in one frame.
      const turn = playing ? starved > patience() : slack || starved > 5;
      // A frame that came after the picture was painted: it waits for a turn like a new size, and
      // beside a picture at play only for a frame that one has given up, so there is one upload.
      const late = texture.size > 0 && id !== 'quiet' && stillsReady(id) > texture.stills;
      const free = !late || !playing || starting || yielding;
      const redo =
        (otherSize || late) &&
        (options.everyFrameComplete || (budget > 0 && (starting || (turn && free))));
      if ((otherSize || late) && !redo) waiting = true;
      const skipped =
        yielding && !redo && texture.size > 0 && texture.lang === lang && phase !== null;
      const moved =
        !skipped &&
        Math.abs(texture.phase - nextPhase) > 1e-4 &&
        (phase !== null || texture.moving);
      if (!texture.size || texture.lang !== lang || redo || moved) {
        if (redo && texture.size) starved = 0;
        upload(id, texture, otherSize ? wantedSize : texture.size, nextPhase, lang);
        texture.moving = phase !== null;
        budget--;
      }
      return texture;
    },
    bind(texture) {
      const { planes } = texture ?? blank;
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, planes[0]);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, planes[1]);
    },
    endFrame() {
      if (!pending) starting = false;
    },
    dispose() {
      for (const { planes } of [...cache.values(), blank]) {
        for (const plane of planes) gl.deleteTexture(plane);
      }
      cache.clear();
      canvases.clear();
    }
  };
}
