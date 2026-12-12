import { isRecord } from './contract.js';

/** Actor-bound desktop protocol. A version marker is compatibility, not identity proof. */
export const TEAM_RECOVERY_PROTOCOL_VERSION = 2;

/**
 * How the computer keeps the job it holds. 2: outside its credential, so a job of any size
 * survives (production 2026-12-05: an R2 updater's spare outgrew the macOS Keychain line and
 * was read back as a lost credential). The server gives a spare only to an agent that says 2.
 */
export const TEAM_RECOVERY_CLAIM_STORE_VERSION = 2;

/** Closed native retirement observations; local preparation is not server acknowledgement. */
export const RECOVERY_RETIREMENT_STAGES = [
  'pending_server',
  'server_confirmed',
  'pending_local_cleanup',
  'local_complete',
  'server_unknown'
] as const;
export type RecoveryRetirementStage = (typeof RECOVERY_RETIREMENT_STAGES)[number];

export const RECOVERY_REASONS = [
  'waiting_agent',
  'waiting_drive',
  'needs_agent_setup',
  'permission_revoked',
  'manually_disabled',
  'user_cancelled',
  'source_changed',
  'source_missing',
  'checkpoint_unavailable',
  'queue_registration_failed',
  'retry_exhausted',
  'superseded',
  'unknown'
] as const;
export type RecoveryReason = (typeof RECOVERY_REASONS)[number];
export const RECOVERY_STATES = [
  'registered',
  'running',
  'waiting_dependency',
  'partial',
  'completed',
  'superseded'
] as const;
export type RecoveryState = (typeof RECOVERY_STATES)[number];
/** Classified screen preparation failures occur before any output upload. */
export const RECOVERY_PREUPLOAD_FAILURE_CODES = [
  'RESTITCH_SCREEN_FETCH_FAILED',
  'RESTITCH_SCREEN_UNAVAILABLE',
  'RESTITCH_SCREEN_UNSUPPORTED'
] as const;
/**
 * What else a computer may say of a job it claimed and could not make: the run ended before
 * any upload, for a reason the same run would meet again — the video, its pictures, the
 * settings, this computer's disk. The server closes the run with that code and the job takes
 * its next attempt by the queue's own rule.
 *
 * The computer used to say nothing of them (beta and production, 2026-12-10): the run stayed
 * open on the server, the computer kept the job and asked to settle it until its key lapsed,
 * and the space's background work stopped for good. It is the vocabulary a variation of a
 * Drive set is closed with (`variant_complete`): the stitcher's closed list (STITCH_ERROR_CODES
 * without the pictures above and without an interrupted run), then the refusals of the source.
 *
 * Not here, on purpose: what is about the surroundings and not the video — the storage or the
 * network did not answer, the run was stopped or interrupted, a failure nobody classified. A
 * run that ended so is given up without a report; the server closes it once its lease has
 * lapsed and puts the job back without spending one of its attempts.
 *
 * Spelled out, not derived: the database holds the same list (migration 20261231948000), and a
 * page that never reads this one does not carry it. tests/team-recovery-handler.test.ts asks a
 * decision for every stitcher code; tests/team-recovery-delegation.test.ts holds the database
 * to this list.
 */
