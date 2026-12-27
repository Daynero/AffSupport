import '../styles/landing-editor.lazy.css';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  LANDING_EDITOR_CAPABILITY,
  LANDING_LAYOUT_CAPABILITY,
  type LandingProjectView
} from '@video-compressor/shared';
import { useAgent } from '../AgentContext';
import { AgentLockedState } from '../agent-lock/AgentLockedState';
import { trackToolReady } from '../analytics/readiness';
import { analytics } from '../analytics/service';
import { agentKnown } from '../api/client';
import LocalAppDialog from '../components/LocalAppDialog';
import { ReconnectAction } from '../components/ReconnectAction';
import { useOptionalToasts } from '../components/toast';
import { Button, EmptyState, RouteSkeleton } from '../components/ui/index';
import { useI18n } from '../i18n';
import { usePageEntrance } from '../lib/navigation';
import { canInstallAgentHere } from '../lib/platform';
import { repaint } from '../lib/repaint';
import { noteLandingOpened } from '../studio/landings';
import { openRecent } from './api';
import { LandingEditor } from './LandingEditor';
import { failureKey } from './messages';
import { StartScreen } from './StartScreen';

/** How long the first check of the local app may take before the way to get it is shown. */
const FIRST_CHECK_MS = 1_200;
/**
 * The landing editor (097), in a space's Studio: its AI is paid for by that space.
 *
 * It is not bound to an agent contract, so it looks for Soty on this computer and for its
 * `landing-editor-v1` by itself. The frame around it is the space's: its `<main>`, its title and
 * its toasts, where every failure of the editor is said.
 */
export default function LandingEditorPage({
  teamId,
  project,
  onOpen,
  onLeave
}: {
  teamId: string;
  /** The open landing's id from the address; null is the start, where one is chosen. */
  project: string | null;
  /** A landing was opened from the start: the address takes its id. */
  onOpen: (id: string) => void;
  /** «Назад», or a landing that cannot be opened again: out of the editor or to its start. */
  onLeave: (to: 'home' | 'start') => void;
}) {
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
  if (ready || worked)
    return (
      <Workspace
        teamId={teamId}
        flow={flow}
        connected={ready}
        outdated={outdated}
        project={project}
        onOpen={onOpen}
        onLeave={onLeave}
      />
    );
  if (checking && patient && !connectedOnce) return <RouteSkeleton variant="tool" />;
  return <NoAgent outdated={outdated} />;
}

function Workspace({
  teamId,
  flow,
  connected,
  outdated,
  project,
  onOpen,
  onLeave
}: {
  teamId: string;
  flow: string;
  connected: boolean;
  /** Soty here cannot do this any more: an open landing stays, a new one is not opened. */
  outdated: boolean;
  project: string | null;
  onOpen: (id: string) => void;
  onLeave: (to: 'home' | 'start') => void;
}) {
  const { t } = useI18n();
  const toasts = useOptionalToasts();
  const { capabilities } = useAgent();
  const [view, setView] = useState<LandingProjectView | null>(null);
  // One that does not answer now is what it was, or what the landing it opened tells of it.
  const laid = useRef<boolean | null>(null);
  if (connected) laid.current = capabilities.includes(LANDING_LAYOUT_CAPABILITY);
  const lays = laid.current ?? (!view || view.spots !== undefined);
  const [opened, setOpened] = useState(0);
  // Opened at the start and waiting for the address to take its id: not asked for twice.
  const arriving = useRef<LandingProjectView | null>(null);
  const show = (next: LandingProjectView | null) => {
    if (next) noteLandingOpened(next);
    repaint(() => {
      setView(next);
      setOpened(count => count + 1);
    });
  };
  // The address says which landing is open. Before the paint, so that neither the start nor a
  // skeleton flashes between the choice and the editor.
  useLayoutEffect(() => {
    if (project === (view?.id ?? null)) return;
    if (project === null) return setView(null);
    const held = arriving.current;
    if (held?.id === project) {
      arriving.current = null;
      return show(held);
    }
    let live = true;
    openRecent(project).then(
      next => {
        if (live) show(next);
      },
      error => {
        if (!live) return;
        // Gone or unreadable: the start has the list of the last ones.
        toasts?.push({ tone: 'error', text: t(failureKey(error, 'landingEditorOpenFailed')) });
        onLeave('start');
      }
    );
    return () => {
      live = false;
    };
    // Asked once for one address; the rest is new with every render.
  }, [project]);
  if (project === null) {
    if (outdated) return <NoAgent outdated />;
    return (
      <StartScreen
        flow={flow}
        connected={connected}
        onOpen={next => {
          arriving.current = next;
          onOpen(next.id);
        }}
      />
    );
  }
  if (view?.id !== project)
    return outdated ? <NoAgent outdated /> : <RouteSkeleton variant="tool" />;
  return (
    <LandingEditor
      key={opened}
      teamId={teamId}
      view={view}
      flow={flow}
      connected={connected}
      update={outdated && <UpdateSoty size="sm" />}
      renewal={!lays && <UpdateSoty size="sm" />}
      onLeave={() => onLeave('home')}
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
    <div className={`tool-setup-page${entering ? ' page-enter' : ''}`}>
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
    </div>
  );
}
