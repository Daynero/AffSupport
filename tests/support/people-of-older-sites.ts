/**
 * What the sites of 1.8.5 (d4ceb62db) and 1.8.8 (80e34af23) take for a person and for an invitation:
 * the conditions of `mapMember` and `mapInvitation` in their `apps/web/src/api/team.ts`, the same in
 * both. One row they do not take empties the whole list, and they cannot be changed any more, so
 * neither can this.
 */
type Row = Record<string, unknown>;
const ROLES = ['admin', 'editor', 'viewer'];
const FLAGS = [
  'view',
  'download',
  'upload',
  'edit',
  'delete',
  'process',
  'manage_members',
  'manage_metadata'
];
const record = (value: unknown): value is Row =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function olderSiteTakesMember(row: Row): boolean {
  const { effective_permissions: effective, permission_overrides: overrides } = row;
  return (
    typeof row.membership_id === 'string' &&
    typeof row.user_id === 'string' &&
    ['owner', ...ROLES].includes(String(row.role)) &&
    ROLES.includes(String(row.base_role)) &&
    row.joined_at != null &&
    record(effective) &&
    FLAGS.every(flag => typeof effective[flag] === 'boolean') &&
    record(overrides) &&
    Object.entries(overrides).every(
      ([flag, allowed]) => FLAGS.includes(flag) && typeof allowed === 'boolean'
    )
  );
}

export function olderSiteTakesInvitation(row: Row): boolean {
  return (
    typeof row.id === 'string' &&
    typeof row.target_email === 'string' &&
    row.expires_at != null &&
    ROLES.includes(String(row.initial_role)) &&
    ['pending', 'accepted', 'declined', 'revoked', 'expired'].includes(String(row.state)) &&
    ['pending', 'sent', 'failed'].includes(String(row.delivery_state))
  );
}
