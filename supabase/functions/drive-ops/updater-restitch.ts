import type { GoogleDriveClient } from '../_shared/drive.ts';
import { TeamFunctionError } from '../_shared/errors.ts';
import { ensureAnyoneReader } from '../_shared/link-sharing.ts';
import { videoShareLink } from '../_shared/product-catalog.ts';
import { isRecord } from '../_shared/validation.ts';
import {
  RESTITCH_CONTRACT_VERSION as SHARED_RESTITCH_CONTRACT_VERSION,
  RESTITCH_SCREEN_REFUSAL_LIMIT
} from '../../../packages/shared/dist/team/restitch.js';

/**
 * The catalog updater's spare copies, prepared by a member's open tab (feature 023).
 *
 * A signed-in member's Soty tab on a computer with the Soty app asks here for the next spare to make.
 * The process is started exactly as the member's own run would be — the same grants, as that member —
 * and the tab hands it to the app, which re-stitches the video and uploads the copy through the
 * ordinary output finalize, where `recordRestitchOutput` makes it the catalog's spare. The tab keeps
 * the lease while the app works and says how it went.
 *
 * Everything outside this file arrives as deps, so the handlers are tested without Deno or Drive.
 */

export const RESTITCH_TOOL_ID = 'restitch';
/**
 * What the claim speaks (030). A tab that sends no version is a tab from before Drive pools;
 * it is refused before any job is taken when the space draws from them.
 */
export const RESTITCH_CONTRACT_VERSION: number = SHARED_RESTITCH_CONTRACT_VERSION;
/** How long a job whose pool is empty waits before it is looked at again. */
export const POOL_EMPTY_DEFER_INTERVAL = '1 hour';
const LEASE_SECONDS = 120;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const LEASE_TOKEN = /^[A-Za-z0-9_-]{43}$/u;

export interface ProcessGrants {
  operationId: string;
  sourceGrant: unknown;
  finalizeGrant: unknown;
}

export interface UpdaterRestitchDeps {
  /** A service-role RPC; database refusals arrive as `TeamFunctionError`s. */
  rpc(name: string, parameters: Record<string, unknown>): Promise<unknown>;
  /** drive-ops' own `process/start`, run as `actorId`. */
  startProcess(actorId: string, body: Record<string, unknown>): Promise<ProcessGrants>;
  /** Fails an operation a lapsed lease left open and releases the name it reserved. */
  abandonOperation(operationId: string): Promise<void>;
  /** SHA-256 as the `\x…` hex a bytea parameter takes. */
  hashHex(value: string): Promise<string>;
  /** 32 random bytes, base64url without padding. */
  randomToken(): string;
  /**
   * The space's one folder for re-stitched copies (024, US26), made on first use. Null when it
   * cannot be resolved — the copy then lands beside its video, as it did before.
   */
  restitchedFolder?(teamId: string, actorId: string): Promise<string | null>;
  /**
   * A download grant for one drawn picture, issued to the claiming member's app (030). Refuses
   * with `RESTITCH_SOURCE_FORBIDDEN` when that member may not download the space's files.
   */
  screenGrant?(
    teamId: string,
    actorId: string,
    materialId: string
  ): Promise<{ transferUrl: string; grant: unknown }>;
  log(message: string, detail: string): void;
}

export interface ClaimedRestitchJob {
  jobId: string;
  teamId: string;
  actorId: string;
  attempt: number;
  openOperationIds: string[];
  videoMaterialId: string;
  videoName: string;
  videoDriveVersion: string | null;
  destinationFolderId: string | null;
  updateCount: number;
  defaults: Record<string, unknown> | null;
  /**
   * The space's settings under the choice this catalog was created with (20270409100000); null
   * from a database without it, and the space's own settings stand.
   */
  catalogSettings: Record<string, unknown> | null;
  prepared: Record<string, unknown> | null;
}

