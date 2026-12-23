import { useEffect, useRef, useState } from 'react';
import { RefreshCw, RotateCw, TriangleAlert, Unplug } from 'lucide-react';
import { useOptionalAgentStatus } from '../AgentContext';
import { useAgentLock } from '../agent-lock/AgentLockProvider';
import { agentLocalUrl } from '../api/client';
import type { ConnectionState, LinkReason } from '../connection';
import { useI18n, type Translate } from '../i18n';
import type { UpdateButtonState } from '../updates/update-button';
import { useUpdateCenter } from '../updates/UpdateCenter';
import { ICON_SIZE, ICON_STROKE } from './icons';
import { linkReasonText } from './ReconnectAction';
import { pillDot, pillSpinner, StatusPill, type StatusPillProps } from './ui/index';

/** One thing the pill can say: its colour, its mark and its words. */
export type SotyFace = Pick<StatusPillProps, 'tone' | 'mark' | 'label' | 'hint'> & { text: string };

const ICON = { size: ICON_SIZE, strokeWidth: ICON_STROKE, 'aria-hidden': true } as const;

/** What the link itself has to say, when the app's update has nothing more important. */
export function linkFace(
  state: ConnectionState,
  {
    version,
    reason,
    trying
  }: { version: string | null; reason: LinkReason | null; trying: boolean },
  t: Translate
): SotyFace {
  const reconnect = (words: string, tone: SotyFace['tone']): SotyFace => ({
    tone,
    mark: trying ? pillSpinner : { id: 'reconnect', node: <RotateCw {...ICON} /> },
    text: trying ? t('linkReconnecting') : words,
    label: trying ? t('linkReconnecting') : `${words}. ${t('linkReconnect')}`,
    hint: `${reason ? linkReasonText(reason, t) : words}. ${t('linkReconnect')}`
  });
  switch (state) {
    case 'checking':
    case 'connecting': {
      const text = t(state === 'checking' ? 'connectingAgent' : 'lookingForAgent');
      // The version seen last keeps the pill the size it is about to be.
      return version
        ? { mark: pillDot('wait'), text: t('sotyPillVersion', { version }), label: text }
        : { mark: pillSpinner, text, label: text };
    }
    case 'connected':
      return {
        mark: pillDot('on'),
        text: version ? t('sotyPillVersion', { version }) : t('agentConnected'),
        label: version ? t('sotyPillConnected', { version }) : t('agentConnected')
      };
    // Not a fault to report (077): the site works without the app, and says which way it is.
    case 'not_installed_or_not_running':
      return { mark: pillDot('off'), text: t('agentChipNone'), label: t('agentChipNoneLabel') };
    case 'pairing_required':
      return reconnect(t('agentReady'), 'calm');
    case 'disconnected':
      return reason === 'update_in_progress'
        ? { mark: pillSpinner, text: t('sotyPillUpdating'), label: t('linkReasonUpdating') }
        : reconnect(t('agentDisconnected'), 'attention');
    case 'entitlement_blocked':
      return reconnect(t('entitlementBlocked'), 'error');
    case 'agent_update_required':
      return {
        tone: 'attention',
        mark: { id: 'warning', node: <TriangleAlert {...ICON} /> },
        text: t('agentUpdateRequired'),
        label: t('agentUpdateRequired')
      };
    case 'web_update_required':
      return {
        tone: 'attention',
        mark: { id: 'reload', node: <RefreshCw {...ICON} /> },
        // The press leaves the page as it is now, so the pill names the act, not the trouble.
        text: t('reloadPage'),
        label: `${t('webUpdateRequired')}. ${t('reloadPage')}`
      };
    case 'connection_blocked':
      return {
        tone: 'error',
        mark: { id: 'blocked', node: <Unplug {...ICON} /> },
        text: t('linkOpenInSoty'),
        label: `${t('linkBrowserBlocked')}. ${t('linkOpenInSoty')}`
      };
  }
}

/** Said by the link even when the app has an update: nothing else works until it is settled. */
const LINK_FIRST: ReadonlySet<ConnectionState> = new Set<ConnectionState>([
  'web_update_required',
  'entitlement_blocked',
  'connection_blocked',
  'pairing_required'
]);

