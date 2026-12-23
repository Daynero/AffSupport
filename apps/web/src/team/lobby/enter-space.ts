import { useCallback } from 'react';
import { teamApi, type TeamContextSnapshot } from '../../api/team';
import { navigateTo } from '../../lib/navigation';
import { buildTeamRoute } from '../routes';
import { useOptionalSpaceAccess } from '../tariffs/useSpaceAccess';
import { useOptionalTeam } from '../TeamContext';

/**
 * Goes into a space this person has just joined. The list of spaces is read again first: the
 * page decides from that list, and with the old one it said "this space is not available"
 * before it opened the space.
 */
export function useEnterJoinedSpace(
  listTeams: () => Promise<TeamContextSnapshot[]> = () => teamApi.listTeams()
): (teamId?: string) => Promise<void> {
  const replaceTeams = useOptionalTeam()?.replaceTeams;
  const recheck = useOptionalSpaceAccess()?.recheck;
  return useCallback(
    async teamId => {
      recheck?.();
      if (replaceTeams) {
        try {
          replaceTeams(await listTeams());
        } catch {
          // The address below still resolves; it only takes a moment longer.
        }
      }
      // Without a space the resolver decides, which is also what shows one still being prepared.
      navigateTo(teamId ? buildTeamRoute({ spaceId: teamId }) : '/team');
    },
    [listTeams, recheck, replaceTeams]
  );
}
