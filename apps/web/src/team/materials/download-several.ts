import type { TranslationKey } from '../../i18n';
import { teamErrorMessageFor } from '../errors';

/** A file that did not come, and why. */
export interface MissedDownload<T> {
  item: T;
  cause: unknown;
}

const NAMED = 3;

/**
 * Several files, one after another: the next is asked for once the last is on the disk or in the
 * browser's hands. One that failed does not stop the rest; it is answered with its reason.
 */
export async function downloadSeveral<T>(
  items: readonly T[],
  take: (item: T) => Promise<unknown>,
  onDone: (done: number) => void
): Promise<Array<MissedDownload<T>>> {
  const missed: Array<MissedDownload<T>> = [];
  for (const [index, item] of items.entries()) {
    try {
      await take(item);
    } catch (cause) {
      missed.push({ item, cause });
    }
    onDone(index + 1);
  }
  return missed;
}

/** Which files did not come, by name, and what the last of them ran into. */
export function missedDownloadsText(
  missed: ReadonlyArray<MissedDownload<{ name: string }>>,
  t: (key: TranslationKey, params?: Record<string, string | number>) => string
): string | null {
  const last = missed.at(-1);
  if (!last) return null;
  const names = missed
    .slice(0, NAMED)
    .map(({ item }) => item.name)
    .join(', ');
  const rest = missed.length - NAMED;
  const who = rest > 0 ? t('deleteEffectMore', { names, count: rest }) : names;
  return `${t('teamSelectionDownloadMissed', { names: who })} ${teamErrorMessageFor(last.cause, t)}`;
}
