/**
 * The catalog updater's spare video in an R2 space, made by the member's delegated agent
 * (20261227200000) — the R2 side of `drive-ops/updater-restitch.ts`.
 *
 * A catalog with auto-update and re-stitch on asks for its next video before the round is due
 * (`private.catalog_restitch_jobs`). On Drive team-recovery hands that job to the agent through
 * `drive-ops/updater/*`; for an R2 space it asks space-storage, which until now leased only the
 * variations of a catalog being created, so the updater's job was never taken and the button
 * said «Відео ще не підготовлене» for ever.
 *
 * team-recovery calls the three steps below for an R2 space:
 *
 * - `claim` hands out a variation of a catalog being created first (a member is waiting for
 *   that catalog) and, with none, the updater's next spare: the job is leased by the same
 *   database rule as on Drive, its run is opened as a tool run of the space in «Restitched»
 *   (`openSpaceProcess`) and bound under the lease, and the agent gets the run's two tickets with
 *   the settings and the pictures of the person the catalog is made for (20270424120000) —
 *   whoever's computer makes the copy (030, R6).
 * - `heartbeat` and `complete` go to whichever of the two the job is; the updater's job is named
 *   by its catalog, a variation's by a lease id.
 *
 * The agent's finalize registers the copy as the catalog's spare
 * (`service_finalize_space_process_output`); nothing here writes it.
 */
// @deno-types="../../../packages/shared/dist/team/restitch.d.ts"
import {
  RESTITCH_CONTRACT_VERSION,
  RESTITCH_TAIL_VIDEO_CAPABILITY,
  restitchEndKind
} from '../../../packages/shared/dist/team/restitch.js';
// @deno-types="../../../packages/shared/dist/team/space-storage.d.ts"
import { isSpaceUuid } from '../../../packages/shared/dist/team/space-storage.js';
import { TEAM_RECOVERY_CLAIM_STORE_VERSION } from '../../../packages/shared/dist/team/recovery.js';
import { TeamFunctionError } from '../_shared/errors.ts';
import { isRecord } from '../_shared/validation.ts';
import {
  parseClaimedRestitchJob,
  POOL_EMPTY_DEFER_INTERVAL,
  restitchedCopyName
} from '../drive-ops/updater-restitch.ts';
import { call, spaceRestitchedFolder } from './catalog-variants.ts';
import {
  claimSpaceCatalogVariantJob,
  completeSpaceCatalogVariantJob,
  drawScreens,
  heartbeatSpaceCatalogVariantJob,
  leaseHash,
  remembered,
  SCREENS_REFUSED,
  sourcePreparation,
  SPACE_VARIANT_LEASE_SECONDS,
  type SpaceVariantRecoveryDeps
} from './catalog-variant-recovery.ts';
import {
  issueSpaceProcessGrants,
  openSpaceProcess,
  SPACE_PROCESS_AGENT_CONTRACT,
  type OpenedSpaceProcess
} from './process.ts';
import { drawTailVideos } from './tail.ts';

const LEASE_TOKEN = /^[A-Za-z0-9_-]{43}$/u;

const refuse = (code: ConstructorParameters<typeof TeamFunctionError>[0]): never => {
  throw new TeamFunctionError(code, { retryable: false });
};

function leaseToken(value: unknown): string {
  if (typeof value !== 'string' || !LEASE_TOKEN.test(value)) return refuse('INVALID_INPUT');
  return value;
}

interface ClaimBody {
  teamId: string;
  restitchContractVersion: number;
  /** How the agent keeps a held job (TEAM_RECOVERY_CLAIM_STORE_VERSION); 1 when it said nothing. */
  claimStoreVersion?: number;
  screenRefusals?: unknown;
  /** The agent can end a video with a clip (086): `tailVideo` of its claim. */
  tailVideo?: number;
}

type Claimed = { job: null } | { job: Record<string, unknown> };

