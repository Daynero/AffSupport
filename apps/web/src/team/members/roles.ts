import { useEffect } from 'react';
import {
  ROLE_PERMISSIONS,
  type TeamBaseRole,
  type TeamPermissions
} from '@video-compressor/shared';
import { isR2Space } from '../../api/space-storage';
import { readDuties, type SpaceDuties } from '../../api/team-inserts';
import { createSpaceStore } from '../inserts/spaceStore';

export { ROLE_LABEL } from './role-label';

/** A content manager is an editor with a duty of their own (100): one role in the lists of roles. */
export type SpaceRole = TeamBaseRole | 'content';
export const SPACE_ROLES: readonly SpaceRole[] = ['admin', 'editor', 'content', 'viewer'];

export const baseRoleOf = (role: SpaceRole): TeamBaseRole => (role === 'content' ? 'editor' : role);

/** What a role brings. People are never in the hands of a content manager; deleting is. */
export const permissionsOf = (role: SpaceRole): TeamPermissions =>
  role === 'content'
    ? { ...ROLE_PERMISSIONS.editor, delete: true, manage_members: false }
    : ROLE_PERMISSIONS[role];

const duties = createSpaceStore((teamId: string) => readDuties(teamId));

/** Who is a content manager here; undefined until it is known. Only a space on Soty's storage has them. */
export function useDuties(teamId: string, revision: number): SpaceDuties | null | undefined {
  const asked = isR2Space(teamId) ? teamId : null;
  useEffect(() => {
    if (asked) void duties.refresh(asked);
  }, [asked, revision]);
  return duties.use(asked).value;
}
export const refreshDuties = duties.refresh;
