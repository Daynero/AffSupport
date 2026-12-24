import { untypedTeamRpc } from '../../api/team';
import {
  parseExpansionPeople,
  parseExpansionRenewal,
  parseTeamExpansion,
  type ExpansionPeople,
  type ExpansionRenewal,
  type TeamExpansion
} from './replies';

/** Growing by itself (20270324120000): the database decides and names every price. */

export interface ExpansionSettings {
  enabled: boolean;
  budgetCents: number;
  seats: boolean;
  storage: boolean;
  shrink: boolean;
}

export interface ExpansionClient {
  /** Null: not for this space. */
  read: (space: string) => Promise<TeamExpansion | null>;
  /** `revision` of the reply these settings were made from; an older one is refused. */
  save: (space: string, revision: number, settings: ExpansionSettings) => Promise<TeamExpansion>;
  renewal: (space: string) => Promise<ExpansionRenewal | null>;
  people: (space: string) => Promise<ExpansionPeople>;
  /** Null: no limit. */
  limit: (space: string, buyer: string, gb: number | null) => Promise<ExpansionPeople>;
  /** Null: in nobody's group. */
  group: (space: string, helper: string, buyer: string | null) => Promise<ExpansionPeople>;
}

function read<T>(reply: T | null): T {
  if (reply === null) throw new Error('INVALID_RESPONSE');
  return reply;
}

export const expansionApi: ExpansionClient = {
  read: async space =>
    parseTeamExpansion(await untypedTeamRpc('team_expansion', { p_team: space })),
  save: async (space, revision, settings) =>
    read(
      parseTeamExpansion(
        await untypedTeamRpc('set_team_expansion', {
          p_team: space,
          p_revision: revision,
          p_enabled: settings.enabled,
          p_budget_cents: settings.budgetCents,
          p_seats: settings.seats,
          p_storage: settings.storage,
          p_shrink: settings.shrink
        })
      )
    ),
  renewal: async space =>
    parseExpansionRenewal(await untypedTeamRpc('team_expansion_renewal', { p_team: space })),
  people: async space =>
    read(parseExpansionPeople(await untypedTeamRpc('team_expansion_people', { p_team: space }))),
  limit: async (space, buyer, gb) =>
    read(
      parseExpansionPeople(
        await untypedTeamRpc('set_expansion_limit', {
          p_team: space,
          p_buyer: buyer,
          p_limit_gb: gb
        })
      )
    ),
  group: async (space, helper, buyer) =>
    read(
      parseExpansionPeople(
        await untypedTeamRpc('set_expansion_group', {
          p_team: space,
          p_helper: helper,
          p_buyer: buyer
        })
      )
    )
};
