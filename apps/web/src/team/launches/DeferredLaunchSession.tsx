import { useCallback, useLayoutEffect, type ComponentProps } from 'react';
import { Button, ErrorState, LoadingState } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { cachedImport, useTrackedComponent } from './deferredLoad';
import type { LaunchSession } from './LaunchSession';

type Session = typeof LaunchSession;
export type LaunchSessionLoader = () => Promise<{ LaunchSession: Session }>;
type SessionProps = ComponentProps<Session>;

/** Shared with the quick catalogs dialog, which lives in the same chunk. */
export const sessionModule = cachedImport(() => import('./LaunchSession'));

/** Launch editing, recovery and result UI are requested only when its modal opens. */
const loadSession: LaunchSessionLoader = sessionModule.load;

/**
 * Fetches the launch editor in the background once the board is on screen, so
 * opening a launch does not wait for its code (1.5.1 QA: a small empty skeleton
 * for several seconds). A failure is left to the modal, which reports it.
 */
export function preloadLaunchSession(): void {
  void loadSession().then(
    // And the settings editor with it: a new launch opens straight onto it, and its code
    // was asked for only once the session had drawn.
    module => (module as { preloadLaunchEditor?: () => void }).preloadLaunchEditor?.(),
    () => undefined
  );
}

export function DeferredLaunchSession({
  loader = loadSession,
  ...props
}: SessionProps & { loader?: LaunchSessionLoader }) {
  const { t } = useI18n();
  const load = useCallback(async () => (await loader()).LaunchSession, [loader]);
  const {
    Component: SessionComponent,
    failed,
    retry
  } = useTrackedComponent(
    load,
    () => (loader === loadSession ? (sessionModule.loaded()?.LaunchSession ?? null) : null),
    'launch_detail_session',
    'LAUNCH_SESSION_LOAD_FAILED'
  );

  useLayoutEffect(() => {
    if (SessionComponent) return;
    // Before the session exists there is no dirty draft to guard. Give the
    // parent modal's Escape/backdrop its real close action immediately.
    const close = props.onClose;
    props.closeRequestRef.current = close;
    return () => {
      // The session installs its own draft guard during render. Never replace
      // it when the successful import commits, or on later tab changes.
      if (props.closeRequestRef.current === close) props.closeRequestRef.current = () => {};
    };
  }, [SessionComponent, props.onClose, props.closeRequestRef]);

  if (SessionComponent) return <SessionComponent {...props} />;
  return (
    <div className="flex flex-col gap-3">
      {failed ? (
        <ErrorState
          title={t('launchesTitle')}
          message={t('genericError')}
          retryLabel={t('retry')}
          onRetry={retry}
        />
      ) : (
        <LoadingState shape="row" count={6} label={t('launchesTitle')} />
      )}
      <Button variant="ghost" onClick={props.onClose}>
        {t('teamClose')}
      </Button>
    </div>
  );
}