/** What the update has to say even to an app the page can no longer work with. */
const UPDATE_ACTS: ReadonlySet<UpdateButtonState['kind']> = new Set<UpdateButtonState['kind']>([
  'available',
  'downloading',
  'installing',
  'ready',
  'failed'
]);

/** Whose words the pill says now: the update's, or the link's own. */
export function updateSpeaks(
  update: UpdateButtonState['kind'],
  connection: ConnectionState,
  reason: LinkReason | null
): boolean {
  if (LINK_FIRST.has(connection)) return false;
  if (UPDATE_ACTS.has(update)) return true;
  // «Soty 1.8.5» with a lit dot would hide that this Soty is too old for the page.
  if (connection === 'agent_update_required') return false;
  // Away because it is replacing itself is not the same as not running.
  return !(update === 'offline' && reason === 'update_in_progress');
}

/**
 * Soty itself, in one pill of the bar: whether it is here, which version it is, what its update
 * is doing — and one press that does the one thing the state asks for.
 *
 * It was two controls side by side, «Soty підключено» and «↻ Soty 1.8.5» (owner, 2026-12-23).
 * The link comes from the standing answer (`settledConnection`), which already waits out a blink;
 * the update comes from the update center, with its words and its press.
 */
export function SotyPill({ connection }: { connection: ConnectionState }) {
  const { t } = useI18n();
  const agent = useOptionalAgentStatus();
  const center = useUpdateCenter();
  const { explain } = useAgentLock();
  const attempt = agent?.attempt ?? null;
  const live = agent?.connection ?? connection;
  // The key is exchanged after the attempt itself is over: it is still the same way back.
  const linking = attempt !== null || live === 'checking' || live === 'connecting';

  // A press that did not bring the link back is answered with what to do next. Only a press:
  // the page also retries by itself, and that must neither open a window nor change the words.
  const [asked, setAsked] = useState(false);
  const begun = useRef(false);
  useEffect(() => {
    if (!asked) return;
    if (live !== 'connected' && linking) {
      begun.current = true;
      return;
    }
    if (live !== 'connected' && !begun.current) return;
    begun.current = false;
    setAsked(false);
    // An account that was not confirmed is no reason to open an app that is already open.
    if (live !== 'connected' && live !== 'entitlement_blocked') explain();
  }, [asked, explain, linking, live]);
  const reconnect = () => {
    // The press may join an attempt that is already running.
    begun.current = linking;
    setAsked(true);
    agent?.reconnect('header_badge');
  };
  const trying =
    (asked && linking) || Boolean(attempt && (attempt.joined || attempt.trigger === 'manual'));

  const update =
    center?.state && updateSpeaks(center.state.kind, connection, agent?.reason ?? null)
      ? center.face
      : null;
  const face =
    update ??
    linkFace(
      connection,
      {
        version: agent?.agentVersion ?? agent?.lastKnownAgent?.version ?? null,
        reason: agent?.reason ?? null,
        trying
      },
      t
    );
  const press = (): (() => void) | undefined => {
    if (update) return () => center?.press();
    switch (connection) {
      case 'disconnected':
        // Soty is replacing itself: there is nothing to reconnect to until it is back.
        return agent?.reason === 'update_in_progress' ? undefined : reconnect;
      case 'pairing_required':
      case 'entitlement_blocked':
        return reconnect;
      case 'not_installed_or_not_running':
      case 'agent_update_required':
        return () => explain();
      case 'web_update_required':
        return () => window.location.reload();
      // Every retry is blocked too: the way out is the app's own copy of this page.
      case 'connection_blocked':
        return () => window.location.assign(agentLocalUrl());
      default:
        return undefined;
    }
  };
  const opensWindow = update
    ? !(center?.state?.kind === 'ready' && center.state.how === 'native')
    : connection === 'not_installed_or_not_running' || connection === 'agent_update_required';
  return (
    <StatusPill
      className="soty-pill"
      aria-haspopup={opensWindow ? 'dialog' : undefined}
      data-state={update ? center?.state?.kind : connection}
      tone={face.tone}
      mark={face.mark}
      label={face.label}
      hint={face.hint}
      folds="md"
      onClick={press()}
    >
      {face.text}
    </StatusPill>
  );
}
