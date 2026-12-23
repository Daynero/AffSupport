import { useCallback } from 'react';
import { teamApi, type TeamContextSnapshot } from '../../api/team';
import { navigateTo } from '../../lib/navigation';
import { buildTeamRoute } from '../routes';
import { useOptionalSpaceAccess } from '../tariffs/useSpaceAccess';
import { useOptionalTeam } from '../TeamContext';

/** One failed read of the list would open the new space as "not available". */
const LIST_RETRY_MS = [400, 1200] as const;

/**
 * Goes into a space this person has just joined. The list of spaces is read first and the access
 * after it: the page decides from both, and an access that came first showed the lobby, or "this
 * space is not available", before the space itself.
 */
export function useEnterJoinedSpace(
  listTeams: () => Promise<TeamContextSnapshot[]> = () => teamApi.listTeams()
): (teamId?: string) => Promise<void> {
  const replaceTeams = useOptionalTeam()?.replaceTeams;
  const recheck = useOptionalSpaceAccess()?.recheck;
  return useCallback(
    async teamId => {
      if (replaceTeams) {
        for (const pause of [...LIST_RETRY_MS, null]) {
          try {
            replaceTeams(await listTeams());
            break;
          } catch {
            // After the last one the address below still resolves; it only takes a moment longer.
            if (pause !== null) await new Promise(resolve => setTimeout(resolve, pause));
          }
        }
      }
      // Without a space the resolver decides, which is also what shows one still being prepared.
      navigateTo(teamId ? buildTeamRoute({ spaceId: teamId }) : '/team');
      await recheck?.();
    },
    [listTeams, recheck, replaceTeams]
  );
}
