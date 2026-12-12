import { distributeVariations } from '@video-compressor/shared';
import type { Translate, TranslationKey } from '../../i18n';

/**
 * 1.8.2: the variation count of a launch of several videos is the TOTAL for the catalog,
 * handed out to the videos in turn. «3 variations» over 3 creatives read as 3 per video, and
 * the sheet then showed 1 each (prod, 2026-12-08). The field's label and this hint say what
 * the number does, in words, and how to get N per video.
 */
export function variationFieldLabelKey(creatives: number): TranslationKey {
  return creatives > 1 ? 'launchVariationsTotalLabel' : 'catalogVideoVariationCount';
}

/**
 * The hint under the field: null for one video (its count is its own), otherwise the split
 * and — when it fits under `limit` — the count that gives every video as many as were typed.
 */
export function variationSplitHint(
  t: Translate,
  copies: readonly number[],
  total: number,
  limit: number
): string | null {
  const k = copies.length;
  if (k <= 1 || !Number.isSafeInteger(total) || total < k) return null;
  const split = distributeVariations(copies, total);
  const made = split.reduce((sum, count) => sum + count, 0);
  const even = split.every(count => count === split[0]);
  const result = even
    ? t('launchVariationsSplitEven', { total: made, each: split[0]!, count: k })
    : t('launchVariationsSplitUneven', { total: made, split: split.join(' · ') });
  // «3» typed over 3 videos most often meant 3 each: say which number gives that.
  const wanted = total * k;
  const reachable =
    wanted <= limit && distributeVariations(copies, wanted).every(count => count === total);
  return reachable
    ? `${result}. ${t('launchVariationsSplitPerVideo', { each: total, total: wanted })}`
    : `${result}.`;
}
