import { TeamApiError } from '../../api/team';
import {
  privateCacheActor,
  privateCacheEpoch,
  privateCacheSpaceEpoch
} from '../private-cache-scope';

/**
 * Capture before reads/session refresh. Never replace an old intent with the new actor.
 * With a space, only losing that space ends the intent; the server judges the rights.
 */
export function captureCatalogMutationOwner(scopeCurrent: () => boolean, teamId?: string) {
  const actor = privateCacheActor();
  const currentEpoch = () => (teamId ? privateCacheSpaceEpoch(teamId) : privateCacheEpoch());
  const epoch = currentEpoch();
  const current = () =>
    actor !== null && currentEpoch() === epoch && privateCacheActor() === actor && scopeCurrent();
  return {
    current,
    options(signal?: AbortSignal): { expectedActorId: string; signal?: AbortSignal } {
      if (actor === null) throw new TeamApiError('AUTH_REQUIRED', false);
      if (!current()) throw new TeamApiError('PERMISSION_DENIED', false);
      return { expectedActorId: actor, ...(signal ? { signal } : {}) };
    }
  };
}
