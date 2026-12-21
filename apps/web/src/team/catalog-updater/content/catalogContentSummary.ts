import type { CatalogContentAction } from '@video-compressor/shared';
import type { Language, TranslationKey } from '../../../i18n';
import type { CatalogContentBatch } from './catalogContentStore';
import { catalogsCountKey } from './catalogContentWords';
import { undoOpen } from './catalogContentStore';

export interface CatalogContentSummary {
  changed: number;
  skipped: number;
  reverted: number;
  /** Changes of the batch that can still be given back. */
  undoable: number;
  /** Given back at the end of a revert: the ones that could not be. */
  notReverted: number;
  /** How many a revert in progress covers. */
  undoTotal: number;
}

export function catalogContentSummary(batch: CatalogContentBatch): CatalogContentSummary {
  const count = (test: (item: CatalogContentBatch['items'][number]) => boolean) =>
    batch.items.filter(test).length;
  return {
    changed: count(item => item.phase === 'changed'),
    skipped: count(item => item.phase === 'skipped'),
    reverted: count(item => item.phase === 'reverted'),
    undoable: count(item => item.phase === 'changed' && undoOpen(item)),
    notReverted: count(item => item.phase === 'changed' && item.skip !== null),
    undoTotal: batch.undoTotal
  };
}

const DONE_WORDS = {
  link: 'catalogContentDoneLink',
  price: 'catalogContentDonePrice',
  text: 'catalogContentDoneText'
} as const;

type Translate = (key: TranslationKey, values?: Record<string, string | number>) => string;

/** «Link replaced · 9 catalogs, skipped 3»: the one line the window and the foot of the list share. */
export function catalogContentSummaryLine(
  summary: CatalogContentSummary,
  stage: CatalogContentBatch['stage'],
  t: Translate,
  language: Language,
  kind: CatalogContentAction['kind'] = 'link'
): string {
  if (stage === 'undone' || stage === 'undoing') {
    const head = `${t('catalogContentReverted')} · ${t(catalogsCountKey(language, summary.reverted), { count: summary.reverted })}`;
    return summary.notReverted > 0
      ? `${head}, ${t('catalogContentNotRevertedInline', { count: summary.notReverted })}`
      : head;
  }
  const head = `${t(DONE_WORDS[kind])} · ${t(catalogsCountKey(language, summary.changed), { count: summary.changed })}`;
  return summary.skipped > 0
    ? `${head}, ${t('catalogContentSkippedInline', { count: summary.skipped })}`
    : head;
}
