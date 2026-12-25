import { syncUpdateStateFiles } from '../update/receipt.js';
import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { isRecord, RECOVERY_BUDGET } from '@video-compressor/shared';
import { replaceFile } from './native-restitch-vault.js';
import { currentPlatform } from '../platform/platform.js';

export interface RecoveryCheckpoint {
  delegationId: string;
  requestId: string;
  operationId: string | null;
  stage: 'claiming' | 'accepted' | 'running' | 'settled' | 'blocked';
  reason: string | null;
  updatedAt: string;
  retryEpisodes?: number[];
  retryNotBefore?: number;
  /** Server floor; zero explicitly distinguishes a local-only cooldown from a legacy journal. */
  serverRetryNotBefore?: number;
  /** Earliest safe probe, independent of the claim/retry budget. */
  probeNotBefore?: number;
  rateLimitAction?: 'probe' | 'claim' | 'rotate';
  retryAttempt?: number;
  retrySince?: number;
  /** When this delegation last asked for work: the server's 30 seconds outlive a restart. */
  claimedAt?: number;
  /** 072: the code that parked this delegation, while `stage` is 'blocked'. */
  blockCode?: string;
  /** 072: the blocked code the server last accepted from this computer; absent: it holds none. */
  reportedBlock?: string;
}
const BLOCK_CODE = /^[A-Z][A-Z0-9_]{1,63}$/u;
export interface RecoveryRegistration {
  actorId?: string;
  revoking?: boolean;
  revocationConfirmed?: boolean;
  teamId: string;
  installationId: string;
  endpoint: string;
  delegationId: string;
  account: string;
}
export interface RecoveryEnrollmentMetadata {
  id: string;
  actorId: string;
  teamId: string;
  installationId: string;
  endpoint: string;
  account: string;
  createdAt?: number;
  renewalDelegationId?: string;
}
const UUID = /^[0-9a-f-]{36}$/iu;
export function parseRecoveryCheckpoint(value: unknown): RecoveryCheckpoint | null {
  if (
    !isRecord(value) ||
    typeof value.delegationId !== 'string' ||
    !UUID.test(value.delegationId) ||
    typeof value.requestId !== 'string' ||
    !UUID.test(value.requestId) ||
    (value.operationId !== null &&
      (typeof value.operationId !== 'string' || !UUID.test(value.operationId))) ||
    !['claiming', 'accepted', 'running', 'settled', 'blocked'].includes(String(value.stage)) ||
    (value.reason !== null &&
      (typeof value.reason !== 'string' || !/^[a-z_]{1,48}$/u.test(value.reason))) ||
    (value.retryEpisodes !== undefined &&
      (!Array.isArray(value.retryEpisodes) ||
        value.retryEpisodes.length > RECOVERY_BUDGET.episodesPerHour ||
        value.retryEpisodes.some(t => typeof t !== 'number' || !Number.isFinite(t) || t < 0))) ||
    (value.retryNotBefore !== undefined &&
      (typeof value.retryNotBefore !== 'number' ||
        !Number.isFinite(value.retryNotBefore) ||
        value.retryNotBefore < 0)) ||
    (value.serverRetryNotBefore !== undefined &&
      (typeof value.serverRetryNotBefore !== 'number' ||
        !Number.isFinite(value.serverRetryNotBefore) ||
        value.serverRetryNotBefore < 0)) ||
    (value.probeNotBefore !== undefined &&
      (typeof value.probeNotBefore !== 'number' ||
        !Number.isFinite(value.probeNotBefore) ||
        value.probeNotBefore < 0)) ||
    (value.retryAttempt !== undefined &&
      (typeof value.retryAttempt !== 'number' ||
        !Number.isInteger(value.retryAttempt) ||
        value.retryAttempt < 0 ||
        value.retryAttempt > 6)) ||
    (value.retrySince !== undefined &&
      (typeof value.retrySince !== 'number' ||
        !Number.isFinite(value.retrySince) ||
        value.retrySince < 0)) ||
    typeof value.updatedAt !== 'string' ||
    !Number.isFinite(Date.parse(value.updatedAt))
  )
    return null;
  // Advisory only (a report to the server): a malformed one is dropped, never refused.
  const blockCode =
    value.stage === 'blocked' &&
    typeof value.blockCode === 'string' &&
    BLOCK_CODE.test(value.blockCode)
      ? value.blockCode
      : undefined;
  const reportedBlock =
    typeof value.reportedBlock === 'string' && BLOCK_CODE.test(value.reportedBlock)
      ? value.reportedBlock
      : undefined;
  const claimedAt =
    typeof value.claimedAt === 'number' && Number.isFinite(value.claimedAt) && value.claimedAt > 0
      ? value.claimedAt
      : undefined;
  return {
    delegationId: value.delegationId,
    requestId: value.requestId,
    operationId: value.operationId,
    stage: value.stage as RecoveryCheckpoint['stage'],
    reason: value.reason,
    updatedAt: value.updatedAt,
    ...(Array.isArray(value.retryEpisodes)
      ? { retryEpisodes: value.retryEpisodes as number[] }
      : {}),
    ...(typeof value.retryAttempt === 'number' ? { retryAttempt: value.retryAttempt } : {}),
    ...(typeof value.retrySince === 'number' ? { retrySince: value.retrySince } : {}),
    ...(typeof value.retryNotBefore === 'number' ? { retryNotBefore: value.retryNotBefore } : {}),
    ...(typeof value.serverRetryNotBefore === 'number'
      ? { serverRetryNotBefore: value.serverRetryNotBefore }
      : {}),
    ...(typeof value.probeNotBefore === 'number' ? { probeNotBefore: value.probeNotBefore } : {}),
    ...(value.rateLimitAction === 'probe' ||
    value.rateLimitAction === 'claim' ||
    value.rateLimitAction === 'rotate'
      ? { rateLimitAction: value.rateLimitAction }
      : {}),
    ...(claimedAt ? { claimedAt } : {}),
    ...(blockCode ? { blockCode } : {}),
    ...(reportedBlock ? { reportedBlock } : {})
  };
}
/**
 * How many spaces one computer works for. Only a bound for the journal's size, far above what a
 * person has: the server's limits are shared between the spaces by turns (recovery-turns.ts).
 */