export const RECOVERY_RUN_FAILURE_CODES: readonly string[] = [
  'RESTITCH_SCREEN_CANDIDATES_EXHAUSTED',
  'RESTITCH_SCREEN_PREVIOUS_FAILURES',
  'RESTITCH_SCREEN_BYTE_LIMIT',
  'RESTITCH_SCREEN_IO_LIMIT',
  'RESTITCH_SCREEN_ACCOUNTING_UNCERTAIN',
  'STITCH_TOOL_FAILED',
  'STITCH_PATH_INVALID',
  'STITCH_PLAN_VIDEO_CODEC',
  'STITCH_PLAN_AUDIO_CODEC',
  'STITCH_PLAN_VARIABLE_FRAME_RATE',
  'STITCH_PLAN_CONTAINER',
  'STITCH_PLAN_UNREADABLE',
  'STITCH_PLAN_NOTHING_TO_REMOVE',
  'STITCH_PLAN_NO_SCREENS',
  'STITCH_OUTPUT_UNWRITABLE',
  'STITCH_VERIFICATION_FAILED',
  'STITCH_IMAGE_UNAVAILABLE',
  'STITCH_JOIN_FAILED',
  'STITCH_AUDIO_MISMATCH',
  'MEDIA_TOOL_UNAVAILABLE',
  'SILENCE_BANK_FAILED',
  'SCREEN_ENCODE_FAILED',
  'SCREEN_SILENCE_FAILED',
  'SCREEN_MUX_FAILED',
  'BODY_PREPARE_FAILED',
  'BODY_REMUX_FAILED',
  'BODY_HEAD_FAILED',
  'BODY_TAIL_FAILED',
  'BODY_AUDIO_MISMATCH',
  'BODY_RECOVERY_FAILED',
  'BODY_RECOVERY_VERIFICATION_FAILED',
  'BODY_TIMING_UNREADABLE',
  'BODY_JOIN_FAILED',
  'RESTITCH_SCREEN_SELECTION_LIMIT',
  'RESTITCH_NO_SCREENS',
  'RESTITCH_INVALID',
  'RESTITCH_SOURCE_FORBIDDEN',
  'UNSUPPORTED_MEDIA',
  'SOURCE_CHANGED',
  'TOO_LARGE',
  'DISK_FULL'
];
export const RECOVERY_BUDGET = Object.freeze({
  enrollmentMs: 120_000,
  refreshMs: 30 * 24 * 60 * 60_000,
  credentialMs: 300_000,
  rotationReplayMs: 60_000,
  rotationMs: 240_000,
  claimMs: 30_000,
  probeMs: 60_000,
  heartbeatMs: 30_000,
  leaseMs: 120_000,
  requestMs: 10_000,
  /**
   * Variant admission works in Drive (and may rebase the set) before it answers. The broker
   * itself waits 40 s for that work, then answers: 45 s here left five seconds for everything
   * around it, and an admission the server had finished read as a lost reply.
   */
  admitRequestMs: 60_000,
  episodeMs: 600_000,
  /** Self-resumes per hour, spaced by a doubling pause up to episodeBackoffMaxMs. */
  episodesPerHour: 8,
  episodeBackoffMaxMs: 15 * 60_000,
  installationClaimsPerMinute: 12,
  installationProbesPerMinute: 6,
  retryMs: [2_000, 4_000, 8_000, 16_000, 30_000] as readonly number[],
  /**
   * Soty's own server did not answer (BACKEND_UNREACHABLE): the pauses between asking again,
   * the last one repeated. A wait for the network, never an episode of the retry budget — a
   * laptop that slept or lost Wi-Fi used to spend the hour's budget on it and then sit out the
   * hour while the server gave its work up as silent (production 2026-11-26..12-03).
   */
  backendWaitMs: [5_000, 10_000, 20_000, 40_000, 60_000, 120_000] as readonly number[],
  /**
   * A variant's admission whose reply was lost: the pauses before asking the server whether it
   * holds the operation (and admitting again only when it says it does not). Bounded: after
   * the last one the run ends as before and the worker waits for the network.
   */
  admitRecoveryMs: [2_000, 4_000, 8_000, 16_000, 30_000] as readonly number[]
});
export interface WorkspaceRecovery {
  id: string;
  epoch: number;
  state: RecoveryState;
  registeredAt: string;
  lastProgressAt: string;
  counts: Record<
    'pending' | 'running' | 'waiting' | 'resumed' | 'completed' | 'skipped' | 'blocked',
    number
  >;
  reasons: Array<{
    code: RecoveryReason;
    count: number;
    action: 'agent' | 'drive' | 'retry' | 'none';
  }>;
  canManageRecovery: boolean;
}
export function parseWorkspaceRecovery(value: unknown): WorkspaceRecovery | null {
  if (
    !isRecord(value) ||
    typeof value.id !== 'string' ||
    !/^[0-9a-f-]{36}$/iu.test(value.id) ||
    typeof value.epoch !== 'number' ||
    !Number.isSafeInteger(value.epoch) ||
    value.epoch < 1 ||
    !RECOVERY_STATES.some(state => state === value.state) ||
    typeof value.registeredAt !== 'string' ||
    !Number.isFinite(Date.parse(value.registeredAt)) ||
    typeof value.lastProgressAt !== 'string' ||
    !Number.isFinite(Date.parse(value.lastProgressAt)) ||
    !isRecord(value.counts) ||
    !Array.isArray(value.reasons) ||
    value.reasons.length > RECOVERY_REASONS.length ||
    typeof value.canManageRecovery !== 'boolean'
  )
    return null;
  const counts: WorkspaceRecovery['counts'] = {
    pending: 0,
    running: 0,
    waiting: 0,
    resumed: 0,
    completed: 0,
    skipped: 0,
    blocked: 0
  };
  for (const key of Object.keys(counts) as Array<keyof typeof counts>) {
    const count = value.counts[key];
    if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) return null;
    counts[key] = count;
  }
  const reasons: WorkspaceRecovery['reasons'] = [];
  for (const reason of value.reasons) {
    if (
      !isRecord(reason) ||
      !RECOVERY_REASONS.some(code => code === reason.code) ||
      typeof reason.count !== 'number' ||
      !Number.isSafeInteger(reason.count) ||
      reason.count < 1 ||
      !['agent', 'drive', 'retry', 'none'].includes(String(reason.action))
    )
      return null;
    reasons.push({
      code: reason.code as RecoveryReason,
      count: reason.count,
      action: reason.action as WorkspaceRecovery['reasons'][number]['action']
    });
  }
  return {
    id: value.id,
    epoch: value.epoch,
    state: value.state as RecoveryState,
    registeredAt: value.registeredAt,
    lastProgressAt: value.lastProgressAt,
    counts,
    reasons,
    canManageRecovery: value.canManageRecovery
  };
}
