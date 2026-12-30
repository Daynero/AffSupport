/**
 * Auto inserts as its screen sees them: what the panels show and what they can ask for.
 *
 * The hooks (useRecipe, useReading, usePlan) make these true; the recipe's panel draws them and
 * knows nothing of requests, keys or storage. InsertsPage puts the two together with the
 * Studio's own montage and export (studio/montage, studio/export), which any tool shares.
 */

import type { ClipFacts, Picked } from '../studio/montage/types';
import type { VoiceoverAnalysis } from './api';
import type { InsertSource, InsertsGroup, InsertsRoot, InsertsSetup } from './job';
import type { LibraryScan } from './library';

/** What the montage is to be made from, and how. Changing it never touches the montage. */
export interface RecipeModel {
  setup: InsertsSetup;
  change(patch: Partial<InsertsSetup>): void;
  /** The recipe with the folders the montage takes now, whoever they are of: what is read, planned. */
  taken: InsertsSetup;
  /** The team's folders and whose are taken; null where no team gives any. */
  team: {
    source: InsertSource;
    choose(source: InsertSource): void;
    folders: readonly InsertsRoot[];
  } | null;
  /**
   * Adds a folder and looks through everything under it, unless `scan` says what is there; one
   * added before is looked at again.
   */
  addFolder(folder: Picked, scan?: LibraryScan | null): void;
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
  /** The person stopped a first reading, and nothing can be composed until it goes on (`retry`). */
  stopped: boolean;
  error: string | null;
  cancel(): void;
  retry(): void;
  listenAgain(): void;
}

/**
 * The clips sorted into themes by what their frames show. The first look at a folder is asked for,
 * with its price; of what is added to it later a few clips a day are looked at by themselves,
 * unless that is turned off, and the rest waits for a press.
 */
export interface SightsModel {
  /** Clips of the folders that are on nobody has looked at yet. */
  waiting: number;
  /** How many of them the чарунки there are now are enough for. */
  today: number;
  /** Clips that were looked at and are not in their themes yet: that costs nothing more. */
  unsorted: boolean;
  /** How many чарунки a press leaves for the montage; null when it is not known. */
  rest: number | null;
  /** New clips are looked at by themselves; null when there is no folder that can be. */
  auto: boolean | null;
  /** A press also turns that on: nothing was chosen before. */
  turnsOn: boolean;
  /** The most чарунки that may take in a day, for all the folders that are on. */
  autoPrice: number;
  /** Clips of some folder that is on were looked at: `waiting` is what is left. */
  begun: boolean;
  /** In чарунки, for all of them; 0 when there are none. */
  price: number;
  /** How many чарунки are missing for the first few of them; 0 when it can begin. */
  missing: number;
  /** Null while nothing is looked at; `sorting`: the themes are being named. */
  progress: { done: number; total: number; sorting: boolean } | null;
  error: string | null;
  look(): void;
  stop(): void;
  setAuto(on: boolean): void;
  /** Puts a clip into another theme of its folder, or into none. */
  move(folderId: string, clipKey: string, themeId: string | null): void;
}

/**
 * The one paid step. Only what the words are about is paid for: the video, the folders, the wish
 * and how many variations. The rhythm, the motion, the hook and the music are laid on the
 * montage at once and cost nothing.
 */
export interface PlanModel {
  /**
   * `waiting`: there is nothing to compose from yet; `ready`: the button with its price;
   * `running`; `fresh`: the montage on screen was made with exactly this recipe.
   */
  state: 'waiting' | 'ready' | 'running' | 'fresh';
  /** Why nothing can be composed of what was read: said before anything is paid for. */
  problem: 'short-clips' | 'no-room' | null;
  /**
   * Why the answer left the lane empty: the words name nothing the folders have (`auto`), or the
   * wish keeps every folder out.
   */
  unmatched: 'words' | 'wish' | null;
  /** In чарунки; null until the video was read. */
  price: number | null;
  /** How many variations a press adds to the montage there is; 0 when it makes a new one. */
  adding: number;
  /** How many чарунки are missing; 0 when there are enough. */
  missing: number;
  error: string | null;
  run(): void;
  /** Where inserts would stand by the rhythm alone; drawn while there are none. */
  places: readonly { startMs: number; endMs: number }[];
}

/** The same montage with other clips, from the answer there is: it costs nothing. */
export interface OtherClips {
  /** The video and the clips are read; until then the button waits where it stands. */
  ready: boolean;
  run(): void;
}

/**
 * Finding the old inserts of a finished video (088): the other paid step of the tool, in the
 * replace-inserts mode. The video is read on this computer, and the shots it cannot tell apart
 * by itself are asked about.
 */
export interface FindModel {
  /**
   * `idle`: nothing to look in yet; `ready`: the button with its price; `running`; `confirm`: the
   * captions of the video will not carry over whole, nothing is paid yet, and `confirm` or
   * `cancel` says what then; `done`: this very video was searched, and `count` places were found.
   */
  state: 'idle' | 'ready' | 'running' | 'confirm' | 'done';
  /** What the search is doing now; null outside a run. */
  stage: 'downloading' | 'looking' | 'asking' | 'measuring' | null;
  /** How far that stage is, 0 to 1; null when it cannot be told. */
  fraction: number | null;
  /** In чарунки; null until the video's length is known. */
  price: number | null;
  /** How many чарунки are missing; 0 when there are enough. */
  missing: number;
  /** The search is done, and the captions of the video do not carry over whole. */
  captionsUnsure: boolean;
  /** The clips stand on places of an old search: there is no export until a new one. */
  outdated?: boolean;
  /** Places found; 0 outside `done`. */
  count: number;
  /** Looking needs the Soty app, and it is not there or is too old. */
  needsAgent: boolean;
  error: string | null;
  run(): void;
  /** «Go on all the same», at the price shown; does nothing outside `confirm`. */
  confirm(): void;
  cancel(): void;
}