function uuid(value: unknown): string {
  if (typeof value !== 'string' || !UUID.test(value)) {
    throw new TeamFunctionError('INVALID_INPUT', { retryable: false });
  }
  return value.toLowerCase();
}

function leaseToken(value: unknown): string {
  if (typeof value !== 'string' || !LEASE_TOKEN.test(value)) {
    throw new TeamFunctionError('INVALID_INPUT', { retryable: false });
  }
  return value;
}

function wholeNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export function parseClaimedRestitchJob(value: unknown): ClaimedRestitchJob | null {
  if (!isRecord(value)) return null;
  const text = (key: string) => (typeof value[key] === 'string' ? (value[key] as string) : null);
  const jobId = text('jobId');
  const teamId = text('teamId');
  const actorId = text('actorId');
  const videoMaterialId = text('videoMaterialId');
  const videoName = text('videoName');
  const attempt = wholeNumber(value.attempt);
  const updateCount = wholeNumber(value.updateCount);
  if (
    !jobId ||
    !teamId ||
    !actorId ||
    !videoMaterialId ||
    !videoName ||
    attempt === null ||
    updateCount === null
  ) {
    return null;
  }
  return {
    jobId,
    teamId,
    actorId,
    attempt,
    openOperationIds: Array.isArray(value.openOperationIds)
      ? value.openOperationIds.filter((id): id is string => typeof id === 'string')
      : [],
    videoMaterialId,
    videoName,
    videoDriveVersion: text('videoDriveVersion'),
    destinationFolderId: text('destinationFolderId'),
    updateCount,
    defaults: isRecord(value.defaults) ? value.defaults : null,
    catalogSettings: isRecord(value.catalogSettings) ? value.catalogSettings : null,
    prepared: isRecord(value.prepared) ? value.prepared : null
  };
}

/** `clip.final.mp4`, update 3 → `clip.final restitched 4.mp4`. */
export function restitchedCopyName(videoName: string, updateCount: number): string {
  const stem = videoName.replace(/\.[^.]+$/u, '');
  return `${stem.length > 0 ? stem : videoName} restitched ${updateCount + 1}.mp4`;
}

async function fail(
  deps: UpdaterRestitchDeps,
  actorId: string,
  jobId: string,
  leaseHash: string,
  code: string
) {
  await deps
    .rpc('service_complete_restitch_job', {
      p_actor: actorId,
      p_job: jobId,
      p_lease_token_hash: leaseHash,
      p_outcome: 'failed',
      p_error: code
    })
    .catch(() => undefined);
}

function errorCode(error: unknown): string {
  return error instanceof TeamFunctionError ? error.code : 'UNKNOWN';
}

/** Older settings and the opposite slot cannot consume this slot's refusal window. */
function screenRefusalsForSettings(history: unknown, revision: string): unknown[] {
  if (!Array.isArray(history)) return [];
  const counts = { start: 0, end: 0 };
  return history.filter(item => {
    if (
      !isRecord(item) ||
      item.settingsRevision !== revision ||
      (item.slot !== 'start' && item.slot !== 'end') ||
      typeof item.materialId !== 'string' ||
      typeof item.checksum !== 'string' ||
      !/^[0-9a-f]{32}$/iu.test(item.checksum)
    )
      return false;
    if (counts[item.slot] >= RESTITCH_SCREEN_REFUSAL_LIMIT) return false;
    counts[item.slot]++;
    return true;
  });
}

/**
 * One picture per enabled slot from the space's pools, each with a grant the claimer's app can
 * fetch it on. An empty pool defers the job for an hour without spending an attempt; a refused
 * grant earns one more draw without that picture, then fails the job by the refusal's name.
 * Returns null when the job was given back.
 */
