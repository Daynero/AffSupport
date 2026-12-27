import { RESTITCH_CONTRACT_VERSION } from '../../../packages/shared/dist/team/restitch.js';
import { isSpaceUuid } from '../../../packages/shared/dist/team/space-storage.js';
import { TeamFunctionError } from '../_shared/errors.ts';
import { isRecord } from '../_shared/validation.ts';
import type { SpaceVariantRecoveryDeps } from './catalog-variant-recovery.ts';
import {
  claimSpaceUpdaterSpareJob,
  completeSpaceUpdaterSpareJob,
  heartbeatSpaceUpdaterSpareJob,
  isUpdaterSpareJob
} from './updater-spare-recovery.ts';

/*
 * An R2 catalog's next video, made by the member's open page (owner, 2026-12-05).
 *
 * The background agent is not handed a spare until it keeps a held job outside its credential
 * (TEAM_RECOVERY_CLAIM_STORE_VERSION, next app release): the first spare it took outgrew the
 * macOS Keychain line and its delegation was lost every two minutes. Until then the page claims
 * the spare here, with the member's session, and hands the run to the member's open Soty as it
 * does a variation; the job never passes through any credential. The database keeps one lease
 * per member, so a page and the member's background agent never make the same spare twice.
 */

const refuse = (): never => {
  throw new TeamFunctionError('INVALID_INPUT', { retryable: false });
};

function command(body: unknown): Record<string, unknown> {
  return isRecord(body) ? body : refuse();
}

/** `/updater/claim`: the space's next spare, leased to this member, or nothing to do. */
export async function claimPageUpdaterSpare(deps: SpaceVariantRecoveryDeps, body: unknown) {
  const input = command(body);
  const version = input.restitchContractVersion;
  if (
    !isSpaceUuid(input.teamId) ||
    typeof version !== 'number' ||
    !Number.isSafeInteger(version) ||
    version < 1 ||
    version > RESTITCH_CONTRACT_VERSION
  )
    return refuse();
  const claimed = await claimSpaceUpdaterSpareJob(deps, {
    teamId: input.teamId,
    restitchContractVersion: version,
    screenRefusals: input.screenRefusals,
    // 086: only a page whose Soty can cut a video end says so; an earlier page gets the picture.
    ...(typeof input.tailVideo === 'number' && Number.isSafeInteger(input.tailVideo)
      ? { tailVideo: input.tailVideo }
      : {})
  });
  // The page reads a source without a preparation as `null`, as a Drive claim says it.
  return claimed.job === null ? claimed : { job: { videoDriveVersion: null, ...claimed.job } };
}

async function spareOnly(deps: Pick<SpaceVariantRecoveryDeps, 'rpc' | 'actorId'>, body: unknown) {
  const input = command(body);
  // Only the updater's spare: a variation's steps belong to its own run.
  if (!(await isUpdaterSpareJob(deps, input.jobId))) refuse();
  return input;
}

/** `/updater/heartbeat`: keeps this member's lease; `cancel` when the run should stop. */
export async function heartbeatPageUpdaterSpare(
  deps: Pick<SpaceVariantRecoveryDeps, 'rpc' | 'actorId'>,
  body: unknown
) {
  return heartbeatSpaceUpdaterSpareJob(deps, await spareOnly(deps, body));
}

/** `/updater/complete`: the run's outcome. */
export async function completePageUpdaterSpare(
  deps: Pick<SpaceVariantRecoveryDeps, 'rpc' | 'actorId'>,
  body: unknown
) {
  return completeSpaceUpdaterSpareJob(deps, await spareOnly(deps, body));
}
