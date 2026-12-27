import type {
  CatalogContentAction,
  CatalogContentField,
  CatalogContentProblemCode
} from '@video-compressor/shared';
import type { Language, TranslationKey } from '../../../i18n';
import { catalogContentCountKey } from '../../../i18n';
import type { CatalogContentSkip } from './catalogContentStore';

/**
 * The one word a catalog says when it did not take a change (091, US8 §6). The busy words are the
 * rows' own — the same word for the same state, in the row, in the window and in the history.
 */
export const CATALOG_CONTENT_SKIP_WORDS: Record<CatalogContentSkip, TranslationKey> = {
  updating: 'catalogReinsertBlockedUpdating',
  queued: 'catalogWordQueued',
  restitch: 'catalogWordRestitching',
  publication: 'catalogReinsertBlockedPublication',
  creating: 'catalogReinsertBlockedCreating',
  renaming: 'catalogReinsertBlockedRenaming',
  editing: 'catalogWordChanging',
  gone: 'catalogContentWordGone',
  changed: 'catalogContentWordChanged',
  changed_later: 'catalogContentWordChangedLater',
  failed: 'catalogContentWordFailed',
  nothing: 'catalogContentWordNothing',
  no_link: 'catalogContentWordNoLink',
  several_links: 'catalogContentWordSeveral'
};

/** The word under a field the value of which will not pass. */
export const CATALOG_CONTENT_PROBLEM_WORDS: Record<CatalogContentProblemCode, TranslationKey> = {
  not_https: 'catalogContentProblemNotHttps',
  too_long: 'catalogContentProblemTooLong',
  line_break: 'catalogContentProblemLineBreak',
  whitespace: 'catalogContentProblemWhitespace',
  empty: 'catalogContentProblemEmpty',
  no_match: 'catalogContentProblemNoMatch',
  price_range: 'catalogContentWordNotPass',
  sale_impossible: 'catalogContentWordNotPass',
  several_links: 'catalogContentWordSeveral',
  too_large: 'catalogContentProblemTooLarge'
};

/** Where in a catalog a value stands. */
export const CATALOG_CONTENT_FIELD_WORDS: Record<CatalogContentField, TranslationKey> = {
  link: 'catalogContentTabLink',
  title: 'catalogContentFieldTitle',
  description: 'catalogContentFieldDescription',
  price: 'catalogContentTabPrice',
  salePrice: 'catalogContentDiscount',
  saleWindow: 'catalogContentDiscount'
};

/** What a change that was made is called, in the result and in the history. */
export const CATALOG_CONTENT_DONE_WORDS: Record<CatalogContentAction['kind'], TranslationKey> = {
  link: 'catalogContentDoneLink',
  price: 'catalogContentDonePrice',
  text: 'catalogContentDoneText',
  find: 'catalogContentDoneFind'
};

export const catalogsCountKey = (language: Language, count: number) =>
  catalogContentCountKey(language, count, [
    'catalogContentCatalogsOne',
    'catalogContentCatalogsFew',
    'catalogContentCatalogsMany'
  ]);

export const rowsCountKey = (language: Language, count: number) =>
  catalogContentCountKey(language, count, [
    'catalogContentRowsOne',
    'catalogContentRowsFew',
    'catalogContentRowsMany'
  ]);

export const linksCountKey = (language: Language, count: number) =>
  catalogContentCountKey(language, count, [
    'catalogContentLinksOne',
    'catalogContentLinksFew',
    'catalogContentLinksMany'
  ]);
