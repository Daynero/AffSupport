import { useId } from 'react';
import { useI18n } from '../i18n';
import { ChunkFailedActions } from '../lib/recoverable-lazy';
import { Modal } from './Modal';
import { Empty } from './ui/index';

/** What stands in a window's place when its chunk will not load. `retry` is null when only a
 *  reload can help. */
export function ChunkFailedWindow({
  onClose,
  retry
}: {
  onClose: () => void;
  retry: (() => void) | null;
}) {
  const { t } = useI18n();
  const titleId = useId();
  return (
    <Modal labelledBy={titleId} onClose={onClose} size="sm">
      <Empty
        title={<span id={titleId}>{t('chunkFailedTitle')}</span>}
        description={t('chunkFailedBody')}
        action={<ChunkFailedActions onRetry={retry} />}
      />
    </Modal>
  );
}
