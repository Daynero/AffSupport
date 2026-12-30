/**
 * 057 T107 (research.md R15 «Фонове доведення»): the variations of a catalog in an R2 space are
 * finished by the member's delegated agent when no page is open — the background parity of the
 * Drive catalog updater's re-stitch jobs (`drive-ops/updater-restitch.ts`).
 *
 * team-recovery authorizes the agent's recovery credential exactly as for Drive and, for an R2
 * space (the receipt says `storageBackend: 'r2'`), calls these in place of `drive-ops/updater/*`:
 *
 * - `claim` leases the next variation no one is working on (`service_claim_space_catalog_variant`),
 *   draws its pictures from the space's pools with a download ticket each (as the page does),
 *   opens the run as `/catalog-variants/run` does (same key, folder and attempts) and binds it
 *   under the lease, then hands the agent the run's two tickets and the set's frozen settings with
 *   the duration drawn from the variation's identity. The agent reads and writes through
 *   space-storage (contract 3); its finalize registers the output with the catalog.
 * - `heartbeat` keeps the lease and says when to stop; `complete` releases it.
 *
 * Pictures that cannot be drawn now hold the lease for an hour without a run, as the Drive updater
 * defers a job whose pool is empty; a lost bind cancels the run before any agent sees it. A pool
 * whose every picture this computer refused (it could not decode them) fails the variation at
 * once with RESTITCH_SCREEN_UNSUPPORTED (20261231943000): an hour changes nothing there, and a
 * round waiting for the variation's set would otherwise wait out its deadline with no reason.
 *
 * A run that never reached a computer (20261226830000): the claim's answer was lost — the
 * computer slept in the middle of the request, or the network went — after the variation was
 * leased and its run opened. The next claim is handed that same run again: the lease names its
 * operation, nothing new is opened or bound, fresh tickets are issued for it and the variation's
 * attempt is not spent (three such hand-outs, then the run is failed as before). Such a lease is
 * never released here — released, the variation would be working with nobody holding it, and no
 * claim takes such a one. When this claim can hand nothing for it (no pictures to draw, a
 * computer too old for them) the lease is held instead, which also gives that hand-out back.
 */
// @deno-types="../../../packages/shared/dist/team/restitch.d.ts"
import {
  parseMaterialRestitchPrep,
  parseTeamRestitchDefaults,
  restitchEndKind,
  RESTITCH_CONTRACT_VERSION,
  RESTITCH_SCREEN_REFUSAL_LIMIT,
  RESTITCH_TAIL_VIDEO_CAPABILITY,
  type TeamRestitchDefaults
} from '../../../packages/shared/dist/team/restitch.js';
// @deno-types="../../../packages/shared/dist/team/space-storage.d.ts"
import { isSpaceUuid } from '../../../packages/shared/dist/team/space-storage.js';
import { TeamFunctionError } from '../_shared/errors.ts';
import { isRecord } from '../_shared/validation.ts';
import { sampleCatalogVideoDuration } from '../drive-ops/catalog-video-duration.ts';
import { call, openCatalogVariantRun } from './catalog-variants.ts';
import {
  issueAgentDownloadGrant,
  issueSpaceProcessGrants,
  type OpenedSpaceProcess,
  type ProcessDeps
} from './process.ts';
import { type DrawnFor, drawTailVideos, spaceOf, type TailDraw } from './tail.ts';

/** The lease the agent heartbeats (the Drive updater's is the same two minutes). */
export const SPACE_VARIANT_LEASE_SECONDS = 120;
/** How long a variation whose pictures cannot be drawn waits before it is claimed again. */
export const SPACE_VARIANT_SCREEN_DEFER_SECONDS = 3600;
/** A name whose last part starts with a dot: `._x.png`, `.DS_Store`. */
const HIDDEN_NAME = /(^|\/)\.[^/]*$/u;
/**
 * Draws per claim. A draw that meets a refused picture leaves it out and draws again, so a pool of
 * refused pictures costs one draw each; a pool past this many is held, as before, not failed.
 */
const SCREEN_ROUNDS = 32;
/** Pictures whose ticket could not be issued before the claim gives up for now. */
const TICKET_ROUNDS = 8;
const LEASE_TOKEN = /^[A-Za-z0-9_-]{43}$/u;

export interface SpaceVariantRecoveryDeps extends ProcessDeps {
  actorId: string;
  /** The public `space-storage/agent/source` address a picture's ticket is traded at. */
  sourceUrl: string;
  /** The public `space-storage/agent/tail` address (086); without it the shared pool is left out. */
  tailUrl?: string;
  /** 32 random bytes, base64url without padding. */
  randomToken(): string;
}

