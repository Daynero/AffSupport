import '../styles/landing-editor.lazy.css';
import { useEffect, useRef, useState } from 'react';
import { LANDING_EDITOR_CAPABILITY, type LandingProjectView } from '@video-compressor/shared';
import { useAgent } from '../AgentContext';
import { AgentLockedState } from '../agent-lock/AgentLockedState';
import { trackToolReady } from '../analytics/readiness';
import { analytics } from '../analytics/service';
import { agentKnown } from '../api/client';
import LocalAppDialog from '../components/LocalAppDialog';
import { ReconnectAction } from '../components/ReconnectAction';
import { ToastProvider, useOptionalToasts } from '../components/toast';
import { Button, EmptyState, RouteSkeleton } from '../components/ui/index';
import { useI18n } from '../i18n';
import { usePageEntrance } from '../lib/navigation';
import { canInstallAgentHere } from '../lib/platform';
import { repaint } from '../lib/repaint';
import { openRecent } from './api';
import { LandingEditor } from './LandingEditor';
import { failureKey } from './messages';
import { StartScreen } from './StartScreen';

/** How long the first check of the local app may take before the way to get it is shown. */
const FIRST_CHECK_MS = 1_200;
/** The landing open in this tab: a reload of the page comes back to it. */
const OPEN_KEY = 'soty.landingEditor.open';

/** The tab's storage may be shut: then a reload starts at the start, as before. */
function openedHere(): string | null {
  try {
    return sessionStorage.getItem(OPEN_KEY);
  } catch {
    return null;
  }
}
function keepOpened(id: string | null): void {
  try {
    if (id === null) sessionStorage.removeItem(OPEN_KEY);
    else sessionStorage.setItem(OPEN_KEY, id);
  } catch {
    // Nothing to come back to, and nothing lost.
  }
}

/**
 * The landing editor (097).
 *
 * It is not bound to an agent contract in the registry, so it looks for Soty on this computer
 * and for its `landing-editor-v1` by itself.
 */
export default function LandingEditorPage() {
  // Every failure of the editor is said in a toast, so the page brings the place for them.
  return (
    <ToastProvider>
      <Editor />
    </ToastProvider>
  );
}

function Editor() {
  const { t } = useI18n();
  const { connection, connectedOnce, capabilities, releaseBlocked } = useAgent();
  const connected = connection === 'connected';
  const able = capabilities.includes(LANDING_EDITOR_CAPABILITY);
  const outdated = connection === 'agent_update_required' || releaseBlocked || (connected && !able);
  const checking = connection === 'checking';
  const [patient, setPatient] = useState(true);
  const [flow] = useState(() => crypto.randomUUID() as string);
  const opened = useRef(performance.now());
  // Once it worked here, a dropped connection does not take the work off the screen.
  const [worked, setWorked] = useState(false);

  useEffect(() => {
    document.title = `${t('landingEditor')} — Soty`;
  }, [t]);
  useEffect(() => {
    analytics.track('tool_opened', { tool_identifier: 'landing-editor' });
  }, []);
  useEffect(() => {
    if (!checking) return;
    const timer = window.setTimeout(() => setPatient(false), FIRST_CHECK_MS);
    return () => window.clearTimeout(timer);
  }, [checking]);

  const told = useRef(false);
  useEffect(() => {
    if (told.current || checking) return;
    told.current = true;
    const ready = connected && !outdated;
    trackToolReady({
      tool: 'landing-editor',
      outcome: ready ? 'success' : 'failure',
      durationMs: performance.now() - opened.current,
      ...(ready ? {} : { errorCode: outdated ? 'AGENT_UPDATE_REQUIRED' : 'CONNECTION_FAILED' })
    });
  }, [checking, connected, outdated]);
  useEffect(() => {
    if (connected && !outdated) setWorked(true);
  }, [connected, outdated]);

  const ready = connected && !outdated;
  if (ready || worked) return <Workspace flow={flow} connected={ready} outdated={outdated} />;
  if (checking && patient && !connectedOnce)
    return (
      <main className="page-container">
        <RouteSkeleton variant="tool" />
      </main>
    );
  return <NoAgent outdated={outdated} />;
}

