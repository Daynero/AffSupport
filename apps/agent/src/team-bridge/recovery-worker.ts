import {
  asDriveRefusal,
  CatalogVariantSetCanceled,
  DriveRefusedProcess,
  runCatalogVariantRecovery
} from './catalog-variant-recovery.js';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  AGENT_TOOL_CONTRACTS,
  isRecord,
  parseTeamTransferGrant,
  parseMaterialRestitchPrep,
  usablePrep,
  RECOVERY_BUDGET,
  RECOVERY_PREUPLOAD_FAILURE_CODES,
  RECOVERY_RUN_FAILURE_CODES,
  TEAM_RECOVERY_CLAIM_STORE_VERSION,
  TEAM_RECOVERY_PROTOCOL_VERSION,
  RESTITCH_CONTRACT_VERSION,
  RESTITCH_TAIL_VIDEO_CAPABILITY,
  type RecoveryRetirementStage,
  type AppEnvironment,
  type TeamErrorCode
} from '@video-compressor/shared';
import { durationBucket } from '../server/diagnostics-log.js';
import {
  platformRecoverySecrets,
  RECOVERY_SECRET_LOST,
  type RecoverySecretStore,
  type RecoverySecrets
} from '../platform/recovery-credentials.js';
import {
  RECOVERY_MAX_SPACES,
  RecoveryJournal,
  type RecoveryCheckpoint,
  type RecoveryEnrollmentMetadata,
  type RecoveryRegistration
} from './recovery-journal.js';
import { RequestTurns } from './recovery-turns.js';
import type { TeamProcessBridge, TeamProcessRequest } from './process.js';
import { spaceDerivativeRequest, type SpaceDerivativeRequest } from './r2-derivatives.js';
import {
  HEARTBEAT_RETRY_MS,
  heartbeatWatchdog,
  isDefinitiveHeartbeatRefusal
} from './heartbeat-tolerance.js';

const UUID = /^[0-9a-f-]{36}$/iu;
const TOKEN = /^[A-Za-z0-9_-]{43}$/u;
interface RecoveryEnrollment {
  ticket: string;
  teamId: string;
  endpoint: string;
  installationId: string;
  until: number;
  createdAt: number;
  /** Until when the credential this setup replaces takes no new work. */
  holdOldUntil?: number;
  actorId: string;
  cancelled?: boolean;
  challengeId?: string;
  confirmation?: Promise<{ enabled: true; installationId: string }>;
  confirmedDelegationId?: string;
  account?: string;
  renewalDelegationId?: string;
  persistence?: Promise<void>;
}
/** The next job can be requested soon after work, once the server's claim spacing has passed. */
export const CLAIM_AFTER_WORK_MS = 500;
/** The server requires 30 seconds per delegation as well as 12 claims per installation/minute. */
export const CLAIM_MIN_GAP_MS = Math.max(
  RECOVERY_BUDGET.claimMs,
  Math.ceil(60_000 / RECOVERY_BUDGET.installationClaimsPerMinute)
);

/** The wait before the next claim, `sinceClaimMs` after the claim whose job was just done. */
export function claimDelayAfterWorkMs(sinceClaimMs: number): number {
  const spaced = CLAIM_MIN_GAP_MS - Math.max(0, sinceClaimMs);
  return Math.min(RECOVERY_BUDGET.claimMs, Math.max(CLAIM_AFTER_WORK_MS, spaced));
}
class RecoveryRequestError extends Error {
  constructor(
    code: string,
    readonly retryAfterMs: number,
    readonly action?: string
  ) {
    super(code);
  }
}
export function recoveryEndpoint(value: unknown, environment: AppEnvironment): string {
  if (typeof value !== 'string') throw new Error('INVALID_INPUT');
  const url = new URL(value);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !url.pathname.endsWith('/functions/v1/team-recovery')
  )
    throw new Error('INVALID_INPUT');
  if (
    environment === 'beta'
      ? !(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) && url.protocol === 'http:')
      : url.protocol !== 'https:'
  )
    throw new Error('INVALID_INPUT');
  return url.toString();
}
/**
 * A failure's code as the diagnostics journal may carry it. Without it every transient failure
 * was the same «retry_exhausted» line (production 2026-11-24: two and a half hours of them, and
 * nothing said the stored handle no longer read back). Never a message or a path.
 */
function diagnosticCode(error: unknown): string {
  if (error instanceof Error && /^[A-Z][A-Z0-9_]{1,63}$/u.test(error.message)) return error.message;
  const code = error instanceof Error && 'code' in error ? error.code : undefined;
  return typeof code === 'string' && /^E[A-Z]{1,30}$/u.test(code) ? code : 'UNCLASSIFIED';
}
/**
 * BACKEND_UNREACHABLE is this computer's own reading — it steers the worker's waiting and is
 * what the journal says. It never becomes the failure code of a piece of work on the server:
 * two dozen server functions sort a variant's or a round's failure by the transient class
 * they know (DRIVE_UNAVAILABLE), and a code they do not know would read as a final one. The
 * one seam every request of the worker leaves through keeps that class.
 */
function serverFacing(body: Record<string, unknown>): Record<string, unknown> {
  const state = body.localState;
  return {
    ...body,
    ...(body.failureCode === 'BACKEND_UNREACHABLE' ? { failureCode: 'DRIVE_UNAVAILABLE' } : {}),
    ...(isRecord(state) && state.code === 'BACKEND_UNREACHABLE'
      ? { localState: { ...state, code: 'DRIVE_UNAVAILABLE' } }
      : {})
  };
}
function isLostHandle(error: unknown) {
  return error instanceof Error && error.message === RECOVERY_SECRET_LOST;
}
function text(value: unknown): string {
  if (typeof value !== 'string') throw new Error('INVALID_RESPONSE');
  return value;
}
/**
 * An R2 space's pictures are read where its source is: this agent's own `space-storage/agent/source`.
 *
 * Production 2026-12-10: the server built each picture's address from the request it was
 * answering, and the hosted runtime sees that request as `http:`. This agent refuses a plain-HTTP
 * address off loopback before sending anything, so every background re-stitch whose picture was
 * not already in TeamScreens failed in a millisecond, its tickets never used. The ticket is
 * bound to the space, not to the address it came with, so it is traded at the same endpoint the
 * source already uses.
 */
function spaceScreens(screens: unknown[], transferUrl: string): unknown[] {
  return screens.map(screen =>
    isRecord(screen) && isRecord(screen.transfer)
      ? { ...screen, transfer: { ...screen.transfer, transferUrl } }
      : screen
  );
}
/**
 * How a run of a held job ended on this computer, kept with the job (`ended`) until the server
 * has settled it. A field of its own: a build from before it reads the job as it always did,
 * where an unknown `failureCode` would have made the whole job unreadable to it.
 */
interface EndedRun {
  code: string;
  /** The bridge proved that nothing was uploaded (`uploadStarted: false` on its failure). */
  beforeUpload: boolean;
  /** This server does not take the code: the job is settled without it. */
  unreported?: boolean;
}
const FAILURE_CODE = /^[A-Z][A-Z0-9_]{1,63}$/u;
/**
 * The failure of a run the bridge had begun; null for anything else (a refusal to run at all, a
 * failure nothing classified), which is left to the handling it always had.
 */
function endedRun(error: unknown): EndedRun | null {
  if (!(error instanceof Error) || !FAILURE_CODE.test(error.message)) return null;
  const uploadStarted = (error as { uploadStarted?: unknown }).uploadStarted;
  return typeof uploadStarted === 'boolean'
    ? { code: error.message, beforeUpload: !uploadStarted }
    : null;
}
/**
 * Ends of a run that are not about the run: the worker's own handling owns them (an uncertain
 * result is settled, never given up; a computer too old, a paused space and a refused request
 * park or pause the delegation and say so to the server).
 */
const RUN_ENDS_HELD = new Set([
  'PROCESS_RESULT_UNCERTAIN',
  'AGENT_UPDATE_REQUIRED',
  'SPACE_BLOCKED',
  'INVALID_INPUT'
]);
interface HeldClaim {
  request: TeamProcessRequest;
  jobId: string;
  leaseToken: string;
  credential: string;
  /** Where the run reads and writes: decides who can close a run this computer gave up. */
  storage: 'r2' | 'drive';
  failureCode?: string;
  ended?: EndedRun;
}
function activeClaim(value: unknown, registration: RecoveryRegistration): HeldClaim | null {
  if (
    !isRecord(value) ||
    !isRecord(value.job) ||
    typeof value.operationCredential !== 'string' ||
    !TOKEN.test(value.operationCredential)
  )
    return null;
  const job = value.job;
  if (
    value.failureCode !== undefined &&
    !RECOVERY_PREUPLOAD_FAILURE_CODES.some(code => code === value.failureCode)
  )
    return null;
  const sourceGrant = parseTeamTransferGrant(job.sourceGrant);
  const finalizeGrant = parseTeamTransferGrant(job.finalizeGrant);
  if (
    typeof job.operationId !== 'string' ||
    !UUID.test(job.operationId) ||
    typeof job.jobId !== 'string' ||
    !UUID.test(job.jobId) ||
    typeof job.leaseToken !== 'string' ||
    !TOKEN.test(job.leaseToken) ||
    job.toolId !== 'restitch' ||
    !isRecord(job.options) ||
    sourceGrant?.purpose !== 'process_input' ||
    finalizeGrant?.purpose !== 'finalize'
  )
    return null;
  const prepared = parseMaterialRestitchPrep(job.options.prepared);
  const root = registration.endpoint.replace(/team-recovery$/u, '');
  // 057 T107: a run of an R2 space reads its source and writes its output through space-storage,
  // on this same server; everything else is the Drive updater's job, exactly as before.
  const r2 = job.workspaceStorage === 'r2';
  const endpoints = r2
    ? { transferUrl: root + 'space-storage/agent/source', cloudBaseUrl: root + 'space-storage' }
    : { transferUrl: root + 'drive-transfer/range', cloudBaseUrl: root + 'drive-ops' };
  // Anything but a whole record is read as «not known»: the job is then settled as one whose
  // end this computer does not know, which is always safe.
  const ended =
    isRecord(value.ended) &&
    typeof value.ended.code === 'string' &&
    FAILURE_CODE.test(value.ended.code) &&
    typeof value.ended.beforeUpload === 'boolean'
      ? {
          code: value.ended.code,
          beforeUpload: value.ended.beforeUpload,
          ...(value.ended.unreported === true ? { unreported: true } : {})
        }
      : undefined;
  const failureCode =
    typeof value.failureCode === 'string'
      ? value.failureCode
      : ended?.beforeUpload && !ended.unreported && RECOVERY_RUN_FAILURE_CODES.includes(ended.code)
        ? ended.code
        : undefined;
  return {
    jobId: job.jobId,
    leaseToken: job.leaseToken,
    credential: value.operationCredential,
    storage: job.workspaceStorage === 'r2' ? 'r2' : 'drive',
    ...(failureCode ? { failureCode } : {}),
    ...(ended ? { ended } : {}),
    request: {
      operationId: job.operationId,
      toolId: 'restitch',
      options: {
        ...job.options,
        ...(r2 && Array.isArray(job.options.screens)
          ? { screens: spaceScreens(job.options.screens, endpoints.transferUrl) }
          : {}),
        prepared: usablePrep(
          prepared.ok ? prepared.value : null,
          typeof job.videoDriveVersion === 'string' ? job.videoDriveVersion : null
        )
      },
      sourceGrant,
      finalizeGrant,
      ...endpoints
    }
  };
}
export interface RecoveryWorkerOptions {
  screenRefusals?: (
    teamId: string
  ) => Promise<
    Array<{ settingsRevision: string; slot: 'start' | 'end'; materialId: string; checksum: string }>
  >;
  environment: AppEnvironment;
  currentActorId: () => string | null;
  allowed?: () => boolean;
  journal: RecoveryJournal;
  process: Pick<TeamProcessBridge, 'process' | 'cancel' | 'busy'>;
  catalogVariants?: {
    nativeInstanceId: string;
    enabled?: () => boolean;
    process?: Pick<TeamProcessBridge, 'process' | 'cancel'>;
    protectedProcess?: Parameters<typeof runCatalogVariantRecovery>[0]['protectedProcess'];
  };
  /**
   * 057 T121: what makes an R2 space's pictures here (`r2-derivatives.ts`, under the power
   * governor). Absent, this Soty takes no picture job in the background.
   */
  spaceDerivatives?: {
    busy(): boolean;
    run(request: SpaceDerivativeRequest): Promise<unknown>;
  };
  secrets?: RecoverySecretStore;
  fetch?: typeof fetch;
  now?: () => number;
  record?: (code: string, props: Record<string, string | number | boolean>) => void;
  /**
   * Told the moment a claimed set begins: whoever keeps the computer awake during work must
   * not wait out its own poll (a set claimed in a dark wake has seconds before the next sleep).
   */
  onWorkStarted?: () => void;
  /**
   * True while this computer is in a dark wake (power/dark-wake.ts): nothing new is claimed then,
   * because the system sleeps again within seconds and the run would be abandoned on the server.
   * Absent, or failing, means awake.
   */
  darkWake?: () => Promise<boolean>;
}
/** One persisted claim per delegation; all media runs through the existing bridge/governor. */
/** How long a credential the server refused waits before the worker asks the server again. */
export const REJECTED_REASK_MS = 3_600_000;
/**
 * The server answers one probe a minute per delegation (RATE_LIMITED otherwise). A report of
 * this computer's state never takes the turn of the probe that resumes the work.
 */
export const PROBE_GAP_MS = 61_000;
/**
 * 057 T121: picture jobs of an R2 space taken after one claim found no other work, one after
 * another — the next claim comes back in `claimMs` for the rest, so a folder of HEVC clips is
 * worked through without this computer doing nothing else for long.
 */
export const SPACE_DERIVATIVES_PER_IDLE_CLAIM = 5;
/**
 * How soon a tick that met a dark wake looks again. Timers stand still while the Mac sleeps, so
 * this fires within seconds of the full wake; inside the dark wake it is a cheap `ioreg` read.
 */
export const DARK_WAKE_RECHECK_MS = 5_000;
/** One journal line per dark-wake spell per delegation, not one per recheck. */
const DARK_WAKE_RECORD_GAP_MS = 600_000;
/**
 * Drive refused this video's output for a reason no retry of the same work changes: the storage
 * is full, the connection needs renewing (072). The variant was already closed with that code;
 * the worker stops asking for more work for a while instead of rebuilding videos Drive will
 * refuse again, says so to the server, and offers «Спробувати ще раз» as for any pause.
 */
const DRIVE_TERMINAL_PAUSE_MS: Readonly<Record<string, number>> = {
  NEEDS_REAUTH: RECOVERY_BUDGET.episodeBackoffMaxMs,
  DRIVE_STORAGE_FULL: REJECTED_REASK_MS
};
type LocalState = { stage: 'blocked'; reason: string; code: string } | { stage: 'clear' };
/**
 * The server says this person may not work in the space now (their rights changed). It is asked
 * again at this pace, and the work goes on by itself once they may (CORE.md, row 13).
 */
