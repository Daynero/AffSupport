import { useSyncExternalStore } from 'react';
import { useI18n } from '../../i18n';
import type { MediaLibrary } from './types';

/*
 * How far a video from this computer is on its way into the space. The number changes many
 * times a second at worst, so these two are pieces of their own and nothing else is drawn for it.
 */

/** Words over the picture while something is on its way. */
export function UploadNote({
  library,
  percent,
  cutting
}: {
  library: MediaLibrary;
  percent(): number | null;
  /** Videos whose stitching is being cut before they go up. */
  cutting: { done: number; total: number } | null;
}) {
  const { t } = useI18n();
  const now = useSyncExternalStore(library.subscribe, percent, () => null);
  const cut =
    cutting && cutting.total > 1
      ? `${t('teamTrimQueueTitle')} · ${cutting.done + 1}/${cutting.total}`
      : t('teamTrimQueueTitle');
  const shown = cutting ? cut : now === null ? '' : t('montageUploading', { percent: now });
  return (
    <span className="montage-upload" data-shown={shown ? 'true' : undefined}>
      <span aria-hidden="true">{shown}</span>
      {/* Said once, not at every percent. */}
      <span className="visually-hidden" role="status">
        {cutting ? t('teamTrimQueueTitle') : now === null ? '' : t('launchCreativeUploading')}
      </span>
    </span>
  );
}

/** The line along a block of the timeline that fills as its file goes up. */
export function ClipUpload({ library, clipKey }: { library: MediaLibrary; clipKey: string }) {
  const read = () => library.sending?.(clipKey) ?? null;
  const sent = useSyncExternalStore(library.subscribe, read, () => null);
  if (sent === null) return null;
  return (
    <span className="montage-clip-upload" aria-hidden="true">
      <i style={{ transform: `scaleX(${sent})` }} />
    </span>
  );
}
