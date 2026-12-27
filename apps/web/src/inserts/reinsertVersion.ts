/**
 * A new version of a finished video with other inserts, made without the editor (088): the
 * inserts are found, the places are filled from the folders, the file is rendered beside the
 * video. The catalogs' «Replace inserts» window is its caller; the steps are the editor's own
 * (`reinsert/find.ts`, `reinsert/fill.ts`, `clips.ts`, `render.ts`), joined in `reinsert/version.ts`.
 *
 * This module is what the window reads at once: the types, the price and the words. The maker
 * itself is the Studio's code and is loaded when a video is made.
 */
import { reinsertFindPrice } from '@video-compressor/shared';
import { cellsCopy } from '../credits/access';
import type { TranslationKey } from '../i18n';
import { teamErrorMessageFor } from '../team/errors';
import type { InsertsRoot } from './job';

export interface ReinsertVersionInput {
  teamId: string;
  /** The finished video, a file of the space. */
  video: { id: string; name: string };
  /** The folders the clips come from, as the editor's own setup keeps them. */
  folders: readonly InsertsRoot[];
  /** Where the new file goes. */
  destinationFolderId: string;
  /** The new file's name; the editor's own naming when left out. */
  outputName?: string;
  /** «journal» (default): clips used by earlier work of this space are left for last. */
  avoid?: 'journal' | 'none';
  /** Another seed is another choice of clips («make again»); the search is not paid twice. */
  seed?: string;
  /**
   * The price the person agreed to on the button. When the app measures another length and the
   * search would cost another price, nothing is paid: `price_changed`, as the editor does.
   */
  expectedPrice?: number;
  /**
   * The run in the space is opened (its id is what the server registers): the caller registers
   * the version at once, so a page closed before the end leaves a known candidate, not an
   * unknown file. The app finishes the file without the page.
   */
  onStarted?(operationId: string): void;
  signal: AbortSignal;
  onStage(stage: ReinsertVersionStage): void;
}

export type ReinsertVersionStage =
  | {
      step: 'finding';
      stage: 'downloading' | 'looking' | 'measuring' | 'asking';
      progress: number | null;
    }
  | { step: 'clips'; done: number; total: number }
  | { step: 'rendering'; progress: number | null }
  | { step: 'saving' };

export interface ReinsertVersionResult {
  /** The run that made the file (`team_operations.id`): what the server registers. */
  operationId: string;
  /** The new file, a material of the space. */
  materialId: string;
  /** How many places were filled. */
  places: number;
  /** How many of them carry burned captions that could not be moved with confidence. */
  doubtful: number;
  /** What the search cost; `reused`: the server had the answer and charged nothing. */
  price: number;
  reused: boolean;
}

/** Why a version was not made; a closed list the window has a word for. */
export type ReinsertVersionFailure =
  | 'canceled'
  | 'app_old'
  | 'app_offline'
  | 'no_inserts'
  | 'captions_unsure'
  | 'no_clips'
  | 'no_credits'
  | 'price_changed'
  | 'find_failed'
  | 'render_failed';

export class ReinsertVersionError extends Error {
  constructor(
    readonly failure: ReinsertVersionFailure,
    /** The sentence the editor shows for the same failure, when it has one. */
    readonly sentence: string | null = null,
    /** `price_changed`: what the search costs for the length the app measured. */
    readonly price: number | null = null
  ) {
    super(failure);
    this.name = 'ReinsertVersionError';
  }
}

/** The editor's word for each failure, when nothing more is known of it. */
const FAILURE_KEYS: Record<ReinsertVersionFailure, TranslationKey> = {
  canceled: 'studioCanceled',
  app_old: 'insertsAgentUpdate',
  app_offline: 'insertsAgentNeeded',
  no_inserts: 'reinsertNoInserts',
  // Nobody looks at the places here before the file is made: the Studio is where one can.
  captions_unsure: 'reinsertCaptionsUnsureStudio',
  no_clips: 'insertsNoClips',
  no_credits: 'aiInsufficientCredits',
  // Not the editor's `reinsertPriceMoved`: the length is only one of the reasons.
  price_changed: 'aiPriceChanged',
  find_failed: 'reinsertErrorFind',
  render_failed: 'insertsErrorRender'
};

/** The failures whose sentence depends on what went wrong: the editor's own words for it. */
const TOLD_BY_CAUSE: ReadonlySet<ReinsertVersionFailure> = new Set([
  'find_failed',
  'render_failed'
]);

/** What the search of a video of this length costs: the number on the editor's own button. */
export function reinsertVersionPrice(durationMs: number): number {
  return reinsertFindPrice(durationMs);
}

/** The word for a failure. */
export function reinsertVersionFailure(
  caught: unknown,
  t: (key: TranslationKey) => string
): string {
  if (!(caught instanceof ReinsertVersionError)) return teamErrorMessageFor(caught, t);
  // A failure whose words come from its cause was told when it happened; the rest are said in
  // the language the window speaks now.
  if (TOLD_BY_CAUSE.has(caught.failure) && caught.sentence) return caught.sentence;
  return t(cellsCopy(FAILURE_KEYS[caught.failure]));
}

/**
 * Finds the inserts of `video`, fills their places from `folders`, renders the file into
 * `destinationFolderId` and waits until it is a file of the space. Throws `ReinsertVersionError`.
 */
export async function makeReinsertVersion(
  input: ReinsertVersionInput
): Promise<ReinsertVersionResult> {
  const { makeVersion } = await import('./reinsert/version');
  return makeVersion(input);
}
