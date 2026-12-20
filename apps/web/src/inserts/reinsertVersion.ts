/**
 * A new version of a finished video with other inserts, made without the editor (088): the
 * inserts are found, the places are filled from the folders, the file is rendered beside the
 * video. The catalogs' «Replace inserts» window is its caller; the steps are the editor's own.
 */
import type { TranslationKey } from '../i18n';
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
  | 'no_clips'
  | 'no_credits'
  | 'find_failed'
  | 'render_failed';

export class ReinsertVersionError extends Error {
  constructor(
    readonly failure: ReinsertVersionFailure,
    /** The sentence the editor shows for the same failure, when it has one. */
    readonly sentence: string | null = null
  ) {
    super(failure);
    this.name = 'ReinsertVersionError';
  }
}

/** What the search of a video of this length costs: the number on the editor's own button. */
export function reinsertVersionPrice(_durationMs: number): number {
  throw new Error('reinsertVersionPrice: not written yet');
}

/** The word for a failure. */
export function reinsertVersionFailure(
  _caught: unknown,
  _t: (key: TranslationKey) => string
): string {
  throw new Error('reinsertVersionFailure: not written yet');
}

export async function makeReinsertVersion(
  _input: ReinsertVersionInput
): Promise<ReinsertVersionResult> {
  throw new Error('makeReinsertVersion: not written yet');
}
