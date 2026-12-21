/**
 * The «Change content» window as a chunk of its own (091, wave 5): the manager's list does not
 * need its forms and its picker until someone asks to change what the catalogs hold.
 */

import { Suspense } from 'react';
import { X } from 'lucide-react';
import { Empty, IconButton, LoadingState, Modal } from '../../../components/ui/index';
import { ICON_SIZE, ICON_STROKE } from '../../../components/icons';
import { useI18n } from '../../../i18n';
import { ChunkFailedActions, recoverableLazy } from '../../../lib/recoverable-lazy';
import type { CatalogContentWindowProps } from './CatalogContentWindow';

/** The frame has the window's size and its pin, so nothing moves or blinks when the window lands. */
function Frame({
  props,
  failed
}: {
  props: CatalogContentWindowProps;
  failed?: { retry: (() => void) | null };
}) {
  const { t } = useI18n();
  return (
    <Modal
      nested
      size="lg"
      knowledgePlace="catalog-content"
      title={
        props.rows.length === 1
          ? t('catalogContentTitle')
          : t('catalogContentTitleMany', { count: props.rows.length })
      }
      headerAction={
        <IconButton
          variant="ghost"
          title=""
          label={t('catalogUpdaterClose')}
          onClick={props.onClose}
        >
          <X size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
        </IconButton>
      }
      onClose={props.onClose}
    >
      {failed ? (
        <Empty
          title={t('chunkFailedTitle')}
          description={t('chunkFailedBody')}
          action={<ChunkFailedActions onRetry={failed.retry} />}
        />
      ) : (
        <LoadingState count={1} label={t('catalogSettingsLoading')} />
      )}
    </Modal>
  );
}

const chunk = recoverableLazy(
  () => import('./CatalogContentWindow'),
  module => module.CatalogContentWindow,
  (props: CatalogContentWindowProps, retry) => <Frame props={props} failed={{ retry }} />
);
const Window = chunk.Component;

export function LazyCatalogContentWindow(props: CatalogContentWindowProps) {
  return (
    <Suspense fallback={<Frame props={props} />}>
      <Window {...props} />
    </Suspense>
  );
}
