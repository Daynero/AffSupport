/**
 * Auto inserts as its screen sees them: what the panels show and what they can ask for.
 *
 * The hooks (useRecipe, useReading, usePlan, useMontage, useMovieExport) make these true; the
 * panels (RecipePanel, ClipsPanel, Inspector, ExportPopover) draw them and know nothing of
 * requests, keys or storage. InsertsPage puts the two together.
 */

import type { InsertSlot } from '@video-compressor/shared';
import type { ClipFacts, MontageDoc, MontageEdit } from '../studio/montage/types';
import type { VoiceoverAnalysis } from './api';
import type { InsertsGroup, InsertsSetup } from './job';

/** A file or a folder the person chose in the space. */
export interface Picked {
  id: string;
  name: string;
}

/** What the montage is to be made from, and how. Changing it never touches the montage. */
export interface RecipeModel {
  setup: InsertsSetup;
  change(patch: Partial<InsertsSetup>): void;
  /** Adds a folder and looks through everything under it; one added before is looked at again. */
  addFolder(folder: Picked): void;
  removeFolder(rootId: string): void;
  /** One folder under a picked one left out, or described. */
  setGroup(
    rootId: string,
    groupId: string,
    patch: Partial<Pick<InsertsGroup, 'off' | 'description'>>
  ): void;
  setAllGroups(rootId: string, off: boolean): void;
  /** What the search of a folder has found so far, by the picked folder's id. */
  found: Readonly<Record<string, { folders: number; clips: number }>>;
  /** How many folders are on when that is more than a job may have; null otherwise. */
  tooMany: number | null;
  /** In the person's words; null when nothing went wrong. */
  error: string | null;
}

export type ReadingState = 'idle' | 'running' | 'ready' | 'failed';

/**
 * What was read of the recipe's files. It costs nothing and starts by itself: the video is
 * listened to as soon as it is chosen, the clips are read as soon as there is a folder, and a
 * change to one does not read the other again.
 */
export interface ReadingModel {
  voice: ReadingState;
  clips: ReadingState;
  /** What is being done now, the voice's step before the clips'. */
  step: 'downloading' | 'listening' | 'clips' | null;
  /** How far that step is, 0 to 1; null when it cannot be told. */
  fraction: number | null;
  analysis: VoiceoverAnalysis | null;
  library: {
    clips: readonly ClipFacts[];
    hooks: readonly ClipFacts[];
    music: readonly ClipFacts[];
    /** A folder held more clips than a job takes. */
    truncated: boolean;
    /** Files that cannot be played, and were left out. */
    unreadable: number;
  };
  /** The words came from the space's transcript: listening anew can still be asked for. */
  fromTranscript: boolean;
  /** Listening needs the Soty app, and it is not there. */
  needsAgent: boolean;
  error: string | null;
  cancel(): void;
  retry(): void;
  listenAgain(): void;
}

/** The one paid step. */
export interface PlanModel {
  /**
   * `waiting`: there is nothing to compose from yet; `ready`: the button with its price;
   * `running`; `fresh`: the montage on screen was made with exactly this recipe.
   */
  state: 'waiting' | 'ready' | 'running' | 'fresh';
  /** In чарунки; null until the video was read. */
  price: number | null;
  /** How many чарунки are missing; 0 when there are enough. */
  short: number;
  error: string | null;
  run(): void;
  /** Where the inserts would stand with the recipe as it is now. */
  slots: readonly InsertSlot[];
}

/** The variations and the one on screen. */
export interface MontageModel {
  /** One per variation. Before the plan there is one, with the captions and no inserts. */
  docs: readonly MontageDoc[];
  index: number;
  show(index: number): void;
  doc: MontageDoc;
  /** The plan was made: the documents hold inserts, not only settings. */
  made: boolean;
  edit: MontageEdit;
  settle(): void;
  canUndo: boolean;
  canRedo: boolean;
  undo(): void;
  redo(): void;
}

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
  /** Where to see it in its folder. */
  href: string | null;
}

export interface ExportModel {
  target: 'space' | 'local';
  setTarget(target: 'space' | 'local'): void;
  /** Null: the space itself, not a folder of it. */
  destination: Picked | null;
  setDestination(folder: Picked | null): void;
  /** Makes these variations one after another, each from what it is at this moment. */
  start(variations: readonly number[]): void;
  running: ExportRun | null;
  /** Still to be made after the running one. */
  waiting: readonly number[];
  /** Newest first. */
  results: readonly ExportResult[];
}
