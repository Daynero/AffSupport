import { TeamApiError, untypedTeamRpc, untypedTeamRpcIfPresent } from './team';

/** The plan of the head of a team, shared out between its spaces (101). */
export interface CrewAmount {
  gb: number;
  buyers: number;
  helpers: number;
}
export interface CrewShareSpace extends CrewAmount {
  id: string;
  name: string;
  owner: string;
  /** The head's own space. */
  own: boolean;
  /** Taken, rounded up: a share does not go below it. */
  usedGb: number;
  usedBuyers: number;
  /** Buyers and helpers together. */
  people: number;
}
export type CrewShares =
  | {
      role: 'head';
      /** What the spaces of the team need from one plan. */
      needs: CrewAmount;
      /** Null while the head has no plan the team fits into. */
      shared: {
        until: string | null;
        pool: CrewAmount;
        free: CrewAmount;
        spaces: CrewShareSpace[];
      } | null;
    }
  | ({ role: 'joined' } & CrewAmount)
  | { role: 'none' };

export interface CrewSharesClient {
  /** Null from a server that shares no plans out. */
  read: (teamId: string, signal?: AbortSignal) => Promise<CrewShares | null>;
  give: (home: string, teamId: string, share: CrewAmount) => Promise<CrewShares>;
}

type Row = Record<string, unknown>;
const row = (value: unknown): Row | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Row) : null;
const whole = (value: unknown): number | null =>
  Number.isSafeInteger(value) ? Number(value) : null;

function amount(value: unknown): CrewAmount | null {
  const from = row(value);
  const gb = whole(from?.gb);
  const buyers = whole(from?.buyers);
  const helpers = whole(from?.helpers);
  return gb === null || buyers === null || helpers === null ? null : { gb, buyers, helpers };
}

function space(value: unknown): CrewShareSpace | null {
  const from = row(value);
  const share = amount(from);
  const usedGb = whole(from?.usedGb);
  const usedBuyers = whole(from?.usedBuyers);
  const people = whole(from?.people);
  if (!from || !share || typeof from.id !== 'string' || typeof from.name !== 'string') return null;
  if (usedGb === null || usedBuyers === null || people === null) return null;
  return {
    ...share,
    id: from.id,
    name: from.name,
    owner: typeof from.owner === 'string' ? from.owner : '',
    own: from.own === true,
    usedGb,
    usedBuyers,
    people
  };
}

/** Null for an answer that is not one: a share read wrong would be given out wrong. */
export function parseCrewShares(value: unknown): CrewShares | null {
  const from = row(Array.isArray(value) && value.length === 1 ? value[0] : value);
  if (from?.role === 'none') return { role: 'none' };
  if (from?.role === 'joined') {
    const share = amount(from);
    return share && { role: 'joined', ...share };
  }
  if (from?.role !== 'head') return null;
  const needs = amount(from.needs);
  if (!needs) return null;
  if (from.held !== true) return { role: 'head', needs, shared: null };
  const pool = amount(from.pool);
  const free = amount(from.free);
  // A space that has just joined and has no share yet is not a row.
  const spaces = (Array.isArray(from.spaces) ? from.spaces : []).filter(
    item => whole(row(item)?.gb) !== null
  );
  const parsed = spaces.map(space);
  if (!pool || !free || parsed.includes(null)) return null;
  return {
    role: 'head',
    needs,
    shared: {
      until: typeof from.until === 'string' ? from.until : null,
      pool,
      free,
      spaces: parsed as CrewShareSpace[]
    }
  };
}

function parsed(value: unknown): CrewShares {
  const shares = parseCrewShares(value);
  if (!shares) throw new TeamApiError('INVALID_RESPONSE', false);
  return shares;
}

export const crewSharesApi: CrewSharesClient = {
  read: async (teamId, signal) => {
    const answer = await untypedTeamRpcIfPresent(
      'crew_shares',
      { p_team: teamId },
      signal ? { signal } : {}
    );
    return answer.present ? parsed(answer.data) : null;
  },
  give: async (home, teamId, share) =>
    parsed(
      await untypedTeamRpc('crew_share_set', {
        p_home: home,
        p_team: teamId,
        p_gb: share.gb,
        p_buyers: share.buyers,
        p_helpers: share.helpers
      })
    )
};
