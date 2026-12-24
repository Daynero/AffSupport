import type { ToastInput } from '../../components/toast';
import { askFromToast, roomToast, type RoomToast } from '../pool/quotaRefusal';
import { openSpaceStorage, spaceStorageNotice } from '../storage/SpaceStorageWarning';
import type { useStorageWords } from '../storage/useSpaceStorage';

/** The room an upload needs, for `useExplorerUploads.ts`: what is said before it and after it. */

type Words = ReturnType<typeof useStorageWords>;
type Push = (toast: ToastInput) => unknown;

/**
 * 057 (US9.4): an R2 space says, before a byte moves, what the drop will take once it is 80 % full.
 * False for a drop that cannot fit, which the server would refuse anyway: it is held back.
 */
export async function roomForUpload(
  teamId: string,
  bytes: number,
  words: Words,
  push: Push
): Promise<boolean> {
  const { t } = words;
  const notice = await spaceStorageNotice(teamId, bytes, words);
  if (!notice) return true;
  const { askGb, level } = notice;
  push({
    tone: level === 'warning' ? 'warning' : 'error',
    text: `${notice.title}. ${notice.text}`,
    ...(level === 'full' ? { sticky: true } : {}),
    action: askGb
      ? {
          label: t('shareAskGb', { count: askGb }),
          run: () => askFromToast(teamId, askGb, t, push)
        }
      : { label: t('spaceStorageFreeUp'), run: () => openSpaceStorage(teamId) }
  });
  return level !== 'full';
}

/** What the pool says of the files of a finished upload that found no room; null for none. */
export function roomAfterUpload(
  teamId: string,
  files: ReadonlyArray<{ relativePath: string; errorCode: string | null }>,
  entries: ReadonlyArray<{ kind: string; relativePath: string; sizeBytes?: number }>,
  words: Words,
  push: Push
): Promise<RoomToast | null> {
  const refused = new Set(
    files.filter(item => item.errorCode === 'STORAGE_QUOTA_EXCEEDED').map(item => item.relativePath)
  );
  if (!refused.size) return Promise.resolve(null);
  const bytes = entries.reduce(
    (sum, entry) =>
      entry.kind === 'file' && refused.has(entry.relativePath) ? sum + (entry.sizeBytes ?? 0) : sum,
    0
  );
  return roomToast(
    teamId,
    { needBytes: BigInt(bytes), freeBytes: null, share: false },
    words,
    push
  );
}
