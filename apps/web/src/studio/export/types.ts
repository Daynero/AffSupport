/**
 * Making the finished videos, as the Studio's export window sees it: the same for a video saved
 * in the space and for one saved on this computer, and for every tool.
 */

import type { Picked } from '../montage/types';
import type { StitchAsk, StitchSource } from '../stitch/terms';

export interface ExportRun {
  variation: number;
  target: 'space' | 'local';
  /** What it is doing, in the person's words. */
  label: string;
  /** 0 to 100 over the whole export, and it never goes back; null until it can be told. */
  percent: number | null;
  leftSeconds: number | null;
  stopping: boolean;
  /** Null once it is too late to stop. */
  cancel: (() => void) | null;
}

export interface ExportResult {
  id: string;
  variation: number;
  target: 'space' | 'local';
  state: 'done' | 'failed' | 'canceled';
  /** The file's name, or what went wrong. */
  text: string;
  at: number;
  /** The finished file, when it is in the space. */
  materialId: string | null;
  /** Where to see it in its folder of the space. */
  href: string | null;
  /** Shows it in its folder on this computer; null when it was not saved here. */
  show: (() => void) | null;
  /** The clean video it was stitched from: its `materialId`, or the `id` of one of this computer. */
  from: string | null;
  /** Stitches it, or stitches again what did not come out; null when there is nothing to. */
  stitch: (() => void) | null;
}

/** One that waits for its turn. A variation may wait twice: to be made, and to be stitched. */
export interface ExportWaiting {
  key: string;
  variation: number;
  /** It is made already and waits to be stitched. */
  stitching: boolean;
}

export interface ExportModel {
  target: 'space' | 'local';
  setTarget(target: 'space' | 'local'): void;
  /** Null: the space itself, not a folder of it. */
  destination: Picked | null;
  setDestination(folder: Picked | null): void;
  /** The folder of this computer, whole; null: the app's own, Downloads/Soty. */
  folder: string | null;
  /** Asks for another one in the system's window; null while that window is open. */
  chooseFolder: (() => void) | null;
  /** Makes these variations one after another, each from what it is at this moment. */
  start(variations: readonly number[]): void;
  running: ExportRun | null;
  /** Still to be made after the running one. */
  waiting: readonly ExportWaiting[];
  /** Takes a waiting one out, by its key. */
  drop(key: string): void;
  /** What is made is stitched next, with the space's own settings but for `ask`. */
  stitching: {
    on: boolean;
    ask: StitchAsk;
    setOn(on: boolean): void;
    setAsk(ask: StitchAsk): void;
  };
  /** Stitches a finished video; a second press while it waits changes nothing. */
  stitch(source: StitchSource): void;
  /** Newest first. */
  results: readonly ExportResult[];
}

/** One export of one variation, as the project remembers it while it runs. */
export interface MovieJob {
  id: string;
  target: 'space' | 'local';
  /** The variation, from 0. */
  index: number;
  started: number;
  folderId: string | null;
  /**
   * The browser that started it, and the one that follows it to its end: the project is on the
   * person's other computers too. Absent in a job from before that.
   */
  device?: string;
  /** The render's in the space: a print of what it was made from, to know a montage edited since. */
  made?: string;
  /** The render's: the finished video is stitched next, like this. */
  stitch?: StitchAsk;
  /** The stitch's: the finished video it is made from, and how. Absent in a render. */
  source?: StitchSource & {
    ask: StitchAsk;
    /** It goes on from a render: the two are one export with one number. */
    chained?: boolean;
  };
}

export type MovieOutcome =
  | { state: 'done'; name: string; materialId?: string }
  | { state: 'failed'; code?: string; message?: string }
  | { state: 'canceled' };

export type MovieRecord = MovieJob & {
  result: MovieOutcome;
  sourceName?: string;
  /** Absent in records that came from an old draft: their `started` stands in. */
  finishedAt?: number;
};
