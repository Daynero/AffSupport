import type { HiveCap, HiveLang } from '../caps';
import type { WallCamera } from './camera';

/** What a cell is doing now. The wall moves these towards what the actor asks for. */
export interface CellState {
  /** Risen from the wall towards the glass, 0…1. */
  lift: number;
  /** Playing and giving light, 0…1. */
  live: number;
  hover: number;
  dim: number;
  /** Growth of a risen cell; follows `lift`. */
  big: number;
  /** The `time` of the last frame the cell was on screen in. */
  seen: number;
}

/** A cell on screen in the last frame. */
export interface WallCell {
  readonly col: number;
  readonly row: number;
  readonly key: string;
  /** Centre on the wall's plane; a cell's radius is 1. */
  readonly u: number;
  readonly v: number;
  /** `null` for a quiet cell. */
  readonly cap: HiveCap | null;
  /** Centre and radius on the screen, CSS pixels from the wall's own corner. */
  readonly x: number;
  readonly y: number;
  readonly radius: number;
  /** Distance from the eye, in units of the wall. */
  readonly distance: number;
  readonly state: CellState;
}

/** Where a cell should go. `t` is the phase of its picture; `null` leaves it at rest. */
export interface CellTarget {
  live: number;
  hover: number;
  lift: number;
  dim: number;
  t: number | null;
}

/** The page's director: asked about every visible cell in every frame. */
export type WallActor = (cell: WallCell, state: CellState) => CellTarget;

export interface WallOptions {
  /** The box the wall fills, measured in `resize()`. The canvas' parent by default. */
  stage?: HTMLElement;
  /** What the wall is built from, once; `visibleCaps()` by default. */
  caps?: readonly HiveCap[];
  /** Read in every frame, so a change of language needs no other call. */
  lang: () => HiveLang;
  /** The second line of a label. */
  kind: (cap: HiveCap) => string;
  /** How visible a cell's label is, 0…1: labels give way to the page's own text. */
  labelMask: (cell: WallCell) => number;
  /** Cell radius, CSS px, from which labels appear; 96 by default. A small wall uses its own 58. */
  labelMin?: () => number;
  /** A phone's wall: smaller pictures, labels on smaller cells. */
  small?: boolean;
  /** How far cells stand out of the plane at random; 0 by default. */
  relief?: number;
  /** Saturation and lightness of the pictures. */
  look?: readonly [saturation: number, lightness: number];
  /** For pictures of the page: every frame is complete, whatever time it takes. */
  deterministic?: boolean;
  /** The wall died after it was made. Called once; the wall is `dead` by then. */
  onFail?: (error: Error) => void;
}

export interface WallApi {
  readonly cam: WallCamera;
  /** Draws one frame. `time` and `dt` in seconds. Does nothing once the wall is dead. */
  draw(time: number, dt: number, actor: WallActor): void;
  /** Fits the canvas to the stage; `keepBox` skips measuring when only `dpr` has changed. */
  resize(keepBox?: boolean): void;
  /** The point of the wall's plane, raised by `z`, under a point of the stage. */
  pick(x: number, y: number, z?: number): [u: number, v: number];
  cellAt(u: number, v: number): [col: number, row: number];
  capAt(col: number, row: number): HiveCap | null;
  center(col: number, row: number): [u: number, v: number];
  state(col: number, row: number): CellState;
  /** The phase of a picture at rest. */
  readonly REST: number;
  /** Cells of the last frame, nearest first. */
  readonly cells: readonly WallCell[];
  /** Pictures (or shaders) still to come; at 0 the wall can be shown. */
  readonly pending: number;
  readonly size: readonly [width: number, height: number];
  /** Pixels per CSS pixel. After a change call `resize(true)`. */
  dpr: number;
  readonly gl: WebGL2RenderingContext;
  readonly dead: boolean;
  dispose(): void;
}
