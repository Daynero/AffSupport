import type { TeamAccountAgentSummary, TeamAccountSummary } from '@video-compressor/shared';

/**
 * An agent as it reads while «Звільнити» runs (owner, 2026-12-04: freeing shows at once). The
 * release reads, checks and writes for about a second; the row, the chips' counts and the group's
 * dot all show the agent free from the press on, and a refusal puts it back.
 */
export function releasedView<T extends Pick<TeamAccountAgentSummary, 'runs' | 'availability'>>(
  agent: T
): T {
  return {
    ...agent,
    runs: [],
    ...(agent.availability
      ? {
          availability: {
            ...agent.availability,
            status: 'free' as const,
            assignmentCount: 0,
            legacyCount: 0
          }
        }
      : {})
  };
}

/** The space's accounts with the agents being freed shown free. */
export function withReleasing(
  accounts: TeamAccountSummary[],
  releasing: ReadonlySet<string>
): TeamAccountSummary[] {
  if (releasing.size === 0) return accounts;
  return accounts.map(account =>
    account.agents.some(agent => releasing.has(agent.id))
      ? {
          ...account,
          agents: account.agents.map(agent =>
            releasing.has(agent.id) ? releasedView(agent) : agent
          )
        }
      : account
  );
}