/** The updater's next spare of this space, leased to this member's agent, or nothing to do. */
export async function claimSpaceUpdaterSpareJob(
  deps: SpaceVariantRecoveryDeps,
  body: ClaimBody
): Promise<Claimed> {
  /*
   * The space's own settings, read before the claim (as on Drive): a computer too old for the
   * space's pictures is told before a job leaves the queue to be handed back failed.
   */
  const space = await call(deps, 'service_get_space_restitch_defaults', { p_team: body.teamId });
  const defaults = isRecord(space) ? space : null;
  const outdated = body.restitchContractVersion < RESTITCH_CONTRACT_VERSION;
  if (defaults?.sourceMode === 'drive' && outdated)
    throw new TeamFunctionError('RESTITCH_CLIENT_OUTDATED', { retryable: false });

  const lease = deps.randomToken();
  const hash = await leaseHash(lease);
  const claimed = await call(deps, 'service_claim_space_restitch_job', {
    p_team: body.teamId,
    p_actor: deps.actorId,
    p_lease_token_hash: hash,
    p_lease_seconds: SPACE_VARIANT_LEASE_SECONDS
  });
  if (claimed === null || claimed === undefined) return { job: null };
  const job = parseClaimedRestitchJob(claimed);
  if (!job) throw new TeamFunctionError('INVALID_RESPONSE', { retryable: true });

  // The job goes back to the queue with the reason; the database spaces the next attempt.
  const fail = (code: string) =>
    call(deps, 'service_complete_restitch_job', {
      p_actor: deps.actorId,
      p_job: job.jobId,
      p_lease_token_hash: hash,
      p_outcome: 'failed',
      p_error: /^[A-Z_]{2,64}$/u.test(code) ? code : 'PROCESS_FAILED'
    }).catch(() => undefined);

  // The space's settings under the length and the end this catalog was created with
  // (20270409100000); from a database without it, the space's own.
  let settings = job.catalogSettings ?? defaults;

  // Nothing a run could make without the space's re-stitch settings: fail the job, not the round.
  if (!settings || settings.configured !== true) {
    await fail('RESTITCH_INVALID');
    return { job: null };
  }

  // Whoever the catalog is made for may re-stitch from pictures where the space does not.
  const pictures = settings.sourceMode === 'drive';
  const putOff = (code: string) =>
    call(deps, 'service_defer_restitch_job', {
      p_job: job.jobId,
      p_lease_token_hash: hash,
      p_code: code,
      p_interval: POOL_EMPTY_DEFER_INTERVAL
    }).catch(() => undefined);
  if (pictures && outdated) {
    await putOff('RESTITCH_CLIENT_OUTDATED');
    throw new TeamFunctionError('RESTITCH_CLIENT_OUTDATED', { retryable: false });
  }

  // The pictures: none to draw for Soty's standard ending (the agent renders the video's own
  // last frame); otherwise one per slot from the space's pools, each with a ticket.
  let screens: unknown[] | null = null;
  if (pictures && settings.automaticEndFrame === true) {
    screens = [];
  } else if (pictures) {
    const revision = typeof settings.updatedAt === 'string' ? settings.updatedAt : '';
    const drawn = await drawScreens(
      deps,
      body.teamId,
      { catalog: job.jobId },
      remembered(body.screenRefusals, revision)
    );
    if (drawn === SCREENS_REFUSED) {
      // Every picture of the pool is one this computer could not decode: waiting changes
      // nothing, so the job fails with the reason, as a run that met the picture would.
      await fail(SCREENS_REFUSED);
      return { job: null };
    }
    if (drawn === null) {
      // No picture can be drawn now: the job waits an hour without spending an attempt.
      await putOff('RESTITCH_POOL_EMPTY');
      return { job: null };
    }
    screens = drawn.screens;
    settings = { ...drawn.settings };
  }

  let opened: OpenedSpaceProcess;
  try {
    opened = await openSpaceProcess(
      {
        teamId: body.teamId,
        materialId: job.videoMaterialId,
        // Every copy in one folder (024, US26), as on Drive.
        destinationFolderId: await spaceRestitchedFolder(body.teamId, deps),
        // Unique per lease: a job is made afresh after every spare, so its attempt count repeats.
        idempotencyKey: `updater-${job.jobId}-${lease.slice(0, 16)}`,
        toolId: 'restitch',
        outputName: restitchedCopyName(job.videoName, job.updateCount),
        conflictMode: 'keep_both',
        agentContractVersion: SPACE_PROCESS_AGENT_CONTRACT,
        toolContractVersion: RESTITCH_CONTRACT_VERSION
      },
      deps
    );
  } catch (cause) {
    await fail(cause instanceof TeamFunctionError ? cause.code : 'PROCESS_FAILED');
    return { job: null };
  }

  const bound = await call(deps, 'service_bind_restitch_job_operation', {
    p_job: job.jobId,
    p_lease_token_hash: hash,
    p_operation: opened.operationId
  }).catch(() => false);
  if (bound !== true) {
    // The source, the settings or the lease moved meanwhile. No agent has these tickets: close
    // the run instead of leaving one that blocks every later claim of this catalog.
    await call(deps, 'service_transition_team_operation', {
      p_operation: opened.operationId,
      p_state: 'canceled',
      p_stage: 'canceled',
      p_progress: 0,
      p_result_material: null,
      p_error_code: null,
      p_retryable: false
    }).catch(() => undefined);
    await fail('SOURCE_CHANGED');
    return { job: null };
  }

  const grants = await issueSpaceProcessGrants(opened, deps);
  // 086: the clips a video end is cut from, as a variation's claim carries them. Any trouble
  // leaves them out and the agent makes the picture.
  const tail =
    typeof body.tailVideo === 'number' &&
    body.tailVideo >= RESTITCH_TAIL_VIDEO_CAPABILITY &&
    restitchEndKind(settings) === 'video'
      ? await drawTailVideos(deps, body.teamId, { catalog: job.jobId })
      : null;
  const source = await sourcePreparation(deps, body.teamId, job.videoMaterialId);
  return {
    job: {
      jobId: job.jobId,
      leaseToken: lease,
      operationId: grants.operationId,
      toolId: 'restitch',
      // The agent reads and writes this run through space-storage, never Drive.
      workspaceStorage: 'r2',
      videoMaterialId: job.videoMaterialId,
      // The version the agent holds `prepared` against: the source's content id in R2.
      ...(source ? { videoDriveVersion: source.version } : {}),
      options: {
        defaults: settings,
        prepared: source?.prepared ?? null,
        ...(screens ? { screens, teamId: body.teamId } : {}),
        ...(tail
          ? {
              tailVideos: tail.videos,
              tailDraw: { candidates: tail.videos.length, failures: tail.failures }
            }
          : {})
      },
      sourceGrant: grants.sourceGrant,
      finalizeGrant: grants.finalizeGrant
    }
  };
}

