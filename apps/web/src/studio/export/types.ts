/**
 * Making the finished videos, as the Studio's export window sees it: the same for a video saved
 * in the space and for one saved on this computer, and for every tool.
 */

import type { Picked } from '../montage/types';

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
  state: 'done' | 'failed' | 'canceled' | 'unknown';
  /** The file's name, or what went wrong. */
  text: string;
  at: number;
  /** The finished file, when it is in the space. */
  materialId: string | null;
  /** Where to see it in its folder of the space. */
  href: string | null;
  /** Shows it in its folder on this computer; null when it was not saved here. */
  show: (() => void) | null;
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
  waiting: readonly number[];
  /** Takes a waiting variation out. */
  drop(variation: number): void;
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