export const RECOVERY_MAX_SPACES = 50;
/** For each space also the credential being replaced: the new one is stored first. */
const MAX_RECORDS = 2 * RECOVERY_MAX_SPACES;
/** Atomic, environment-scoped metadata only. Secrets live in platform storage. */
export class RecoveryJournal {
  #chain: Promise<void> = Promise.resolve();
  constructor(readonly root: string) {}
  async load(): Promise<{
    registrations: RecoveryRegistration[];
    checkpoints: RecoveryCheckpoint[];
    enrollments?: RecoveryEnrollmentMetadata[];
  }> {
    const file = path.join(this.root, 'recovery.json');
    let value: unknown;
    try {
      if ((await stat(file)).size > 256 * 1024) throw new Error('INVALID_RESPONSE');
      value = JSON.parse(await readFile(file, 'utf8'));
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
        return { registrations: [], checkpoints: [] };
      // The disk or an antivirus would not give the file now; its content is still good. Only
      // content that cannot be understood is damage (the caller sets such a journal aside).
      if (error instanceof Error && 'code' in error && typeof error.code === 'string')
        throw new Error('AGENT_REQUIRED', { cause: error });
      throw new Error('INVALID_RESPONSE', { cause: error });
    }
    if (
      !isRecord(value) ||
      !Array.isArray(value.registrations) ||
      !Array.isArray(value.checkpoints) ||
      value.registrations.length > MAX_RECORDS ||
      value.checkpoints.length > MAX_RECORDS ||
      (value.enrollments !== undefined &&
        (!Array.isArray(value.enrollments) || value.enrollments.length > RECOVERY_MAX_SPACES))
    )
      throw new Error('INVALID_RESPONSE');
    const registrations: RecoveryRegistration[] = [];
    for (const item of value.registrations) {
      if (
        !isRecord(item) ||
        typeof item.teamId !== 'string' ||
        !UUID.test(item.teamId) ||
        typeof item.installationId !== 'string' ||
        !UUID.test(item.installationId) ||
        typeof item.delegationId !== 'string' ||
        !UUID.test(item.delegationId) ||
        typeof item.endpoint !== 'string' ||
        item.endpoint.length > 2048 ||
        typeof item.account !== 'string' ||
        !/^soty-recovery-[a-z0-9-]{1,100}$/u.test(item.account) ||
        (item.actorId !== undefined &&
          (typeof item.actorId !== 'string' || !UUID.test(item.actorId))) ||
        (item.revoking !== undefined && typeof item.revoking !== 'boolean') ||
        (item.revocationConfirmed !== undefined && typeof item.revocationConfirmed !== 'boolean') ||
        (item.revocationConfirmed === true && item.revoking !== true)
      )
        throw new Error('INVALID_RESPONSE');
      registrations.push({
        teamId: item.teamId,
        installationId: item.installationId,
        delegationId: item.delegationId,
        endpoint: item.endpoint,
        account: item.account,
        ...(typeof item.actorId === 'string' ? { actorId: item.actorId } : {}),
        ...(item.revoking !== undefined ? { revoking: item.revoking as boolean } : {}),
        ...(item.revocationConfirmed !== undefined
          ? { revocationConfirmed: item.revocationConfirmed as boolean }
          : {})
      });
    }
    const checkpoints = value.checkpoints.map(parseRecoveryCheckpoint);
    if (checkpoints.some(item => !item)) throw new Error('INVALID_RESPONSE');
    const enrollments: RecoveryEnrollmentMetadata[] = [];
    for (const item of (value.enrollments ?? []) as unknown[]) {
      if (
        !isRecord(item) ||
        !['id', 'actorId', 'teamId', 'installationId'].every(
          key => typeof item[key] === 'string' && UUID.test(item[key])
        ) ||
        typeof item.endpoint !== 'string' ||
        item.endpoint.length > 2048 ||
        typeof item.account !== 'string' ||
        !/^soty-recovery-enrollment-[a-f0-9]{64}$/u.test(item.account) ||
        (item.renewalDelegationId !== undefined &&
          (typeof item.renewalDelegationId !== 'string' || !UUID.test(item.renewalDelegationId)))
      )
        throw new Error('INVALID_RESPONSE');
      enrollments.push({
        id: item.id as string,
        actorId: item.actorId as string,
        teamId: item.teamId as string,
        installationId: item.installationId as string,
        endpoint: item.endpoint,
        account: item.account,
        ...(typeof item.createdAt === 'number' && Number.isFinite(item.createdAt)
          ? { createdAt: item.createdAt }
          : {}),
        ...(typeof item.renewalDelegationId === 'string'
          ? { renewalDelegationId: item.renewalDelegationId }
          : {})
      });
    }
    return {
      registrations,
      checkpoints: checkpoints.filter((item): item is RecoveryCheckpoint => item !== null),
      ...(enrollments.length ? { enrollments } : {})
    };
  }
  async flushForUpdate(): Promise<void> {
    await this.#chain;
    await syncUpdateStateFiles([path.join(this.root, 'recovery.json')]);
  }
  async quarantine(): Promise<void> {
    // Fixed destination bounds damaged metadata to one copy; never replay guessed state.
    await rename(
      path.join(this.root, 'recovery.json'),
      path.join(this.root, 'recovery.corrupt.json')
    );
  }
  save(value: {
    registrations: RecoveryRegistration[];
    checkpoints: RecoveryCheckpoint[];
    enrollments?: RecoveryEnrollmentMetadata[];
  }): Promise<void> {
    const data = JSON.stringify(value);
    if (
      data.length > 256 * 1024 ||
      value.registrations.length > MAX_RECORDS ||
      value.checkpoints.length > MAX_RECORDS ||
      (value.enrollments?.length ?? 0) > RECOVERY_MAX_SPACES
    )
      return Promise.reject(new Error('TOO_LARGE'));
    const task = this.#chain
      .catch(() => undefined)
      .then(async () => {
        await mkdir(this.root, { recursive: true, mode: 0o700 });
        const temp = path.join(this.root, `.${randomUUID()}.tmp`);
        try {
          // Flushed before it replaces the old journal: after a hard power-off the renamed
          // file must not point at data that never reached the disk. On Windows the rename
          // is retried while antivirus or the search indexer still holds the old file.
          const handle = await open(temp, 'wx', 0o600);
          try {
            await handle.writeFile(data);
            await handle.sync();
          } finally {
            await handle.close();
          }
          await replaceFile(
            temp,
            path.join(this.root, 'recovery.json'),
            currentPlatform() === 'win32'
          );
        } finally {
          await rm(temp, { force: true });
        }
      });
    this.#chain = task;
    return task;
  }
}
