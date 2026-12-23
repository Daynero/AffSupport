import { request, requestBody } from './client';
import { invokeTeamFunction } from './team';
import { publicConfig } from '../lib/config';
import { ensureAgentEntitlement } from './entitlement';
import { rememberRecoveryInstallation } from './recovery-installation';
import { requireSupabaseClient } from '../lib/supabase';
import { agentIdentityRevision } from './entitlement-retirement';
import { withReadDeadline } from '../team/readCoordinator';
import { withRecoveryLock } from './recovery-lock';

export const RECOVERY_CHANGED = 'soty.recovery.changed';
/** Notify this page and other same-origin tabs without sharing credentials or team data. */
function notifyRecoveryChanged() {
  window.dispatchEvent(new Event(RECOVERY_CHANGED));
  try {
    window.localStorage.setItem(RECOVERY_CHANGED, crypto.randomUUID());
  } catch {
    // Storage can be disabled; returning tabs also re-read ownership on focus.
  }
}
export interface BackgroundRecoveryStatus {
  enabled: boolean;
  installationId: string;
  state: string;
  reason: string | null;
  /** The native worker’s current refusal or server-imposed wait, when known. */
  errorCode?: string;
  /** Missing on older native apps, which cannot safely coalesce automatic setup. */
  automaticSetup?: 'eligible' | 'pending' | 'ready' | 'blocked' | 'retiring';
}
export interface RecoverySetupObservation {
  flowId: string;
  stage: 'ownership' | 'enroll' | 'delegate' | 'confirm' | 'ready';
  outcome: 'started' | 'succeeded' | 'failed' | 'canceled';
  errorCode?: string;
}
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function status(value: unknown): BackgroundRecoveryStatus {
  if (
    !record(value) ||
    typeof value.enabled !== 'boolean' ||
    typeof value.installationId !== 'string' ||
    typeof value.state !== 'string' ||
    (value.reason !== null && typeof value.reason !== 'string') ||
    (value.automaticSetup !== undefined &&
      !['eligible', 'pending', 'ready', 'blocked', 'retiring'].includes(
        String(value.automaticSetup)
      ))
  )
    throw new Error('INVALID_RESPONSE');
  return {
    enabled: value.enabled,
    installationId: value.installationId,
    state: value.state,
    reason: value.reason,
    ...(typeof value.errorCode === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/u.test(value.errorCode)
      ? { errorCode: value.errorCode }
      : {}),
    ...(value.automaticSetup !== undefined
      ? { automaticSetup: value.automaticSetup as BackgroundRecoveryStatus['automaticSetup'] }
      : {})
  };
}
function challenge(value: unknown): value is { challengeId: string } {
  return (
    record(value) &&
    typeof value.challengeId === 'string' &&
    /^[0-9a-f-]{36}$/iu.test(value.challengeId)
  );
}
export async function backgroundRecoveryStatus(teamId: string, signal?: AbortSignal) {
  const url = `/api/team/recovery/${encodeURIComponent(teamId)}`;
  return status(await (signal ? request<unknown>(url, 'GET', signal) : request<unknown>(url)));
}

/** A lost reply to `confirm` is asked again with the same ticket: the server answers the same. */
export const CONFIRM_RETRIES = 3;
export const CONFIRM_RETRY_MS = 2_000;
const DEFINITE_REFUSALS = new Set(['AUTH_REQUIRED', 'PERMISSION_DENIED', 'EXPIRED']);
/** Codes that say nothing about what the server did; everything else is an answer. */
const NO_ANSWER = new Set([
  'CONNECTION_FAILED',
  'TIMEOUT',
  'WORKSPACE_READ_TIMEOUT',
  'DRIVE_UNAVAILABLE',
  'AGENT_ERROR',
  'INTERNAL_ERROR'
]);
function replyLost(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  // Not a code at all: the transport or an unreadable 5xx body.
  if (!/^[A-Z][A-Z0-9_]{1,63}$/u.test(error.message)) return true;
  const status = (error as Error & { status?: number }).status;
  return NO_ANSWER.has(error.message) || (typeof status === 'number' && status >= 500);
}

interface RecoveryScope {
  actorId: string;
  isCurrent: () => boolean;
  signal?: AbortSignal;
  /**
   * A space nobody is looking at is set up without the change pulse: the pulse makes every open
   * page read its own space again, and would cut that space's own setup short. Nor does it sign
   * this person in to Soty: another one may be working there from another browser, and signing in
   * over them ends their work. Soty itself refuses a person it does not hold.
   */
  quiet?: boolean;
  onSetupStage?: (event: RecoverySetupObservation) => void;
  /** Only an explicit new-work action may waive a prior local retry cooldown. */
  resumeBlockedWork?: boolean;
  /** Diagnostics of that waived cooldown; the flow ID also reaches the native journal. */
  onRetry?: (flowId: string, outcome: 'started' | 'succeeded' | 'failed', code?: string) => void;
}

