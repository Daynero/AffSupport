import type { SotyToolId } from '@video-compressor/shared';
import { useOptionalAgentStatus, type Availability } from '../AgentContext';
import type { ConnectionState } from '../connection';

/**
 * What the local app is to the person looking at the page (077).
 *
 * The connection has ten states because the page has ten things to do about it. A person
 * has three things to understand: Soty is not part of this session (`none`), Soty was here
 * and went away (`lost`), or Soty is here and something stands between it and the work
 * (`action` — an update, a browser that blocks the link, an account check). `none` is a way
 * of working, not a fault: everything the server and the browser do still works, and only
 * what the computer does is locked. It is never drawn in a warning colour.
 *
 * `pending` is the first check, before there is any answer: nothing is said either way.
 */
export type AgentMode = 'pending' | 'ready' | 'none' | 'lost' | 'action';

/** The scope whose contract decides "ready": the team workspace, or one tool. */
export type AgentScope = SotyToolId;

export function agentMode(input: {
  /** The standing answer — `settledConnection`, not the attempt in flight. */
  connection: ConnectionState;
  connectedOnce: boolean;
  availability: Availability;
}): AgentMode {
  const { connection, connectedOnce, availability } = input;
  if (connection === 'checking' || connection === 'connecting') return 'pending';
  if (connection === 'connected') return availability === 'ready' ? 'ready' : 'action';
  if (
    connection === 'connection_blocked' ||
    connection === 'entitlement_blocked' ||
    connection === 'agent_update_required' ||
    connection === 'web_update_required' ||
    connection === 'pairing_required'
  )
    return 'action';
  // `disconnected` is only ever said of a link that was there: the provider's own word for it.
  return connectedOnce || connection === 'disconnected' ? 'lost' : 'none';
}

/** Whether work the computer does cannot be started now. True through the first check too. */
export function agentLocked(mode: AgentMode): boolean {
  return mode !== 'ready';
}

/**
 * The mode for a scope. `ready` where there is no provider at all: a surface drawn outside
 * the app shell (a story, a test of something else) has no agent to be missing.
 */
export function useAgentMode(scope: AgentScope = 'teamWorkspace'): AgentMode {
  const agent = useOptionalAgentStatus();
  if (!agent) return 'ready';
  const settled = agent.settledConnection ?? agent.connection;
  // The contract is read live: an attempt in flight has no contracts, and a standing
  // `connected` with a live `connecting` is a link that dropped — `lost`, not `ready`.
  const live = agent.connection === 'connected';
  const availability =
    scope === 'teamWorkspace' ? agent.teamWorkspaceAvailability : agent.toolAvailability(scope);
  if (settled === 'connected' && !live) {
    return agent.connection === 'checking' || agent.connection === 'connecting'
      ? 'lost'
      : agentMode({
          connection: agent.connection,
          connectedOnce: agent.connectedOnce,
          availability
        });
  }
  return agentMode({ connection: settled, connectedOnce: agent.connectedOnce, availability });
}

/** What stands between a present Soty and the work, when the mode is `action`. */
export type AgentActionKind = 'update' | 'blocked' | 'account' | 'connect';

export function agentActionKind(input: {
  connection: ConnectionState;
  availability: Availability;
}): AgentActionKind {
  if (input.connection === 'connection_blocked' || input.availability === 'blocked')
    return 'blocked';
  if (input.connection === 'entitlement_blocked' || input.availability === 'account')
    return 'account';
  if (input.connection === 'agent_update_required' || input.availability === 'too_old')
    return 'update';
  return 'connect';
}
