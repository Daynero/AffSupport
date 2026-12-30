import { publicConfig } from '../lib/config';
import { TeamApiError, untypedTeamRpc, untypedTeamRpcIfPresent } from './team';

/** Keys a person gives to their own agent (Claude, Codex) so it can work in Soty for them. */
export type AgentAccessLevel = 'read' | 'write';

export interface AgentAccess {
  id: string;
  name: string;
  /** The last characters of the key: all that is kept of it. */
  tail: string;
  level: AgentAccessLevel;
  expiresAt: string | null;
  lastUsedAt: string | null;
  expired: boolean;
  spaces: { id: string; name: string }[];
}

export interface NewAgentAccess {
  name: string;
  level: AgentAccessLevel;
  spaces: string[];
  /** Null is for good. */
  days: number | null;
}

const moment = (value: unknown) => (typeof value === 'string' ? value : null);

function parseAccess(value: unknown): AgentAccess {
  const row = value as Record<string, unknown> | null;
  if (
    !row ||
    typeof row.id !== 'string' ||
    typeof row.name !== 'string' ||
    typeof row.tail !== 'string' ||
    (row.level !== 'read' && row.level !== 'write') ||
    !Array.isArray(row.spaces)
  )
    throw new TeamApiError('INVALID_RESPONSE', false);
  return {
    id: row.id,
    name: row.name,
    tail: row.tail,
    level: row.level,
    expiresAt: moment(row.expiresAt),
    lastUsedAt: moment(row.lastUsedAt),
    expired: row.expired === true,
    spaces: (row.spaces as { id: unknown; name: unknown }[]).map(space => ({
      id: String(space.id),
      name: String(space.name)
    }))
  };
}

/** Null when this server has no agent access yet. */
export async function listAgentAccesses(): Promise<AgentAccess[] | null> {
  const answer = await untypedTeamRpcIfPresent('list_agent_accesses', {});
  if (!answer.present) return null;
  if (!Array.isArray(answer.data)) throw new TeamApiError('INVALID_RESPONSE', false);
  return answer.data.map(parseAccess);
}

/** The key is in this answer and nowhere else: the server keeps only its hash. */
export async function createAgentAccess(
  wanted: NewAgentAccess
): Promise<{ access: AgentAccess; key: string }> {
  const data = (await untypedTeamRpc('create_agent_access', {
    p_name: wanted.name,
    p_level: wanted.level,
    p_teams: wanted.spaces,
    p_days: wanted.days
  })) as { key?: unknown } | null;
  if (typeof data?.key !== 'string') throw new TeamApiError('INVALID_RESPONSE', false);
  return { access: parseAccess(data), key: data.key };
}

export async function revokeAgentAccess(id: string): Promise<void> {
  await untypedTeamRpc('revoke_agent_access', { p_access: id });
}

export type AgentClient = 'claude' | 'codex' | 'other';

export function agentServerUrl(): string {
  return publicConfig.ok
    ? `${publicConfig.value.supabaseUrl.replace(/\/+$/u, '')}/functions/v1/mcp`
    : '';
}

/** What the person pastes: a command for Claude Code, lines of config.toml for Codex. */
export function agentSetup(client: AgentClient, key: string, url = agentServerUrl()): string {
  if (client === 'claude')
    return `claude mcp add --transport http --scope user soty ${url} --header "Authorization: Bearer ${key}"`;
  if (client === 'codex')
    return `[mcp_servers.soty]\nurl = "${url}"\nhttp_headers = { Authorization = "Bearer ${key}" }`;
  return `${url}\nAuthorization: Bearer ${key}`;
}
