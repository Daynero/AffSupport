import { useEffect, useState, type ComponentProps } from 'react';
import { ErrorState, LoadingState, Modal } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { sessionModule } from './DeferredLaunchSession';
import type { LaunchNameSettings } from './LaunchNameSettings';

type Dialog = typeof LaunchNameSettings;

// Opened only from a button, so it rides in the launch editor's chunk — warmed 1.5 s after the
// board is read — instead of the board's first file (096: LAUNCH_ROOT_CEILING).
const load = (): Promise<Dialog> => sessionModule.load().then(module => module.LaunchNameSettings);

export function DeferredLaunchNameSettings(props: ComponentProps<Dialog>) {
  const { t } = useI18n();
  const [Dialog, setDialog] = useState<Dialog | null>(
    () => sessionModule.loaded()?.LaunchNameSettings ?? null
  );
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
    <Modal title={t('launchNameSettings')} onClose={props.onClose}>
      {failed ? (
        <ErrorState
          title={t('launchNameSettings')}
          message={t('genericError')}
          retryLabel={t('retry')}
          onRetry={() => setAttempt(current => current + 1)}
        />
      ) : (
        <LoadingState shape="row" count={3} label={t('launchNameSettings')} />
      )}
    </Modal>
  );
}