async function drawScreens(
  deps: UpdaterRestitchDeps,
  actorId: string,
  jobId: string,
  leaseHash: string,
  teamId: string,
  refusalHistory: unknown[] = [],
  settingsRevision = '',
  /** The catalog whose own end the space's pool is drawn for (20270409100000). */
  catalogId: string | null = null
): Promise<unknown[] | null> {
  if (!deps.screenGrant) {
    await fail(deps, actorId, jobId, leaseHash, 'RESTITCH_SOURCE_FORBIDDEN');
    return null;
  }
  const excluded: string[] = [];
  let grantFailures = 0;
  for (let round = 0; round < 32; round += 1) {
    let drawn: unknown;
    try {
      drawn = await deps.rpc(
        catalogId ? 'service_draw_catalog_restitch_screens' : 'service_draw_restitch_screens',
        {
          p_team: teamId,
          ...(catalogId ? { p_catalog: catalogId } : { p_actor: actorId }),
          // A copy: the list grows between rounds, and a recorded call must say what it was told.
          p_exclude: [...excluded]
        }
      );
    } catch (error) {
      const code = errorCode(error);
      if (code === 'RESTITCH_POOL_EMPTY') {
        await deps
          .rpc('service_defer_restitch_job', {
            p_job: jobId,
            p_lease_token_hash: leaseHash,
            p_code: code,
            p_interval: POOL_EMPTY_DEFER_INTERVAL
          })
          .catch(() => undefined);
        deps.log('[updater-restitch] pool empty, job deferred', jobId);
        return null;
      }
      await fail(deps, actorId, jobId, leaseHash, code);
      return null;
    }
    const picked = isRecord(drawn) && Array.isArray(drawn.screens) ? drawn.screens : [];
    const remembered = picked.filter(
      entry =>
        isRecord(entry) &&
        typeof entry.materialId === 'string' &&
        typeof entry.checksum === 'string' &&
        refusalHistory.some(
          item =>
            isRecord(item) &&
            item.settingsRevision === settingsRevision &&
            item.slot === entry.slot &&
            item.materialId === entry.materialId &&
            item.checksum === entry.checksum
        )
    );
    if (remembered.length) {
      for (const entry of remembered)
        if (isRecord(entry) && typeof entry.materialId === 'string') {
          if (excluded.includes(entry.materialId)) {
            await fail(deps, actorId, jobId, leaseHash, 'INVALID_RESPONSE');
            return null;
          }
          excluded.push(entry.materialId);
        }
      continue;
    }
    const screens: unknown[] = [];
    let refused: { materialId: string; code: string } | null = null;
    for (const entry of picked) {
      if (!isRecord(entry) || typeof entry.materialId !== 'string') continue;
      try {
        const granted = await deps.screenGrant(teamId, actorId, entry.materialId);
        screens.push({ ...entry, transfer: granted });
      } catch (error) {
        refused = { materialId: entry.materialId, code: errorCode(error) };
        break;
      }
    }
    if (!refused) return screens;
    excluded.push(refused.materialId);
    grantFailures++;
    if (grantFailures >= 2 || refused.code === 'RESTITCH_SOURCE_FORBIDDEN') {
      await fail(deps, actorId, jobId, leaseHash, 'RESTITCH_SOURCE_FORBIDDEN');
      return null;
    }
  }
  await fail(deps, actorId, jobId, leaseHash, 'RESTITCH_SCREEN_SELECTION_LIMIT');
  return null;
}

