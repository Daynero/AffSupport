import { Suspense } from 'react';
import { useI18n } from '../i18n';
import { ChunkFailedActions, recoverableLazy } from '../lib/recoverable-lazy';
import { Empty, Modal } from './ui/index';

/**
 * «Приведи друга» rules window as a chunk of its own, shared by the banner on the open pricing
 * page and the profile menu. A chunk that will not load is not a silent press: the window opens
 * and says so, with «try again» and a reload. Focus returns to the opener by itself (`Modal`
 * remembers the element that held it).
 */
const chunk = recoverableLazy(
  () => import('./ReferralInfoDialog'),
  module => module.default,
  (props, retry) => <ReferralFailed onClose={props.onClose} retry={retry} />
);
const ReferralInfoDialog = chunk.Component;

/** Starts the chunk ahead of the press (hover, focus). Idempotent. */
export const preloadReferralInfo = () => {
  void chunk.preload();
};

function ReferralFailed({ onClose, retry }: { onClose: () => void; retry: (() => void) | null }) {
  const { t } = useI18n();
  return (
    <Modal open onClose={onClose} size="sm" title={t('referralBannerTitle')}>
      <Empty
        title={t('chunkFailedTitle')}
        description={t('chunkFailedBody')}
        action={<ChunkFailedActions onRetry={retry} />}
      />
    </Modal>
  );
}

export function LazyReferralInfoDialog({
  onClose,
  cells
}: {
  onClose: () => void;
  cells?: boolean;
}) {
  return (
    <Suspense fallback={null}>
      <ReferralInfoDialog onClose={onClose} cells={cells} />
    </Suspense>
  );
}
