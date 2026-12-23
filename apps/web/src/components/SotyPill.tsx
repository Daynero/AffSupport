import { useEffect, useRef } from 'react';
import { LoaderCircle, RefreshCw, RotateCw, TriangleAlert, Unplug } from 'lucide-react';
import { useOptionalAgentStatus } from '../AgentContext';
import { useAgentLock } from '../agent-lock/AgentLockProvider';
import { agentLocalUrl } from '../api/client';
import type { ConnectionState, LinkReason } from '../connection';
import { useI18n, type Translate } from '../i18n';
import { useUpdateCenter } from '../updates/UpdateCenter';
import { ICON_SIZE, ICON_STROKE } from './icons';
import { linkReasonText } from './ReconnectAction';
import { StatusPill, type StatusPillProps } from './ui/index';

/** One thing the pill can say: its colour, its mark and its words. */
export type SotyFace = Pick<StatusPillProps, 'tone' | 'mark' | 'label' | 'hint'> & { text: string };

const ICON = { size: ICON_SIZE, strokeWidth: ICON_STROKE, 'aria-hidden': true } as const;

/** The mark of a state at rest: the one dot, whose colour alone changes. */
export const sotyDot = (light: 'on' | 'off' | 'wait'): StatusPillProps['mark'] => ({
  id: 'dot',
  node: <i className="ui-pill-dot" data-light={light} aria-hidden="true" />
});
export const sotySpinner: StatusPillProps['mark'] = {
  id: 'spin',
  node: <LoaderCircle {...ICON} className="ui-pill-spin" />
};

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
    mark: trying ? sotySpinner : { id: 'reconnect', node: <RotateCw {...ICON} /> },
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
        ? { mark: sotyDot('wait'), text: t('sotyPillVersion', { version }), label: text }
        : { mark: sotySpinner, text, label: text };
    }
    case 'connected':
      return {
        mark: sotyDot('on'),
        text: version ? t('sotyPillVersion', { version }) : t('agentConnected'),
        label: version ? t('sotyPillConnected', { version }) : t('agentConnected')
      };
    // Not a fault to report (077): the site works without the app, and says which way it is.
    case 'not_installed_or_not_running':
      return { mark: sotyDot('off'), text: t('agentChipNone'), label: t('agentChipNoneLabel') };
    case 'pairing_required':
      return reconnect(t('agentReady'), 'calm');
    case 'disconnected':
      return reason === 'update_in_progress'
        ? { mark: sotySpinner, text: t('sotyPillUpdating'), label: t('linkReasonUpdating') }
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
        text: t('webUpdateRequired'),
        label: `${t('webUpdateRequired')}. ${t('reloadPage')}`
      };
    case 'connection_blocked':
      return {
        tone: 'error',
        mark: { id: 'blocked', node: <Unplug {...ICON} /> },
        text: t('linkBrowserBlocked'),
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
  const trying = Boolean(agent?.attempt) || agent?.connection === 'checking';

  // A press that did not bring the link back is answered with what to do next.
  const asked = useRef(false);
  const tried = useRef(false);
  useEffect(() => {
    if (!asked.current) return;
    if (trying) {
      tried.current = true;
      return;
    }
    if (!tried.current) return;
    asked.current = tried.current = false;
    if (connection !== 'connected') explain();
  }, [connection, explain, trying]);
  const reconnect = () => {
    asked.current = true;
    agent?.reconnect('header_badge');
  };

  const update = LINK_FIRST.has(connection) ? null : (center?.face ?? null);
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
  return (
    <StatusPill
      className="soty-pill"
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
