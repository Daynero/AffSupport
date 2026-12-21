import { useEffect, useState, type ComponentType } from 'react';
import { ErrorState, LoadingState, Modal } from '../../components/ui/index';
import { useI18n, type TranslationKey } from '../../i18n';
import { sessionModule } from './DeferredLaunchSession';
import type * as Session from './LaunchSession';

/**
 * A dialog that rides in the launch editor's chunk — fetched in the background anyway — rather
 * than the board's first file (096). Until its code arrives, a window of the same name holds its
 * place, and says so if the code could not be read. The quick window and the naming settings
 * were two copies of this (096).
 */
export function deferredSessionDialog<Props extends object>(
  pick: (module: typeof Session) => ComponentType<Props>,
  title: TranslationKey,
  close: (props: Props) => void
) {
  const loaded = () => {
    const module = sessionModule.loaded();
    return module ? pick(module) : null;
  };
  const load = () => sessionModule.load().then(pick);
  function Deferred(props: Props) {
    const { t } = useI18n();
    const [Dialog, setDialog] = useState(loaded);
    const [failed, setFailed] = useState(false);
    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
      if (Dialog) return;
      let active = true;
      setFailed(false);
      load().then(
        component => active && setDialog(() => component),
        () => active && setFailed(true)
      );
      return () => {
        active = false;
      };
    }, [Dialog, attempt]);
    if (Dialog) return <Dialog {...props} />;
    return (
      <Modal title={t(title)} onClose={() => close(props)}>
        {failed ? (
          <ErrorState
            title={t(title)}
            message={t('genericError')}
            retryLabel={t('retry')}
            onRetry={() => setAttempt(current => current + 1)}
          />
        ) : (
          <LoadingState shape="row" count={3} label={t(title)} />
        )}
      </Modal>
    );
  }
  return { Deferred, load };
}