const refuse = (code: ConstructorParameters<typeof TeamFunctionError>[0]): never => {
  throw new TeamFunctionError(code, { retryable: false });
};

/** SHA-256 as the `\x…` hex a bytea parameter takes. */
export async function leaseHash(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return '\\x' + Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

function leaseToken(value: unknown): string {
  if (typeof value !== 'string' || !LEASE_TOKEN.test(value)) return refuse('INVALID_INPUT');
  return value;
}

interface LeasedVariant {
  jobId: string;
  setId: string;
  index: number;
  requestId: string;
  attempt: number;
  sourceMaterialId: string;
  sourceName: string;
  settings: TeamRestitchDefaults;
  settingsDigest: string;
  /** The run this variation already has, handed out again; null for a variation with none. */
  again: { operationId: string; destinationFolderId: string } | null;
}

function parseLease(value: unknown): LeasedVariant {
  if (
    !isRecord(value) ||
    !isSpaceUuid(value.jobId) ||
    !isSpaceUuid(value.setId) ||
    !Number.isSafeInteger(value.index) ||
    (value.index as number) < 0 ||
    (value.index as number) > 399 ||
    !isSpaceUuid(value.requestId) ||
    !Number.isSafeInteger(value.attempt) ||
    (value.attempt as number) < 1 ||
    (value.attempt as number) > 3 ||
    !isSpaceUuid(value.sourceMaterialId) ||
    typeof value.sourceName !== 'string' ||
    typeof value.settingsDigest !== 'string' ||
    !/^[0-9a-f]{64}$/u.test(value.settingsDigest)
  )
    return refuse('INVALID_RESPONSE');
  // Both or neither: a run named without its folder is an answer this code does not know.
  const named = value.operationId !== undefined && value.operationId !== null;
  if (named && (!isSpaceUuid(value.operationId) || !isSpaceUuid(value.destinationFolderId)))
    return refuse('INVALID_RESPONSE');
  const settings = parseTeamRestitchDefaults(value.settings);
  if (!settings.ok || !settings.value.configured) return refuse('RESTITCH_INVALID');
  return {
    jobId: value.jobId,
    setId: value.setId,
    index: value.index as number,
    requestId: value.requestId,
    attempt: value.attempt as number,
    sourceMaterialId: value.sourceMaterialId,
    sourceName: value.sourceName,
    settings: settings.value,
    settingsDigest: value.settingsDigest,
    again: named
      ? {
          operationId: value.operationId as string,
          destinationFolderId: value.destinationFolderId as string
        }
      : null
  };
}

/** Older settings and the opposite slot cannot consume this slot's refusal window (as on Drive). */
export function remembered(history: unknown, revision: string) {
  if (!Array.isArray(history)) return [];
  const counts = { start: 0, end: 0 };
  return history.filter(item => {
    if (
      !isRecord(item) ||
      item.settingsRevision !== revision ||
      (item.slot !== 'start' && item.slot !== 'end') ||
      typeof item.materialId !== 'string' ||
      typeof item.checksum !== 'string'
    )
      return false;
    if (counts[item.slot] >= RESTITCH_SCREEN_REFUSAL_LIMIT) return false;
    counts[item.slot]++;
    return true;
  }) as Array<{ slot: string; materialId: string; checksum: string }>;
}

/**
 * What a draw that hands nothing found: every picture left in a pool is one this computer refused
 * before (it could not decode it, TeamScreens/index.json). Waiting changes nothing — the pool has
 * to change — so the caller fails the work with this code instead of holding it for an hour.
 */
export const SCREENS_REFUSED = 'RESTITCH_SCREEN_UNSUPPORTED';

/** What a draw gives: the pictures, and the settings they are to be used under. */
export interface DrawnScreens {
  screens: unknown[];
  /**
   * The settings that were asked, or, when the files they counted on are gone meanwhile, the same
   * with Soty's standard ending (`automaticEndFrame`) and no picture.
   */
  settings: TeamRestitchDefaults;
}

/**
 * One picture per enabled slot (20270424120000), from what the person the work is for draws from:
 * their own files, the space's, the team's. Each has a ticket this member's agent trades at
 * `/agent/source`, for the space the picture lies in: `teamId` of the entry when it is the head's.
 * Null when none can be drawn or granted now (the database or a ticket out of reach: worth another
 * try later); {@link SCREENS_REFUSED} when a pool's every picture is one this computer refused.
 */
export async function drawScreens(
  deps: SpaceVariantRecoveryDeps,
  teamId: string,
  from: DrawnFor,
  refusals: Array<{ slot: string; materialId: string; checksum: string }>
): Promise<DrawnScreens | null | typeof SCREENS_REFUSED> {
  const excluded: string[] = [];
  // The slots a refused picture was drawn around in: proof that their pool is not empty.
  const refusedIn = new Set<string>();
  // A picture left out because its ticket failed may be fine: then nothing is proven.
  let ticketFailures = 0;
  const exhausted = () => refusedIn.size > 0 && ticketFailures === 0;
  for (let round = 0; round < SCREEN_ROUNDS; round++) {
    let drawn: unknown;
    try {
      const draw = { p_team: teamId, p_exclude: [...excluded] };
      drawn =
        'set' in from
          ? await call(deps, 'service_draw_space_variant_restitch', { ...draw, p_set: from.set })
          : await call(deps, 'service_draw_catalog_restitch', {
              ...draw,
              p_catalog: from.catalog
            });
    } catch (cause) {
      // Nothing left once the refused pictures are left out; anything else is passing.
      return cause instanceof TeamFunctionError &&
        cause.code === 'RESTITCH_POOL_EMPTY' &&
        exhausted()
        ? SCREENS_REFUSED
        : null;
    }
    if (!isRecord(drawn) || !isRecord(drawn.defaults) || !isRecord(drawn.draw)) return null;
    const settings = drawn.defaults as unknown as TeamRestitchDefaults;
    if (settings.automaticEndFrame === true) return { screens: [], settings };
    const picked = Array.isArray(drawn.draw.screens) ? drawn.draw.screens : [];
    const refused: Record<string, unknown>[] = [];
    for (const entry of picked) {
      if (!isRecord(entry)) continue;
      // 20261231870000: a hidden file (`._*` AppleDouble of an unpacked zip) is never a
      // picture; the database no longer draws one, and an older database is drawn around.
      const hidden = typeof entry.name === 'string' && HIDDEN_NAME.test(entry.name);
      const known = refusals.some(
        item =>
          item.slot === entry.slot &&
          item.materialId === entry.materialId &&
          typeof entry.checksum === 'string' &&
          item.checksum.toLowerCase() === entry.checksum.toLowerCase()
      );
      if (known && typeof entry.slot === 'string') refusedIn.add(entry.slot);
      if (hidden || known) refused.push(entry);
    }
    if (refused.length) {
      const before = excluded.length;
      for (const entry of refused)
        if (typeof entry.materialId === 'string' && !excluded.includes(entry.materialId))
          excluded.push(entry.materialId);
      if (excluded.length === before) return null;
      continue;
    }
    // A slot whose refused pictures were left out and that now gets none: its pool is spent,
    // even when the other slot still has a picture (the video would lose this end silently).
    if (
      exhausted() &&
      [...refusedIn].some(slot => !picked.some(entry => isRecord(entry) && entry.slot === slot))
    )
      return SCREENS_REFUSED;
    const screens: unknown[] = [];
    let failed: string | null = null;
    for (const entry of picked) {
      if (!isRecord(entry) || typeof entry.materialId !== 'string') continue;
      try {
        const granted = await issueAgentDownloadGrant(
          { teamId: spaceOf(entry, teamId), materialId: entry.materialId },
          deps
        );
        screens.push({ ...entry, transfer: { transferUrl: deps.sourceUrl, grant: granted.grant } });
      } catch {
        failed = entry.materialId;
        break;
      }
    }
    if (failed === null) return { screens, settings };
    excluded.push(failed);
    if (++ticketFailures >= TICKET_ROUNDS) return null;
  }
  return null;
}

const CONTENT_ID = /^[0-9a-f]{64}$/u;

/**
 * What a reading of the source already found (20261226950000): the preparation record for the
 * bytes the source holds now, with their content id as the version the agent checks it against —
 * the way the Drive updater hands over a record with the video's Drive version. Best effort: with
 * none, the agent reads the video itself, as it did before.
 */
export async function sourcePreparation(
  deps: SpaceVariantRecoveryDeps,
  teamId: string,
  materialId: string
): Promise<{ version: string; prepared: Record<string, unknown> } | null> {
  let value: unknown;
  try {
    value = await call(deps, 'service_space_restitch_prep', {
      p_team: teamId,
      p_material: materialId
    });
  } catch {
    return null;
  }
  if (!isRecord(value) || typeof value.contentId !== 'string' || !CONTENT_ID.test(value.contentId))
    return null;
  if (!isRecord(value.prepared)) return null;
  const parsed = parseMaterialRestitchPrep(value.prepared);
  if (!parsed.ok || parsed.value.driveVersion !== value.contentId) return null;
  return { version: value.contentId, prepared: value.prepared };
}

export async function claimSpaceCatalogVariantJob(
  deps: SpaceVariantRecoveryDeps,
  body: {
    teamId: string;
    restitchContractVersion: number;
    screenRefusals?: unknown;
    /** `tailVideo` of the agent's claim (086): it can end a video with a clip. */
    tailVideo?: number;
  }
): Promise<{ job: null } | { job: Record<string, unknown> }> {
  const lease = deps.randomToken();
  const hash = await leaseHash(lease);
  const claimed = await call(deps, 'service_claim_space_catalog_variant', {
    p_team: body.teamId,
    p_actor: deps.actorId,
    p_lease_hash: hash,
    p_lease_seconds: SPACE_VARIANT_LEASE_SECONDS
  });
  if (claimed === null || claimed === undefined) return { job: null };
  const release = () =>
    call(deps, 'service_complete_space_catalog_variant_job', {
      p_actor: deps.actorId,
      p_job: isRecord(claimed) ? claimed.jobId : null,
      p_lease_hash: hash
    }).catch(() => undefined);
  let leased: LeasedVariant;
  try {
    leased = parseLease(claimed);
  } catch (cause) {
    // A lease with no run is given back; one that names a run is never released (see below).
    if (!(isRecord(claimed) && claimed.operationId !== undefined && claimed.operationId !== null))
      await release();
    throw cause;
  }
  // A lease on a run that already exists is never released (see the head of this file): it is
  // held — an hour while pictures cannot be drawn, as a variation with no run is; for the length
  // of a lease when it is this computer that cannot take it, so another one soon can.
  const again = leased.again;
  const hold = (seconds: number) =>
    call(deps, 'service_defer_space_catalog_variant_job', {
      p_actor: deps.actorId,
      p_job: leased.jobId,
      p_lease_hash: hash,
      p_seconds: seconds
    }).catch(() => undefined);
  const giveBack = () => (again ? hold(SPACE_VARIANT_LEASE_SECONDS) : release());
  const defer = () => hold(SPACE_VARIANT_SCREEN_DEFER_SECONDS);
  // 20261231943000: the variation out of attempts at once, with its code; false when the
  // database did not take it (an older one, or the lease moved): the caller then holds it.
  const failNow = (code: string) =>
    call(deps, 'service_fail_space_catalog_variant_job', {
      p_actor: deps.actorId,
      p_job: leased.jobId,
      p_lease_hash: hash,
      p_code: code
    }).then(
      value => isRecord(value) && value.failed === true,
      () => false
    );

  // Pictures from the space's pools need the current executor; an older one is told before any run.
  let screens: unknown[] | null = null;
  let settings = leased.settings;
  // Soty's standard pictures (`automaticEndFrame`): no pool to draw from; the agent renders the
  // video's own last frame (as private.launch_restitch_draw answers a Launch).
  const automatic = (leased.settings as { automaticEndFrame?: unknown }).automaticEndFrame === true;
  if (leased.settings.sourceMode === 'drive' && automatic) {
    if (body.restitchContractVersion < RESTITCH_CONTRACT_VERSION) {
      await giveBack();
      throw new TeamFunctionError('RESTITCH_CLIENT_OUTDATED', { retryable: false });
    }
    screens = [];
  } else if (leased.settings.sourceMode === 'drive') {
    if (body.restitchContractVersion < RESTITCH_CONTRACT_VERSION) {
      await giveBack();
      throw new TeamFunctionError('RESTITCH_CLIENT_OUTDATED', { retryable: false });
    }
    const drawn = await drawScreens(
      deps,
      body.teamId,
      { set: leased.setId },
      remembered(body.screenRefusals, leased.settings.updatedAt ?? '')
    );
    if (drawn === SCREENS_REFUSED) {
      // Nothing in the pool can be read by this computer: the variation fails now, with the
      // reason, and the set (a round's set: its round) ends instead of waiting an hour a time.
      if (!(await failNow(SCREENS_REFUSED))) await defer();
      return { job: null };
    }
    if (drawn === null) {
      await defer();
      return { job: null };
    }
    ({ screens, settings } = drawn);
  }

  let opened: Pick<
    OpenedSpaceProcess,
    'operationId' | 'teamId' | 'actorId' | 'materialId' | 'destinationFolderId' | 'toolId'
  >;
  if (again) {
    // The run is open and bound already; only its tickets were lost with the answer.
    opened = {
      operationId: again.operationId,
      teamId: body.teamId,
      actorId: deps.actorId,
      materialId: leased.sourceMaterialId,
      destinationFolderId: again.destinationFolderId,
      toolId: 'restitch'
    };
  } else {
    try {
      opened = await openCatalogVariantRun(
        {
          teamId: body.teamId,
          sourceMaterialId: leased.sourceMaterialId,
          sourceName: leased.sourceName,
          index: leased.index,
          requestId: leased.requestId,
          attempt: leased.attempt,
          toolContractVersion: RESTITCH_CONTRACT_VERSION
        },
        deps,
        operationId =>
          call(deps, 'service_bind_space_catalog_variant_job', {
            p_team: body.teamId,
            p_actor: deps.actorId,
            p_job: leased.jobId,
            p_lease_hash: hash,
            p_attempt: leased.attempt,
            p_operation: operationId
          })
      );
    } catch {
      // A page or another claim made it first, or the source moved: nothing reaches the agent.
      await release();
      return { job: null };
    }
  }
  const grants = await issueSpaceProcessGrants(opened, deps);
  // 086: candidates for a video tail, only for an agent that said it can cut one and a variation
  // whose settings ask for it. Any trouble leaves candidates out (the agent makes the picture).
  let tail: TailDraw | null = null;
  if (
    typeof body.tailVideo === 'number' &&
    body.tailVideo >= RESTITCH_TAIL_VIDEO_CAPABILITY &&
    restitchEndKind(settings) === 'video'
  )
    tail = await drawTailVideos(deps, body.teamId, { set: leased.setId });
  const source = await sourcePreparation(deps, body.teamId, leased.sourceMaterialId);
  const defaults = await sampleCatalogVideoDuration(settings, {
    setId: leased.setId,
    requestId: leased.requestId,
    settingsDigest: leased.settingsDigest
  });
  return {
    job: {
      jobId: leased.jobId,
      leaseToken: lease,
      operationId: grants.operationId,
      toolId: 'restitch',
      // The agent reads and writes this run through space-storage, never Drive.
      workspaceStorage: 'r2',
      videoMaterialId: leased.sourceMaterialId,
      // The version the agent holds `prepared` against: the source's content id in R2.
      ...(source ? { videoDriveVersion: source.version } : {}),
      options: {
        defaults,
        prepared: source?.prepared ?? null,
        ...(screens ? { screens, teamId: body.teamId } : {}),
        ...(tail
          ? {
              tailVideos: tail.videos,
              // What the draw left out, for the diagnostics; the agent ignores it.
              tailDraw: { candidates: tail.videos.length, failures: tail.failures }
            }
          : {})
      },
      sourceGrant: grants.sourceGrant,
      finalizeGrant: grants.finalizeGrant
    }
  };
}

export async function heartbeatSpaceCatalogVariantJob(
  deps: Pick<SpaceVariantRecoveryDeps, 'rpc' | 'actorId'>,
  body: Record<string, unknown>
): Promise<{ cancel: boolean }> {
  if (!isSpaceUuid(body.jobId)) return refuse('INVALID_INPUT');
  const value = await call(deps as ProcessDeps, 'service_heartbeat_space_catalog_variant_job', {
    p_actor: deps.actorId,
    p_job: body.jobId,
    p_lease_hash: await leaseHash(leaseToken(body.leaseToken)),
    p_lease_seconds: SPACE_VARIANT_LEASE_SECONDS
  });
  return { cancel: !(isRecord(value) && value.cancel === false) };
}

export async function completeSpaceCatalogVariantJob(
  deps: Pick<SpaceVariantRecoveryDeps, 'rpc' | 'actorId'>,
  body: Record<string, unknown>
): Promise<{ recorded: boolean }> {
  if (!isSpaceUuid(body.jobId)) return refuse('INVALID_INPUT');
  if (body.outcome !== 'finalized' && body.outcome !== 'failed') return refuse('INVALID_INPUT');
  const value = await call(deps as ProcessDeps, 'service_complete_space_catalog_variant_job', {
    p_actor: deps.actorId,
    p_job: body.jobId,
    p_lease_hash: await leaseHash(leaseToken(body.leaseToken))
  });
  return { recorded: isRecord(value) && value.recorded === true };
}
