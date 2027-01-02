import { teamErrorMessageFor } from '../errors';
import type { TranslationKey } from '../../i18n';
import type { UploadTally } from './pendingUploadState';
import type { WorkspaceOperationItem } from './WorkspaceOperationsProvider';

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

type Sent = Pick<WorkspaceOperationItem, 'relativePath' | 'state' | 'errorCode'> &
  Partial<Pick<WorkspaceOperationItem, 'reused' | 'resultMaterialId'>>;

/** Passed over by the person, not stopped by a fault. */
const passedOver = (item: Sent) => item.state === 'skipped' && !item.errorCode;

/** Still only on this computer: it failed, or its folder could not be made. */
const notUp = (item: Sent) => item.state !== 'succeeded' && !passedOver(item);

/** The names of the files that did not go up. */
export function missingOf(files: readonly Sent[]): string[] {
  return files.filter(notUp).map(item => item.relativePath.split('/').at(-1)!);
}

/** What «Retry» leaves alone: everything that went up or was passed over. */
export function settledOf(items: readonly Sent[]): Set<string> {
  return new Set(items.filter(item => !notUp(item)).map(item => item.relativePath));
}

/**
 * How the files of a group ended. A file with content the folder already had gets that file as
 * its answer: one that stood there before (`before`), or one this same drop has just brought.
 */
export function tallyOf(
  files: readonly Sent[],
  skippedFolders: number,
  before: ReadonlySet<string>
): UploadTally {
  const known = new Set(before);
  let same = 0;
  const uploaded = files.filter(item => item.state === 'succeeded');
  // The ones that made a file first, so a copy that finished earlier is still the copy.
  for (const item of [...uploaded].sort((a, b) => Number(!!a.reused) - Number(!!b.reused))) {
    const id = item.resultMaterialId;
    if (!id) continue;
    if (item.reused && known.has(id)) same += 1;
    known.add(id);
  }
  return {
    total: files.length + skippedFolders,
    uploaded: uploaded.length,
    skipped: files.filter(passedOver).length + skippedFolders,
    failed: missingOf(files).length,
    same
  };
}
