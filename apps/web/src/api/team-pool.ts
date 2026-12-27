import {
  parseTeamPool,
  type TeamPool,
  type TeamPoolAskKind,
  type TeamPoolShareKind
} from '@video-compressor/shared';
import { TeamApiError, untypedTeamRpc, untypedTeamRpcIfPresent } from './team';

/**
 * The web's side of a team's pool. Every action answers with the whole view anew. The server's
 * refusals (`POOL_CHANGED`, `SHARE_IN_USE`, `POOL_EMPTY`, …) arrive as `TeamApiError` codes.
 */
export interface TeamPoolClient {
  read(teamId: string): Promise<TeamPool>;
  /** `from` is what the person saw; `undo` puts back what a move of a moment ago took. */
  move(
    teamId: string,
    buyerId: string,
    kind: TeamPoolShareKind,
    value: number,
    from: number,
    undo?: boolean
  ): Promise<TeamPool>;
  /** Null: the owner runs the pool alone. */
  setManager(teamId: string, userId: string | null): Promise<TeamPool>;
  moveHelper(
    teamId: string,
    buyerId: string,
    helper: { user: string } | { invitation: string }
  ): Promise<TeamPool>;
  /** Zero takes the request back. */
  ask(teamId: string, kind: TeamPoolAskKind, amount: number): Promise<TeamPool>;
  decline(teamId: string, personId: string, kind: TeamPoolAskKind): Promise<TeamPool>;
}

function parsed(value: unknown): TeamPool {
  const result = parseTeamPool(Array.isArray(value) && value.length === 1 ? value[0] : value);
  if (!result.ok) throw new TeamApiError('INVALID_RESPONSE', false);
  return result.value;
}

const change = async (name: string, args: Record<string, unknown>) =>
  parsed(await untypedTeamRpc(name, args));

export const teamPoolApi: TeamPoolClient = {
  async read(teamId) {
    // A database from before the pool has none to show.
    const answer = await untypedTeamRpcIfPresent('get_team_pool', { p_team: teamId });
    return answer.present ? parsed(answer.data) : { pool: false };
  },
  move: (teamId, buyerId, kind, value, from, undo = false) =>
    change('move_pool_share', {
      p_team: teamId,
      p_buyer: buyerId,
      p_kind: kind,
      p_value: value,
      p_from: from,
      p_undo: undo
    }),
  setManager: (teamId, userId) => change('set_pool_manager', { p_team: teamId, p_user: userId }),
  moveHelper: (teamId, buyerId, helper) =>
    change('set_pool_helper', {
      p_team: teamId,
      p_buyer: buyerId,
      p_user: 'user' in helper ? helper.user : null,
      p_invitation: 'invitation' in helper ? helper.invitation : null
    }),
  ask: (teamId, kind, amount) =>
    change('ask_team_pool', { p_team: teamId, p_kind: kind, p_amount: amount }),
  decline: (teamId, personId, kind) =>
    change('decline_pool_ask', { p_team: teamId, p_person: personId, p_kind: kind })
};
