import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode
} from 'react';
import type { SotyToolId } from '@video-compressor/shared';
import { useAgentStatus } from '../AgentContext';
import LocalAppDialog from '../components/LocalAppDialog';
import { agentLocked, useAgentMode, type AgentMode } from '../lib/agent-mode';

/**
 * The one explanation for work the computer does (077).
 *
 * Soty without the local app is a way of working, not a fault: what the server and the
 * browser do works, and what the computer does is shown and locked. A lock that only says
 * "no" is a dead end, so every locked thing in the product — a menu item, a bar button, a
 * start button, the space's own chip — opens the same answer: what was asked for, that
 * Soty on a computer does it, and the way to get it. Three screens used to open their own
 * copy of this dialog, each with its own idea of when.
 *
 * Opening it never starts the act. If the app arrives while it is open it closes, and the
 * act is then one press away like any other.
 */
export interface AgentLockSubject {
  /** What the person asked for, as the control names it — "Compress", "Transcription". */
  subject?: string;
  /** Whose contract decides "update" rather than "install". The workspace's by default. */
  tool?: SotyToolId;
}

interface AgentLockContextValue {
  explain(what?: AgentLockSubject): void;
}

const AgentLockContext = createContext<AgentLockContextValue | null>(null);

export function AgentLockProvider({ children }: { children: ReactNode }) {
  const { connection } = useAgentStatus();
  const [asked, setAsked] = useState<AgentLockSubject | null>(null);
  const explain = useCallback((what?: AgentLockSubject) => setAsked(what ?? {}), []);
  const value = useMemo(() => ({ explain }), [explain]);
  const tool = asked?.tool ?? 'teamWorkspace';
  const answered = useAgentMode(tool) === 'ready';
  useEffect(() => {
    if (answered) setAsked(null);
  }, [answered]);
  return (
    <AgentLockContext.Provider value={value}>
      {children}
      {asked && !answered && (
        <LocalAppDialog
          tool={tool}
          connection={connection}
          subject={asked.subject}
          onClose={() => setAsked(null)}
        />
      )}
    </AgentLockContext.Provider>
  );
}

export interface AgentLock {
  mode: AgentMode;
  /** Work the computer does cannot be started now. */
  locked: boolean;
  /** Opens the explanation. Starts nothing. */
  explain(what?: AgentLockSubject): void;
}

const nothing = () => {};

/** Outside the provider nothing is locked and nothing opens: there is no app to be missing. */
export function useAgentLock(scope: SotyToolId = 'teamWorkspace'): AgentLock {
  const context = useContext(AgentLockContext);
  const mode = useAgentMode(scope);
  return useMemo(
    () => ({ mode, locked: agentLocked(mode), explain: context?.explain ?? nothing }),
    [mode, context]
  );
}
