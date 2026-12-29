import type { TeamRole } from '@video-compressor/shared';
import { untypedTeamRpcIfPresent } from '../../api/team';
import { useI18n, type TranslationKey } from '../../i18n';
import { createSpaceStore } from '../inserts/spaceStore';

export const ROLE_LABEL = {
  owner: 'teamRoleOwner',
  admin: 'teamRoleAdmin',
  editor: 'teamRoleEditor',
  content: 'teamRoleContent',
  viewer: 'teamRoleViewer'
} as const satisfies Record<TeamRole | 'content', TranslationKey>;

/** The spaces and the invitations in which the reader is a content manager (100), by their id. */
const mine = createSpaceStore(async () => {
  const answer = await untypedTeamRpcIfPresent('my_duties', {});
  return answer.present && Array.isArray(answer.data) ? (answer.data as string[]) : null;
});

/**
 * The reader's own role in a space, or in an invitation to one, in words. The lists of both call a
 * content manager an editor: who is one is asked only where `editors` says there is an editor at all.
 */
export function useRoleLabel(editors: boolean): (role: TeamRole, id: string) => string {
  const { t } = useI18n();
  const held = mine.use(editors ? 'me' : null).value;
  return (role, id) => t(ROLE_LABEL[role === 'editor' && held?.includes(id) ? 'content' : role]);
}
