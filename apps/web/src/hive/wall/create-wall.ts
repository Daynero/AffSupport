import { visibleCaps } from '../gates';
import { createProjection, newCamera } from './camera';
import { canvasMeasure, createLabelFitter } from './label-type';
import { createLabels } from './labels';
import { buildLayout, capAtCell, cellAtPoint, cellCenter, cellKey } from './layout';
import { SQRT3, cellRandom, mix } from './math';
import { placeLabels } from './place-labels';
import { createRenderer, type DrawnCell } from './renderer';
import { REST } from './scenes';
import { loadStills } from './stills';
import { createTextures, pictureId } from './textures';
import type { CellState, WallActor, WallApi, WallOptions } from './types';

const DEFAULT_LOOK = [1.14, 1.18] as const;
const LABEL_MIN = 96;
const LABEL_MIN_SMALL = 58;
/** Cells out of sight longer than this are forgotten once there are too many of them. */
const STATES_LIMIT = 1500;
const STATE_LIFETIME = 4;

const asError = (reason: unknown): Error =>
  reason instanceof Error ? reason : new Error(String(reason));

function openContext(canvas: HTMLCanvasElement, deterministic: boolean) {
  const gl = canvas.getContext('webgl2', {
    antialias: true,
    alpha: false,
    powerPreference: 'high-performance',
    // Without a graphics card one frame takes a second or more: the still page is better at once.
    failIfMajorPerformanceCaveat: !deterministic,
    preserveDrawingBuffer: deterministic
  });
  return gl && !gl.isContextLost() ? gl : null;
}

/**
 * The endless wall of glass hexagonal cases: WebGL2, one draw call per cell. Every case holds two
 * planes of one picture, the backdrop on its floor and the objects nearer the glass, so a look
 * from the side and a move of the pointer give real depth.
 *
 * Returns `null` where there can be no wall (no WebGL2, shaders that do not compile); if it fails
 * later, it becomes `dead` and calls `onFail`. It never throws: the page then shows its poster.
 * There is no frame loop and no scroll or resize listener here; the page's director calls
 * `draw` and `resize`.
 */
export function createWall(
  canvas: HTMLCanvasElement,
  labelsRoot: HTMLElement,
  options: WallOptions
): WallApi | null {
  try {
    const gl = openContext(canvas, options.deterministic ?? false);
    return gl && buildWall(gl, canvas, labelsRoot, options);
  } catch {
    return null;
  }
}