function Workspace({
  flow,
  connected,
  outdated
}: {
  flow: string;
  connected: boolean;
  /** Soty here cannot do this any more: an open landing stays, a new one is not opened. */
  outdated: boolean;
}) {
  const { t } = useI18n();
  const toasts = useOptionalToasts();
  const [view, setView] = useState<LandingProjectView | null>(null);
  const [opened, setOpened] = useState(0);
  const [returning, setReturning] = useState(openedHere);
  const show = (next: LandingProjectView | null) => {
    keepOpened(next?.id ?? null);
    repaint(() => {
      setView(next);
      // With the view, not before it: the start must not flash between the two.
      setReturning(null);
      setOpened(count => count + 1);
    });
  };
  useEffect(() => {
    if (returning === null) return;
    let live = true;
    openRecent(returning).then(
      next => {
        if (live) show(next);
      },
      () => {
        if (!live) return;
        // Gone or unreadable: the start has the list of the last ones.
        keepOpened(null);
        setReturning(null);
      }
    );
    return () => {
      live = false;
    };
    // Asked once for one landing; `show` is new with every render.
  }, [returning]);
  if (!view && outdated) return <NoAgent outdated />;
  if (!view && returning !== null)
    return (
      <main className="page-container">
        <RouteSkeleton variant="tool" />
      </main>
    );
  if (!view) return <StartScreen flow={flow} connected={connected} onOpen={show} />;
  return (
    <LandingEditor
      key={opened}
      view={view}
      flow={flow}
      connected={connected}
      update={outdated && <UpdateSoty size="sm" />}
      onLeave={() => show(null)}
      onReload={() =>
        void openRecent(view.id).then(show, error =>
          toasts?.push({ tone: 'error', text: t(failureKey(error, 'landingEditorOpenFailed')) })
        )
      }
    />
  );
}

/** A connected Soty that cannot do this is asked to update, not to be installed. */
function UpdateSoty({ size }: { size?: 'sm' }) {
  const { t } = useI18n();
  const { connection } = useAgent();
  const [asking, setAsking] = useState(false);
  return (
    <>
      <Button {...(size ? { size } : {})} onClick={() => setAsking(true)}>
        {t('agentLockUpdate')}
      </Button>
      {asking && (
        <LocalAppDialog
          tool="landingOptimizer"
          connection={connection === 'connected' ? 'agent_update_required' : connection}
          subject={t('landingEditor')}
          onClose={() => setAsking(false)}
        />
      )}
    </>
  );
}

/** No Soty on this computer, or one that cannot do this yet. */
function NoAgent({ outdated }: { outdated: boolean }) {
  const { t } = useI18n();
  const entering = usePageEntrance();
  const installable = canInstallAgentHere();
  const name = t('landingEditor');
  const caption = t('landingEditorCaption');
  return (
    <main className={`page-container tool-setup-page${entering ? ' page-enter' : ''}`}>
      {outdated && installable ? (
        <EmptyState
          size="md"
          titleAs="h2"
          className="tool-setup-state"
          title={name}
          description={`${caption} ${t('toolRunsInSotyUpdate')}`}
          action={<UpdateSoty />}
        />
      ) : (
        <AgentLockedState
          size="md"
          titleAs="h2"
          className="tool-setup-state"
          tool="landingOptimizer"
          subject={name}
          title={name}
          description={`${caption} ${t(
            !installable
              ? 'toolRunsInSotyMobile'
              : agentKnown()
                ? 'toolRunsInSotyKnown'
                : 'toolRunsInSoty'
          )}`}
          secondary={installable && <ReconnectAction surface="landing_optimizer" size="md" />}
        />
      )}
    </main>
  );
}
