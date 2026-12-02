import { RECOVERY_BUDGET, TEAM_ERROR_CODES, STITCH_ERROR_CODES } from '@video-compressor/shared';
import { diagnostics } from '../server/diagnostics-log.js';
/** A child is persisted before work starts. Interrupted work is reconciled by its
 * original identity; neither a lost upload reply nor restart creates another child. */
export interface CatalogVariantChild {
  index: number;
  requestId: string;
  operationId: string | null;
  state: 'queued' | 'working' | 'unknown' | 'registered';
  outputId: string | null;
}
export interface CatalogVariantSnapshot {
  setId: string;
  revision: number;
  children: CatalogVariantChild[];
}
export interface CatalogVariantAuthority {
  load(): Promise<CatalogVariantSnapshot>;
  /** Atomic revision CAS, with an immutable set/index/request binding. */
  save(expectedRevision: number, next: CatalogVariantSnapshot): Promise<boolean>;
  reconcile(
    child: Readonly<CatalogVariantChild>,
    signal: AbortSignal
  ): Promise<
    | { kind: 'registered'; outputId: string; operationId: string }
    | { kind: 'admitted'; operationId: string }
    | { kind: 'absent' }
    /** `retry`: the server proved the operation failed without output and
     * requeued this variant under a new identity (bounded server-side). */
    | { kind: 'unknown'; retry?: { attempt: number } }
  >;
  admit(
    child: Readonly<CatalogVariantChild>,
    signal: AbortSignal
  ): Promise<{ operationId: string }>;
  /** Resolves only after durable output registration, never just upload acceptance. */
  execute(child: Readonly<CatalogVariantChild>, signal: AbortSignal): Promise<{ outputId: string }>;
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const uncertain = () => new Error('PROCESS_RESULT_UNCERTAIN');
/**
 * How an admission ends when nobody can say whether the server took it: Soty's server was
 * not reached, it answered that its own step was lost, or (agents up to 1.7.x, and a broker
 * that timed out in Drive) the old «Drive is not answering». Production 2026-11-26..12-03:
 * 229 variants were admitted on the server while the computer read one of these, walked away
 * from the set, and the server gave each up as silent fifteen minutes later.
 */
const ADMISSION_REPLY_LOST = new Set([
  'BACKEND_UNREACHABLE',
  'PROCESS_RESULT_UNCERTAIN',
  'DRIVE_UNAVAILABLE'
]);
/** One admission and two more after the server said it holds nothing: a slow Drive is not asked forever. */
const MAX_ADMISSIONS = 3;
const replyLost = (cause: unknown) =>
  cause instanceof Error && ADMISSION_REPLY_LOST.has(cause.message);
/** Ends early when the run is stopped; the caller then reads the stop itself. */
const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>(resolve => {
    if (signal.aborted || ms <= 0) {
      resolve();
      return;
    }
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    timer.unref();
    signal.addEventListener('abort', done, { once: true });
  });
function capture(value: CatalogVariantSnapshot): CatalogVariantSnapshot {
  if (
    !UUID.test(value.setId) ||
    !Number.isSafeInteger(value.revision) ||
    value.revision < 0 ||
    !Array.isArray(value.children) ||
    value.children.length < 1 ||
    value.children.length > 400
  )
    throw uncertain();
  const ids = new Set<string>(),
    outputs = new Set<string>();
  const children = value.children.map((child, index) => {
    if (
      child.index !== index ||
      !UUID.test(child.requestId) ||
      ids.has(child.requestId) ||
      (child.operationId !== null && !UUID.test(child.operationId)) ||
      (child.state === 'registered' && child.operationId === null) ||
      !['queued', 'working', 'unknown', 'registered'].includes(child.state) ||
      (child.state === 'registered'
        ? !child.outputId || !UUID.test(child.outputId)
        : child.outputId !== null)
    )
      throw uncertain();
    ids.add(child.requestId);
    if (child.outputId) {
      if (outputs.has(child.outputId)) throw uncertain();
      outputs.add(child.outputId);
    }
    return { ...child };
  });
  return { setId: value.setId, revision: value.revision, children };
}
export interface CatalogVariantObservation {
  setId: string;
  childRequestId?: string;
  childOperationId?: string;
  errorCode?: string;
  /** Set only with `retrying`: which bounded retry of this variant begins. */
  retryAttempt?: number;
  /**
   * Set when a variant ends `unknown` or `canceled`: what was being done — `admit` (asking the
   * server for the variant's process), `process` (running it) or `checkpoint` (saving its
   * state). Production 2026-11-26: a set stopped on PROCESS_RESULT_UNCERTAIN with no operation
   * and the journal could not say that it was the admission the server had refused.
   */
  step?: 'admit' | 'process' | 'checkpoint';
  stage:
    | 'accepted'
    | 'reconciling'
    | 'retrying'
    | 'processing'
    | 'registered'
    | 'ready'
    | 'unknown'
    | 'canceled';
  ready: number;
  total: number;
}
export class CatalogVariantExecutor {
  #running: Promise<CatalogVariantSnapshot> | null = null;
  constructor(
    private readonly authority: CatalogVariantAuthority,
    private readonly observe: (event: CatalogVariantObservation) => void = event => {
      diagnostics.record('team', 'catalog_variant_stage', {
        operationId: event.setId,
        ...(event.childRequestId ? { requestId: event.childRequestId } : {}),
        ...(event.childOperationId ? { childOperationId: event.childOperationId } : {}),
        stage: event.stage,
        ...(event.errorCode ? { errorCode: event.errorCode } : {}),
        ...(event.retryAttempt ? { retryAttempt: event.retryAttempt } : {}),
        ...(event.step ? { step: event.step } : {}),
        readyCount: event.ready,
        requestedCount: event.total
      });
    },
    /** The pauses of an admission's recovery; injectable so a test does not wait them out. */
    private readonly admitRecoveryMs: readonly number[] = RECOVERY_BUDGET.admitRecoveryMs
  ) {}
  /**
   * Admits a variant, and when the reply is lost asks the server what it holds before anything
   * else: an operation it already created is continued under its own identity, and only its
   * word that there is none permits asking again (with the same request id — the server's
   * admission is idempotent on it). Bounded by `admitRecoveryMs`: after the last pause the
   * admission fails with what it first failed with, exactly as it did before, and the worker
   * comes back to this set through the same reconcile at the start of the next run.
   *
   * A refusal during the recovery never replaces the first failure: a cancelled set answers
   * the reconcile with its own code, and the caller recognises a cancellation by the
   * admission's.
   */
  async #admit(
    child: Readonly<CatalogVariantChild>,
    signal: AbortSignal,
    current: () => void,
    reconciling: () => void
  ): Promise<
    | { kind: 'admitted'; operationId: string }
    | { kind: 'registered'; operationId: string; outputId: string }
  > {
    let first: unknown;
    let admissions = 0;
    let reconcileOnly = false;
    for (let round = 0; ; round += 1) {
      if (!reconcileOnly) {
        admissions += 1;
        try {
          return { kind: 'admitted', ...(await this.authority.admit(child, signal)) };
        } catch (cause) {
          current();
          // A definite refusal keeps its own name, on the first admission and on any later.
          if (!replyLost(cause)) throw cause;
          first ??= cause;
        }
      }
      const wait = this.admitRecoveryMs[round];
      if (wait === undefined || admissions >= MAX_ADMISSIONS) throw first;
      await pause(wait, signal);
      current();
      reconciling();
      let observed: Awaited<ReturnType<CatalogVariantAuthority['reconcile']>>;
      try {
        observed = await this.authority.reconcile(child, signal);
      } catch (cause) {
        current();
        if (!replyLost(cause)) throw first;
        // Still no answer: the same question again after the next pause, never a new admission.
        reconcileOnly = true;
        continue;
      }
      current();
      if (observed.kind === 'admitted' || observed.kind === 'registered') return observed;
      // `unknown` is the server's own doubt (or a requeue under a new identity): the run ends
      // and the next one reads the set afresh.
      if (observed.kind !== 'absent') throw first;
      reconcileOnly = false;
    }
  }
  run(
    signal: AbortSignal,
    progress: (ready: number, total: number) => void = () => {}
  ): Promise<CatalogVariantSnapshot> {
    if (this.#running) return this.#running;
    const work = this.#run(signal, progress).finally(() => {
      this.#running = null;
    });
    this.#running = work;
    return work;
  }
  async #run(signal: AbortSignal, progress: (ready: number, total: number) => void) {
    let snapshot = capture(await this.authority.load());
    const stage = (
      value: CatalogVariantObservation['stage'],
      child?: CatalogVariantChild,
      errorCode?: string,
      retryAttempt?: number,
      step?: CatalogVariantObservation['step']
    ) => {
      try {
        this.observe({
          setId: snapshot.setId,
          ...(child
            ? {
                childRequestId: child.requestId,
                ...(child.operationId ? { childOperationId: child.operationId } : {})
              }
            : {}),
          stage: value,
          ...(errorCode ? { errorCode } : {}),
          ...(retryAttempt ? { retryAttempt } : {}),
          ...(step ? { step } : {}),
          ready: snapshot.children.filter(c => c.state === 'registered').length,
          total: snapshot.children.length
        });
      } catch {
        /* Diagnostics cannot change output ownership. */
      }
    };
    stage('accepted');
    const current = () => {
      if (signal.aborted) {
        const code =
          signal.reason instanceof Error &&
          ['PROCESS_RESULT_UNCERTAIN', 'PERMISSION_DENIED'].includes(signal.reason.message)
            ? signal.reason.message
            : 'PROCESS_CANCELED';
        stage(code === 'PROCESS_CANCELED' ? 'canceled' : 'unknown', undefined, code);
        throw new Error(code);
      }
    };
    const notify = () => {
      try {
        progress(
          snapshot.children.filter(c => c.state === 'registered').length,
          snapshot.children.length
        );
      } catch {
        /* Observation cannot change execution. */
      }
    };
    const save = async (
      index: number,
      state: CatalogVariantChild['state'],
      outputId: string | null = null,
      operationId: string | null = snapshot.children[index]!.operationId
    ) => {
      const next = capture({
        ...snapshot,
        revision: snapshot.revision + 1,
        children: snapshot.children.map(c =>
          c.index === index ? { ...c, state, outputId, operationId } : c
        )
      });
      if (!(await this.authority.save(snapshot.revision, next))) throw uncertain();
      snapshot = next;
    };
    notify();
    for (const original of snapshot.children) {
      current();
      let child = snapshot.children[original.index]!;
      if (child.state === 'registered') continue;
      if (child.state !== 'queued') {
        stage('reconciling', child);
        const observed = await this.authority.reconcile(Object.freeze({ ...child }), signal);
        current();
        if (observed.kind === 'unknown' && observed.retry) {
          // The requeued variant has a new request id and no operation; only the
          // authority's own snapshot may say so.
          snapshot = capture(await this.authority.load());
          current();
          child = snapshot.children[original.index]!;
          if (!child || child.state !== 'queued' || child.operationId !== null) {
            stage('unknown', child);
            throw uncertain();
          }
          stage('retrying', child, undefined, observed.retry.attempt);
        } else if (observed.kind === 'unknown') {
          stage('unknown', child);
          throw uncertain();
        } else if (observed.kind === 'registered') {
          await save(child.index, 'registered', observed.outputId, observed.operationId);
          notify();
          continue;
        }
        if (observed.kind === 'admitted') {
          await save(child.index, 'working', null, observed.operationId);
        } else if (child.operationId !== null) throw uncertain();
        // Only authoritative absence permits original-child admission.
      }
      await save(child.index, 'working');
      current();
      child = snapshot.children[child.index]!;
      let step: NonNullable<CatalogVariantObservation['step']> = 'admit';
      try {
        if (child.operationId === null) {
          const pending = child;
          const accepted = await this.#admit(Object.freeze({ ...pending }), signal, current, () =>
            stage('reconciling', pending)
          );
          step = 'checkpoint';
          if (accepted.kind === 'registered') {
            // The lost reply hid a whole run: its output is already registered.
            await save(child.index, 'registered', accepted.outputId, accepted.operationId);
            notify();
            stage('registered', snapshot.children[child.index]!);
            continue;
          }
          await save(child.index, 'working', null, accepted.operationId);
          child = snapshot.children[child.index]!;
          current();
        }
        step = 'process';
        stage('processing', child);
        const output = await this.authority.execute(Object.freeze({ ...child }), signal);
        // Persist confirmed registration even if cancellation arrived alongside it.
        step = 'checkpoint';
        await save(child.index, 'registered', output.outputId);
        notify();
        stage('registered', child);
      } catch (cause) {
        // Keep the persisted working identity if this checkpoint itself is unknown.
        await save(child.index, 'unknown').catch(() => undefined);
        const code = cause instanceof Error ? cause.message : '';
        stage(
          code === 'PROCESS_CANCELED' ? 'canceled' : 'unknown',
          child,
          signal.aborted &&
            !(
              signal.reason instanceof Error &&
              ['PROCESS_RESULT_UNCERTAIN', 'PERMISSION_DENIED'].includes(signal.reason.message)
            )
            ? 'PROCESS_CANCELED'
            : new Set<string>([...TEAM_ERROR_CODES, ...STITCH_ERROR_CODES]).has(code)
              ? code
              : 'PROCESS_RESULT_UNCERTAIN',
          undefined,
          step
        );
        throw cause;
      }
    }
    current();
    stage('ready');
    return capture(snapshot);
  }
}
