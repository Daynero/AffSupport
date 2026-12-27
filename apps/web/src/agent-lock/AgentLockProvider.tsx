import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react';
import type { SotyToolId } from '@video-compressor/shared';
import { useAgentStatus } from '../AgentContext';
import LocalAppDialog from '../components/LocalAppDialog';
import { agentLocked, useAgentMode, type AgentMode } from '../lib/agent-mode';
import { useUpdateCenter } from '../updates/UpdateCenter';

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
  /** The `AppAbility` the act needs, where an app that is otherwise ready may lack it (098). */
  ability?: string;
  /**
   * What a program must advertise for the act. Without it a program that is otherwise ready is
   * answered with the update, and the window stays until the one that can has come.
   */
  capability?: string;
}

interface AgentLockContextValue {
  explain(what?: AgentLockSubject): void;
}

const AgentLockContext = createContext<AgentLockContextValue | null>(null);

export function AgentLockProvider({ children }: { children: ReactNode }) {
  const { capabilities, connection, toolAvailability } = useAgentStatus();
  const updates = useUpdateCenter();
  const [asked, setAsked] = useState<AgentLockSubject | null>(null);
  /** An old app is answered by the update's own window, when an update is the answer (098). */
  const byUpdate = useRef((_what: AgentLockSubject): boolean => false);
  useEffect(() => {
    byUpdate.current = what => {
      const old =
        connection === 'agent_update_required' ||
        toolAvailability(what.tool ?? 'teamWorkspace') === 'too_old';
      if (!updates || !(old || what.ability)) return false;
      return updates.explain({ subject: what.subject, ability: what.ability });
    };
  });
  const explain = useCallback((what: AgentLockSubject = {}) => {
    if (!byUpdate.current(what)) setAsked(what);
  }, []);
  const value = useMemo(() => ({ explain }), [explain]);
  const tool = asked?.tool ?? 'teamWorkspace';
  const lacks = asked?.capability !== undefined && !capabilities.includes(asked.capability);
  const answered = useAgentMode(tool) === 'ready' && !lacks;
  useEffect(() => {
    if (answered) setAsked(null);
  }, [answered, asked]);
  return (
    <AgentLockContext.Provider value={value}>
      {children}
      {asked && !answered && (
        <LocalAppDialog
          tool={tool}
          connection={connection}
          subject={asked.subject}
          capability={asked.capability}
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
