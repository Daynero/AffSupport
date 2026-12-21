import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ReconnectSurface } from '../analytics/events';
import { useOptionalAgent } from '../AgentContext';
import type { LinkReason } from '../connection';
import { useI18n, type TranslationKey, type Translate } from '../i18n';
import { RotateCw } from 'lucide-react';
import { ICON_SIZE, ICON_STROKE } from './icons';
import { Button, Chip, IconButton, Spinner, type UiSize } from './ui/index';

/**
 * The one "Reconnect" (032, FR-010/FR-011).
 *
 * Every surface that says "Soty is not connected" puts this beside the sentence,
 * so the way out is where the problem is. It calls the context's `reconnect`
 * with the surface it sits on, shows the attempt while one runs, and for a
 * moment after it ends says what came of it: "connected", or the reason it did
 * not and therefore what to do next.
 *
 * Never disabled. A press during an attempt joins that attempt rather than
 * being dropped (FR-009), and a stuck attempt times out in the context, so the
 * button is always a button.
 */

/** How long the outcome stays beside the button. */
const RESULT_MS = 4_000;

const REASON_KEY: Record<LinkReason, TranslationKey> = {
  not_running: 'linkReasonNotRunning',
  not_installed: 'linkReasonNotInstalled',
  blocked_by_browser: 'linkBrowserBlocked',
  pairing_rejected: 'linkReasonPairingRejected',
  agent_too_old: 'agentUpdateRequired',
  web_too_old: 'webUpdateBody',
  account_check_required: 'linkReasonAccountRequired',
  account_check_unavailable: 'linkReasonAccountUnavailable',
  update_in_progress: 'linkReasonUpdating',
  timeout: 'linkReasonTimeout',
  unknown: 'linkReasonNotRunning'
};

/** The sentence for a reason the link is not there; "not running" when nothing better is known. */
export function linkReasonText(reason: LinkReason | null | undefined, t: Translate): string {
  return t(REASON_KEY[reason ?? 'unknown']);
}

type Result = { kind: 'connected' } | { kind: 'failed'; text: string };

/*
 * Whether a space's own reconnect is on screen (070 T069). The header's agent chip carries
 * one, and the top bar's copy above it made two identical buttons on one screen; the bar
 * leaves its own out while the space's is mounted — and only then, so a space page that
 * shows no chip (no access, still loading) keeps the bar's.
 */
let spaceReconnects = 0;
const spaceReconnectListeners = new Set<() => void>();
function announceSpaceReconnects() {
  for (const listener of spaceReconnectListeners) listener();
}
function subscribeSpaceReconnects(listener: () => void) {
  spaceReconnectListeners.add(listener);
  return () => {
    spaceReconnectListeners.delete(listener);
  };
}
export function useSpaceOffersReconnect(): boolean {
  return useSyncExternalStore(
    subscribeSpaceReconnects,
    () => spaceReconnects > 0,
    () => false
  );
}

export function ReconnectAction({
  surface,
  compact = false,
  iconOnly = false,
  size,
  className,
  label
}: {
  surface: ReconnectSurface;
  /** The header's spelling: the smallest button, nothing beside it but the outcome. */
  compact?: boolean;
  /**
   * The header on a phone (070): the word did not fit beside the mark, the
   * credits, the power and the account, and pushed the account off the edge.
   * The arrow keeps the word as its name and its hint.
   */
  iconOnly?: boolean;
  size?: UiSize;
  className?: string;
  /** Another word for the idle button (the install dialog's "already installed"). */
  label?: string;
}) {
  const { t } = useI18n();
  const agent = useOptionalAgent();
  const attempt = agent?.attempt ?? null;
  const connection = agent?.connection;
  const reason = agent?.reason ?? null;
  const [result, setResult] = useState<Result | null>(null);
  const offered = Boolean(agent) && surface === 'team_shell';
  useEffect(() => {
    if (!offered) return;
    spaceReconnects += 1;
    announceSpaceReconnects();
    return () => {
      spaceReconnects -= 1;
      announceSpaceReconnects();
    };
  }, [offered]);
  /** Set by a press; the next attempt to end answers it. */
  const awaiting = useRef(false);
  const sawAttempt = useRef(false);

  useEffect(() => {
    if (attempt) {
      sawAttempt.current = true;
      return;
    }
    if (!sawAttempt.current || !awaiting.current) return;
    sawAttempt.current = false;
    awaiting.current = false;
    setResult(
      connection === 'connected'
        ? { kind: 'connected' }
        : { kind: 'failed', text: linkReasonText(reason, t) }
    );
  }, [attempt, connection, reason, t]);

  useEffect(() => {
    if (!result) return;
    const timer = window.setTimeout(() => setResult(null), RESULT_MS);
    return () => window.clearTimeout(timer);
  }, [result]);

  if (!agent) return null;

  const pending = attempt !== null;
  const buttonSize = size ?? (compact ? 'xs' : 'sm');
  return (
    <span className={['reconnect-action', className].filter(Boolean).join(' ')}>
      {iconOnly ? (
        <IconButton
          variant="outline"
          size="md"
          label={t(pending ? 'linkReconnecting' : 'linkReconnect')}
          loading={pending}
          onClick={() => {
            awaiting.current = true;
            setResult(null);
            agent.reconnect(surface);
          }}
        >
          <RotateCw size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
        </IconButton>
      ) : (
        <Button
          variant="secondary"
          size={buttonSize}
          leading={pending ? <Spinner /> : undefined}
          onClick={() => {
            awaiting.current = true;
            setResult(null);
            agent.reconnect(surface);
          }}
        >
          {pending || !label ? t(pending ? 'linkReconnecting' : 'linkReconnect') : label}
        </Button>
      )}
      {result && (
        <Chip
          role="status"
          size="xs"
          color={result.kind === 'connected' ? 'success' : 'warning'}
          className="reconnect-action-result"
        >
          {result.kind === 'connected' ? t('linkConnected') : result.text}
        </Chip>
      )}
    </span>
  );
}