export async function isUpdaterSpareJob(
  deps: Pick<SpaceVariantRecoveryDeps, 'rpc' | 'actorId'>,
  jobId: unknown
): Promise<boolean> {
  if (!isSpaceUuid(jobId)) return refuse('INVALID_INPUT');
  return (
    (await call(deps as SpaceVariantRecoveryDeps, 'service_space_job_is_updater_spare', {
      p_job: jobId
    })) === true
  );
}

/** An R2 space's next background job: a variation of a catalog being created, else a spare. */
/**
 * A spare goes only to an agent that keeps a claimed job outside its credential.
 * Production 2026-12-05 03:27: the first spare claimed carried the space's whole re-stitch
 * settings; the macOS agent stored a claim inside its Keychain credential through
 * `security -i`, whose input line is bounded, so the credential was written cut short and read
 * back as lost (RECOVERY_SECRET_LOST). The delegation was retired and set up again every two
 * minutes, and the space's background work stood. A variation's claim is smaller and fits, so
 * an older agent still makes variations; it is only never handed a spare.
 */
function keepsLargeClaims(body: ClaimBody): boolean {
  return (body.claimStoreVersion ?? 1) >= TEAM_RECOVERY_CLAIM_STORE_VERSION;
}

export async function claimSpaceRecoveryJob(
  deps: SpaceVariantRecoveryDeps,
  body: ClaimBody
): Promise<Claimed> {
  const variant = await claimSpaceCatalogVariantJob(deps, body);
  if (variant.job !== null || !keepsLargeClaims(body)) return variant;
  return claimSpaceUpdaterSpareJob(deps, body);
}

