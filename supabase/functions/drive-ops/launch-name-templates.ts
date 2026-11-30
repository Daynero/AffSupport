import type { ServiceRpcClient } from '../_shared/credentials.ts';
import { TeamFunctionError } from '../_shared/errors.ts';
import { isRecord } from '../_shared/validation.ts';

export type LaunchNameTemplateVersionReader = (
  teamId: string,
  actorId: string
) => Promise<string | null>;

export function launchNameTemplateVersionReader(
  service: ServiceRpcClient
): LaunchNameTemplateVersionReader {
  return async (teamId, actorId) => {
    const { data, error } = await service.rpc('service_launch_name_template_context', {
      p_team: teamId,
      p_actor: actorId
    });
    if (error) {
      throw new TeamFunctionError(
        error.message === 'PERMISSION_DENIED' ? 'PERMISSION_DENIED' : 'TEAM_TRANSPORT_UNAVAILABLE'
      );
    }
    if (data === null) return null;
    if (!isRecord(data) || typeof data.version !== 'string' || !/^[1-9][0-9]*$/u.test(data.version))
      throw new TeamFunctionError('INVALID_RESPONSE');
    return data.version;
  };
}
