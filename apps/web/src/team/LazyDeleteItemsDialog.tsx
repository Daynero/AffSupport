import { Suspense, useId } from 'react';
import { Modal } from '../components/Modal';
import { Empty } from '../components/ui/index';
import { useI18n } from '../i18n';
import { ChunkFailedActions, recoverableLazy } from '../lib/recoverable-lazy';
import type { DeleteItemsDialog } from './DeleteItemsDialog';

/*
 * The delete window as a chunk of its own: the window, the names of the catalogs that go along and
 * the reading of them stay off the space's first screen. `preloadDeleteWindow` fetches them when
 * a file's menu opens, when the pointer or the focus reaches its buttons and on the first press or
 * key in the explorer, so the window is there by the time «Видалити» is pressed.
 */
type DialogProps = Parameters<typeof DeleteItemsDialog>[0];

const windowChunk = recoverableLazy(
  () => import('./DeleteItemsDialog'),
  module => module.DeleteItemsDialog,
  (props, retry) => <DeleteWindowFailed onClose={props.onCancel} retry={retry} />
);
const Loaded = windowChunk.Component;

/** Starts the chunks ahead of the press. Idempotent; a load that fails is shown by the window. */
export function preloadDeleteWindow(): Promise<unknown> {
  return Promise.all([
    windowChunk.preload(),
    import('../api/space-deletion').catch(() => undefined)
  ]);
}

/** Nothing is deleted without the question. `retry` is null when only a reload can help. */
function DeleteWindowFailed({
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

export function LazyDeleteItemsDialog(props: DialogProps) {
  return (
    <Suspense fallback={null}>
      <Loaded {...props} />
    </Suspense>
  );
}
