import './deno-type-dependencies.ts';
// @deno-types="../../../packages/shared/dist/team/tariffs.d.ts"
import { hasPurchasedSpace, parseSpaceAccess } from '../../../packages/shared/dist/team/tariffs.js';
import type { Rpc } from './ai-allowance.ts';
import { TeamFunctionError } from './errors.ts';

/**
 * Throws unless the caller has a bought space (owner, 2026-12-23: the free tools have no AI).
 * Asked as the caller, before the model and before any money is reserved; with no answer nothing
 * is asked of the model either.
 */
export async function requireBoughtSpace(callerRpc: Rpc | undefined): Promise<void> {
  const reply = callerRpc ? await callerRpc('get_my_space_access', {}) : null;
  const row = reply && !reply.error ? reply.data : null;
  const access = parseSpaceAccess(Array.isArray(row) ? row[0] : row);
  if (!access) throw new TeamFunctionError('MODEL_UNAVAILABLE', { retryable: true });
  if (!hasPurchasedSpace(access))
    throw new TeamFunctionError('PERMISSION_DENIED', { retryable: false });
}

/**
 * Throws unless the caller is a member of this very space (097: the editor's AI is asked from a
 * space). `assert_team_member` answers under the caller's own rights and refuses with 42501.
 */
export async function requireSpaceMember(
  callerRpc: Rpc | undefined,
  teamId: string
): Promise<void> {
  const reply = callerRpc ? await callerRpc('assert_team_member', { p_team: teamId }) : null;
  if (reply?.error?.code === '42501')
    throw new TeamFunctionError('PERMISSION_DENIED', { retryable: false });
  if (!reply || reply.error) throw new TeamFunctionError('MODEL_UNAVAILABLE', { retryable: true });
  if (reply.data !== true) throw new TeamFunctionError('PERMISSION_DENIED', { retryable: false });
}
