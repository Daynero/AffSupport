import {
  isRecord,
  parseTeamProcessStartResult,
  RECOVERY_BUDGET,
  RESTITCH_TAIL_VIDEO_CAPABILITY
} from '@video-compressor/shared';
import {
  CatalogVariantExecutor,
  type CatalogVariantSnapshot,
  type CatalogVariantChild
} from './catalog-variant-executor.js';
import { catalogVariantProcessAdapter } from './catalog-variant-process.js';
import {
  HEARTBEAT_RETRY_MS,
  heartbeatWatchdog,
  isDefinitiveHeartbeatRefusal,
  retryTransient
} from './heartbeat-tolerance.js';
import type { NativeRestitchEnrollment } from './native-restitch-controller.js';
import type { TeamFileOperationResult } from '@video-compressor/shared';
import type { TeamProcessBridge, TeamProcessRequest } from './process.js';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
/** One native delegation drives one set at a time. The existing recovery
 * transport owns credential rotation and endpoint validation. */
export async function runCatalogVariantRecovery(input: {
  nativeInstanceId: string;
  /** This agent's own functions base (`<backend origin>/functions/v1`). The
   * transfer and finalize URLs are derived from it, never taken from the server
   * response: 1.4.1 production issued beta loopback URLs and the native source
   * guard refused every download locally. */
  functionsBase?: string;
  /** Exact foreground set; never invokes the background global claim. */
  initialSetId?: string;
  call: (action: string, body: Record<string, unknown>) => Promise<Record<string, unknown>>;
  process: Pick<TeamProcessBridge, 'process' | 'cancel'>;
  closureCall?: (action: string, body: Record<string, unknown>) => Promise<Record<string, unknown>>;
  signal: AbortSignal;
  protectedProcess?: (
    request: TeamProcessRequest,
    enroll: (local: NativeRestitchEnrollment) => Promise<Record<string, unknown>>,
    signal: AbortSignal,
    authorize: () => Promise<void>,
    complete: (outcome: 'canceled' | 'failed', code: string) => Promise<Record<string, unknown>>,
    cancellationRequested: () => Promise<boolean>,
    /** The local stitch has ended (any result): its heartbeat stops at once. */
    ended?: () => void
  ) => Promise<TeamFileOperationResult>;
  progress?: (setId: string, ready: number, total: number) => void;
  /** The pauses of a lost admission's recovery; a test passes zeros so it does not wait. */
  admitRecoveryMs?: readonly number[];
}): Promise<string | null> {
  const current = () => {
    if (input.signal.aborted)
      throw new Error(
        input.signal.reason instanceof Error &&
          ['PROCESS_RESULT_UNCERTAIN', 'PERMISSION_DENIED'].includes(input.signal.reason.message)
          ? input.signal.reason.message
          : 'PROCESS_CANCELED'
      );
  };
  const invoke = async (action: string, body: Record<string, unknown>) => {
    current();
    const result = await input.call(action, {
      ...body,
      nativeInstanceId: input.nativeInstanceId,
      variantProtocolVersion: 1
    });
    current();
    return result;
  };
  const claim =
    input.initialSetId === undefined
      ? await invoke('variant_claim', {})
      : { setId: input.initialSetId };
  if (claim.setId === null) return null;
  if (typeof claim.setId !== 'string' || !UUID.test(claim.setId))
    throw new Error('INVALID_RESPONSE');
  const setId = claim.setId;
  const body = (child: Readonly<CatalogVariantChild>) => ({
    setId,
    index: child.index,
    requestId: child.requestId,
    operationId: child.operationId
  });
  let activeChild: Readonly<CatalogVariantChild> | null = null;
  const process = catalogVariantProcessAdapter({
    bridge: {
      cancel: operationId => input.process.cancel(operationId),
      process: async request => {
        const child = activeChild;
        if (!child || child.operationId !== request.operationId)
          throw new Error('PROCESS_RESULT_UNCERTAIN');
        if (
          !input.protectedProcess &&
          isRecord(request.options) &&
          typeof request.options.restitchSelectionRootId === 'string'
        )
          throw new Error('AGENT_UPDATE_REQUIRED');
        const local = new AbortController(),
          signal = AbortSignal.any([input.signal, local.signal]);
        let busy = false,
          closed = false,
          silenced = false,
          interruption: 'PROCESS_CANCELED' | 'PROCESS_RESULT_UNCERTAIN' | null = null;
        // A heartbeat is the server's proof that a stitch is still running. Once
        // the local stitch is over (stopped, failed or done) it must stop at
        // once, or a dead run looks alive and silence recovery never fires
        // (beta 2026-11-11, set ee5595a8: heartbeats for six minutes after the
        // stitch had died while its closure was retried).
        const silence = () => {
          if (silenced) return;
          silenced = true;
          clearInterval(heartbeat);
          if (retry) clearTimeout(retry);
          retry = null;
          watchdog.close();
        };
        const interrupt = (code: 'PROCESS_CANCELED' | 'PROCESS_RESULT_UNCERTAIN') => {
          if (closed) return;
          interruption = code;
          silence();
          local.abort(new Error(code));
          if (!input.protectedProcess) input.process.cancel(request.operationId);
        };
        // Only a definitive answer or 90 s without a successful heartbeat stops
        // the stitch; a heartbeat lost in transport under load is retried.
        const watchdog = heartbeatWatchdog({
          onStall: () => interrupt('PROCESS_RESULT_UNCERTAIN')
        });
        let retry: ReturnType<typeof setTimeout> | null = null;
        const beat = () => {
          if (busy || closed || silenced) return;
          busy = true;
          if (retry) clearTimeout(retry);
          retry = null;
          const startedAt = Date.now();
          void invoke('variant_heartbeat', body(child))
            .then(value => {
              if (closed || silenced) return;
              if (value.registered === true) {
                clearInterval(heartbeat);
                watchdog.close();
                return;
              }
              if (value.continue !== true) {
                interrupt(
                  value.reason === 'canceled' ? 'PROCESS_CANCELED' : 'PROCESS_RESULT_UNCERTAIN'
                );
                return;
              }
              watchdog.alive(startedAt);
            })
            .catch((error: unknown) => {
              if (closed || silenced) return;
              if (isDefinitiveHeartbeatRefusal(error)) {
                interrupt(
                  error instanceof Error && error.message === 'PROCESS_CANCELED'
                    ? 'PROCESS_CANCELED'
                    : 'PROCESS_RESULT_UNCERTAIN'
                );
                return;
              }
              retry = setTimeout(beat, HEARTBEAT_RETRY_MS);
              retry.unref();
            })
            .finally(() => {
              busy = false;
            });
        };
        const heartbeat = setInterval(beat, RECOVERY_BUDGET.heartbeatMs);
        heartbeat.unref();
        const complete = async (outcome: 'canceled' | 'failed', code: string) => {
          const result = await (input.closureCall ?? input.call)('variant_complete', {
            ...body(child),
            nativeInstanceId: input.nativeInstanceId,
            variantProtocolVersion: 1,
            outcome,
            failureCode: code
          });
          if (
            result.operationId !== request.operationId ||
            !['registered', 'terminal', 'unknown'].includes(String(result.kind))
          )
            throw new Error('INVALID_RESPONSE');
          if (
            result.kind === 'registered' &&
            (typeof result.outputId !== 'string' || !UUID.test(result.outputId))
          )
            throw new Error('INVALID_RESPONSE');
          return result;
        };
        try {
          return await (input.protectedProcess
            ? input.protectedProcess(
                request,
                async localEnrollment => {
                  if (
                    localEnrollment.rootOperationId !== request.operationId ||
                    localEnrollment.nativeInstanceId !== input.nativeInstanceId
                  )
                    throw new Error('INVALID_RESPONSE');
                  return invoke('variant_enroll', {
                    ...body(child),
                    enrollment: {
                      enrollmentId: localEnrollment.enrollmentId,
                      proofDigest: localEnrollment.proofDigest
                    }
                  });
                },
                signal,
                async () => {
                  // A read of the variant's process context: repeating it grants
                  // nothing, so a lost reply waits out the run's 90 s budget.
                  const result = await retryTransient(
                    () => invoke('variant_authorize', body(child)),
                    {
                      transient: error =>
                        !isDefinitiveHeartbeatRefusal(error) &&
                        !(error instanceof Error && error.message === 'AUTH_REQUIRED'),
                      signal
                    }
                  );
                  if (result.authorized !== true) throw new Error('PERMISSION_DENIED');
                },
                complete,
                async () => {
                  try {
                    // A probe asks only whether the variant was cancelled; it must
                    // not count as a sign of life of a run that already stopped.
                    const value = await (input.closureCall ?? input.call)('variant_heartbeat', {
                      ...body(child),
                      nativeInstanceId: input.nativeInstanceId,
                      variantProtocolVersion: 1,
                      probe: true
                    });
                    return (
                      value.continue === false &&
                      value.reason === 'canceled' &&
                      value.registered !== true
                    );
                  } catch {
                    return false;
                  }
                },
                silence
              )
            : input.process.process(request));
        } catch (error) {
          if (interruption === 'PROCESS_RESULT_UNCERTAIN')
            throw new Error('PROCESS_RESULT_UNCERTAIN', { cause: error });
          throw asDriveRefusal(error, input.signal);
        } finally {
          closed = true;
          clearInterval(heartbeat);
          if (retry) clearTimeout(retry);
          watchdog.close();
        }
      }
    },
    authorizeExecution: async child => {
      const result = await invoke('variant_dispatch', body(child));
      if (typeof result.executionAllowed !== 'boolean') throw new Error('INVALID_RESPONSE');
      return result.executionAllowed;
    },
    claim: async child => {
      activeChild = child;
      // 086: this agent can make a tail from a video; an older one is never given candidates.
      const result = await invoke('variant_process', {
        ...body(child),
        tailVideo: RESTITCH_TAIL_VIDEO_CAPABILITY
      });
      const parsed = parseTeamProcessStartResult(result);
      if (
        !parsed ||
        parsed.operationId !== child.operationId ||
        typeof result.transferUrl !== 'string' ||
        typeof result.cloudBaseUrl !== 'string' ||
        !isRecord(result.options)
      )
        throw new Error('INVALID_RESPONSE');
      return {
        operationId: parsed.operationId,
        toolId: 'restitch',
        sourceGrant: parsed.sourceGrant,
        finalizeGrant: parsed.finalizeGrant,
        transferUrl: input.functionsBase
          ? input.functionsBase + '/drive-transfer/range'
          : result.transferUrl,
        cloudBaseUrl: input.functionsBase
          ? input.functionsBase + '/drive-ops'
          : result.cloudBaseUrl,
        options: result.options
      } as TeamProcessRequest;
    }
  });
  const executor = new CatalogVariantExecutor(
    {
      load: async () =>
        (await invoke('variant_load', { setId })) as unknown as CatalogVariantSnapshot,
      save: async (expectedRevision, snapshot) => {
        const result = await invoke('variant_save', { setId, expectedRevision, snapshot });
        if (typeof result.saved !== 'boolean') throw new Error('INVALID_RESPONSE');
        return result.saved;
      },
      reconcile: async child => {
        const result = await invoke('variant_reconcile', body(child));
        if (
          result.kind === 'unknown' &&
          isRecord(result.retry) &&
          typeof result.retry.attempt === 'number' &&
          Number.isSafeInteger(result.retry.attempt) &&
          result.retry.attempt >= 1 &&
          result.retry.attempt <= 2
        )
          return { kind: 'unknown', retry: { attempt: result.retry.attempt } };
        if (result.kind === 'absent' || result.kind === 'unknown') return { kind: result.kind };
        if (
          (result.kind === 'registered' || result.kind === 'admitted') &&
          typeof result.operationId === 'string' &&
          UUID.test(result.operationId)
        ) {
          if (result.kind === 'admitted')
            return { kind: 'admitted', operationId: result.operationId };
          if (typeof result.outputId === 'string' && UUID.test(result.outputId))
            return {
              kind: 'registered',
              operationId: result.operationId,
              outputId: result.outputId
            };
        }
        throw new Error('INVALID_RESPONSE');
      },
      admit: async child => {
        const result = await invoke('variant_admit', body(child));
        if (typeof result.operationId !== 'string' || !UUID.test(result.operationId))
          throw new Error('INVALID_RESPONSE');
        return { operationId: result.operationId };
      },
      execute: process
    },
    undefined,
    input.admitRecoveryMs
  );
  try {
    await executor.run(input.signal, (ready, total) => input.progress?.(setId, ready, total));
  } catch (error) {
    // A user's «Зупинити» cancels the set on the server while this run is in
    // flight: the next admission, save or heartbeat is then refused and reads
    // as an uncertain result. Ask the server once; a confirmed cancellation is
    // a clean end of this set, not an uncertainty to park the worker on.
    const code = error instanceof Error ? error.message : '';
    if (
      !input.signal.aborted &&
      CANCEL_CANDIDATE_CODES.has(code) &&
      (await setCanceled(input, setId))
    )
      throw new CatalogVariantSetCanceled(setId, { cause: error });
    throw error;
  }
  return setId;
}

