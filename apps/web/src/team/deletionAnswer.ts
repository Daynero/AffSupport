import type { SpaceDeletionCounts, SpaceEffectCatalog } from '../api/space-storage';
import type { useI18n } from '../i18n';

/*
 * The little of a deletion the first screen keeps: what the window hands over, and whether the
 * answer left anything. The words and the names come with the window (`deletionEffect.ts`).
 */

/** How long a delete for good waits for the names before it goes on without naming any. */
export const DELETION_EFFECT_WAIT_MS = 5_000;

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

/** Whether a delete for good left anything in the trash. Without counts nothing says it did. */
export function keptInTrash(counts: SpaceDeletionCounts | undefined): boolean {
  if (!counts) return false;
  return (
    (counts.untoldCatalogs ?? 0) > 0 ||
    (counts.held ?? 0) > 0 ||
    (counts.remaining ?? 0) > 0 ||
    counts.deleted === 0
  );
}

/**
 * `keptMessage`, its code fetched if the delete window did not bring it already. The erasing is
 * over by now: a file that will not load must not turn its answer into an error.
 */
export async function keptWords(
  t: ReturnType<typeof useI18n>['t'],
  counts: SpaceDeletionCounts | undefined,
  standing?: readonly SpaceEffectCatalog[]
): Promise<string> {
  return import('./deletionEffect').then(
    words => words.keptMessage(t, counts, standing),
    () => t('deleteKeptInTrash')
  );
}
