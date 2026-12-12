import {
  catalogFileName,
  catalogNameValues,
  productCatalogName,
  renderLaunchName,
  type CatalogNameField,
  type LaunchNameBlock
} from '../../../packages/shared/dist/team/launches/name-template.js';
import type { ServiceRpcClient } from '../_shared/credentials.ts';
import { TeamFunctionError } from '../_shared/errors.ts';
import { isRecord } from '../_shared/validation.ts';
import type { LaunchNameTemplateReader } from './launch-name-templates.ts';

/**
 * A launch's catalog name, rendered in one place (production 2026-12-07). The result showed one
 * name while the videos were made and the catalog got another: get_launch spelled the early
 * name with the standing pattern, the catalog step rendered the space's template. The name is
 * now rendered here once, right after admission, stored with the reserved variant
 * (20261231300000), shown from there, and the catalog step names the catalog with it.
 */
export interface LaunchCatalogNameInput {
  fileName: string;
  variant: number;
  creativeCount: number;
  date?: string;
  offer?: string;
  buyer?: string;
}

export function launchCatalogName(
  template: readonly LaunchNameBlock<CatalogNameField>[] | null | undefined,
  input: LaunchCatalogNameInput
): string {
  let name: string;
  if (template) {
    const rendered = renderLaunchName(
      template,
      catalogNameValues({ ...input, ordinal: 1 }),
      512
    ).name;
    if (!rendered) throw new TeamFunctionError('INVALID_INPUT');
    name = catalogFileName(rendered);
  } else {
    name = productCatalogName(input.fileName, input.variant, input.creativeCount - 1);
  }
  // As the catalog's own name plan reads it (handler.ts displayDriveName), so what is shown is
  // what the file is called.
  return name.normalize('NFC').trim().replace(/\s+/gu, ' ');
}

export interface FrozenLaunchCatalogName {
  variant: number;
  videoName: string;
  creativeCount: number;
  name: string | null;
}

function parseFrozen(value: unknown): FrozenLaunchCatalogName | null {
  if (
    !isRecord(value) ||
    typeof value.variant !== 'number' ||
    !Number.isSafeInteger(value.variant) ||
    value.variant < 1 ||
    typeof value.videoName !== 'string' ||
    typeof value.creativeCount !== 'number' ||
    !Number.isSafeInteger(value.creativeCount) ||
    value.creativeCount < 1 ||
    (value.name !== null && typeof value.name !== 'string')
  )
    return null;
  return {
    variant: value.variant,
    videoName: value.videoName,
    creativeCount: value.creativeCount,
    name: value.name || null
  };
}

/** The generation's reservation and the name stored with it; null when there is none to read. */
export async function readLaunchCatalogName(
  service: ServiceRpcClient,
  teamId: string,
  generationId: string,
  actorId: string
): Promise<FrozenLaunchCatalogName | null> {
  try {
    const { data, error } = await service.rpc('service_launch_catalog_name', {
      p_team: teamId,
      p_generation: generationId,
      p_actor: actorId
    });
    return error ? null : parseFrozen(data);
  } catch {
    return null;
  }
}

/**
 * Renders and stores the name of an admitted catalog launch, or reads the one already stored:
 * at admission, and again when the catalog step begins (a batch admits its launches in one call
 * and stores nothing). Never blocks: without a stored name the result says the name is still
 * coming, and the catalog step renders it as before.
 */
export async function freezeLaunchCatalogName(
  deps: { service: ServiceRpcClient; readNameTemplates?: LaunchNameTemplateReader },
  input: {
    teamId: string;
    actorId: string;
    generationId: string;
    date: string;
    offer?: string;
    buyer?: string;
  }
): Promise<{ variant: number; name: string } | null> {
  try {
    const reservation = await readLaunchCatalogName(
      deps.service,
      input.teamId,
      input.generationId,
      input.actorId
    );
    if (!reservation) return null;
    if (reservation.name) return { variant: reservation.variant, name: reservation.name };
    // Without the template reader the catalog step's template is unknown here: store nothing.
    if (!deps.readNameTemplates) return null;
    const templates = await deps.readNameTemplates(input.teamId, input.actorId, input.generationId);
    const name = launchCatalogName(templates?.catalog, {
      fileName: reservation.videoName,
      variant: reservation.variant,
      creativeCount: reservation.creativeCount,
      date: input.date,
      offer: input.offer,
      buyer: input.buyer
    });
    const { data, error } = await deps.service.rpc('service_freeze_launch_catalog_name', {
      p_team: input.teamId,
      p_generation: input.generationId,
      p_actor: input.actorId,
      p_variant: reservation.variant,
      p_name: name
    });
    return !error && typeof data === 'string' && data
      ? { variant: reservation.variant, name: data }
      : null;
  } catch {
    return null;
  }
}