function buildWall(
  gl: WebGL2RenderingContext,
  canvas: HTMLCanvasElement,
  labelsRoot: HTMLElement,
  options: WallOptions
): WallApi {
  const { lang, look = DEFAULT_LOOK, small = false, deterministic = false } = options;
  const stage = options.stage ?? canvas.parentElement ?? canvas;
  const caps = options.caps ?? visibleCaps();
  const layout = buildLayout(caps);
  const cam = newCamera();
  const projection = createProjection(cam);
  const renderer = createRenderer(gl, { waitForShaders: deterministic });
  const textures = createTextures(gl, { lang, small, everyFrameComplete: deterministic });
  const labels = createLabels(labelsRoot, options.kind);
  const fitter = createLabelFitter(canvasMeasure());
  const states = new Map<string, CellState>();
  let cells: DrawnCell[] = [];
  let dpr = 1;
  let dead = false;
  let shadersReady = false;

  loadStills(caps);

  const stateOf = (key: string): CellState => {
    let state = states.get(key);
    if (!state) {
      state = { lift: 0, live: 0, hover: 0, dim: 0, big: 0, seen: 0 };
      states.set(key, state);
    }
    return state;
  };

  const fail = (reason: unknown) => {
    if (dead) return;
    dead = true;
    options.onFail?.(asError(reason));
  };
  const onContextLost = () => fail(new Error('The wall lost its WebGL context'));
  canvas.addEventListener('webglcontextlost', onContextLost);

  /** Cells around the point the camera looks at, without those off the screen or in the dark. */
  const findCells = (): DrawnCell[] => {
    const { eye, width, height } = projection;
    const reach = cam.fog[0] + cam.fog[1] * 1.75;
    const midRow = Math.round(-cam.v / 1.5);
    const midCol = Math.round(cam.u / SQRT3);
    const rows = Math.ceil(reach / 1.5);
    const cols = Math.ceil(reach / SQRT3);
    const found: DrawnCell[] = [];
    for (let row = midRow - rows; row <= midRow + rows; row++) {
      for (let col = midCol - cols; col <= midCol + cols; col++) {
        const [u, v] = cellCenter(col, row);
        const [x, y, w] = projection.project(u, v, 0);
        if (w < 0.35) continue;
        const distance = Math.hypot(u - eye[0], v - eye[1], eye[2]);
        if (distance > reach) continue;
        const radius = height / 2 / Math.tan(cam.fov / 2) / w;
        const marginX = ((radius * 1.25) / width) * 2;
        const marginY = ((radius * 1.25) / height) * 2;
        if (Math.abs(x) > 1 + marginX || Math.abs(y) > 1 + marginY) continue;
        const key = cellKey(col, row);
        found.push({
          col,
          row,
          key,
          u,
          v,
          cap: capAtCell(layout, col, row),
          x: ((x + 1) / 2) * width,
          y: ((1 - y) / 2) * height,
          radius,
          distance,
          state: stateOf(key),
          texture: null,
          relief: options.relief ? (cellRandom(col, row) - 0.5) * options.relief : 0,
          seed: cellRandom(col + 3, row + 9)
        });
      }
    }
    return found.sort((a, b) => a.distance - b.distance);
  };

  /** Moves every cell towards what the actor wants; returns the phases of the pictures at play. */
  const moveCells = (time: number, dt: number, actor: WallActor) => {
    const phases = new Map<string, number>();
    const slow = 1 - Math.exp(-dt * 4.5);
    const quick = 1 - Math.exp(-dt * 7);
    for (const cell of cells) {
      const { state } = cell;
      const target = actor(cell, state);
      state.live = mix(state.live, target.live, target.live > state.live ? slow : slow * 0.7);
      state.hover = mix(state.hover, target.hover, quick);
      state.dim = mix(state.dim, target.dim, slow);
      state.lift = mix(state.lift, target.lift, quick * 0.8);
      state.big = state.lift * 0.36;
      state.seen = time;
      if (cell.cap && target.t !== null) phases.set(cell.cap.id, target.t);
    }
    return phases;
  };

  const forgetOldStates = (time: number) => {
    if (states.size <= STATES_LIMIT) return;
    for (const [key, state] of states) {
      if (time - state.seen > STATE_LIFETIME) states.delete(key);
    }
  };

  const drawFrame = (time: number, dt: number, actor: WallActor) => {
    shadersReady = renderer.ready();
    projection.update();
    textures.beginFrame(performance.now(), dt, dpr);
    cells = findCells();
    for (const { cap, radius, state } of cells) {
      textures.want(pictureId(cap), radius * (1 + state.big));
    }
    const phases = moveCells(time, dt, actor);
    textures.plan(phases.size > 0);
    for (const cell of cells) {
      const phase = cell.cap ? (phases.get(cell.cap.id) ?? null) : null;
      cell.texture = textures.get(pictureId(cell.cap), phase);
    }
    // While the shaders are being built the pictures get ready, and nothing is drawn yet.
    if (shadersReady) {
      const lights = cells
        .filter(({ state }) => state.live > 0.02)
        .sort((a, b) => b.state.live / b.distance - a.state.live / a.distance);
      const { matrix, eye } = projection;
      renderer.draw({ time, cam, matrix, eye, look, cells, lights }, textures);
      const minRadius = small ? LABEL_MIN_SMALL : (options.labelMin?.() ?? LABEL_MIN);
      placeLabels(
        { cam, projection, lang: lang(), minRadius, cells, mask: options.labelMask },
        labels,
        fitter
      );
      forgetOldStates(time);
    }
    textures.endFrame();
  };

  return {
    cam,
    REST,
    gl,
    draw(time, dt, actor) {
      if (dead) return;
      try {
        drawFrame(time, dt, actor);
      } catch (reason) {
        fail(reason);
      }
    },
    resize(keepBox = false) {
      if (!keepBox) {
        const box = stage.getBoundingClientRect();
        projection.width = box.width;
        projection.height = box.height;
      }
      const width = Math.round(projection.width * dpr);
      const height = Math.round(projection.height * dpr);
      // Writing the same size would clear the canvas.
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
    },
    pick: projection.pick,
    cellAt: cellAtPoint,
    capAt: (col, row) => capAtCell(layout, col, row),
    center: cellCenter,
    state: (col, row) => stateOf(cellKey(col, row)),
    get cells() {
      return cells;
    },
    get pending() {
      return dead || !shadersReady ? 1 : textures.pending;
    },
    get size(): [number, number] {
      return [projection.width, projection.height];
    },
    get dpr() {
      return dpr;
    },
    set dpr(value) {
      dpr = value;
    },
    get dead() {
      return dead;
    },
    dispose() {
      dead = true;
      canvas.removeEventListener('webglcontextlost', onContextLost);
      labels.dispose();
      textures.dispose();
      renderer.dispose();
      cells = [];
      states.clear();
      // The canvas goes with its wall: give the context back now, not when memory is collected.
      // Only after the listener is gone, so that this loss is not taken for a failure.
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
  };
}