export async function claimRestitchJob(
  deps: UpdaterRestitchDeps,
  actorId: string,
  body: Record<string, unknown>
) {
  const teamId = uuid(body.teamId);
  const version =
    typeof body.restitchContractVersion === 'number' &&
    Number.isSafeInteger(body.restitchContractVersion)
      ? body.restitchContractVersion
      : 1;
  /*
   * Background copies always carry the space's own settings and pictures, whoever's computer
   * makes them (030, R6): a shared catalog's copies would otherwise depend on whose tab won the
   * claim. Read before the claim, so an old tab is refused without a job being taken from the
   * queue and handed back failed.
   */
  const space = await deps.rpc('service_get_space_restitch_defaults', { p_team: teamId });
  const defaults = isRecord(space) ? space : null;
  const driveMode = defaults?.sourceMode === 'drive';
  if (driveMode && version < RESTITCH_CONTRACT_VERSION) {
    throw new TeamFunctionError('RESTITCH_CLIENT_OUTDATED', { retryable: false });
  }
  const lease = deps.randomToken();
  const leaseHash = await deps.hashHex(lease);
  const claimed = await deps.rpc('service_claim_restitch_job', {
    p_team: teamId,
    p_actor: actorId,
    p_lease_token_hash: leaseHash,
    p_lease_seconds: LEASE_SECONDS
  });
  if (claimed === null || claimed === undefined) return { job: null };
  const job = parseClaimedRestitchJob(claimed);
  if (!job) throw new TeamFunctionError('INVALID_RESPONSE', { retryable: true });
  // Under them, the length and the end this catalog was created with.
  const settings = job.catalogSettings ?? defaults;
  job.defaults = settings;

  // Nothing a run could make without the space's re-stitch settings: fail the job, not the round.
  if (!job.defaults || job.defaults.configured !== true) {
    await fail(deps, actorId, job.jobId, leaseHash, 'RESTITCH_INVALID');
    return { job: null };
  }

  // The pictures, drawn by the server from the space's pools and granted to this member's app.
  let screens: unknown[] | null = null;
  if (driveMode) {
    const drawn = await drawScreens(
      deps,
      actorId,
      job.jobId,
      leaseHash,
      teamId,
      screenRefusalsForSettings(
        body.screenRefusals,
        typeof defaults?.updatedAt === 'string' ? defaults.updatedAt : ''
      ),
      typeof defaults?.updatedAt === 'string' ? defaults.updatedAt : '',
      job.catalogSettings ? job.jobId : null
    );
    if (drawn === null) return { job: null };
    screens = drawn;
  }

  for (const operationId of job.openOperationIds) {
    await deps.abandonOperation(operationId).catch(error => {
      const code = error instanceof TeamFunctionError ? error.code : 'UNKNOWN';
      deps.log('[updater-restitch] earlier operation left open', `${operationId} ${code}`);
    });
  }

  let grants: ProcessGrants;
  try {
    grants = await deps.startProcess(actorId, {
      teamId: job.teamId,
      materialId: job.videoMaterialId,
      /* Every copy in one folder (024, US26): machinery does not belong in the folder that
         holds the buyer's own work. Beside the video only when the folder cannot be made. */
      destinationFolderId:
        (await deps.restitchedFolder?.(job.teamId, actorId).catch(() => null)) ??
        job.destinationFolderId,
      // Unique per lease: a job is created afresh after every spare, so its attempt count repeats.
      idempotencyKey: `updater-${job.jobId}-${lease.slice(0, 16)}`,
      toolId: RESTITCH_TOOL_ID,
      outputName: restitchedCopyName(job.videoName, job.updateCount),
      conflictMode: 'keep_both',
      agentContractVersion: 1,
      toolContractVersion: RESTITCH_CONTRACT_VERSION
    });
  } catch (error) {
    const code = error instanceof TeamFunctionError ? error.code : 'PROCESS_FAILED';
    deps.log('[updater-restitch] process not started', `${job.jobId} ${code}`);
    await fail(deps, actorId, job.jobId, leaseHash, code);
    return { job: null };
  }

  const bound = await deps.rpc('service_bind_restitch_job_operation', {
    p_job: job.jobId,
    p_lease_token_hash: leaseHash,
    p_operation: grants.operationId
  });
  if (bound !== true) {
    // Source/permission/lease may have changed during provider preflight. No
    // native process received these grants, so abandon them instead of leaving
    // a phantom running operation that blocks safe recovery.
    await deps.abandonOperation(grants.operationId).catch(() => undefined);
    await fail(deps, actorId, job.jobId, leaseHash, 'SOURCE_CHANGED');
    return { job: null };
  }

  return {
    job: {
      jobId: job.jobId,
      leaseToken: lease,
      operationId: grants.operationId,
      toolId: RESTITCH_TOOL_ID,
      videoMaterialId: job.videoMaterialId,
      videoDriveVersion: job.videoDriveVersion,
      options: {
        defaults: job.defaults,
        prepared: job.prepared,
        ...(screens ? { screens, teamId: job.teamId } : {})
      },
      sourceGrant: grants.sourceGrant,
      finalizeGrant: grants.finalizeGrant
    }
  };
}