export const PERMISSION_REASK_MS = 15 * 60_000;
/**
 * How long a sign-out may take before the person counts as staying: a sign-out that failed
 * half-way leaves them signed in, and their work goes on.
 */
const LEAVING_MS = 60_000;
/**
 * One setup keeps its ticket through lost replies, but not for ever: a ticket whose permission
 * was withdrawn before this computer confirmed it is refused every time, and the space stayed
 * «pending» for good. A little over the server's fifteen minutes, after which a permission
 * nobody used gives way to a new ticket (20261226870000).
 */
const TICKET_MAX_AGE_MS = 16 * 60_000;
/** How long a renewal waits for the replaced credential's request in flight to end. */
const RENEWAL_SETTLE_MS = 5_000;
/** The longest pause a gateway's own Retry-After may ask for. */
const GATEWAY_PAUSE_MAX_MS = 10 * 60_000;
/** The longest pause after the same set of variations was refused again and again. */
const SET_REFUSAL_PAUSE_MAX_MS = 10 * 60_000;
/**
 * A delegation this close to its end is renewed by the next open page while it still works: the
 * old one is withdrawn only after the new one is stored (CORE.md, row 10).
 */
export const RENEW_BEFORE_MS = 5 * 24 * 60 * 60_000;
/** A journal the disk would not give (an antivirus, a busy volume) is read again, never dropped. */
const JOURNAL_RETRY_MS: readonly number[] = [1_000, 2_000, 5_000, 15_000, 60_000];
/** Refusals of one set of variations: the space goes on with its next work (CORE.md, row 21). */
const SET_REFUSALS: readonly string[] = [
  'INVALID_INPUT',
  'INVALID_RESPONSE',
  'AGENT_UPDATE_REQUIRED',
  'PERMISSION_DENIED',
  'NOT_FOUND',
  'SOURCE_CHANGED',
  'WRONG_STATE'
];
/** Blocks only a new setup ends: the server refused the credential, or its handle is gone. */
const LOST_CREDENTIAL_CODES: readonly string[] = ['AUTH_REQUIRED', RECOVERY_SECRET_LOST];

