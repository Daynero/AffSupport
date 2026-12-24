import type { SpaceDeletionCounts, SpaceEffectCatalog } from '../api/space-storage';
import type { useI18n } from '../i18n';
import { quietImport } from '../lib/quiet-import';

/*
 * The little of a deletion the first screen keeps: what the window hands over, and the way to the
 * words about what an erasing left (`deletionEffect.ts`, which comes with the window).
 */

/** What the person was shown when they pressed «Видалити». */
export interface DeletionTold {
  /**
   * The catalogs that go along, with those already in the trash that only a delete for good
   * erases, and what was chosen (a catalog chosen itself has to be named too); the server ignores
   * an id it has no use for. Only the chosen ones when the names could not be read.
   */
  withCatalogs?: string[];
  /** The catalogs that stay and keep a file from being erased. */
  standing: SpaceEffectCatalog[];
}

/** One delete for good: its counts, or `trashed` when only a later read showed it in the trash. */
export type Erased = SpaceDeletionCounts | 'trashed' | undefined;

/** How many are gone for good, and the words for what stayed in the trash, if anything did. */
export interface EraseReport {
  gone: number;
  kept: string | null;
}

/**
 * `reportOf`, its code fetched if the delete window did not bring it already. The erasing is over
 * by now: a file that will not load must not turn its answer into an error.
 */
export function eraseReport(
  t: ReturnType<typeof useI18n>['t'],
  answers: readonly Erased[],
  standing?: readonly SpaceEffectCatalog[]
): Promise<EraseReport> {
  return quietImport(() => import('./deletionEffect')).then(
    words => words.reportOf(t, answers, standing),
    () => ({ gone: 0, kept: t('deleteKeptInTrash') })
  );
}