export async function heartbeatRestitchJob(
  deps: UpdaterRestitchDeps,
  actorId: string,
  body: Record<string, unknown>
) {
  const progress = body.progress;
  const stage = body.stage;
  const reporting = progress !== undefined || stage !== undefined;
  if (
    reporting &&
    (!Number.isInteger(progress) ||
      (progress as number) < 0 ||
      (progress as number) > 100 ||
      !['downloading', 'processing', 'uploading', 'finalizing'].includes(stage as string))
  )
    throw new TeamFunctionError('INVALID_INPUT', { retryable: false });
  const cancel = await deps.rpc(
    reporting ? 'service_report_restitch_job_progress' : 'service_heartbeat_restitch_job',
    {
      p_actor: actorId,
      p_job: uuid(body.jobId),
      p_lease_token_hash: await deps.hashHex(leaseToken(body.leaseToken)),
      ...(reporting ? { p_progress: progress, p_stage: stage } : { p_lease_seconds: LEASE_SECONDS })
    }
  );
  return { cancel: cancel !== false };
}

export async function completeRestitchJob(
  deps: UpdaterRestitchDeps,
  actorId: string,
  body: Record<string, unknown>
) {
  const outcome = body.outcome;
  if (outcome !== 'finalized' && outcome !== 'failed') {
    throw new TeamFunctionError('INVALID_INPUT', { retryable: false });
  }
  const errorCode =
    typeof body.errorCode === 'string' && /^[A-Z_]{2,64}$/u.test(body.errorCode)
      ? body.errorCode
      : null;
  const recorded = await deps.rpc('service_complete_restitch_job', {
    p_actor: actorId,
    p_job: uuid(body.jobId),
    p_lease_token_hash: await deps.hashHex(leaseToken(body.leaseToken)),
    p_outcome: outcome,
    p_error: outcome === 'failed' ? (errorCode ?? 'PROCESS_FAILED') : null
  });
  return { recorded: recorded === true };
}

/**
 * After a restitch output is committed: share it by link and tell the database, which decides
 * whether it is the catalog's new spare, a copy nobody wants any more (deleted by the updater's
 * worker), or not the updater's at all. Sharing that fails leaves the copy unwanted, so the job is
 * tried again rather than a sheet pointed at a file nobody can open.
 */
export async function recordRestitchOutput(
  deps: Pick<UpdaterRestitchDeps, 'rpc' | 'log'> & {
    drive: Pick<GoogleDriveClient, 'listAnyonePermissions' | 'createAnyoneReaderPermission'>;
  },
  input: { operationId: string; materialId: string; driveFileId: string }
): Promise<string> {
  let link: string | null = videoShareLink(input.driveFileId, null);
  try {
    await ensureAnyoneReader(deps.drive, input.driveFileId);
  } catch (error) {
    const code = error instanceof TeamFunctionError ? error.code : 'SHARE_NOT_ALLOWED';
    deps.log('[updater-restitch] copy not shared', `${input.materialId} ${code}`);
    link = null;
  }
  const outcome = await deps.rpc('service_record_restitch_output', {
    p_operation: input.operationId,
    p_material: input.materialId,
    p_drive_file_id: input.driveFileId,
    p_shared_link: link
  });
  return typeof outcome === 'string' ? outcome : 'none';
}