/**
 * Drive refused this video's own work — the storage is full, the destination folder is no
 * longer writable, the connection needs renewing. That is about the video and its Drive, never
 * about this computer's background work: production 2026-11-24, a full Google storage answered
 * every upload 403, and the worker parked the whole space as «permission revoked» («У вас
 * немає дозволу», for good). The code stays the same for everything that reports it.
 */
export class DriveRefusedProcess extends Error {
  constructor(code: string, options?: { cause?: unknown }) {
    super(code, options);
    this.name = 'DriveRefusedProcess';
  }
}
const DRIVE_PROCESS_REFUSALS = new Set(['PERMISSION_DENIED', 'DRIVE_STORAGE_FULL', 'NEEDS_REAUTH']);
/** A process failure Drive caused, marked as such; anything else (or a stop) is left as it is. */
export function asDriveRefusal(error: unknown, signal?: AbortSignal): unknown {
  if (
    signal?.aborted ||
    error instanceof DriveRefusedProcess ||
    !(error instanceof Error) ||
    !DRIVE_PROCESS_REFUSALS.has(error.message)
  )
    return error;
  return new DriveRefusedProcess(error.message, { cause: error });
}

/** A refusal that a cancellation of the set on the server can explain. */
const CANCEL_CANDIDATE_CODES = new Set([
  'PROCESS_CANCELED',
  'PROCESS_RESULT_UNCERTAIN',
  'WRONG_STATE',
  'INVALID_RESPONSE'
]);