export async function heartbeatSpaceRecoveryJob(
  deps: Pick<SpaceVariantRecoveryDeps, 'rpc' | 'actorId'>,
  body: Record<string, unknown>
): Promise<{ cancel: boolean }> {
  if (!(await isUpdaterSpareJob(deps, body.jobId)))
    return heartbeatSpaceCatalogVariantJob(deps, body);
  return heartbeatSpaceUpdaterSpareJob(deps, body);
}

/** Keeps the lease of the updater's spare; `cancel` when the run should stop. */
export async function heartbeatSpaceUpdaterSpareJob(
  deps: Pick<SpaceVariantRecoveryDeps, 'rpc' | 'actorId'>,
  body: Record<string, unknown>
): Promise<{ cancel: boolean }> {
  // A page that runs the spare says how far its Soty is (owner, 2026-12-05): the catalog's
  // video button fills with it, as on Drive. The agent's own heartbeat says nothing of it.
  const { progress, stage } = body;
  const reporting = progress !== undefined || stage !== undefined;
  if (
    reporting &&
    (typeof progress !== 'number' ||
      !Number.isInteger(progress) ||
      progress < 0 ||
      progress > 100 ||
      !['downloading', 'processing', 'uploading', 'finalizing'].includes(stage as string))
  )
    return refuse('INVALID_INPUT');
  const hash = await leaseHash(leaseToken(body.leaseToken));
  // True when the lease was not renewed: the updater stopped, the catalog no longer wants a new
  // video, or the lease is somebody else's by now — the run stops.
  const stop = reporting
    ? await call(deps as SpaceVariantRecoveryDeps, 'service_report_restitch_job_progress', {
        p_actor: deps.actorId,
        p_job: body.jobId,
        p_lease_token_hash: hash,
        p_progress: progress,
        p_stage: stage
      })
    : await call(deps as SpaceVariantRecoveryDeps, 'service_heartbeat_restitch_job', {
        p_actor: deps.actorId,
        p_job: body.jobId,
        p_lease_token_hash: hash,
        p_lease_seconds: SPACE_VARIANT_LEASE_SECONDS
      });
  return { cancel: stop !== false };
}

export async function completeSpaceRecoveryJob(
  deps: Pick<SpaceVariantRecoveryDeps, 'rpc' | 'actorId'>,
  body: Record<string, unknown>
): Promise<{ recorded: boolean }> {
  if (!(await isUpdaterSpareJob(deps, body.jobId)))
    return completeSpaceCatalogVariantJob(deps, body);
  return completeSpaceUpdaterSpareJob(deps, body);
}

/** Settles the updater's spare with the run's outcome. */
export async function completeSpaceUpdaterSpareJob(
  deps: Pick<SpaceVariantRecoveryDeps, 'rpc' | 'actorId'>,
  body: Record<string, unknown>
): Promise<{ recorded: boolean }> {
  if (body.outcome !== 'finalized' && body.outcome !== 'failed') return refuse('INVALID_INPUT');
  const code =
    typeof body.errorCode === 'string' && /^[A-Z_]{2,64}$/u.test(body.errorCode)
      ? body.errorCode
      : null;
  // A spare already recorded has taken its job with it: nothing is left to settle (false).
  const recorded = await call(deps as SpaceVariantRecoveryDeps, 'service_complete_restitch_job', {
    p_actor: deps.actorId,
    p_job: body.jobId,
    p_lease_token_hash: await leaseHash(leaseToken(body.leaseToken)),
    p_outcome: body.outcome,
    p_error: body.outcome === 'failed' ? (code ?? 'PROCESS_FAILED') : null
  });
  return { recorded: recorded === true };
}
