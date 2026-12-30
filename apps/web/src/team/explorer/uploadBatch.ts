import { teamErrorMessageFor } from '../errors';
import type { TranslationKey } from '../../i18n';

/**
 * Small, self-contained parts of the explorer's upload hook (070), kept apart so
 * `useExplorerUploads.ts` stays under 800 lines: the placeholder settle delay and
 * the words for a failed upload.
 */

/** How long a finished placeholder waits for its real row before it goes anyway. */
export const SETTLE_MS = 3000;

/**
 * Why a whole upload failed, when every file failed for the same known reason (070 T069): a
 * Drive that answered 403 to each file said "check the result and try again" with no result
 * to check. A mixed or unknown failure keeps that sentence.
 */
export function failedReason(
  group: { items: ReadonlyArray<{ state: string; errorCode: string | null }> },
  t: (key: TranslationKey) => string
): string {
  const codes = new Set(
    group.items.filter(item => item.state === 'failed').map(item => item.errorCode ?? '')
  );
  const [code] = [...codes];
  if (codes.size !== 1 || !code) return t('teamExplorerUploadIncomplete');
  const reason = teamErrorMessageFor({ code }, t);
  return reason === t('teamErrorUnknown') ? t('teamExplorerUploadIncomplete') : reason;
}
