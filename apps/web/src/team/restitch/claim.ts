import { captureCatalogMutationOwner } from '../catalog-updater/captureCatalogMutationOwner';
import {
  RESTITCH_CONTRACT_VERSION,
  RESTITCH_TAIL_VIDEO_CAPABILITY,
  TEAM_ERROR_CODES
} from '@video-compressor/shared';
import {
  agentRestitchContractVersion,
  getRestitchScreenRefusals,
  spaceVariantAgent
} from '../../api/client';
import { teamApi, type RestitchClaim } from '../../api/team';
import { beginCatalogUiFlow, type CatalogUiFlow } from '../catalog-updater/analytics';

/** No cloud job is taken before the current installation has answered. */
export async function claimRestitchForInstalledAgent(
  teamId: string
): Promise<RestitchClaim | null> {
  const owner = captureCatalogMutationOwner(() => true);
  let flow: CatalogUiFlow | null;
  try {
    flow = beginCatalogUiFlow('restitch_claim');
  } catch {
    flow = null;
  }
  let version: number | null = null;
  try {
    owner.options();
    flow?.stage('executor_check_requested');
    version = await agentRestitchContractVersion();
    owner.options();
    flow?.stage('executor_checked');
    const refusals =
      version >= RESTITCH_CONTRACT_VERSION ? await getRestitchScreenRefusals(teamId, '*') : [];
    flow?.stage('claim_requested');
    const job = await teamApi.claimRestitchJob(teamId, refusals, version, owner.options());
    owner.options();
    flow?.claimResult(job?.operationId ?? null);
    return job;
  } catch (caught) {
    // A legacy local library remains usable. Drive pools require the newer installed app.
    const error =
      version !== null &&
      version < RESTITCH_CONTRACT_VERSION &&
      caught instanceof Error &&
      caught.message === 'RESTITCH_CLIENT_OUTDATED'
        ? new Error('AGENT_UPDATE_REQUIRED')
        : caught;
    const code = error instanceof Error ? error.message : '';
    flow?.fail(TEAM_ERROR_CODES.find(known => known === code) ?? 'UNKNOWN', 'claim_refused');
    throw error;
  }
}

/**
 * An R2 space's next spare, for this page to hand to the member's open Soty (owner,
 * 2026-12-05). Soty here must speak R2; one that is not reachable takes nothing.
 */
export async function claimSpaceRestitchForInstalledAgent(
  teamId: string
): Promise<RestitchClaim | null> {
  const { restitch: capability, tailVideo } = await spaceVariantAgent();
  if (capability === 'unreachable') return null;
  if (capability !== 'yes') throw new Error('AGENT_UPDATE_REQUIRED');
  const version = await agentRestitchContractVersion();
  if (version < RESTITCH_CONTRACT_VERSION) throw new Error('AGENT_UPDATE_REQUIRED');
  const refusals = await getRestitchScreenRefusals(teamId, '*');
  try {
    return await teamApi.claimSpaceRestitchJob(
      teamId,
      refusals,
      version,
      tailVideo ? RESTITCH_TAIL_VIDEO_CAPABILITY : undefined
    );
  } catch (caught) {
    if (caught instanceof Error && caught.message === 'RESTITCH_CLIENT_OUTDATED')
      throw new Error('AGENT_UPDATE_REQUIRED', { cause: caught });
    throw caught;
  }
}
