import { teamErrorMessageFor } from '../errors';
import type { TranslationKey } from '../../i18n';
import type { UploadVideoChoice } from './uploadVideoChoice';

/**
 * Small, self-contained parts of the explorer's upload hook (070), kept apart so
 * `useExplorerUploads.ts` stays under 800 lines: the placeholder settle delay, the shape of
 * the question a drop with videos waits on, and the words for a failed upload.
 */

/** How long a finished placeholder waits for its real row before it goes anyway. */
export const SETTLE_MS = 3000;

/** The one question a drop with videos in it waits on (070): how many, and the answer. */
export interface UploadVideoQuestion {
  /** Which drop is asking; a new one is a new question, not the old one changed. */
  id: number;
  /** The space asking: the answer is kept for it. */
  teamId: string;
  videos: number;
  /** `null` is Esc: the whole drop is called off, nothing goes up. */
  settle: (choice: UploadVideoChoice | null) => void;
}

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