/**
 * One native-owned setup, shared by tabs. The actor and native identity fence
 * are rechecked across every asynchronous boundary; an old page never enrolls
 * whichever account happens to be signed in by the time its reply arrives.
 */
export function ensureBackgroundRecovery(
  teamId: string,
  scope: RecoveryScope
): Promise<BackgroundRecoveryStatus> {
  // Taken before the wait: an identity change while another tab works still cancels this one.
  const identityRevision = agentIdentityRevision();
  return withRecoveryLock(teamId, scope.signal, () =>
    setUpRecovery(teamId, scope, identityRevision)
  );
}

async function setUpRecovery(
  teamId: string,
  scope: RecoveryScope,
  identityRevision: ReturnType<typeof agentIdentityRevision>
): Promise<BackgroundRecoveryStatus> {
  const flowId = crypto.randomUUID();
  const scopeSignal = scope.signal ?? new AbortController().signal;
  const bounded = <T>(run: (signal: AbortSignal) => Promise<T>) =>
    withReadDeadline(run, scopeSignal, 10_000);
  let stage: RecoverySetupObservation['stage'] = 'ownership';
  const observe = (outcome: RecoverySetupObservation['outcome'], errorCode?: string) => {
    try {
      scope.onSetupStage?.({ flowId, stage, outcome, ...(errorCode ? { errorCode } : {}) });
    } catch {
      // Diagnostics must not prevent or change ownership.
    }
  };
  const current = async () => {
    if (scope.signal?.aborted || !scope.isCurrent() || identityRevision !== agentIdentityRevision())
      throw new Error('ENTITLEMENT_SIGNIN_REQUIRED');
    const { data, error } = await bounded(() => requireSupabaseClient().auth.getSession());
    if (
      error ||
      data.session?.user.id !== scope.actorId ||
      scope.signal?.aborted ||
      !scope.isCurrent() ||
      identityRevision !== agentIdentityRevision()
    )
      throw new Error('ENTITLEMENT_SIGNIN_REQUIRED');
  };
  observe('started');
  try {
    if (!publicConfig.ok) throw new Error('INVALID_RESPONSE');
    await current();
    if (!scope.quiet) {
      await bounded(signal => ensureAgentEntitlement(signal));
      await current();
    }
    let ownership = await bounded(signal => backgroundRecoveryStatus(teamId, signal));
    await current();
    if (!ownership.automaticSetup) throw new Error('AGENT_UPDATE_REQUIRED');
    if (ownership.automaticSetup === 'ready' && ownership.enabled) {
      observe('succeeded');
      stage = 'ready';
      if (
        scope.resumeBlockedWork &&
        ownership.state === 'blocked' &&
        ['checkpoint_unavailable', 'retry_exhausted'].includes(ownership.reason ?? '')
      ) {
        observe('started');
        // The existing native retry retains the request/held grant and server
        // Retry-After. It settles uncertain work instead of executing it again.
        let retryRefused = false;
        const retryFlow = scope.onRetry ? crypto.randomUUID() : null;
        const retried = (outcome: 'started' | 'succeeded' | 'failed', code?: string) => {
          try {
            if (retryFlow) scope.onRetry?.(retryFlow, outcome, code);
          } catch {
            // Diagnostics cannot change the retry.
          }
        };
        retried('started');
        try {
          const resumed: unknown = await bounded(signal =>
            requestBody(
              '/api/team/recovery/retry',
              { teamId, ...(retryFlow ? { flowId: retryFlow } : {}) },
              'POST',
              signal
            )
          );
          await current();
          if (!record(resumed) || resumed.retrying !== true) throw new Error('INVALID_RESPONSE');
          retried('succeeded');
        } catch (error) {
          retried('failed', error instanceof Error ? error.message : undefined);
          if (!(error instanceof Error) || error.message !== 'WRONG_STATE') throw error;
          // Another tab or the worker's own timer may already have resumed it.
          // Adopt only a fresh authoritative state, never the stale blocked read.
          retryRefused = true;
          await current();
        }
        ownership = await bounded(signal => backgroundRecoveryStatus(teamId, signal));
        await current();
        // A computer that found its handle lost while resuming asks to be set up again
        // (2026-11-24): that is the setup below, not «no permission» until the next focus.
        const lostOnResume =
          !!ownership.automaticSetup && ['eligible', 'pending'].includes(ownership.automaticSetup);
        if (!lostOnResume) {
          if (!ownership.enabled || ownership.automaticSetup !== 'ready')
            throw new Error('PERMISSION_DENIED');
          if (
            retryRefused &&
            !['idle', 'claiming', 'running', 'accepted', 'settled'].includes(ownership.state)
          )
            throw new Error('WRONG_STATE');
          notifyRecoveryChanged();
        }
      }
      if (ownership.automaticSetup === 'ready') {
        observe('succeeded');
        return ownership;
      }
    }
    if (!ownership.automaticSetup) throw new Error('AGENT_UPDATE_REQUIRED');
    if (!['eligible', 'pending'].includes(ownership.automaticSetup))
      throw new Error('PERMISSION_DENIED');
    observe('succeeded');
    stage = 'enroll';
    observe('started');
    const endpoint =
      publicConfig.value.supabaseUrl.replace(/\/$/u, '') + '/functions/v1/team-recovery';
    const value: unknown = await bounded(signal =>
      requestBody(
        '/api/team/recovery/enroll',
        {
          teamId,
          endpoint,
          automatic: true,
          actorId: scope.actorId
        },
        'POST',
        signal
      )
    );
    await current();
    if (!record(value) || typeof value.installationId !== 'string')
      throw new Error('INVALID_RESPONSE');
    rememberRecoveryInstallation(value.installationId);
    if (value.enabled !== true) {
      if (
        typeof value.enrollmentId !== 'string' ||
        !/^[0-9a-f-]{36}$/iu.test(value.enrollmentId) ||
        typeof value.ticketDigest !== 'string' ||
        !/^[0-9a-f]{64}$/u.test(value.ticketDigest)
      )
        throw new Error('INVALID_RESPONSE');
      observe('succeeded');
      stage = 'delegate';
      observe('started');
      const granted = await bounded(signal =>
        invokeTeamFunction(
          'team-recovery',
          {
            action: 'delegate',
            teamId,
            installationId: value.installationId,
            ticketDigest: value.ticketDigest,
            automatic: true,
            expectedActorId: scope.actorId,
            ...(typeof value.renewalDelegationId === 'string'
              ? { renewalDelegationId: value.renewalDelegationId }
              : {})
          },
          challenge,
          { signal }
        )
      );
      await current();
      observe('succeeded');
      stage = 'confirm';
      observe('started');
      for (let attempt = 0; ; attempt += 1) {
        try {
          const confirmed: unknown = await bounded(signal =>
            requestBody(
              '/api/team/recovery/confirm',
              { enrollmentId: value.enrollmentId, challengeId: granted.challengeId },
              'POST',
              signal
            )
          );
          await current();
          if (!record(confirmed) || confirmed.enabled !== true) throw new Error('INVALID_RESPONSE');
          break;
        } catch (error) {
          if (error instanceof Error && DEFINITE_REFUSALS.has(error.message)) {
            // A refusal of a repeated confirm can follow one that already took.
            await current();
            const now = await bounded(signal => backgroundRecoveryStatus(teamId, signal));
            await current();
            if (now.enabled && now.automaticSetup === 'ready') break;
            throw error;
          }
          if (!replyLost(error) || attempt >= CONFIRM_RETRIES) throw error;
          await new Promise(resolve => window.setTimeout(resolve, CONFIRM_RETRY_MS));
          await current();
        }
      }
    }
    observe('succeeded');
    ownership = await bounded(signal => backgroundRecoveryStatus(teamId, signal));
    await current();
    if (!ownership.enabled || ownership.automaticSetup !== 'ready')
      throw new Error('INVALID_RESPONSE');
    stage = 'ready';
    observe('succeeded');
    if (!scope.quiet) notifyRecoveryChanged();
    return ownership;
  } catch (error) {
    const code =
      error instanceof Error && /^[A-Z][A-Z0-9_]{1,63}$/u.test(error.message)
        ? error.message
        : 'DRIVE_UNAVAILABLE';
    observe(code === 'ENTITLEMENT_SIGNIN_REQUIRED' ? 'canceled' : 'failed', code);
    throw error;
  }
}
/**
 * The quiet repair for a Soty that keeps a refused credential and reports «blocked» instead of
 * «eligible» (CORE.md, #27): the old record is dropped, and the page's own setup makes a new one.
 * The server first: a record dropped here while its delegation stayed live there left a delegation
 * nobody holds, and the next setup was refused for it.
 */
export async function resetRefusedBackgroundCredential(
  teamId: string,
  quiet = false
): Promise<void> {
  const signal = new AbortController().signal;
  const bounded = <T>(run: (signal: AbortSignal) => Promise<T>) =>
    withReadDeadline(run, signal, 10_000);
  const current = await bounded(signal => backgroundRecoveryStatus(teamId, signal));
  await bounded(signal =>
    invokeTeamFunction(
      'team-recovery',
      { action: 'revoke', teamId, installationId: current.installationId },
      (value): value is { revoked: boolean } => record(value) && value.revoked === true,
      { signal }
    )
  );
  try {
    await bounded(signal =>
      request(`/api/team/recovery/${encodeURIComponent(teamId)}`, 'DELETE', signal)
    );
  } finally {
    if (!quiet) notifyRecoveryChanged();
  }
}
