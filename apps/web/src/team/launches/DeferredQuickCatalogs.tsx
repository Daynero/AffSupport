import { useEffect, useState, type ComponentProps } from 'react';
import { ErrorState, LoadingState, Modal } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import type { QuickCatalogs } from './QuickCatalogs';

type Dialog = typeof QuickCatalogs;

let loaded: Dialog | null = null;
let loading: Promise<Dialog> | null = null;

function load(): Promise<Dialog> {
  // Kept in the launch editor's chunk, which is fetched in the background anyway: a chunk of
  // its own split their shared code four ways and grew the app's first file.
  loading ??= import('./LaunchSession').then(
    module => (loaded = module.QuickCatalogs),
    error => {
      loading = null;
      throw error;
    }
  );
  return loading;
}

/** Taken from the launch editor's chunk ahead of time, so the menu opens the dialog at once. */
export function preloadQuickCatalogs(): void {
  void load().catch(() => undefined);
}

export function DeferredQuickCatalogs(props: ComponentProps<Dialog>) {
  const { t } = useI18n();
  const [Dialog, setDialog] = useState<Dialog | null>(() => loaded);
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
    // Closed before the form arrived: nothing was sent.
    <Modal title={t('quickCatalogs')} onClose={() => props.onClose({ unsent: true })}>
      {failed ? (
        <ErrorState
          title={t('quickCatalogs')}
          message={t('genericError')}
          retryLabel={t('retry')}
          onRetry={() => setAttempt(current => current + 1)}
        />
      ) : (
        <LoadingState shape="row" count={3} label={t('quickCatalogs')} />
      )}
    </Modal>
  );
}