export class TeamRecoveryWorker {
  #variantControllers = new Map<string, AbortController>();
  #variantStates = new Map<
    string,
    { setId: string; ready: number; total: number; state: 'running' | 'ready' | 'unknown' }
  >();
  #registrations: RecoveryRegistration[] = [];
  #checkpoints: RecoveryCheckpoint[] = [];
  #enrollments = new Map<string, RecoveryEnrollment>();
  #expiredCredentials = new Set<string>();
  // Credentials the server refused while this process runs (AUTH_REQUIRED). The space is not
  // parked until a restart any more (incident 2026-11-22: two spaces sat «Готуємо відео…» for
  // two days after the server healed): the page may set it up again at once, and the worker
  // asks the server itself once an hour.
  #rejectedCredentials = new Set<string>();
  #redeeming = new Set<{ teamId: string; cancelled?: boolean }>();
  #timers = new Map<string, ReturnType<typeof setTimeout>>();
  #running = new Map<string, Promise<void>>();
  #paused = new Set<string>();
  #episodes = new Map<string, number[]>();
  #retryNotBefore = new Map<string, number>();
  #serverRetryNotBefore = new Map<string, number>();
  #retirements = new Map<string, Promise<void>>();
  #retirementStages = new Map<string, string>();
  #settingUp = 0;
  #identityWaits = new Set<string>();
  #closed = false;
  #updatePaused = false;
  #loaded = false;
  /**
   * Who signed in or out while the journal could not be read yet. The withdrawals it asks for
   * are made once the registrations are known; until then nothing may be written over them.
   */
  #actorsBeforeLoad: Array<string | null> = [];
  /**
   * Who is signing out right now. They stay the current actor until every consumer has let go;
   * a page open in that moment must not set their space up again.
   */
  #leaving: { actorId: string; until: number } | null = null;
  #loadRetry: ReturnType<typeof setTimeout> | null = null;
  #loadFailures = 0;
  /** Delegations near their end: they work, and the next open page renews them (row 10). */
  #renewSoon = new Set<string>();
  /** The set last refused for each delegation, and how many times in a row. */
  #setRefusals = new Map<string, { setId: string; count: number }>();
  #installation: string = randomUUID();
  #emptyClaimRecordedAt = new Map<string, number>();
  #darkWakeRecordedAt = new Map<string, number>();
  #failures = new Map<string, { count: number; since: number }>();
  /**
   * Waits for Soty's own server, per delegation: how many times in a row it did not answer,
   * since when, and which attempt saw it last. Not the retry budget — see BACKEND_UNREACHABLE.
   */
  #outages = new Map<string, { count: number; since: number; attempt: number }>();
  /** Counts answers of the server and attempts of the worker; clocks may stand still in a suspend. */
  #backendAnswers = 0;
  #attempts = 0;
  /** Probe spacing survives a restart and includes request latency and Retry-After. */
  #probeNotBefore = new Map<string, number>();
  #rateLimitActions = new Map<string, NonNullable<RecoveryCheckpoint['rateLimitAction']>>();
  /** The latest time this worker has seen: an earlier one means the clock was set back. */
  #clock = 0;
  /** Each delegation's last claim: when, and under which request id (none: it was refused). */
  #claims = new Map<string, { at: number; requestId: string }>();
  /** The computer's own share of the server's rolling minute, one queue for all its spaces. */
  readonly #claimTurns: RequestTurns;
  readonly #probeTurns: RequestTurns;
  /** 072: the blocked code the server holds for each delegation, as this computer reported it. */
  #reportedBlocks = new Map<string, string>();
  readonly #secrets: RecoverySecretStore;
  readonly #fetch: typeof fetch;
  readonly #now: () => number;
  constructor(readonly options: RecoveryWorkerOptions) {
    // Catalog variant recovery shipped to production in 1.4.1; what still has to
    // hold is the identity of the native instance the claims are bound to.
    if (options.catalogVariants && !UUID.test(options.catalogVariants.nativeInstanceId))
      throw new Error('INVALID_INPUT');
    this.#secrets = options.secrets ?? platformRecoverySecrets;
    this.#fetch = options.fetch ?? fetch;
    this.#now = options.now ?? Date.now;
    this.#claimTurns = new RequestTurns(
      RECOVERY_BUDGET.installationClaimsPerMinute,
      PROBE_GAP_MS,
      this.#now
    );
    this.#probeTurns = new RequestTurns(
      RECOVERY_BUDGET.installationProbesPerMinute,
      PROBE_GAP_MS,
      this.#now
    );
  }
  async load() {
    let saved: Awaited<ReturnType<RecoveryJournal['load']>>;
    try {
      saved = await this.options.journal.load();
    } catch (error) {
      if (error instanceof Error && error.message === 'INVALID_RESPONSE') {
        // Damaged beyond reading: set aside, and the next open page sets every space up again
        // by itself. It used to leave the computer «blocked», which no page would set up.
        await this.options.journal.quarantine().catch(() => undefined);
        this.#loaded = true;
      } else {
        // The disk did not answer; what is on it is still good. Read it again in a moment.
        this.#retryLoad();
      }
      throw error;
    }
    this.#loadFailures = 0;
    this.#registrations = saved.registrations.flatMap(r => {
      try {
        return [{ ...r, endpoint: recoveryEndpoint(r.endpoint, this.options.environment) }];
      } catch {
        // One record of another environment must not stop the other spaces.
        return [];
      }
    });
    // A verdict an older build parked as "needs setup" is re-asked once by this one
    // (owner QA on next, 2026-11-17): a single transient server failure answered as
    // INVALID_RESPONSE used to leave a space's background work blocked for good, with
    // «немає дозволу» on every page, even across restarts. A verdict that still holds
    // is recorded again after one request; one that does not resumes on its own.
    this.#checkpoints = saved.checkpoints.map(checkpoint =>
      checkpoint.stage === 'blocked' &&
      checkpoint.reason === 'needs_agent_setup' &&
      !LOST_CREDENTIAL_CODES.includes(checkpoint.blockCode ?? '')
        ? { ...checkpoint, reason: 'retry_exhausted' }
        : checkpoint
    );
    for (const checkpoint of this.#checkpoints) {
      // A credential known to be lost is still lost after a restart: the page may renew it at
      // once instead of waiting for this worker's next hourly question.
      if (
        checkpoint.stage === 'blocked' &&
        checkpoint.reason === 'needs_agent_setup' &&
        LOST_CREDENTIAL_CODES.includes(checkpoint.blockCode ?? '')
      )
        this.#rejectedCredentials.add(checkpoint.delegationId);
      if (checkpoint.retryEpisodes)
        this.#episodes.set(checkpoint.delegationId, checkpoint.retryEpisodes);
      if (checkpoint.retryAttempt !== undefined && checkpoint.retrySince !== undefined)
        this.#failures.set(checkpoint.delegationId, {
          count: checkpoint.retryAttempt,
          since: checkpoint.retrySince
        });
      if (checkpoint.retryNotBefore)
        this.#retryNotBefore.set(checkpoint.delegationId, checkpoint.retryNotBefore);
      if (checkpoint.serverRetryNotBefore !== undefined)
        this.#serverRetryNotBefore.set(checkpoint.delegationId, checkpoint.serverRetryNotBefore);
      if (checkpoint.probeNotBefore !== undefined) {
        this.#probeNotBefore.set(checkpoint.delegationId, checkpoint.probeNotBefore);
        this.#probeTurns.seed(checkpoint.probeNotBefore - PROBE_GAP_MS);
      }
      if (checkpoint.claimedAt !== undefined) {
        this.#claims.set(checkpoint.delegationId, {
          at: checkpoint.claimedAt,
          requestId: checkpoint.requestId
        });
        this.#claimTurns.seed(checkpoint.claimedAt);
        // Only the last claim is kept. The one before it, if this minute holds one, was at
        // least this much earlier.
        this.#claimTurns.seed(checkpoint.claimedAt - CLAIM_MIN_GAP_MS);
      }
      if (checkpoint.rateLimitAction)
        this.#rateLimitActions.set(checkpoint.delegationId, checkpoint.rateLimitAction);
      if (checkpoint.reportedBlock)
        this.#reportedBlocks.set(checkpoint.delegationId, checkpoint.reportedBlock);
    }
    // Written in the future: the clock was set back while the agent did not run.
    this.#followClock(
      Math.max(
        0,
        ...saved.checkpoints.map(item => Date.parse(item.updatedAt) || 0),
        ...saved.checkpoints.map(item => item.claimedAt ?? 0)
      )
    );
    for (const metadata of saved.enrollments ?? []) {
      let endpoint: string;
      try {
        endpoint = recoveryEndpoint(metadata.endpoint, this.options.environment);
      } catch {
        continue;
      }
      // A pending setup whose ticket is gone or does not match is dropped, never fatal: one
      // used to fail the whole load, and with it every space's background work on this
      // computer stayed off until the journal was removed by hand.
      const secret =
        metadata.account === this.#enrollmentAccount(metadata.id, endpoint)
          ? // A key store that does not answer costs this one unfinished setup, which the page
            // starts again; it used to end the whole load, and every space with it.
            await this.#readHandle(metadata.account).catch(() => null)
          : null;
      const challengeId = secret?.active?.challengeId;
      if (
        !secret ||
        secret.rotationId !== metadata.id ||
        secret.claim !== null ||
        secret.claimExpiresAt !== null ||
        (challengeId !== undefined && (typeof challengeId !== 'string' || !UUID.test(challengeId)))
      ) {
        // Dropped without parking the computer as «blocked» (production 2026-11-27): in the
        // automatic mode nothing but the page's setup clears that, and the page never sets up a
        // blocked computer — 23 refused setups left as many stale tickets, and after the next
        // restart the space stayed without background work until the journal was removed by
        // hand. A delegation the server may have issued for it is refused by name, not hidden.
        if (secret) await this.#secrets.delete(metadata.account).catch(() => undefined);
        continue;
      }
      this.#enrollments.set(metadata.id, {
        ...metadata,
        endpoint,
        ticket: secret.refresh,
        until: Date.parse(secret.expiresAt),
        createdAt:
          metadata.createdAt ?? Date.parse(secret.expiresAt) - RECOVERY_BUDGET.enrollmentMs,
        ...(typeof challengeId === 'string' ? { challengeId } : {})
      });
    }
    this.#installation =
      this.#registrations[0]?.installationId ??
      saved.enrollments?.[0]?.installationId ??
      this.#installation;
    this.#loaded = true;
    if (this.#closed) return;
    for (const actorId of this.#actorsBeforeLoad.splice(0)) {
      // A write that fails here is made again by the withdrawal itself.
      await this.#cancelSetups().catch(() => undefined);
      for (const r of this.#registrations.filter(r => r.actorId !== actorId || !r.actorId))
        await this.#markRetiring(r).catch(() => undefined);
    }
    for (const registration of this.#registrations) this.#schedule(registration, 0);
  }
  #retryLoad() {
    if (this.#closed || this.#loadRetry) return;
    const delay = JOURNAL_RETRY_MS[Math.min(this.#loadFailures, JOURNAL_RETRY_MS.length - 1)]!;
    this.#loadFailures += 1;
    this.#loadRetry = setTimeout(() => {
      this.#loadRetry = null;
      if (this.#closed || this.#loaded) return;
      void this.load().then(
        () =>
          this.options.record?.('recovery_state', { stage: 'resumed', reason: 'journal_readable' }),
        () => undefined
      );
    }, delay);
    this.#loadRetry.unref();
  }
  get installationId(): string {
    return this.#installation;
  }
  begin(teamId: string, endpoint: string) {
    const actorId = this.options.currentActorId();
    const now = this.#now();
    for (const [key, item] of this.#enrollments)
      if (item.until <= now && (!item.account || item.confirmedDelegationId))
        this.#enrollments.delete(key);
      // A ticket past the server's guard is of no use to any space, and it takes a place.
      else if (!this.#redeeming.has(item) && item.createdAt + TICKET_MAX_AGE_MS <= now)
        this.#dropTicket(key, item);
    const normalizedEndpoint = recoveryEndpoint(endpoint, this.options.environment);
    // The native app owns setup across browser tabs. All callers receive the
    // same ticket until it expires; a second delegate cannot retire the first.
    const pending = [...this.#enrollments].find(
      ([, item]) =>
        !item.cancelled &&
        item.actorId === actorId &&
        item.teamId === teamId &&
        item.endpoint === normalizedEndpoint
    );
    if (pending) {
      if (pending[1].until <= now) {
        pending[1].until = now + RECOVERY_BUDGET.enrollmentMs;
        pending[1].challengeId = undefined;
        pending[1].confirmation = undefined;
      }
      return this.#enrollmentReceipt(pending[0], pending[1]);
    }
    // Spaces, not records: the space being set up again takes no second place of its own (its
    // registration is the one this setup replaces), nor does a setup just confirmed.
    const otherSpaces = new Set<string>();
    for (const row of this.#registrations) otherSpaces.add(row.teamId);
    for (const item of this.#enrollments.values()) otherSpaces.add(item.teamId);
    for (const item of this.#redeeming) otherSpaces.add(item.teamId);
    otherSpaces.delete(teamId);
    if (
      !this.#loaded ||
      !UUID.test(teamId) ||
      !actorId ||
      !UUID.test(actorId) ||
      this.#isLeaving(actorId) ||
      otherSpaces.size >= RECOVERY_MAX_SPACES
    )
      throw new Error('WRONG_STATE');
    const id = randomUUID();
    const ticket = randomBytes(32).toString('base64url');
    if (this.#enrollments.size >= RECOVERY_MAX_SPACES) throw new Error('RATE_LIMITED');
    this.#enrollments.set(id, {
      ticket,
      actorId,
      teamId,
      endpoint: normalizedEndpoint,
      installationId: this.#installation,
      until: now + RECOVERY_BUDGET.enrollmentMs,
      createdAt: now
    });
    return this.#enrollmentReceipt(id, this.#enrollments.get(id)!);
  }
  #dropTicket(id: string, { account, persistence }: RecoveryEnrollment) {
    this.#enrollments.get(id)!.cancelled = true;
    this.#enrollments.delete(id);
    if (account)
      void Promise.resolve(persistence)
        .catch(() => undefined)
        .then(() => this.#secrets.delete(account))
        .catch(() => undefined);
  }
  /**
   * A credential renewed ahead of time still works, and the server ends its work the moment the
   * new one is redeemed. It takes no new work from the start of the renewal to its end.
   */
  #renewalHoldMs(r: RecoveryRegistration): number {
    let until = 0;
    for (const item of this.#enrollments.values())
      if (item.renewalDelegationId === r.delegationId && !item.cancelled)
        until = Math.max(until, item.holdOldUntil ?? 0);
    return Math.max(0, until - this.#now());
  }
  /** Before the redeem: nothing the old credential does may still be going on. */
  async #settleBeforeRenewal(enrollment: RecoveryEnrollment, id: string) {
    enrollment.holdOldUntil = this.#now() + RECOVERY_BUDGET.enrollmentMs;
    const running = this.#running.get(id);
    if (running) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        running.catch(() => undefined),
        new Promise<void>(resolve => {
          timer = setTimeout(resolve, RENEWAL_SETTLE_MS);
        })
      ]);
      clearTimeout(timer);
    }
    const stage = this.#checkpoints.find(c => c.delegationId === id)?.stage;
    // It took a job meanwhile. The page asks again by itself once that job is done.
    if (this.#running.has(id) || (stage && ['claiming', 'accepted', 'running'].includes(stage)))
      throw new Error('WRONG_STATE');
  }
  #enrollmentReceipt(id: string, enrollment: RecoveryEnrollment) {
    return {
      enrollmentId: id,
      installationId: enrollment.installationId,
      ticketDigest: createHash('sha256').update(enrollment.ticket).digest('hex'),
      ...(enrollment.renewalDelegationId
        ? { renewalDelegationId: enrollment.renewalDelegationId }
        : {})
    };
  }
  async beginAutomatic(teamId: string, endpoint: string, actorId: string) {
    if (!UUID.test(actorId) || actorId !== this.options.currentActorId())
      throw new Error('PERMISSION_DENIED');
    const status = this.status(teamId);
    if (status.automaticSetup === 'ready')
      return { enabled: true as const, installationId: status.installationId };
    if (!['eligible', 'pending'].includes(status.automaticSetup))
      throw new Error('PERMISSION_DENIED');
    const receipt = this.begin(teamId, endpoint);
    const enrollment = this.#enrollments.get(receipt.enrollmentId)!;
    // A credential the server refused is renewed by name like an expired one (production
    // 2026-11-27): set up as a new delegation, the server refused it for as long as the refused
    // one stayed live — up to 30 days of «AUTH_REQUIRED» on every page, background work dead.
    enrollment.renewalDelegationId ??= this.#registrations.find(
      r =>
        r.teamId === teamId &&
        r.actorId === actorId &&
        (r.revoking ||
          this.#expiredCredentials.has(r.delegationId) ||
          this.#rejectedCredentials.has(r.delegationId) ||
          this.#renewSoon.has(r.delegationId))
    )?.delegationId;
    if (enrollment.renewalDelegationId && this.#renewSoon.has(enrollment.renewalDelegationId))
      enrollment.holdOldUntil = enrollment.until;
    enrollment.account ??= this.#enrollmentAccount(receipt.enrollmentId, enrollment.endpoint);
    enrollment.persistence ??= this.#persistEnrollment(receipt.enrollmentId, enrollment).finally(
      () => {
        enrollment.persistence = undefined;
      }
    );
    await enrollment.persistence;
    if (enrollment.cancelled || actorId !== this.options.currentActorId())
      throw new Error('PERMISSION_DENIED');
    return this.#enrollmentReceipt(receipt.enrollmentId, enrollment);
  }
  #enrollmentAccount(id: string, endpoint: string) {
    return (
      'soty-recovery-enrollment-' +
      createHash('sha256')
        .update(this.options.environment + '|' + endpoint + '|' + id)
        .digest('hex')
    );
  }
  async #persistEnrollment(id: string, enrollment: RecoveryEnrollment) {
    if (!enrollment.account) return;
    await this.#secrets.write(enrollment.account, {
      refresh: enrollment.ticket,
      expiresAt: new Date(enrollment.until).toISOString(),
      rotationId: id,
      claim: null,
      claimExpiresAt: null,
      active: enrollment.challengeId ? { challengeId: enrollment.challengeId } : null
    });
    await this.#save();
  }
  async enroll(enrollmentId: string, challengeId: string) {
    const enrollment = this.#enrollments.get(enrollmentId);
    if (!enrollment || enrollment.until <= this.#now() || !UUID.test(challengeId))
      throw new Error('EXPIRED');
    if (enrollment.cancelled || enrollment.actorId !== this.options.currentActorId())
      throw new Error('PERMISSION_DENIED');
    if (enrollment.challengeId && enrollment.challengeId !== challengeId)
      throw new Error('INVALID_INPUT');
    enrollment.challengeId = challengeId;
    enrollment.confirmation ??= this.#confirmEnrollment(enrollment, challengeId).catch(error => {
      // A lost transport reply reuses this ticket/challenge. The server stores
      // the exact redeemed response; no new credentials or job are guessed.
      enrollment.confirmation = undefined;
      throw error;
    });
    const result = await enrollment.confirmation;
    if (
      enrollment.cancelled ||
      enrollment.actorId !== this.options.currentActorId() ||
      !this.#registrations.some(
        row => row.delegationId === enrollment.confirmedDelegationId && this.#isCurrent(row)
      )
    )
      throw new Error('PERMISSION_DENIED');
    return result;
  }
  async #confirmEnrollment(
    enrollment: RecoveryEnrollment,
    challengeId: string
  ): Promise<{ enabled: true; installationId: string }> {
    this.#settingUp += 1;
    this.#redeeming.add(enrollment);
    try {
      const id = [...this.#enrollments].find(([, item]) => item === enrollment)?.[0];
      if (id && enrollment.account) await this.#persistEnrollment(id, enrollment);
      if (enrollment.cancelled || enrollment.actorId !== this.options.currentActorId())
        throw new Error('PERMISSION_DENIED');
      const replaced = enrollment.renewalDelegationId;
      if (replaced && this.#renewSoon.has(replaced)) {
        await this.#settleBeforeRenewal(enrollment, replaced);
        if (enrollment.cancelled || enrollment.actorId !== this.options.currentActorId())
          throw new Error('PERMISSION_DENIED');
      }
      const response = await this.#call(enrollment.endpoint, 'redeem', enrollment.ticket, {
        challengeId
      });
      const delegationId = text(response.delegationId);
      const refresh = text(response.refresh);
      const expiresAt = text(response.expiresAt);
      if (
        !UUID.test(delegationId) ||
        !TOKEN.test(refresh) ||
        !Number.isFinite(Date.parse(expiresAt)) ||
        response.teamId !== enrollment.teamId ||
        response.installationId !== enrollment.installationId
      )
        throw new Error('INVALID_RESPONSE');
      const account =
        'soty-recovery-' +
        createHash('sha256')
          .update(
            this.options.environment +
              '|' +
              enrollment.endpoint +
              '|' +
              enrollment.teamId +
              '|' +
              delegationId
          )
          .digest('hex');
      // A legacy/malformed actor field must deny setup without losing a valid
      // refresh handle needed to retire the delegation the server just issued.
      const actorId = typeof response.actorId === 'string' ? response.actorId : '';
      const matches = () =>
        !enrollment.cancelled &&
        UUID.test(actorId) &&
        actorId === enrollment.actorId &&
        actorId === this.options.currentActorId();
      const registration: RecoveryRegistration = this.#registrations.find(
        row => row.delegationId === delegationId
      ) ?? {
        ...(UUID.test(actorId) ? { actorId } : {}),
        ...(!matches() ? { revoking: true } : {}),
        teamId: enrollment.teamId,
        installationId: enrollment.installationId,
        endpoint: enrollment.endpoint,
        delegationId,
        account
      };
      // A lost metadata save/redeem reply can replay the original refresh after
      // rotation. Never replace a durable claim or refresh with that old receipt.
      const existingSecrets = await this.#readHandle(account);
      if (!existingSecrets)
        await this.#secrets.write(account, {
          refresh,
          expiresAt,
          rotationId: randomUUID(),
          claim: null,
          claimExpiresAt: null,
          active: null
        });
      if (!matches()) registration.revoking = true;
      // First the new credential, then the old one's withdrawal, never the other way round: an
      // interruption between them leaves two working ones, and it used to leave none.
      if (!this.#registrations.includes(registration)) this.#registrations.unshift(registration);
      try {
        await this.#save();
      } catch (error) {
        // The credential is in the key store and works already; its record is written by the
        // next save. Left unscheduled, the space read as «ready» and nothing ever ran.
        if (matches() && this.#isCurrent(registration))
          for (const row of this.#registrations.filter(row => row.teamId === enrollment.teamId))
            this.#schedule(row, 0);
        throw error;
      }
      if (!matches() || !this.#isCurrent(registration)) {
        await this.#retire(registration).catch(() => this.#schedule(registration, 0));
        const failure = !Object.hasOwn(response, 'actorId')
          ? 'AGENT_UPDATE_REQUIRED'
          : !UUID.test(actorId)
            ? 'INVALID_RESPONSE'
            : 'PERMISSION_DENIED';
        throw new Error(failure);
      }
      enrollment.confirmedDelegationId = registration.delegationId;
      for (const old of this.#registrations.filter(
        r => r.teamId === enrollment.teamId && r !== registration
      ))
        // Its own schedule finishes a withdrawal that could not finish now; the space already
        // works with the new credential.
        await this.#removeRegistration(old).catch(() => this.#schedule(old, 0));
      if (!matches()) throw new Error('PERMISSION_DENIED');
      if (!this.#running.has(registration.delegationId)) this.#schedule(registration, 0);
      await this.#save();
      if (enrollment.account) {
        await this.#secrets.delete(enrollment.account);
        enrollment.account = undefined;
      }
      return { enabled: true, installationId: registration.installationId };
    } finally {
      this.#settingUp -= 1;
      this.#redeeming.delete(enrollment);
      // Confirmed or not, the old credential is held no longer: a renewal that failed leaves it
      // working (CORE.md, R4).
      if (enrollment.holdOldUntil) {
        enrollment.holdOldUntil = 0;
        for (const row of this.#registrations)
          if (row.delegationId === enrollment.renewalDelegationId && this.#isCurrent(row))
            this.#schedule(row, 0);
      }
    }
  }
  status(teamId: string) {
    const registration =
      this.#registrations.find(r => r.teamId === teamId && this.#isCurrent(r)) ??
      this.#registrations.find(r => r.teamId === teamId);
    const checkpoint = this.#checkpoints.find(c => c.delegationId === registration?.delegationId);
    const pending = [...this.#enrollments.values()].some(
      item =>
        item.teamId === teamId &&
        item.actorId === this.options.currentActorId() &&
        !item.cancelled &&
        !item.confirmedDelegationId &&
        (item.until > this.#now() || !!item.account)
    );
    const delegation = registration?.delegationId ?? '';
    // «blocked» is only what a page cannot help: nobody is signed in here, or this process has
    // not read its journal yet or is closing. Every lost permission is «eligible»: the page
    // renews it by itself (CORE.md, R3).
    const renewable =
      this.#expiredCredentials.has(delegation) ||
      (checkpoint?.reason === 'needs_agent_setup' && this.#rejectedCredentials.has(delegation)) ||
      // Renewed ahead of time only between jobs: the replaced credential stops its own work.
      (this.#renewSoon.has(delegation) &&
        checkpoint?.stage !== 'running' &&
        checkpoint?.stage !== 'claiming' &&
        checkpoint?.stage !== 'accepted' &&
        !this.#variantControllers.has(delegation));
    const retiring = !!registration && !this.#isCurrent(registration);
    const automaticSetup =
      !this.#loaded ||
      this.#closed ||
      !this.options.currentActorId() ||
      this.#isLeaving(this.options.currentActorId()) ||
      (this.options.allowed && !this.options.allowed())
        ? retiring
          ? 'retiring'
          : 'blocked'
        : registration && !retiring && !renewable
          ? // A setup left unfinished beside a working credential (the computer went down before
            // its record was cleared) is over: asked to finish it, the page never would.
            'ready'
          : pending
            ? 'pending'
            : // An old credential still being withdrawn (a busy key store, a server that does not
              // answer) does not hold the new one back: both may stand for a while (R4).
              'eligible';
    return {
      automaticSetup,
      enabled:
        !!registration &&
        !registration.revoking &&
        !!registration.actorId &&
        (this.options.currentActorId() === null || this.#isCurrent(registration)),
      ...(registration &&
      this.#isCurrent(registration) &&
      (this.#rateLimitActions.has(registration.delegationId) || checkpoint?.blockCode)
        ? {
            errorCode: this.#rateLimitActions.has(registration.delegationId)
              ? 'RATE_LIMITED'
              : checkpoint?.blockCode
          }
        : {}),
      installationId: registration?.installationId ?? this.#installation,
      state:
        registration && !this.#isCurrent(registration) ? 'blocked' : (checkpoint?.stage ?? 'idle'),
      reason:
        registration && !this.#isCurrent(registration)
          ? registration.actorId && this.options.currentActorId() !== null
            ? 'permission_revoked'
            : 'needs_agent_setup'
          : (checkpoint?.reason ?? null)
    };
  }
  async retry(teamId: string, flowId?: string) {
    const registration = this.#registrations.find(r => r.teamId === teamId && this.#isCurrent(r));
    const checkpoint = this.#checkpoints.find(c => c.delegationId === registration?.delegationId);
    if (
      !registration ||
      // checkpoint_unavailable is where an interrupted server claim leaves the
      // worker (a pending receipt or an uncertain transport); the person must be
      // able to retry it, not only toggle background work off and on.
      (checkpoint?.reason !== 'retry_exhausted' &&
        checkpoint?.reason !== 'checkpoint_unavailable') ||
      this.#running.has(registration.delegationId)
    )
      throw new Error('WRONG_STATE');
    this.options.record?.('recovery_state', {
      team_id: teamId,
      delegation_id: registration.delegationId,
      request_id: checkpoint.requestId,
      ...(flowId ? { flow_id: flowId } : {}),
      stage: 'retry_requested',
      reason: checkpoint.reason
    });
    const secrets = await this.#readHandle(registration.account);
    if (!secrets) {
      // «Відновити» cannot resume a space whose handle is gone; it is set up again instead.
      await this.#handleLost(registration, checkpoint.requestId);
      throw new Error('WRONG_STATE');
    }
    const active = secrets.active ? activeClaim(secrets.active, registration) : null;
    // Retry transport/registration only. Any potentially executed grant is settled,
    // never handed to the process bridge a second time.
    this.#episodes.delete(registration.delegationId);
    // Explicit retry may waive our cooldown, never a server Retry-After. A legacy
    // journal cannot distinguish the two, so conservatively retain its deadline.
    const serverDeadline =
      this.#serverRetryNotBefore.get(registration.delegationId) ??
      this.#retryNotBefore.get(registration.delegationId) ??
      0;
    this.#retryNotBefore.delete(registration.delegationId);
    if (serverDeadline > this.#now())
      this.#retryNotBefore.set(registration.delegationId, serverDeadline);
    this.#failures.delete(registration.delegationId);
    await this.#checkpoint(
      registration,
      checkpoint.requestId,
      active?.request.operationId ?? null,
      // An unreadable job is «running» too: that stage lets it go (#dropUnreadableJob).
      secrets.active ? 'running' : 'claiming'
    );
    this.#schedule(registration, 0);
    this.options.record?.('recovery_state', {
      team_id: teamId,
      delegation_id: registration.delegationId,
      request_id: checkpoint.requestId,
      ...(flowId ? { flow_id: flowId } : {}),
      stage: 'retry_accepted',
      reason: 'explicit_retry'
    });
    return { retrying: true };
  }
  async remove(teamId: string) {
    // What is registered is not known yet: «removed» would be untrue.
    if (!this.#loaded) throw new Error('AGENT_REQUIRED');
    await this.#cancelSetups(teamId);
    return this.#removeRegistrations(teamId);
  }
  async #cancelSetups(teamId?: string) {
    const canceled: RecoveryEnrollment[] = [];
    for (const [id, setup] of this.#enrollments) {
      if (teamId === undefined || setup.teamId === teamId) {
        setup.cancelled = true;
        canceled.push(setup);
        this.#enrollments.delete(id);
      }
    }
    for (const setup of this.#redeeming)
      if (teamId === undefined || setup.teamId === teamId) setup.cancelled = true;
    await this.#save();
    for (const setup of canceled) {
      await setup.persistence?.catch(() => undefined);
      if (setup.account) await this.#secrets.delete(setup.account);
    }
  }
  async #removeRegistrations(teamId: string) {
    const registrations = this.#registrations.filter(r => r.teamId === teamId);
    for (const r of registrations) await this.#markRetiring(r);
    for (const r of registrations) await this.#removeRegistration(r);
    return { disabled: true };
  }
  async #removeRegistration(r: RecoveryRegistration) {
    await this.#markRetiring(r);
    await this.#running.get(r.delegationId);
    // Asked for by a person (or by the setup that replaces it): now, not after the pause.
    await this.#retire(r, true);
  }
  /** Stop old ownership durably before the next native account becomes current. */
  async prepareActorChange(actorId: string | null) {
    const current = this.options.currentActorId();
    this.#leaving =
      current && current !== actorId ? { actorId: current, until: this.#now() + LEAVING_MS } : null;
    if (!this.#loaded) {
      this.#actorsBeforeLoad.push(actorId);
      return;
    }
    await this.#withdrawOthers(actorId);
  }
  async #withdrawOthers(actorId: string | null) {
    await this.#cancelSetups();
    for (const r of this.#registrations.filter(r => r.actorId !== actorId || !r.actorId)) {
      await this.#markRetiring(r);
      const running = this.#running.get(r.delegationId);
      if (running) void running.finally(() => this.#schedule(r, 0)).catch(() => undefined);
      else this.#schedule(r, 0);
    }
  }
  #isLeaving(actorId: string | null) {
    return !!actorId && this.#leaving?.actorId === actorId && this.#leaving.until > this.#now();
  }
  #isCurrent(r: RecoveryRegistration) {
    return (
      !r.revoking &&
      typeof r.actorId === 'string' &&
      UUID.test(r.actorId) &&
      r.actorId === this.options.currentActorId?.()
    );
  }
  async #inDarkWake(r: RecoveryRegistration): Promise<boolean> {
    const reading = this.options.darkWake;
    const dark = reading
      ? await reading().then(
          value => value === true,
          () => false
        )
      : false;
    if (!dark) return false;
    const last = this.#darkWakeRecordedAt.get(r.delegationId);
    if (last === undefined || this.#now() - last >= DARK_WAKE_RECORD_GAP_MS) {
      this.#darkWakeRecordedAt.set(r.delegationId, this.#now());
      this.options.record?.('recovery_dark_wake', {
        team_id: r.teamId,
        delegation_id: r.delegationId
      });
    }
    return true;
  }
  #recordRetirement(r: RecoveryRegistration, stage: RecoveryRetirementStage) {
    if (this.#retirementStages.get(r.delegationId) === stage) return;
    this.#retirementStages.set(r.delegationId, stage);
    this.options.record?.('recovery_retirement', { stage, delegation_id: r.delegationId });
  }
  async #markRetiring(r: RecoveryRegistration) {
    this.#variantControllers.get(r.delegationId)?.abort(new Error('PERMISSION_DENIED'));
    const newlyRetiring = !r.revoking;
    r.revoking = true;
    const timer = this.#timers.get(r.delegationId);
    if (timer) clearTimeout(timer);
    this.#timers.delete(r.delegationId);
    const checkpoint = this.#checkpoints.find(c => c.delegationId === r.delegationId);
    if (newlyRetiring && checkpoint?.operationId)
      this.options.process.cancel(checkpoint.operationId);
    const reason = r.actorId ? 'permission_revoked' : 'needs_agent_setup';
    if (checkpoint?.stage === 'blocked' && checkpoint.reason === reason) {
      // The checkpoint may predate actor retirement, or a prior save may have failed.
      // Memory equality is never evidence that the revoking marker reached disk.
      await this.#save();
      this.#recordRetirement(r, r.revocationConfirmed ? 'pending_local_cleanup' : 'pending_server');
      return;
    }
    await this.#checkpoint(
      r,
      checkpoint?.requestId ?? randomUUID(),
      checkpoint?.operationId ?? null,
      'blocked',
      reason
    );
    this.#recordRetirement(r, r.revocationConfirmed ? 'pending_local_cleanup' : 'pending_server');
  }
  /**
   * `asked`: a person withdrew the space («Налаштувати заново», switching background work off)
   * or a new setup replaces it. That does not wait out a pause the worker set itself — after a
   * refused key the pause is an hour, and the space stayed «retiring» that long, refusing the
   * very setup the person had just asked for (beta 2026-12-10). A pause the server asked for
   * (Retry-After) still holds.
   */
  #retire(r: RecoveryRegistration, asked = false): Promise<void> {
    const running = this.#retirements.get(r.delegationId);
    if (running && !asked) return running;
    // One withdrawal at a time; an asked one follows the one in flight, which may have only
    // put itself off.
    const task: Promise<void> = (
      running
        ? running.catch(() => undefined).then(() => this.#retireNow(r, true))
        : this.#retireNow(r, asked)
    ).finally(() => {
      if (this.#retirements.get(r.delegationId) === task) this.#retirements.delete(r.delegationId);
    });
    this.#retirements.set(r.delegationId, task);
    return task;
  }
  async #retireNow(r: RecoveryRegistration, asked: boolean) {
    if (!this.#registrations.includes(r)) return;
    this.#followClock();
    await this.#markRetiring(r);
    const floor =
      ((asked ? this.#serverRetryNotBefore : this.#retryNotBefore).get(r.delegationId) ?? 0) -
      this.#now();
    if (floor > 0) {
      this.#schedule(r, floor);
      return;
    }
    try {
      let serverUnknown = false;
      if (!r.revocationConfirmed) {
        const secrets = await this.#readHandle(r.account);
        // A handle the server no longer knows (production 2026-11-27: refused after a rotation,
        // then the page's sign-out withdrew its delegation) cannot withdraw anything either.
        // Retrying it hourly kept the space «retiring» for good, refusing every new setup.
        const refused = async (refresh: string) => {
          try {
            const value = await this.#call(r.endpoint, 'disconnect', refresh, {});
            if (value.revoked !== true) throw new Error('INVALID_RESPONSE');
            return false;
          } catch (error) {
            if (error instanceof RecoveryRequestError && error.message === 'AUTH_REQUIRED')
              return true;
            throw error;
          }
        };
        if (secrets && !(await refused(secrets.refresh))) {
          r.revocationConfirmed = true;
        } else {
          // Nothing here can speak for this delegation any more (its handle is missing or no
          // longer reads back). Whoever retires it withdraws it on the server — the page's
          // revoke, a new setup of this computer — or it expires. Keeping the registration
          // only parked the space as «retiring» for good, refusing every new setup of it.
          serverUnknown = true;
        }
      }
      // A previous acknowledgement write may have failed; commit it before deleting the handle.
      await this.#save();
      this.#recordRetirement(r, serverUnknown ? 'server_unknown' : 'server_confirmed');
      await this.#secrets.delete(r.account);
      this.#registrations = this.#registrations.filter(row => row !== r);
      this.#emptyClaimRecordedAt.delete(r.delegationId);
      this.#darkWakeRecordedAt.delete(r.delegationId);
      this.#episodes.delete(r.delegationId);
      this.#retryNotBefore.delete(r.delegationId);
      this.#serverRetryNotBefore.delete(r.delegationId);
      this.#failures.delete(r.delegationId);
      this.#probeNotBefore.delete(r.delegationId);
      this.#claims.delete(r.delegationId);
      this.#claimTurns.forget(r.delegationId);
      this.#probeTurns.forget(r.delegationId);
      this.#rateLimitActions.delete(r.delegationId);
      this.#reportedBlocks.delete(r.delegationId);
      this.#paused.delete(r.delegationId);
      this.#identityWaits.delete(r.delegationId);
      this.#renewSoon.delete(r.delegationId);
      this.#expiredCredentials.delete(r.delegationId);
      this.#rejectedCredentials.delete(r.delegationId);
      this.#checkpoints = this.#checkpoints.filter(c => c.delegationId !== r.delegationId);
      await this.#save();
      this.#recordRetirement(r, 'local_complete');
      this.#retirementStages.delete(r.delegationId);
    } catch (error) {
      this.#recordRetirement(r, r.revocationConfirmed ? 'pending_local_cleanup' : 'pending_server');
      const serverFloor = error instanceof RecoveryRequestError ? error.retryAfterMs : 0;
      const delay = Math.max(RECOVERY_BUDGET.probeMs, serverFloor);
      this.#retryNotBefore.set(r.delegationId, this.#now() + delay);
      if (serverFloor > 0)
        this.#serverRetryNotBefore.set(r.delegationId, this.#now() + serverFloor);
      await this.#save();
      this.#schedule(r, delay);
    }
  }
  async #checkIdentity(r: RecoveryRegistration) {
    if (this.#closed || !this.#registrations.includes(r)) return false;
    if (!r.revoking && r.actorId && this.options.currentActorId() === null) {
      if (!this.#identityWaits.has(r.delegationId)) {
        this.#identityWaits.add(r.delegationId);
        this.options.record?.('recovery_state', {
          stage: 'blocked',
          reason: 'needs_agent_setup',
          delegation_id: r.delegationId
        });
      }
      this.#schedule(r, RECOVERY_BUDGET.probeMs);
      return false;
    }
    if (this.#isCurrent(r)) {
      this.#identityWaits.delete(r.delegationId);
      return true;
    }
    await this.#retire(r);
    return false;
  }
  catalogVariantStatus() {
    return this.#registrations
      .filter(r => this.#isCurrent(r))
      .flatMap(r => {
        const state = this.#variantStates.get(r.delegationId);
        return state ? [{ teamId: r.teamId, ...state }] : [];
      });
  }
  async idle() {
    await Promise.allSettled(this.#running.values());
  }
  pauseForUpdate(): () => void {
    this.#updatePaused = true;
    for (const timer of this.#timers.values()) clearTimeout(timer);
    this.#timers.clear();
    return () => {
      this.#updatePaused = false;
      for (const r of this.#registrations) this.#schedule(r, 0);
    };
  }
  /** Whether an update hold keeps a tick from asking the server for work it does not hold yet. */
  #heldFromNewWork(secrets: RecoverySecrets) {
    return this.#updatePaused && !secrets.active;
  }
  /**
   * A claimed set is being worked on right now. Not `busyForUpdate`: asking the server for
   * work every thirty seconds is not work, and must not keep a computer awake for good.
   */
  working(): boolean {
    for (const delegationId of this.#variantControllers.keys())
      if (this.#variantStates.get(delegationId)?.state === 'running') return true;
    return false;
  }
  busyForUpdate() {
    return (
      this.#running.size > 0 ||
      this.#settingUp > 0 ||
      this.#redeeming.size > 0 ||
      this.#retirements.size > 0
    );
  }
  async flushForUpdate() {
    // A computer that needs setting up again has nothing in flight; refusing the update kept
    // it on the build that could not recover (the same lesson as a blocked space, 2026-11-17).
    if (!this.#loaded) throw new Error('APP_UPDATE_BUSY');
    await this.idle();
    await Promise.all(this.#retirements.values());
    // A blocked space has nothing in flight: its checkpoint is durable and resumes after
    // a restart, which is what replacing the app is. Refusing it made one blocked space
    // refuse every app update — including the one that would unblock it (next QA,
    // 2026-11-17). A claim waiting out a transient failure has nothing in flight either:
    // the next process asks again under the same request id. Only work the server has
    // handed this computer (accepted, running) holds the update.
    if (this.#checkpoints.some(c => c.stage === 'accepted' || c.stage === 'running'))
      throw new Error('APP_UPDATE_BUSY');
    await this.#save();
    await this.options.journal.flushForUpdate();
  }
  async shutdown() {
    this.#closed = true;
    for (const controller of this.#variantControllers.values())
      controller.abort(new Error('PROCESS_RESULT_UNCERTAIN'));
    if (this.#loadRetry) clearTimeout(this.#loadRetry);
    this.#loadRetry = null;
    for (const timer of this.#timers.values()) clearTimeout(timer);
    this.#timers.clear();
    for (const checkpoint of this.#checkpoints)
      if (checkpoint.stage === 'running' && checkpoint.operationId)
        this.options.process.cancel(checkpoint.operationId);
    await Promise.allSettled(this.#running.values());
    await this.#save();
  }
  #save(): Promise<void> {
    // Nothing was read yet: what is in memory is not what this computer has, and writing it
    // would leave every space without its permission.
    if (!this.#loaded) return Promise.resolve();
    this.#checkpoints = this.#checkpoints.map(checkpoint => {
      const value = { ...checkpoint };
      delete value.retryEpisodes;
      delete value.retryNotBefore;
      delete value.serverRetryNotBefore;
      delete value.retryAttempt;
      delete value.retrySince;
      delete value.reportedBlock;
      delete value.probeNotBefore;
      delete value.rateLimitAction;
      delete value.claimedAt;
      const claimed = this.#claims.get(checkpoint.delegationId);
      const failure = this.#failures.get(checkpoint.delegationId);
      const reported = this.#reportedBlocks.get(checkpoint.delegationId);
      return {
        ...value,
        ...(this.#episodes.has(checkpoint.delegationId)
          ? { retryEpisodes: this.#episodes.get(checkpoint.delegationId) }
          : {}),
        ...(this.#retryNotBefore.has(checkpoint.delegationId)
          ? { retryNotBefore: this.#retryNotBefore.get(checkpoint.delegationId) }
          : {}),
        ...(this.#serverRetryNotBefore.has(checkpoint.delegationId)
          ? { serverRetryNotBefore: this.#serverRetryNotBefore.get(checkpoint.delegationId) }
          : {}),
        ...(failure ? { retryAttempt: failure.count, retrySince: failure.since } : {}),
        ...(reported ? { reportedBlock: reported } : {}),
        ...(claimed ? { claimedAt: claimed.at } : {}),
        ...(this.#probeNotBefore.has(checkpoint.delegationId)
          ? { probeNotBefore: this.#probeNotBefore.get(checkpoint.delegationId) }
          : {}),
        ...(this.#rateLimitActions.has(checkpoint.delegationId)
          ? { rateLimitAction: this.#rateLimitActions.get(checkpoint.delegationId) }
          : {})
      };
    });
    return this.options.journal.save({
      registrations: this.#registrations,
      checkpoints: this.#checkpoints,
      enrollments: [...this.#enrollments].flatMap(
        ([id, enrollment]): RecoveryEnrollmentMetadata[] =>
          enrollment.account && !enrollment.cancelled && !enrollment.confirmedDelegationId
            ? [
                {
                  id,
                  actorId: enrollment.actorId,
                  teamId: enrollment.teamId,
                  installationId: enrollment.installationId,
                  endpoint: enrollment.endpoint,
                  account: enrollment.account,
                  createdAt: enrollment.createdAt,
                  ...(enrollment.renewalDelegationId
                    ? { renewalDelegationId: enrollment.renewalDelegationId }
                    : {})
                }
              ]
            : []
      )
    });
  }
  async #checkpoint(
    r: RecoveryRegistration,
    requestId: string,
    operationId: string | null,
    stage: RecoveryCheckpoint['stage'],
    reason: string | null = null,
    errorCode?: string
  ) {
    // Explicit retry may waive the old blocked checkpoint and resume by a claim,
    // without another probe. A settled result ends the earlier wait even in that case.
    if (stage === 'settled' && this.#rateLimitActions.delete(r.delegationId)) {
      this.options.record?.('recovery_state', {
        team_id: r.teamId,
        stage: 'resumed',
        reason: 'rate_limit_work_settled',
        request_id: requestId,
        delegation_id: r.delegationId
      });
    }
    this.#checkpoints = this.#checkpoints.filter(c => c.delegationId !== r.delegationId);
    this.#checkpoints.push({
      delegationId: r.delegationId,
      requestId,
      operationId,
      stage,
      reason,
      updatedAt: new Date(this.#now()).toISOString(),
      ...(this.#episodes.has(r.delegationId)
        ? { retryEpisodes: this.#episodes.get(r.delegationId) }
        : {}),
      ...(this.#retryNotBefore.has(r.delegationId)
        ? { retryNotBefore: this.#retryNotBefore.get(r.delegationId) }
        : {}),
      ...(this.#serverRetryNotBefore.has(r.delegationId)
        ? { serverRetryNotBefore: this.#serverRetryNotBefore.get(r.delegationId) }
        : {}),
      ...(stage === 'blocked' && errorCode && /^[A-Z][A-Z0-9_]{1,63}$/u.test(errorCode)
        ? { blockCode: errorCode }
        : {})
    });
    await this.#save();
    // 072: once the server holds a blocked state from this computer, the first settled
    // checkpoint after it tells the server that the work goes on.
    if (stage === 'settled' && this.#reportedBlocks.has(r.delegationId))
      await this.#report(r, { stage: 'clear' });
    if (stage === 'settled' && !operationId && !reason) {
      const last = this.#emptyClaimRecordedAt.get(r.delegationId);
      if (last === undefined || this.#now() - last >= 300_000) {
        this.#emptyClaimRecordedAt.set(r.delegationId, this.#now());
        this.options.record?.('recovery_empty_claim', {
          team_id: r.teamId,
          request_id: requestId,
          delegation_id: r.delegationId
        });
      }
    }
    if (operationId || stage === 'blocked' || reason) {
      this.options.record?.('recovery_state', {
        team_id: r.teamId,
        restitch_contract_version: RESTITCH_CONTRACT_VERSION,
        ...(errorCode ? { error_code: errorCode } : {}),
        stage,
        reason: reason ?? 'none',
        request_id: requestId,
        delegation_id: r.delegationId,
        ...(operationId ? { operation_id: operationId } : {})
      });
    }
  }
  /** The local state a probe carries: the code that parked this delegation, if any. */
  #probeBody(r: RecoveryRegistration): { localState?: LocalState } {
    const checkpoint = this.#checkpoints.find(c => c.delegationId === r.delegationId);
    return checkpoint?.stage === 'blocked' && checkpoint.reason && checkpoint.blockCode
      ? {
          localState: { stage: 'blocked', reason: checkpoint.reason, code: checkpoint.blockCode }
        }
      : {};
  }
  /**
   * A clock set back leaves every pause ending at a moment of the old time: the space would wait
   * the difference too, hours of it, and through every restart. The pauses move with the clock.
   */
  #followClock(seen = this.#clock) {
    const now = this.#now();
    this.#clock = now;
    const back = seen - now;
    if (back <= 0) return;
    for (const pauses of [this.#retryNotBefore, this.#serverRetryNotBefore, this.#probeNotBefore])
      for (const [id, at] of pauses) if (at > 0) pauses.set(id, Math.max(1, at - back));
    for (const claim of this.#claims.values()) claim.at -= back;
    for (const setup of this.#enrollments.values()) {
      setup.until -= back;
      if (setup.holdOldUntil) setup.holdOldUntil -= back;
    }
    if (this.#leaving) this.#leaving.until -= back;
    for (const failure of this.#failures.values()) failure.since -= back;
    for (const outage of this.#outages.values()) outage.since -= back;
    for (const [id, tries] of this.#episodes)
      this.#episodes.set(
        id,
        tries.map(at => at - back)
      );
    this.#checkpoints = this.#checkpoints.map(checkpoint =>
      Date.parse(checkpoint.updatedAt) > now
        ? { ...checkpoint, updatedAt: new Date(now).toISOString() }
        : checkpoint
    );
  }
  #probeDelay(r: RecoveryRegistration) {
    return Math.max(0, (this.#probeNotBefore.get(r.delegationId) ?? 0) - this.#now());
  }
  /** How long the probe that resumes this space waits: its own minute, then the computer's. */
  #probeWait(r: RecoveryRegistration) {
    return this.#probeDelay(r) || this.#probeTurns.wait(r.delegationId);
  }
  /**
   * How long this space waits before it asks for work: the server's 30 seconds since its last
   * claim (kept through a restart, which used to cost a refusal and a whole minute), then its
   * turn among the computer's spaces. The same question asked again after a lost reply waits only
   * for the turn: the server answers it from its receipt, but the lost one may never have
   * reached it, and then this one is counted.
   */
  #claimWait(r: RecoveryRegistration, saved: RecoveryCheckpoint | undefined) {
    const last = this.#claims.get(r.delegationId);
    const repeated = saved?.stage === 'claiming' && saved.requestId === last?.requestId;
    const gap = last && !repeated ? last.at + CLAIM_MIN_GAP_MS - this.#now() : 0;
    return gap > 0 ? gap : this.#claimTurns.wait(r.delegationId);
  }
  async #claim(r: RecoveryRegistration, credential: string, body: Record<string, unknown>) {
    const ended = this.#claimTurns.sent(r.delegationId);
    try {
      return await this.#call(r.endpoint, 'claim', credential, body);
    } finally {
      ended();
    }
  }
  #rateLimitResumed(
    r: RecoveryRegistration,
    action: NonNullable<RecoveryCheckpoint['rateLimitAction']>
  ) {
    if (this.#rateLimitActions.get(r.delegationId) !== action) return;
    this.#rateLimitActions.delete(r.delegationId);
    const checkpoint = this.#checkpoints.find(c => c.delegationId === r.delegationId);
    this.options.record?.('recovery_state', {
      team_id: r.teamId,
      stage: 'resumed',
      reason: `rate_limited_${action}`,
      delegation_id: r.delegationId,
      ...(checkpoint ? { request_id: checkpoint.requestId } : {})
    });
  }
  /** All probes, including advisory reports, reserve the same server turn. */
  async #probe(r: RecoveryRegistration, refresh: string, body: { localState?: LocalState }) {
    // Persist before sending: after a crash the server may still have accepted the probe.
    this.#probeNotBefore.set(
      r.delegationId,
      this.#now() + PROBE_GAP_MS + RECOVERY_BUDGET.requestMs
    );
    await this.#save();
    let retryAfter = 0;
    const ended = this.#probeTurns.sent(r.delegationId);
    try {
      const value = await this.#call(r.endpoint, 'probe', refresh, body);
      this.#rateLimitResumed(r, 'probe');
      const state = body.localState;
      if (state?.stage === 'blocked') this.#reportedBlocks.set(r.delegationId, state.code);
      else if (state?.stage === 'clear') this.#reportedBlocks.delete(r.delegationId);
      return value;
    } catch (error) {
      retryAfter = error instanceof RecoveryRequestError ? error.retryAfterMs : 0;
      throw error;
    } finally {
      ended();
      this.#probeNotBefore.set(r.delegationId, this.#now() + Math.max(PROBE_GAP_MS, retryAfter));
      // The previous conservative reservation is durable even if this write fails.
      await this.#save().catch(() => undefined);
    }
  }
  /**
   * The probe that resumes a parked or paused space. A refused handle may be one the server has
   * already replaced by a rotation whose reply never came: the probe knows only the newest one,
   * while the same rotation asked again gives a new pair, however late (20270212210000). Asked
   * once before the refusal is believed; without it the space waited, an hour at a time, for
   * somebody to open its page. A delegation that really ended refuses the rotation too.
   */
  async #resumeProbe(
    r: RecoveryRegistration,
    secrets: RecoverySecrets,
    body: { localState?: LocalState }
  ): Promise<Record<string, unknown>> {
    try {
      return await this.#probe(r, secrets.refresh, body);
    } catch (error) {
      if (!(error instanceof RecoveryRequestError) || error.message !== 'AUTH_REQUIRED')
        throw error;
      // Asleep, the reply of this rotation would be lost as well: asked at the next probe.
      if (await this.#inDarkWake(r)) return { allowed: false };
      if (!(await this.#checkIdentity(r))) return { allowed: false };
      await this.#rotate(r, secrets, true);
      this.#rejectedCredentials.delete(r.delegationId);
      this.options.record?.('recovery_state', {
        team_id: r.teamId,
        stage: 'resumed',
        reason: 'lost_rotation_repeated',
        delegation_id: r.delegationId
      });
      // The server checks the space and the person's rights before it rotates.
      return { allowed: true };
    }
  }
  /**
   * 072: tells the server why this computer's background work stopped (or that it works again).
   * It used to say nothing: the worker parked itself and asked once an hour, and the round read
   * «Чекає на комп'ютерний агент…» for a day. Never fails the caller, and never spends the probe
   * the server would allow the next resume: within a minute of the last one it waits for that
   * probe, which carries the same state.
   */
  /**
   * Reports the block just recorded, when nobody would hear of it soon otherwise: the probe
   * that resumes a parked delegation carries its state anyway, so a resume within two minutes
   * says it itself (and a report would only take that probe's turn).
   */
  async #reportBlock(r: RecoveryRegistration, resumeInMs: number | null) {
    const checkpoint = this.#checkpoints.find(c => c.delegationId === r.delegationId);
    if (
      checkpoint?.stage !== 'blocked' ||
      !checkpoint.reason ||
      !checkpoint.blockCode ||
      (resumeInMs !== null && resumeInMs < 2 * PROBE_GAP_MS)
    )
      return;
    await this.#report(r, {
      stage: 'blocked',
      reason: checkpoint.reason,
      code: checkpoint.blockCode
    });
  }
  async #report(r: RecoveryRegistration, state: LocalState) {
    if (this.#closed || !this.#isCurrent(r)) return;
    if (
      this.#probeDelay(r) > 0 ||
      (this.#serverRetryNotBefore.get(r.delegationId) ?? 0) > this.#now() ||
      !this.#probeTurns.takeFree(r.delegationId)
    )
      return;
    try {
      const secrets = await this.#readHandle(r.account);
      if (!secrets || !this.#isCurrent(r) || this.#probeDelay(r) > 0) return;
      await this.#probe(r, secrets.refresh, { localState: state });
    } catch (error) {
      // Advisory reports never consume a retry episode, even if their probe is refused.
      if (error instanceof RecoveryRequestError && error.message === 'RATE_LIMITED') {
        const checkpoint = this.#checkpoints.find(c => c.delegationId === r.delegationId);
        this.options.record?.('recovery_state', {
          team_id: r.teamId,
          stage: 'waiting',
          reason: 'rate_limited_report',
          error_code: 'RATE_LIMITED',
          delegation_id: r.delegationId,
          ...(checkpoint ? { request_id: checkpoint.requestId } : {})
        });
      }
      /* Best effort: the next probe carries the state again. */
    }
  }
  #schedule(r: RecoveryRegistration, ms: number) {
    if (this.#closed || this.#updatePaused || !this.#registrations.includes(r)) return;
    const previous = this.#timers.get(r.delegationId);
    if (previous) clearTimeout(previous);
    const timer = setTimeout(() => {
      this.#timers.delete(r.delegationId);
      if (this.#updatePaused) return;
      // One tick per space at a time. A second one (a hold released while work is still
      // running asks every space to go on at once) would read its own copy of the handle,
      // and two copies rotating apart is how a computer ends up presenting a handle the
      // server has already replaced. The request is kept: it runs when this tick has ended,
      // unless the tick has itself arranged its next one by then.
      const running = this.#running.get(r.delegationId);
      if (running) {
        void running
          .finally(() => {
            if (!this.#timers.has(r.delegationId)) this.#schedule(r, 0);
          })
          .catch(() => undefined);
        return;
      }
      const task: Promise<void> = this.#tick(r).finally(() => {
        if (this.#running.get(r.delegationId) === task) this.#running.delete(r.delegationId);
      });
      this.#running.set(r.delegationId, task);
      void task.catch(() => undefined);
    }, ms);
    timer.unref();
    this.#timers.set(r.delegationId, timer);
  }
  /**
   * 057 T121: the pictures an R2 space still lacks (research R5), made here between claims when
   * this computer is otherwise idle: the server leases one job at a time to this member's
   * credential and names its source ticket; the bridge reads the file through space-storage,
   * runs ffmpeg under the power governor and stages the result with the lease. Never more than
   * one heavy thing: nothing is taken while a tool run or a page's own picture job is going.
   * A failure here never touches the delegation — the job's lease lapses and it is tried again.
   */
  async #backfillSpaceDerivatives(r: RecoveryRegistration, credential: string): Promise<void> {
    const bridge = this.options.spaceDerivatives;
    if (!bridge) return;
    const root = r.endpoint.replace(/team-recovery$/u, '');
    for (let taken = 0; taken < SPACE_DERIVATIVES_PER_IDLE_CLAIM; taken += 1) {
      if (
        this.#closed ||
        this.#updatePaused ||
        !this.#isCurrent(r) ||
        (this.options.allowed && !this.options.allowed()) ||
        bridge.busy() ||
        this.options.process.busy()
      )
        return;
      let value: Record<string, unknown>;
      try {
        value = await this.#call(r.endpoint, 'derivative_claim', credential, {
          teamWorkspaceContractVersion: AGENT_TOOL_CONTRACTS.teamWorkspace
        });
      } catch {
        return;
      }
      if (value.job === null || value.job === undefined) return;
      const request = spaceDerivativeRequest({
        job: value.job,
        transferUrl: root + 'space-storage/agent/source',
        cloudBaseUrl: root + 'space-storage'
      });
      if (!request || request.job.teamId !== r.teamId) return;
      try {
        await bridge.run(request);
      } catch {
        return;
      }
    }
  }
  async #call(endpoint: string, action: string, credential: string, body: Record<string, unknown>) {
    let response: Response | undefined;
    let value: unknown;
    const retryAfter = () => {
      const header = response?.headers.get('retry-after');
      const seconds = header && /^\d+$/u.test(header) ? Number(header) * 1000 : 0;
      const date = header && !seconds ? Date.parse(header) - this.#now() : 0;
      return Math.max(0, seconds || (Number.isFinite(date) ? date : 0));
    };
    try {
      response = await this.#fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-team-recovery-credential': credential },
        body: JSON.stringify({
          action,
          ...serverFacing(body),
          protocolVersion: TEAM_RECOVERY_PROTOCOL_VERSION
        }),
        redirect: 'error',
        // A claim does the server's work before it answers, as an admission does: under a
        // busy platform it ran past ten seconds (production 2026-12-17, p90 2.3 s, dozens
        // near 10 s), the agent dropped it as BACKEND_UNREACHABLE while the server finished,
        // and the same claim asked again read as pending.
        signal: AbortSignal.timeout(
          action === 'variant_admit' || action === 'claim'
            ? RECOVERY_BUDGET.admitRequestMs
            : RECOVERY_BUDGET.requestMs
        )
      });
      value = await response.json();
    } catch {
      // No connection, a timeout, or a gateway page instead of an answer: Soty's own server
      // was not reached. It used to read DRIVE_UNAVAILABLE — «Google Drive не відповідає» for
      // a laptop that slept — and spend the retry budget (production 2026-11-26..12-03).
      throw new RecoveryRequestError('BACKEND_UNREACHABLE', retryAfter(), action);
    }
    this.#backendAnswers += 1;
    if (!response.ok || !isRecord(value) || value.ok !== true || !isRecord(value.value)) {
      // An answer without a code is the platform's own (a gateway error in JSON), not Drive's.
      const code =
        isRecord(value) && isRecord(value.error) && typeof value.error.code === 'string'
          ? value.error.code
          : 'BACKEND_UNREACHABLE';
      throw new RecoveryRequestError(code, retryAfter(), action);
    }
    return value.value;
  }
  async #rotate(r: RecoveryRegistration, secrets: RecoverySecrets, handleRefused = false) {
    if (
      !handleRefused &&
      secrets.claim &&
      secrets.claimExpiresAt &&
      Date.parse(secrets.claimExpiresAt) > this.#now() + 60_000
    )
      return;
    const asked = this.#now();
    // Persist rotation ID before send. The same ID is reused after a lost response.
    await this.#secrets.write(r.account, secrets);
    const value = await this.#call(r.endpoint, 'rotate', secrets.refresh, {
      rotationId: secrets.rotationId
    });
    this.#rateLimitResumed(r, 'rotate');
    if (
      typeof value.refresh !== 'string' ||
      !TOKEN.test(value.refresh) ||
      typeof value.claim !== 'string' ||
      !TOKEN.test(value.claim) ||
      typeof value.claimExpiresAt !== 'string'
    )
      throw new Error('INVALID_RESPONSE');
    secrets.refresh = value.refresh;
    secrets.claim = value.claim;
    // The server's time read on a clock that is behind would keep a dead credential for hours.
    const expires = Math.min(
      Date.parse(value.claimExpiresAt) || 0,
      asked + RECOVERY_BUDGET.credentialMs
    );
    secrets.claimExpiresAt = new Date(expires).toISOString();
    secrets.rotationId = randomUUID();
    await this.#secrets.write(r.account, secrets);
  }
  /** The stored handle, or null when it is missing or can no longer be read back (lost). */
  async #readHandle(account: string): Promise<RecoverySecrets | null> {
    try {
      return await this.#secrets.read(account);
    } catch (error) {
      if (isLostHandle(error)) return null;
      throw error;
    }
  }
  /**
   * Gives up the job this computer holds without the server's settle, and goes on to the next
   * claim. Only where the settle can never come while the job is kept:
   *
   * - the server refused the job's own key (AUTH_REQUIRED). The key lives five minutes from the
   *   claim and from each heartbeat, so a run that stopped and was not closed on the server in
   *   that time left a key no request can use any more. The worker took the refusal for the
   *   delegation's: «needs setup», the same refused settle once an hour, for good, and nothing
   *   claimed for the space again (beta and production, 2026-12-10). A delegation the server
   *   really refuses says so at the next rotation or claim, as it always did;
   * - the run ended in failure on this computer in an R2 space and the server still holds it
   *   open. Nothing there closes a run while its computer keeps the job: it is closed, and the
   *   job put back, by this member's next claim once the lease has lapsed (two minutes).
   *
   * Nothing is run again here: the job is dropped, never handed to the bridge a second time.
   */
  async #releaseHeld(
    r: RecoveryRegistration,
    secrets: RecoverySecrets,
    held: HeldClaim,
    requestId: string,
    code: string
  ) {
    secrets.active = null;
    await this.#secrets.write(r.account, secrets);
    this.#retryNotBefore.delete(r.delegationId);
    this.#serverRetryNotBefore.delete(r.delegationId);
    this.#failures.delete(r.delegationId);
    this.options.record?.('recovery_claim_released', {
      team_id: r.teamId,
      error_code: code,
      request_id: requestId,
      delegation_id: r.delegationId,
      operation_id: held.request.operationId
    });
    await this.#checkpoint(r, requestId, held.request.operationId, 'settled', null, code);
  }
  /**
   * A job this build cannot read (kept by another build, or already let go when the computer
   * went down before the checkpoint said so). Reading the same bytes again never helps, and the
   * space did nothing else for good. The job is dropped, never run again: the server closes it
   * once its lease has lapsed, and the next claim goes on.
   */
  async #dropUnreadableJob(r: RecoveryRegistration, secrets: RecoverySecrets, requestId: string) {
    if (secrets.active) {
      secrets.active = null;
      await this.#secrets.write(r.account, secrets);
      this.options.record?.('recovery_claim_released', {
        team_id: r.teamId,
        error_code: 'INVALID_RESPONSE',
        request_id: requestId,
        delegation_id: r.delegationId
      });
    }
    this.#retryNotBefore.delete(r.delegationId);
    this.#failures.delete(r.delegationId);
    await this.#checkpoint(r, requestId, null, 'settled');
    this.#schedule(r, RECOVERY_BUDGET.claimMs);
  }
  /**
   * Asks the server to settle the job this computer holds, and records what came of it:
   * `settled`, `pending` (asked again after a probe's pause, as before), `released` (see
   * #releaseHeld) or `stopped` (this registration is no longer the current one).
   */
  async #settleHeld(
    r: RecoveryRegistration,
    secrets: RecoverySecrets,
    held: HeldClaim,
    requestId: string
  ): Promise<'settled' | 'pending' | 'released' | 'stopped'> {
    const ask = (failureCode?: string) =>
      this.#call(r.endpoint, 'settle', held.credential, {
        operationId: held.request.operationId,
        jobId: held.jobId,
        leaseToken: held.leaseToken,
        ...(failureCode ? { failureCode } : {})
      });
    let settled: Record<string, unknown>;
    try {
      try {
        settled = await ask(held.failureCode);
      } catch (error) {
        // A server from before RECOVERY_RUN_FAILURE_CODES refuses the code as INVALID_INPUT,
        // and the worker parks a space on that answer. The job is settled without the code.
        if (
          !held.ended ||
          held.failureCode !== held.ended.code ||
          !(error instanceof RecoveryRequestError) ||
          error.message !== 'INVALID_INPUT'
        )
          throw error;
        held.ended = { ...held.ended, unreported: true };
        held.failureCode = undefined;
        secrets.active = { ...secrets.active, ended: held.ended };
        await this.#secrets.write(r.account, secrets);
        settled = await ask();
      }
    } catch (error) {
      if (!(error instanceof RecoveryRequestError) || error.message !== 'AUTH_REQUIRED')
        throw error;
      if (!(await this.#checkIdentity(r))) return 'stopped';
      await this.#releaseHeld(r, secrets, held, requestId, 'AUTH_REQUIRED');
      return 'released';
    }
    if (!(await this.#checkIdentity(r))) return 'stopped';
    if (settled.pending === true) {
      if (held.ended && held.storage === 'r2') {
        await this.#releaseHeld(r, secrets, held, requestId, held.ended.code);
        return 'released';
      }
      await this.#checkpoint(
        r,
        requestId,
        held.request.operationId,
        'blocked',
        'checkpoint_unavailable'
      );
      this.#schedule(r, RECOVERY_BUDGET.probeMs);
      return 'pending';
    }
    secrets.active = null;
    await this.#secrets.write(r.account, secrets);
    this.#retryNotBefore.delete(r.delegationId);
    this.#serverRetryNotBefore.delete(r.delegationId);
    await this.#checkpoint(r, requestId, held.request.operationId, 'settled');
    return 'settled';
  }
  /**
   * This computer no longer holds the space's handle, while the server may still hold the
   * delegation as live (production 2026-11-24: the handle stopped decrypting after the computer
   * went down; every read was retried as a busy store for good, and «Soty не бере це завдання»
   * outlived every restart). Reading the same bytes again never helps: the page sets the space
   * up again by itself, renewing this delegation by name, and the worker asks once an hour.
   */
  async #handleLost(r: RecoveryRegistration, requestId: string) {
    this.#expiredCredentials.add(r.delegationId);
    this.#rejectedCredentials.add(r.delegationId);
    this.#failures.delete(r.delegationId);
    // No retry deadline: that one is shared with withdrawal, which must not wait an hour to
    // drop a handle that is already gone.
    await this.#checkpoint(
      r,
      requestId,
      null,
      'blocked',
      'needs_agent_setup',
      RECOVERY_SECRET_LOST
    );
    this.#schedule(r, REJECTED_REASK_MS);
  }
  /**
   * One attempt, and what must hold whatever it did. An attempt that threw out of its own
   * failure handling (a journal that could not be written, a report that failed) used to end
   * the delegation's schedule for good: nothing asked again until the app restarted, and the
   * space's background work read as «зупинилось». It is asked again after a probe's pause.
   */
  async #tick(r: RecoveryRegistration) {
    const attempt = (this.#attempts += 1);
    const answersBefore = this.#backendAnswers;
    try {
      await this.#attempt(r, attempt);
    } catch {
      if (!this.#timers.has(r.delegationId)) this.#schedule(r, RECOVERY_BUDGET.probeMs);
    }
    const outage = this.#outages.get(r.delegationId);
    if (outage && outage.attempt !== attempt && this.#backendAnswers > answersBefore) {
      this.#outages.delete(r.delegationId);
      this.options.record?.('recovery_state', {
        team_id: r.teamId,
        stage: 'resumed',
        reason: 'backend_reachable',
        waited: durationBucket(this.#now() - outage.since),
        delegation_id: r.delegationId
      });
    }
  }
  async #attempt(r: RecoveryRegistration, attempt: number) {
    this.#followClock();
    let claimTurn = false;
    let requestId =
      this.#checkpoints.find(c => c.delegationId === r.delegationId)?.requestId ?? randomUUID();
    try {
      if (!(await this.#checkIdentity(r))) return;
      // The newest credential of a space stands first. One it replaced is withdrawn here when
      // the setup itself was cut short before it could do that.
      if (this.#registrations.find(row => row.teamId === r.teamId && this.#isCurrent(row)) !== r) {
        await this.#retire(r);
        return;
      }
      const retryDelay = (this.#retryNotBefore.get(r.delegationId) ?? 0) - this.#now();
      if (retryDelay > 0) {
        this.#schedule(r, retryDelay);
        return;
      }
      if (this.options.allowed && !this.options.allowed()) {
        this.#schedule(r, RECOVERY_BUDGET.probeMs);
        return;
      }
      const secrets = await this.#readHandle(r.account);
      if (!(await this.#checkIdentity(r))) return;
      if (!secrets) {
        await this.#handleLost(r, requestId);
        return;
      }
      if (Date.parse(secrets.expiresAt) <= this.#now()) {
        this.#expiredCredentials.add(r.delegationId);
        throw new Error('AUTH_REQUIRED');
      }
      if (Date.parse(secrets.expiresAt) <= this.#now() + RENEW_BEFORE_MS)
        this.#renewSoon.add(r.delegationId);
      else this.#renewSoon.delete(r.delegationId);
      let saved = this.#checkpoints.find(c => c.delegationId === r.delegationId);
      // A blocked checkpoint and a paused space share the same resume probe.
      if (this.#paused.has(r.delegationId) && saved?.stage !== 'blocked') {
        const gap = this.#probeWait(r);
        if (gap > 0) {
          this.#schedule(r, gap);
          return;
        }
        this.#retryNotBefore.set(r.delegationId, this.#now() + RECOVERY_BUDGET.probeMs);
        await this.#save();
        const probe = await this.#resumeProbe(r, secrets, {});
        if (!(await this.#checkIdentity(r))) return;
        if (probe.allowed !== true) {
          this.#schedule(r, RECOVERY_BUDGET.probeMs);
          return;
        }
        this.#paused.delete(r.delegationId);
      }
      if (saved?.stage === 'blocked') {
        const history = this.#episodes.get(r.delegationId);
        // checkpoint_unavailable is a transport or receipt uncertainty, not a
        // verdict: it resumes on its own through the same path as an explicit
        // retry (the saved request id, a held grant settled, never rerun). It
        // used to wait for a retry nobody was offered, and every later round of
        // this computer sat in «Очікуємо підготовку відео…» (1.4.3).
        // retry_exhausted resumes the same way once its hourly budget allows: a
        // lost network or a sleeping laptop used to park background work for
        // good, until someone pressed «Відновити» (1.4.3). Old journals without
        // episode history start one bounded episode after the retained cooldown.
        // Every other block resumes the same way, whatever put it there (CORE.md, R2): a
        // verdict that still holds is recorded again after one question, and no verdict is
        // the last word.
        const recent = (history ?? []).filter(t => t > this.#now() - 3_600_000);
        // Spaced, not bunched (owner QA 2026-11-15): three tries in four minutes used
        // to spend the whole hour, so one short outage parked a launch for an hour.
        // Each further try in the hour waits twice as long (1, 2, 4, 8, then every
        // 15 minutes), within a larger hourly cap.
        const spacing = Math.min(
          RECOVERY_BUDGET.episodeBackoffMaxMs,
          RECOVERY_BUDGET.probeMs * 2 ** Math.max(0, recent.length - 1)
        );
        const nextAllowed =
          recent.length >= RECOVERY_BUDGET.episodesPerHour
            ? Math.min(...recent) + 3_600_000
            : recent.length > 0
              ? Math.max(...recent) + spacing
              : 0;
        if (nextAllowed > this.#now()) {
          this.#schedule(r, Math.max(RECOVERY_BUDGET.probeMs, nextAllowed - this.#now()));
          return;
        }
        const remaining = (this.#retryNotBefore.get(r.delegationId) ?? 0) - this.#now();
        if (remaining > 0) {
          this.#schedule(r, Math.max(remaining, RECOVERY_BUDGET.probeMs));
          return;
        }
        // A report of this block may have spent the server's probe of this minute.
        const gap = this.#probeWait(r);
        if (gap > 0) {
          this.#schedule(r, gap);
          return;
        }
        this.#retryNotBefore.set(r.delegationId, this.#now() + RECOVERY_BUDGET.probeMs);
        await this.#save();
        const probe = await this.#resumeProbe(r, secrets, this.#probeBody(r));
        if (!(await this.#checkIdentity(r))) return;
        if (probe.allowed !== true) {
          this.#schedule(
            r,
            saved.reason === 'permission_revoked' ? PERMISSION_REASK_MS : RECOVERY_BUDGET.probeMs
          );
          return;
        }
        this.#paused.delete(r.delegationId);
        const active = secrets.active ? activeClaim(secrets.active, r) : null;
        if (secrets.active && !active) {
          await this.#dropUnreadableJob(r, secrets, requestId);
          return;
        }
        this.#episodes.set(r.delegationId, [
          ...(history ?? []).filter(t => t > this.#now() - 3_600_000),
          this.#now()
        ]);
        this.#failures.set(r.delegationId, { count: 0, since: this.#now() });
        this.#retryNotBefore.delete(r.delegationId);
        await this.#checkpoint(
          r,
          requestId,
          active?.request.operationId ?? null,
          active ? 'running' : 'claiming'
        );
        saved = this.#checkpoints.find(c => c.delegationId === r.delegationId);
      }
      if (saved?.stage === 'running') {
        // A prior process may have uploaded before its reply was lost. Never rerun it.
        const active = activeClaim(secrets.active, r);
        if (!active) {
          await this.#dropUnreadableJob(r, secrets, requestId);
          return;
        }
        const outcome = await this.#settleHeld(r, secrets, active, requestId);
        if (outcome === 'stopped' || outcome === 'pending') return;
        if (outcome === 'released') {
          // The idle pace: the server's own spacing of claims, and time for a lease to lapse.
          this.#schedule(r, RECOVERY_BUDGET.claimMs);
          return;
        }
      }
      if (this.options.process.busy()) {
        this.#schedule(r, RECOVERY_BUDGET.claimMs);
        return;
      }
      // Production 2026-12-03..12-07: a sleeping Mac claimed a set in every dark wake and slept
      // before the run moved; 307 runs were abandoned that way. Nothing new starts until the full
      // wake. Work already claimed above was settled; the rotation waits too (a lost rotation
      // reply is the costliest request to lose mid-sleep).
      if (await this.#inDarkWake(r)) {
        this.#schedule(r, DARK_WAKE_RECHECK_MS);
        return;
      }
      if (this.#renewalHoldMs(r) > 0) {
        this.#schedule(r, this.#renewalHoldMs(r));
        return;
      }
      const turn = secrets.active ? 0 : this.#claimWait(r, saved);
      if (turn > 0) {
        this.#schedule(r, turn);
        return;
      }
      claimTurn = true;
      await this.#rotate(r, secrets);
      if (!(await this.#checkIdentity(r))) return;
      if (!secrets.claim) throw new Error('AUTH_REQUIRED');
      // An update hold stops the timers, and this tick had none left to stop: it began before
      // the hold. What it would ask for now is new work, taken while the update waits for
      // work to end -- and then the update waits for that, too. The tick ends here instead;
      // the hold's release asks again. A job this computer already holds is not new: it
      // goes on, and the update waits for it as for any other.
      if (this.#heldFromNewWork(secrets)) return;
      if (this.#renewalHoldMs(r) > 0) {
        this.#schedule(r, this.#renewalHoldMs(r));
        return;
      }
      const variants = this.options.catalogVariants;
      if (variants && (variants.enabled?.() ?? true) && !this.#updatePaused) {
        if (this.#variantControllers.has(r.delegationId)) {
          this.#schedule(r, RECOVERY_BUDGET.claimMs);
          return;
        }
        const controller = new AbortController();
        this.#variantControllers.set(r.delegationId, controller);
        const closures = new Map<string, { credential: string; scope: string }>(),
          closureEndpoint = r.endpoint;
        const closureScope = (body: Record<string, unknown>) =>
          JSON.stringify([
            body.setId,
            body.index,
            body.requestId,
            body.operationId,
            body.nativeInstanceId,
            body.variantProtocolVersion
          ]);
        let claimedSetId: string | null = null;
        try {
          const setId = await runCatalogVariantRecovery({
            // r.endpoint passed recoveryEndpoint(): https in production, loopback in beta.
            functionsBase: new URL(r.endpoint).origin + '/functions/v1',
            nativeInstanceId: variants.nativeInstanceId,
            process: variants.process ?? this.options.process,
            protectedProcess: variants.protectedProcess,
            signal: controller.signal,
            call: async (action, body) => {
              if (
                this.#closed ||
                !this.#isCurrent(r) ||
                controller.signal.aborted ||
                (this.options.allowed && !this.options.allowed())
              )
                throw new Error('PROCESS_CANCELED');
              await this.#rotate(r, secrets);
              if (!this.#isCurrent(r) || controller.signal.aborted || !secrets.claim)
                throw new Error('PROCESS_CANCELED');
              const credential = secrets.claim;
              if (action === 'variant_dispatch' && typeof body.operationId === 'string')
                closures.set(body.operationId, { credential, scope: closureScope(body) });
              const value = await this.#call(r.endpoint, action, credential, body);
              if (
                action === 'variant_claim' &&
                typeof value.setId === 'string' &&
                UUID.test(value.setId)
              )
                claimedSetId = value.setId;
              return value;
            },
            closureCall: async (action, body) => {
              const original =
                typeof body.operationId === 'string' ? closures.get(body.operationId) : undefined;
              if (
                action !== 'variant_complete' ||
                !original ||
                original.scope !== closureScope(body)
              )
                throw new Error('PERMISSION_DENIED');
              return this.#call(closureEndpoint, action, original.credential, body);
            },
            progress: (setId, ready, total) => {
              this.#variantStates.set(r.delegationId, {
                setId,
                ready,
                total,
                state: ready === total ? 'ready' : 'running'
              });
              try {
                this.options.onWorkStarted?.();
              } catch {
                /* Keeping the computer awake cannot change the work. */
              }
            }
          });
          if (setId) {
            await this.#checkpoint(r, requestId, setId, 'settled');
            this.#schedule(r, RECOVERY_BUDGET.claimMs);
            return;
          }
        } catch (cause) {
          if (cause instanceof CatalogVariantSetCanceled && !this.#closed && this.#isCurrent(r)) {
            // The user stopped the round and the server confirmed it: a clean end,
            // not an uncertainty. Nothing to park on or back off from; claim the
            // next work at once.
            this.#variantStates.delete(r.delegationId);
            this.#failures.delete(r.delegationId);
            this.#retryNotBefore.delete(r.delegationId);
            this.#serverRetryNotBefore.delete(r.delegationId);
            await this.#checkpoint(r, requestId, null, 'settled');
            this.#schedule(r, 0);
            return;
          }
          const state = this.#variantStates.get(r.delegationId);
          if (state) this.#variantStates.set(r.delegationId, { ...state, state: 'unknown' });
          const code = cause instanceof Error ? cause.message : '';
          if (
            claimedSetId &&
            SET_REFUSALS.includes(code) &&
            !this.#closed &&
            this.#isCurrent(r) &&
            (!this.options.allowed || this.options.allowed())
          ) {
            // A malformed/unsupported set does not revoke the delegation for
            // healthy siblings. Its canonical children retain every execution
            // and unknown-output fence; only the next fair claim is scheduled.
            await this.#checkpoint(
              r,
              requestId,
              claimedSetId,
              'settled',
              null,
              code as TeamErrorCode
            );
            // The server hands out its oldest set first: the same one refused again is asked for
            // more and more rarely, not twice a minute for good.
            const last = this.#setRefusals.get(r.delegationId);
            const count = last?.setId === claimedSetId ? last.count + 1 : 0;
            this.#setRefusals.set(r.delegationId, { setId: claimedSetId, count });
            this.#schedule(
              r,
              Math.min(SET_REFUSAL_PAUSE_MAX_MS, RECOVERY_BUDGET.claimMs * 2 ** Math.min(count, 10))
            );
            return;
          }
          throw cause;
        } finally {
          this.#variantControllers.delete(r.delegationId);
        }
      }
      // Asked again: a set of variations takes minutes, and the hold may have come in them.
      if (this.#heldFromNewWork(secrets)) return;
      if (this.#renewalHoldMs(r) > 0) {
        this.#schedule(r, this.#renewalHoldMs(r));
        return;
      }
      if (saved?.stage !== 'claiming' && saved?.stage !== 'accepted') requestId = randomUUID();
      if (!secrets.active) this.#claims.set(r.delegationId, { at: this.#now(), requestId });
      await this.#checkpoint(r, requestId, null, 'claiming');
      if (!(await this.#checkIdentity(r))) return;
      const value =
        secrets.active ??
        (await this.#claim(r, secrets.claim, {
          requestId,
          restitchContractVersion: RESTITCH_CONTRACT_VERSION,
          // 057: the workspace contract this agent speaks; an R2 space's work is claimed only by
          // contract 3, and an agent that says nothing is treated as contract 2.
          teamWorkspaceContractVersion: AGENT_TOOL_CONTRACTS.teamWorkspace,
          claimStoreVersion: TEAM_RECOVERY_CLAIM_STORE_VERSION,
          // 086: this agent can make a tail from a video; an older one is never given candidates.
          tailVideo: RESTITCH_TAIL_VIDEO_CAPABILITY,
          ...(this.options.screenRefusals
            ? { screenRefusals: await this.options.screenRefusals(r.teamId) }
            : {})
        }));
      // The server may have recorded the claim any time before its answer.
      const claimedAt = Date.now();
      if (!secrets.active) this.#claims.set(r.delegationId, { at: this.#now(), requestId });
      if (!(await this.#checkIdentity(r))) return;
      if (!secrets.active) this.#rateLimitResumed(r, 'claim');
      if (value.pending === true) {
        await this.#checkpoint(r, requestId, null, 'blocked', 'checkpoint_unavailable');
        // The server still works on a claim this computer stopped waiting for: it is about to
        // answer, so it is asked again on the network's short steps, not after a probe's
        // minute (production 2026-12-17: three minutes). Later blocks keep the hourly budget.
        const outage = this.#outages.get(r.delegationId);
        const steps = RECOVERY_BUDGET.backendWaitMs;
        this.#schedule(
          r,
          outage ? steps[Math.min(outage.count - 1, steps.length - 1)]! : RECOVERY_BUDGET.probeMs
        );
        return;
      }
      if (value.job === null) {
        this.#failures.delete(r.delegationId);
        this.#retryNotBefore.delete(r.delegationId);
        this.#serverRetryNotBefore.delete(r.delegationId);
        await this.#checkpoint(r, requestId, null, 'settled');
        // 057 T121: nothing else to do in an R2 space — its pictures still owed, if any.
        if (value.workspaceStorage === 'r2' && secrets.claim)
          await this.#backfillSpaceDerivatives(r, secrets.claim);
        this.#schedule(r, RECOVERY_BUDGET.claimMs);
        return;
      }
      const active = activeClaim(value, r);
      if (!active) {
        // The same request would be answered with the same job: the next question is a new one.
        requestId = randomUUID();
        await this.#checkpoint(r, requestId, null, 'claiming');
        throw new Error('INVALID_RESPONSE');
      }
      secrets.active = value;
      await this.#secrets.write(r.account, secrets);
      await this.#checkpoint(r, requestId, active.request.operationId, 'accepted');
      if (!(await this.#checkIdentity(r))) return;
      try {
        await this.#call(r.endpoint, 'checkpoint', active.credential, {
          operationId: active.request.operationId,
          jobId: active.jobId
        });
      } catch (error) {
        // The key of a job that has not begun, refused: about that job, as at its settle.
        if (!(error instanceof RecoveryRequestError) || error.message !== 'AUTH_REQUIRED')
          throw error;
        if (!(await this.#checkIdentity(r))) return;
        await this.#releaseHeld(r, secrets, active, requestId, 'AUTH_REQUIRED');
        this.#schedule(r, RECOVERY_BUDGET.claimMs);
        return;
      }
      if (!(await this.#checkIdentity(r))) return;
      await this.#checkpoint(r, requestId, active.request.operationId, 'running');
      if (!(await this.#checkIdentity(r))) return;
      let heartbeatBusy = false;
      // The run is over on this computer. A heartbeat still on its way is then answered with
      // AUTH_REQUIRED, for the settle has closed the job's key; its retry used to be armed after
      // the timers were cleared, and asked with that dead key every ten seconds until Soty was
      // restarted or the person signed out (production 2026-12-27: three computers, up to 350
      // refusals an hour each).
      let runOver = false;
      let heartbeatRetry: ReturnType<typeof setTimeout> | null = null;
      // The lease lasts two minutes: stop after 90 s without a successful
      // heartbeat, but never on one heartbeat lost in transport under load.
      const watchdog = heartbeatWatchdog({
        onStall: () => this.options.process.cancel(active.request.operationId),
        now: this.#now
      });
      const beat = () => {
        if (heartbeatBusy || runOver) return;
        if (heartbeatRetry) clearTimeout(heartbeatRetry);
        heartbeatRetry = null;
        if (!this.#isCurrent(r)) {
          if (!r.revoking && r.actorId && this.options.currentActorId() === null)
            this.options.process.cancel(active.request.operationId);
          else void this.#markRetiring(r).catch(() => undefined);
          return;
        }
        heartbeatBusy = true;
        const startedAt = this.#now();
        void this.#call(r.endpoint, 'heartbeat', active.credential, {
          operationId: active.request.operationId,
          jobId: active.jobId,
          leaseToken: active.leaseToken
        })
          .then(value => {
            if (runOver) return;
            if (value.cancel === true) this.options.process.cancel(active.request.operationId);
            else watchdog.alive(startedAt);
          })
          .catch((error: unknown) => {
            if (runOver) return;
            if (isDefinitiveHeartbeatRefusal(error))
              this.options.process.cancel(active.request.operationId);
            else {
              heartbeatRetry = setTimeout(beat, HEARTBEAT_RETRY_MS);
              heartbeatRetry.unref();
            }
          })
          .finally(() => {
            heartbeatBusy = false;
          });
      };
      const heartbeat = setInterval(beat, RECOVERY_BUDGET.heartbeatMs);
      heartbeat.unref();
      try {
        await this.options.process.process(active.request);
      } catch (error) {
        runOver = true;
        const code = error instanceof Error ? error.message : '';
        if (RECOVERY_PREUPLOAD_FAILURE_CODES.some(known => known === code)) {
          // process() has awaited delegate/transfer cleanup. Persist the classified
          // pre-upload outcome before reporting, so a lost reply never reruns it.
          active.failureCode = code;
          secrets.active = { ...value, failureCode: code };
          await this.#secrets.write(r.account, secrets);
        } else {
          // Any other failure used to be thrown from here with the run still open on the
          // server: the job was kept, its settle answered «pending» until the key lapsed, and
          // the space's background work stopped for good (beta and production, 2026-12-10, one
          // 503 from the storage). The bridge has awaited the run, its cleanup and the upload's
          // quiescence, so the run is over on this computer. What it leaves to do:
          // - a failure of the video itself, before any upload: said to the server, which
          //   closes the run with that code (RECOVERY_RUN_FAILURE_CODES);
          // - anything else in an R2 space: the job is given up once the server has been
          //   asked (#settleHeld), and comes back without spending one of its attempts;
          // - on Drive an upload that began may have left a file only the server can look
          //   for: settled as before, until the server has decided or the key lapses.
          const ended = this.#closed || !this.#isCurrent(r) ? null : endedRun(error);
          const reported =
            ended?.beforeUpload === true && RECOVERY_RUN_FAILURE_CODES.includes(ended.code);
          if (!ended || RUN_ENDS_HELD.has(ended.code) || !(reported || active.storage === 'r2'))
            throw asDriveRefusal(error);
          active.ended = ended;
          if (reported) active.failureCode = ended.code;
          secrets.active = { ...value, ended };
          await this.#secrets.write(r.account, secrets);
        }
      } finally {
        runOver = true;
        clearInterval(heartbeat);
        if (heartbeatRetry) clearTimeout(heartbeatRetry);
        watchdog.close();
      }
      if (!(await this.#checkIdentity(r))) return;
      const outcome = await this.#settleHeld(r, secrets, active, requestId);
      if (outcome === 'stopped' || outcome === 'pending') return;
      this.#failures.delete(r.delegationId);
      // Work that was done is followed by the next piece at once; work that could not even
      // begin (a picture that would not load), failed or was given up keeps the idle pace, so
      // a queue of jobs that all fail the same way is not run through in a burst.
      this.#schedule(
        r,
        active.failureCode || active.ended || outcome === 'released'
          ? RECOVERY_BUDGET.claimMs
          : claimDelayAfterWorkMs(Date.now() - claimedAt)
      );
    } catch (error) {
      if (this.#closed || !this.#registrations.includes(r)) return;
      if (!this.#isCurrent(r)) {
        await this.#checkIdentity(r);
        return;
      }
      const code = error instanceof Error ? error.message : '';
      // Only a lost reply is asked for again without its thirty seconds; a claim the server
      // answered with a refusal has its own pause.
      if (
        error instanceof RecoveryRequestError &&
        error.action === 'claim' &&
        code !== 'BACKEND_UNREACHABLE'
      )
        this.#claims.delete(r.delegationId);
      if (isLostHandle(error)) {
        await this.#handleLost(r, requestId);
        return;
      }
      if (
        code === 'RATE_LIMITED' &&
        error instanceof RecoveryRequestError &&
        (error.action === 'probe' || error.action === 'claim' || error.action === 'rotate')
      ) {
        // These server admission limits have no implication for work already held.
        // Wait for the rolling minute (or the server's longer Retry-After) without
        // spending an episode or replacing an uncertain checkpoint.
        const delay = Math.max(PROBE_GAP_MS, error.retryAfterMs);
        const deadline = Math.max(
          this.#retryNotBefore.get(r.delegationId) ?? 0,
          this.#serverRetryNotBefore.get(r.delegationId) ?? 0,
          this.#now() + delay
        );
        this.#retryNotBefore.set(r.delegationId, deadline);
        this.#serverRetryNotBefore.set(r.delegationId, deadline);
        this.#rateLimitActions.set(r.delegationId, error.action);
        const episode = this.#failures.get(r.delegationId);
        if (episode) episode.since += deadline - this.#now();
        this.options.record?.('recovery_state', {
          team_id: r.teamId,
          stage: 'waiting',
          reason: `rate_limited_${error.action}`,
          error_code: 'RATE_LIMITED',
          request_id: requestId,
          delegation_id: r.delegationId
        });
        this.#schedule(r, deadline - this.#now());
        // A first rotation can be refused before this registration has a claim checkpoint.
        // Save the request and server deadline before a restart can forget the wait.
        if (!this.#checkpoints.some(c => c.delegationId === r.delegationId))
          await this.#checkpoint(r, requestId, null, 'claiming').catch(() => undefined);
        else await this.#save().catch(() => undefined);
        return;
      }
      if (code === 'RATE_LIMITED' && error instanceof RecoveryRequestError && error.action) {
        // Other recovery actions may hold execution authority. Keep their existing
        // reconciliation path, but retain which request received the refusal.
        this.options.record?.('recovery_state', {
          team_id: r.teamId,
          stage: 'refused',
          reason: `rate_limited_${error.action}`,
          error_code: 'RATE_LIMITED',
          request_id: requestId,
          delegation_id: r.delegationId
        });
      }
      if (code === 'BACKEND_UNREACHABLE') {
        // Soty's own server did not answer: this computer has no network, slept, or the
        // platform is briefly away. Nothing about the work is known to have failed, so it is
        // not an episode of the retry budget and never parks the delegation: the worker asks
        // again after a growing, jittered pause (two minutes at most, so a wake or a returned
        // network is noticed well inside the server's fifteen minutes of patience), and the
        // next attempt starts where every attempt starts — reconciling what was in flight.
        const outage = this.#outages.get(r.delegationId) ?? {
          count: 0,
          since: this.#now(),
          attempt
        };
        const steps = RECOVERY_BUDGET.backendWaitMs;
        const base = steps[Math.min(outage.count, steps.length - 1)]!;
        const asked = error instanceof RecoveryRequestError ? error.retryAfterMs : 0;
        const delay = Math.max(
          Math.round(base * (0.8 + Math.random() * 0.4)),
          Math.min(GATEWAY_PAUSE_MAX_MS, asked)
        );
        if (outage.count === 0)
          this.options.record?.('recovery_state', {
            team_id: r.teamId,
            error_code: 'BACKEND_UNREACHABLE',
            stage: 'waiting',
            reason: 'backend_unreachable',
            request_id: requestId,
            delegation_id: r.delegationId
          });
        this.#outages.set(r.delegationId, {
          count: outage.count + 1,
          since: outage.since,
          attempt
        });
        this.#retryNotBefore.set(
          r.delegationId,
          Math.max(this.#retryNotBefore.get(r.delegationId) ?? 0, this.#now() + delay)
        );
        // Scheduled before the journal is written: a disk that refuses the write must not
        // be what stops this computer from asking again.
        this.#schedule(
          r,
          Math.max(delay, (this.#retryNotBefore.get(r.delegationId) ?? 0) - this.#now())
        );
        await this.#save().catch(() => undefined);
        return;
      }
      if (code === 'PROCESS_RESULT_UNCERTAIN') {
        const saved = this.#checkpoints.find(c => c.delegationId === r.delegationId);
        await this.#checkpoint(
          r,
          requestId,
          saved?.operationId ?? null,
          'blocked',
          'checkpoint_unavailable',
          'PROCESS_RESULT_UNCERTAIN'
        );
        this.#schedule(r, RECOVERY_BUDGET.probeMs);
        return;
      }
      if (code === 'SPACE_BLOCKED') {
        this.#paused.add(r.delegationId);
        this.#schedule(r, RECOVERY_BUDGET.probeMs);
        return;
      }
      // A refusal Drive gave one video's work is not this computer's permission. A full storage
      // or a connection to renew is not a blip either (072): the variant is already closed with
      // that code, so the worker pauses with it, reports it, and resumes later or on «Спробувати
      // ще раз». A held legacy claim (stage 'running') still settles on the next tick first.
      const drivePause = DRIVE_TERMINAL_PAUSE_MS[code];
      const held = this.#checkpoints.find(c => c.delegationId === r.delegationId);
      if (error instanceof DriveRefusedProcess && drivePause && held?.stage !== 'running') {
        this.#failures.delete(r.delegationId);
        this.#retryNotBefore.set(
          r.delegationId,
          Math.max(this.#retryNotBefore.get(r.delegationId) ?? 0, this.#now() + drivePause)
        );
        await this.#checkpoint(r, requestId, null, 'blocked', 'retry_exhausted', code);
        await this.#reportBlock(r, drivePause);
        this.#schedule(r, drivePause);
        return;
      }
      // Any other Drive refusal takes the bounded retry path below (self-resuming), with its
      // code in the journal.
      const permanentCode = (
        error instanceof DriveRefusedProcess
          ? []
          : ([
              'AUTH_REQUIRED',
              'PERMISSION_DENIED',
              'INVALID_INPUT',
              // INVALID_RESPONSE is not here: the server answers it for a database failure
              // it could not classify, and a malformed reply is just as likely to be
              // transient. It takes the bounded retry path below (hourly at worst).
              'AGENT_UPDATE_REQUIRED'
            ] as const)
      ).find(candidate => candidate === code);
      if (permanentCode) {
        // None of these is the last word: a refused credential is renewed by the next open page
        // and asked about once an hour meanwhile, rights may be given back, and an app or a
        // server may be updated. The pause is long, and it always ends (CORE.md, R2).
        const reask =
          permanentCode === 'PERMISSION_DENIED' ? PERMISSION_REASK_MS : REJECTED_REASK_MS;
        if (permanentCode === 'AUTH_REQUIRED') this.#rejectedCredentials.add(r.delegationId);
        this.#retryNotBefore.set(r.delegationId, this.#now() + reask);
        await this.#checkpoint(
          r,
          requestId,
          null,
          'blocked',
          permanentCode === 'PERMISSION_DENIED' ? 'permission_revoked' : 'needs_agent_setup',
          permanentCode
        );
        // Scheduled before the report: nothing that happens to it may end the asking.
        this.#schedule(r, reask);
        // A revoked permission and a refused credential are the server's own verdicts (and a
        // refused credential cannot probe). The server hears of the other two (072).
        if (permanentCode === 'INVALID_INPUT' || permanentCode === 'AGENT_UPDATE_REQUIRED')
          await this.#reportBlock(r, reask);
        return;
      }
      let episode = this.#failures.get(r.delegationId);
      if (!episode) {
        const history = (this.#episodes.get(r.delegationId) ?? []).filter(
          t => t > this.#now() - 3_600_000
        );
        if (history.length >= RECOVERY_BUDGET.episodesPerHour) {
          await this.#checkpoint(
            r,
            requestId,
            null,
            'blocked',
            'retry_exhausted',
            diagnosticCode(error)
          );
          const resumeIn = Math.max(
            RECOVERY_BUDGET.probeMs,
            Math.min(...history) + 3_600_000 - this.#now()
          );
          await this.#reportBlock(r, resumeIn);
          this.#schedule(r, resumeIn);
          return;
        }
        this.#episodes.set(r.delegationId, [...history, this.#now()]);
        episode = { count: 0, since: this.#now() };
      }
      const baseDelay = RECOVERY_BUDGET.retryMs[episode.count];
      const retryAfter = error instanceof RecoveryRequestError ? error.retryAfterMs : 0;
      if (retryAfter > 0) {
        const serverDeadline = this.#now() + retryAfter;
        this.#retryNotBefore.set(r.delegationId, serverDeadline);
        this.#serverRetryNotBefore.set(r.delegationId, serverDeadline);
      } else if (!this.#serverRetryNotBefore.has(r.delegationId)) {
        this.#serverRetryNotBefore.set(r.delegationId, 0);
      }
      const delay =
        baseDelay === undefined
          ? undefined
          : Math.max(Math.round(baseDelay * (0.8 + Math.random() * 0.4)), retryAfter);
      episode.count = Math.min(6, episode.count + 1);
      this.#failures.set(r.delegationId, episode);
      if (delay === undefined || this.#now() - episode.since + delay > RECOVERY_BUDGET.episodeMs) {
        this.#retryNotBefore.set(
          r.delegationId,
          Math.max(
            this.#retryNotBefore.get(r.delegationId) ?? 0,
            this.#now() + RECOVERY_BUDGET.probeMs
          )
        );
        await this.#checkpoint(
          r,
          requestId,
          null,
          'blocked',
          'retry_exhausted',
          diagnosticCode(error)
        );
        const history = (this.#episodes.get(r.delegationId) ?? []).filter(
          time => time > this.#now() - 3_600_000
        );
        const resumeIn = Math.max(
          RECOVERY_BUDGET.probeMs,
          retryAfter,
          history.length >= RECOVERY_BUDGET.episodesPerHour
            ? Math.min(...history) + 3_600_000 - this.#now()
            : 0
        );
        // A server that asked for a pause (Retry-After) is not probed before it ends: the
        // probe that resumes the work then carries the state.
        await this.#reportBlock(r, retryAfter > 0 ? 0 : resumeIn);
        this.#schedule(r, resumeIn);
        return;
      }
      this.#retryNotBefore.set(r.delegationId, this.#now() + delay);
      await this.#save();
      this.#schedule(r, delay);
    } finally {
      // Taken and not used: a variant ran instead, or the tick ended before the claim.
      if (claimTurn) this.#claimTurns.forget(r.delegationId);
    }
  }
}
