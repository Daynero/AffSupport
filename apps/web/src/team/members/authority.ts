import {
  ROLE_PERMISSIONS,
  TEAM_PERMISSION_FLAGS,
  type TeamBaseRole,
  type TeamPermissionFlag,
  type TeamPermissions
} from '@video-compressor/shared';
import type { TeamContextSnapshot } from '../../api/team';

/**
 * Who may give whom what, as the server decides it (`private.member_authority_covers`): nobody
 * hands out a role or a permission they do not hold, and the owner hands out anything. Lowering
 * and removing asks only for the role (`private.member_role_within`). This copy
 * only keeps the page from offering what would be refused; without a space to read it from,
 * nothing is hidden and the server still answers.
 */
export type MemberAuthority = Pick<TeamContextSnapshot, 'role' | 'permissions'> | null | undefined;

const RANK = { viewer: 1, editor: 2, admin: 3, owner: 4 } as const;

export function holdsPermission(actor: MemberAuthority, flag: TeamPermissionFlag): boolean {
  return !actor || actor.role === 'owner' || actor.permissions[flag] === true;
}

export function roleWithinReach(actor: MemberAuthority, role: TeamBaseRole): boolean {
  return !actor || RANK[role] <= RANK[actor.role];
}

export function withinReach(
  actor: MemberAuthority,
  role: TeamBaseRole,
  permissions: TeamPermissions = ROLE_PERMISSIONS[role]
): boolean {
  return (
    roleWithinReach(actor, role) &&
    TEAM_PERMISSION_FLAGS.every(flag => !permissions[flag] || holdsPermission(actor, flag))
  );
}
