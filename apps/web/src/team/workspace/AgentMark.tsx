import { useEffect, useRef, useState } from 'react';
import { PlugZap, RefreshCw, Unplug } from 'lucide-react';
import { useOptionalAgent } from '../../AgentContext';
import { useAgentLock } from '../../agent-lock/AgentLockProvider';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { IconButton } from '../../components/ui/index';
import { useI18n, type TranslationKey } from '../../i18n';
import type { AgentMode } from '../../lib/agent-mode';
import { useSustained } from '../../lib/useSustained';

export type AgentMarkState = 'on' | 'again' | 'off';

/** A link that comes back sooner than this was never seen to go. */
const BLINK_MS = 2_000;
/** How long the app is said to be reconnecting by itself before it is said to be away. */
const AGAIN_MS = 12_000;

const LOOK: Record<AgentMarkState, { Icon: typeof PlugZap; label: TranslationKey }> = {
  on: { Icon: PlugZap, label: 'agentConnected' },
  again: { Icon: RefreshCw, label: 'agentReconnecting' },
  off: { Icon: Unplug, label: 'agentNotRunning' }
};

/**
 * The state worth drawing. The app's own checks come and go every few seconds while it is away,
 * and a mark that followed each of them would flicker; this one has three steps and moves
 * between them only when a person would say something changed.
 */
export function useAgentMarkState(mode: AgentMode, asked: boolean): AgentMarkState {
  const lost = mode === 'lost';
  const seenLost = useSustained(lost, BLINK_MS);
  const away = useSustained(lost, AGAIN_MS);
  const wasOn = useRef(false);
  useEffect(() => {
    if (mode === 'ready') wasOn.current = true;
    else if (!lost || seenLost) wasOn.current = false;
  }, [lost, mode, seenLost]);
  if (mode === 'ready') return 'on';
  if (mode === 'pending') return 'again';
  if (!lost) return 'off';
  if (!seenLost && wasOn.current) return 'on';
  return away && !asked ? 'off' : 'again';
}

/**
 * Whether Soty on this computer is with the space — one small mark that is always there. The
 * shape says it (a plug that is in, one that is out, the turning arrows), the colour repeats it,
 * and the name is the hint. A press leads to what can be done: the connection's own window, a new
 * attempt, or the space's status with the line about Soty.
 */
export function AgentMark({ onOpenStatus }: { onOpenStatus: () => void }) {
  const { t } = useI18n();
  const agent = useOptionalAgent();
  const { mode, explain } = useAgentLock();
  const [asked, setAsked] = useState(false);
  const attempting = agent?.attempt != null;
  const sawAttempt = useRef(false);
  useEffect(() => {
    if (!asked) return;
    if (attempting) sawAttempt.current = true;
    else if (sawAttempt.current) {
      sawAttempt.current = false;
      setAsked(false);
    }
  }, [asked, attempting]);
  const state = useAgentMarkState(mode, asked);
  if (!agent) return null;
  const { Icon, label } = LOOK[state];
  return (
    <IconButton
      size="sm"
      variant="ghost"
      className="team-agent-mark"
      data-state={state}
      label={t(label)}
      onClick={() => {
        if (mode === 'none') explain();
        else if (mode === 'lost') {
          setAsked(true);
          agent.reconnect('team_shell');
        } else onOpenStatus();
      }}
    >
      <Icon size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
    </IconButton>
  );
}
