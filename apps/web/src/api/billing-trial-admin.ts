import type { CrewAmount } from './crew-shares';
import { searchAdminUsers, TeamApiError, untypedTeamRpc, untypedTeamRpcIfPresent } from './team';

/** One person whose paying is played and not charged (101). */
export interface TrialPerson {
  userId: string;
  email: string;
  startedOn: string | null;
  /** The space the plan of the trial is on. */
  teamId: string | null;
  spaceName: string | null;
  planCode: string | null;
  endsOn: string | null;
}
export interface BillingTrials {
  enabled: boolean;
  people: TrialPerson[];
}
export interface BillingTrialAdminClient {
  /** Null from a server without the trial. */
  read: () => Promise<BillingTrials | null>;
  /** Off gives everybody back the plan they had. */
  setEnabled: (on: boolean) => Promise<BillingTrials>;
  setPerson: (userId: string, on: boolean) => Promise<BillingTrials>;
  /** Null when nobody signed in with this address. */
  find: (email: string) => Promise<string | null>;
  /** What one plan has to hold for these spaces to stand on it. */
  needs: (home: string, teams: string[]) => Promise<CrewAmount>;
}

const textOrNull = (value: unknown) => (typeof value === 'string' && value ? value : null);
const whole = (value: unknown) => (Number.isSafeInteger(value) ? Number(value) : 0);

function parsed(value: unknown): BillingTrials {
  const reply = value as { enabled?: unknown; people?: unknown } | null;
  if (!reply || typeof reply.enabled !== 'boolean' || !Array.isArray(reply.people))
    throw new TeamApiError('INVALID_RESPONSE', false);
  return {
    enabled: reply.enabled,
    people: (reply.people as Record<string, unknown>[]).flatMap(person => {
      const userId = textOrNull(person?.userId);
      if (!userId) return [];
      return [
        {
          userId,
          email: textOrNull(person.email) ?? userId,
          startedOn: textOrNull(person.startedOn),
          teamId: textOrNull(person.teamId),
          spaceName: textOrNull(person.spaceName),
          planCode: textOrNull(person.planCode),
          endsOn: textOrNull(person.endsOn)
        }
      ];
    })
  };
}

export const billingTrialAdminApi: BillingTrialAdminClient = {
  read: async () => {
    const answer = await untypedTeamRpcIfPresent('admin_billing_trials', {});
    return answer.present ? parsed(answer.data) : null;
  },
  setEnabled: async on =>
    parsed(await untypedTeamRpc('admin_set_billing_trial', { p_enabled: on })),
  setPerson: async (userId, on) =>
    parsed(await untypedTeamRpc('admin_set_billing_trial_person', { p_user: userId, p_on: on })),
  find: async email =>
    (await searchAdminUsers(email)).find(user => user.email.toLowerCase() === email.toLowerCase())
      ?.id ?? null,
  needs: async (home, teams) => {
    const reply = (await untypedTeamRpc('admin_crew_needs', {
      p_home: home,
      p_teams: teams
    })) as Record<string, unknown> | null;
    return {
      gb: whole(reply?.gb),
      buyers: whole(reply?.buyers),
      helpers: whole(reply?.helpers)
    };
  }
};