/** The server confirmed the set was cancelled: the run ended cleanly. */
export class CatalogVariantSetCanceled extends Error {
  constructor(
    readonly setId: string,
    options?: { cause?: unknown }
  ) {
    super('PROCESS_CANCELED', options);
    this.name = 'CatalogVariantSetCanceled';
  }
}

async function setCanceled(
  input: {
    call: (action: string, body: Record<string, unknown>) => Promise<Record<string, unknown>>;
    nativeInstanceId: string;
  },
  setId: string
): Promise<boolean> {
  try {
    const scope = { setId, nativeInstanceId: input.nativeInstanceId, variantProtocolVersion: 1 };
    const snapshot = await input.call('variant_load', scope);
    const children = Array.isArray(snapshot.children) ? snapshot.children : [];
    const child = children.find(c => isRecord(c) && c.state !== 'registered') ?? children[0];
    if (!isRecord(child) || typeof child.index !== 'number' || typeof child.requestId !== 'string')
      return false;
    // A probe: answered from the set's state, never recorded as life.
    const value = await input.call('variant_heartbeat', {
      ...scope,
      index: child.index,
      requestId: child.requestId,
      operationId: typeof child.operationId === 'string' ? child.operationId : null,
      probe: true
    });
    return value.continue === false && value.reason === 'canceled' && value.registered !== true;
  } catch {
    return false;
  }
}
