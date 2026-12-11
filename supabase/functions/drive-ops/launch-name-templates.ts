import {
  CAMPAIGN_NAME_FIELDS,
  CATALOG_NAME_FIELDS,
  isLaunchNameTemplate,
  type CampaignNameField,
  type CatalogNameField,
  type LaunchNameBlock
} from '../../../packages/shared/dist/team/launches/name-template.js';
import type { ServiceRpcClient } from '../_shared/credentials.ts';
import { TeamFunctionError } from '../_shared/errors.ts';
import { isRecord } from '../_shared/validation.ts';

export interface LaunchNameTemplateContext {
  version: string;
  campaign: LaunchNameBlock<CampaignNameField>[] | null;
  catalog: LaunchNameBlock<CatalogNameField>[] | null;
}

export type LaunchNameTemplateReader = (
  teamId: string,
  actorId: string,
  generationId?: string
) => Promise<LaunchNameTemplateContext | null>;

export function launchNameTemplateReader(service: ServiceRpcClient): LaunchNameTemplateReader {
  return async (teamId, actorId, generationId) => {
    const { data, error } = await service.rpc('service_launch_name_template_context', {
      p_team: teamId,
      p_actor: actorId,
      ...(generationId ? { p_generation: generationId } : {})
    });
    if (error) {
      throw new TeamFunctionError(
        error.message === 'PERMISSION_DENIED' ? 'PERMISSION_DENIED' : 'TEAM_TRANSPORT_UNAVAILABLE'
      );
    }
    if (data === null) return null;
    if (
      !isRecord(data) ||
      typeof data.version !== 'string' ||
      !/^[1-9][0-9]*$/u.test(data.version) ||
      (data.campaign !== null && !isLaunchNameTemplate(data.campaign, CAMPAIGN_NAME_FIELDS)) ||
      (data.catalog !== null && !isLaunchNameTemplate(data.catalog, CATALOG_NAME_FIELDS))
    )
      throw new TeamFunctionError('INVALID_RESPONSE');
    return { version: data.version, campaign: data.campaign, catalog: data.catalog };
  };
}

export function campaignNameTemplate(
  context: LaunchNameTemplateContext | null | undefined,
  awaitCatalogName: boolean
) {
  const blocks = context?.campaign;
  if (
    !blocks ||
    (awaitCatalogName &&
      blocks.some(block => block.kind === 'field' && block.field === 'catalogName'))
  )
    return undefined;
  // This is the persisted campaign-name column limit. Platform-specific limits
  // belong at the point that prepares the template for generation.
  return { blocks, maxLength: 2000 };
}

/**
 * A member's own catalog name template sent with a launch or a quick catalog batch (1.8.2
 * feedback: in a team everyone wanted their own). Checked by the same parser as the space's and
 * rebuilt from the known keys only; anything else is no template, and the space's is used.
 * The database checks it again where it is frozen (20261231960000).
 */
export const PERSONAL_CATALOG_TEMPLATE_MAX_BYTES = 8192;
export function personalCatalogTemplate(
  value: unknown
): LaunchNameBlock<CatalogNameField>[] | null {
  if (!isLaunchNameTemplate(value, CATALOG_NAME_FIELDS)) return null;
  const blocks = value.map(block =>
    block.kind === 'field'
      ? {
          kind: 'field' as const,
          field: block.field,
          ...(block.format ? { format: block.format } : {})
        }
      : block.kind === 'text'
        ? { kind: 'text' as const, text: block.text }
        : { kind: 'separator' as const, text: block.text }
  );
  return new TextEncoder().encode(JSON.stringify(blocks)).length <=
    PERSONAL_CATALOG_TEMPLATE_MAX_BYTES
    ? blocks
    : null;
}
