/**
 * The free fill of a replaced video (088), apart from React: the folders' clips on the places of
 * the old inserts, each as long as its place, with nothing asked of the model. The editor lays it
 * on the montage on screen (`useFreeChanges`); the new version made without the editor
 * (`reinsertVersion`) renders it straight away. One code, so both choose the same clips for the
 * same video, folders and moment.
 */

import {
  fixedPlaces,
  longestInsert,
  type FoundInserts,
  type InsertsAnswer,
  type InsertWord
} from '@video-compressor/shared';
import { insertClipOf, laidIn } from '../../studio/montage/document';
import type { ClipFacts, MontageDoc } from '../../studio/montage/types';
import type { InsertsSetup } from '../job';
import { insertsOf } from '../plan';

/** The answer nothing was asked for: no theme, no wish, nothing kept out. */
export const NO_ANSWER: InsertsAnswer = { themes: [], wish: [], without: [] };

/** Where the clips of these folders go: the old places, a long one cut into clips' lengths. */
export function reinsertPlaces(
  found: FoundInserts,
  clips: readonly ClipFacts[]
): { startMs: number; endMs: number }[] {
  return fixedPlaces(found, longestInsert(clips.map(insertClipOf)));
}

export interface FillSource {
  /** Where the journal («do not repeat») is kept. */
  scope: string;
  setup: Pick<
    InsertsSetup,
    'timing' | 'zoom' | 'rememberAcrossJobs' | 'variations' | 'wish' | 'folders'
  >;
  /** The moment of the fill: what the journal knew before it counts, and it seeds the choice. */
  at: number;
  words: readonly InsertWord[];
  durationMs: number;
  clips: readonly ClipFacts[];
  /** `reinsertPlaces`; not empty. */
  fixed: readonly { startMs: number; endMs: number }[];
}

/**
 * A document for every variation, the clips on the places; the rest of each document is the
 * one it stands on (variation N on the N-th of `base`, a new one on the first).
 */
export function filledDocs(source: FillSource, base: readonly MontageDoc[]): MontageDoc[] {
  const count = Math.max(1, Math.trunc(source.setup.variations));
  const inserts = insertsOf(
    {
      scope: source.scope,
      setup: source.setup,
      answer: NO_ANSWER,
      at: source.at,
      words: source.words,
      durationMs: source.durationMs,
      clips: source.clips,
      fixed: source.fixed
    },
    Array.from({ length: count }, () => ({ hook: null }))
  );
  return inserts.map((placements, index) => laidIn((base[index] ?? base[0])!, placements));
}
