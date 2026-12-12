import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import {
  NATIVE_UPDATE_LIMITS,
  PREVIEW_SITE_ORIGIN,
  PRODUCTION_SITE_ORIGIN,
  isNativeUpdateCommand,
  isNativeUpdateSnapshot,
  updateRecord,
  type NativeUpdateAction,
  type NativeUpdateCommand,
  type NativeUpdateSnapshot
} from '@video-compressor/shared';
import { EventChannel, type ChannelHub } from '../server/sse.js';
import {
  nativeUpdateHelperPids,
  type NativeUpdateHostConfiguration
} from '../platform/platform.js';
import type { PowerGovernor } from '../power/governor.js';
import type { DiagnosticsLog } from '../server/diagnostics-log.js';
import { AgentUpdateCoordinator, AppUpdateError } from './coordinator.js';
import { NativeUpdateBridge } from './native-bridge.js';
import {
  fetchNativeUpdateManifest,
  nativeUpdateFeed,
  prepareNativeArchive
} from './preparation.js';
import { writeUpdateReceipt } from './receipt.js';
import { verifyNativeCandidateBundle } from './candidate-identity.js';

type UpdateEvent = { type: 'app-update:state'; state: NativeUpdateSnapshot | null };
/**
 * The manifest a native host may hand the agent. A stable host reads production
 * by default and the next address only when that Mac opted in at runtime; both are
 * the same signed production manifest key, and no other origin is accepted. A beta
 * host reads only its loopback fixture.
 */
export function isNativeUpdateManifestUrl(channel: string, manifestURL: string): boolean {
  if (channel === 'stable')
    return [PRODUCTION_SITE_ORIGIN, PREVIEW_SITE_ORIGIN].some(
      origin => manifestURL === `${origin}/.well-known/wishly/stable.json`
    );
  let url: URL;
  try {
    url = new URL(manifestURL);
  } catch {
    return false;
  }
  return (
    channel === 'beta' &&
    url.protocol === 'http:' &&
    url.hostname === '127.0.0.1' &&
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash
  );
}
/** The started target still has to prove readiness — also after missing the deadline. */
function awaitsReadiness(state: NativeUpdateSnapshot): boolean {
  return (
    state.stage === 'target_started' ||
    (state.stage === 'recovering' && state.code === 'APP_UPDATE_READINESS_TIMEOUT')
  );
}
/** The agent's hold on new work for one attempt, as the coordinator knows it. */
type Hold = { attempt: string; epoch: string; committed: boolean };
export class NativeAppUpdateService {
  private state: NativeUpdateSnapshot | null = null;
  private hello: { url: string; publicKey: string; channel: string; target: string } | null = null;
  private bridge: NativeUpdateBridge;
  private events: EventChannel<UpdateEvent>;
  private serial: Promise<void> = Promise.resolve();
  private job: Promise<void> | null = null;
  private abort = new AbortController();
  private checkAbort = new AbortController();
  private receiptWrites: Promise<void> = Promise.resolve();
  private hold: Hold | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private checks: ReturnType<typeof setInterval> | null = null;
  private polling = false;
  private exiting = false;
  private helpers = new Map<number, () => void>();
  private lastDiagnostic = '';
  /** Above zero while the end of an attempt is being concluded; see `conclude`. */
  private concluding = 0;
  /** What the conclusions in flight end with: shown when the last of them is done. */
  private concluded: NativeUpdateSnapshot | null = null;
  private closed = false;
  private listening = false;
  private readonly verifyCandidate: typeof verifyNativeCandidateBundle;
  constructor(
    private readonly options: {
      host: NativeUpdateHostConfiguration;
      barrier: AgentUpdateCoordinator;
      power: PowerGovernor;
      origins: ReadonlySet<string>;
      hub: ChannelHub;
      bootId: string;
      buildId: string;
      sourceRevision: string;
      toolsReady: () => boolean;
      diagnostics: DiagnosticsLog;
      exitForUpdate: () => Promise<void>;
      /** Replaceable in tests; production proves the Developer ID of the candidate bundle. */
      verifyCandidate?: typeof verifyNativeCandidateBundle;
    }
  ) {
    this.verifyCandidate = options.verifyCandidate ?? verifyNativeCandidateBundle;
    this.bridge = new NativeUpdateBridge(options.host.socketPath, options.host.token);
    this.events = new EventChannel(options.origins, () => ({
      type: 'app-update:state',
      state: this.state
    }));
    this.events.publishOn(options.hub, 'app-update');
  }
  available() {
    return this.hello !== null && this.state !== null;
  }
  snapshot() {
    return this.state;
  }
  private async mutate<T>(work: () => Promise<T>): Promise<T> {
    const result = this.serial.then(work, work);
    this.serial = result.then(
      () => undefined,
      () => undefined
    );
    return result;
  }
  async start(): Promise<void> {
    const value = await this.bridge.request('hello', { pid: process.pid });
    if (
      !updateRecord(value) ||
      !isNativeUpdateSnapshot(value.state) ||
      typeof value.manifestURL !== 'string' ||
      typeof value.publicKey !== 'string' ||
      value.publicKey.length > 256 ||
      !['stable', 'beta'].includes(String(value.channel)) ||
      !['macos-arm64', 'macos-x64'].includes(String(value.target))
    )
      throw new AppUpdateError('APP_UPDATE_UNSUPPORTED');
    if (!isNativeUpdateManifestUrl(String(value.channel), value.manifestURL))
      throw new AppUpdateError('APP_UPDATE_MANIFEST_INVALID');
    this.hello = {
      url: value.manifestURL,
      publicKey: value.publicKey,
      channel: String(value.channel),
      target: String(value.target)
    };
    const receipts = await this.bridge.request('receipts');
    if (updateRecord(receipts) && Array.isArray(receipts.records)) {
      for (const record of receipts.records.slice(-NATIVE_UPDATE_LIMITS.historyEntries)) {
        if (
          updateRecord(record) &&
          isNativeUpdateSnapshot(record.state) &&
          record.state.installationId === value.state.installationId &&
          Number.isSafeInteger(record.sequence) &&
          typeof record.recordedAtMs === 'number' &&
          Number.isFinite(record.recordedAtMs)
        )
          this.diagnose(record.state, record.recordedAtMs, true);
      }
    }
    this.publish(value.state);
    if (
      [
        'target_started',
        'recovering',
        'unknown',
        'install_committed',
        'replacement_started',
        'relaunch_requested'
      ].includes(value.state.stage) &&
      value.state.attemptId
    ) {
      const epoch = this.options.barrier.acquire(value.state.attemptId);
      this.hold = {
        attempt: value.state.attemptId,
        epoch,
        // A target awaiting its readiness proof holds admission only until it proves it.
        committed: !awaitsReadiness(value.state)
      };
      if (awaitsReadiness(value.state) && this.options.toolsReady()) {
        await this.refresh('target-ready', {
          pid: process.pid,
          buildId: this.options.buildId,
          sourceRevision: this.options.sourceRevision,
          attemptId: value.state.attemptId,
          installationId: value.state.installationId
        });
        this.options.barrier.release(value.state.attemptId, epoch);
        this.hold = null;
      }
    }
    this.timer = setInterval(() => {
      void this.poll();
    }, 500);
    this.timer.unref();
    if (this.listening) this.afterListening();
  }
  afterListening() {
    this.listening = true;
    // A late handshake (slow host start) calls this again; one interval is enough.
    if (this.checks || !this.state) return;
    // Native monitoring is background infrastructure; browsers still use one SSE owner.
    this.checks = setInterval(() => {
      if (
        this.state &&
        [
          'idle',
          'offered',
          'prepared',
          'deferred',
          'ui_visible',
          'native_ready',
          'failed'
        ].includes(this.state.stage)
      )
        void this.command('check', this.nextCommand()).catch(() => undefined);
    }, NATIVE_UPDATE_LIMITS.checkIntervalMs);
    this.checks.unref();
    // A start after a completed, acknowledged update looks for the next one too; otherwise a
    // successor published meanwhile waited for the hourly check (1.7.0 qualification: B→C).
    if (
      this.state &&
      ['idle', 'offered', 'prepared', 'deferred', 'ui_visible'].includes(this.state.stage)
    )
      void this.command('check', this.nextCommand()).catch(() => undefined);
  }
  private nextCommand(): NativeUpdateCommand {
    return {
      schemaVersion: 1,
      idempotencyKey: randomUUID(),
      expectedRevision: this.state?.revision ?? 0,
      candidateId: this.state?.candidateId ?? null
    };
  }
  private publish(value: NativeUpdateSnapshot) {
    // Whatever is read while an attempt is being concluded is the conclusion's to show: a
    // readback, or a freshness check still in flight, hears the end before the hold is gone.
    // Anything newer than the conclusion is heard again by the next readback.
    if (this.concluding) return;
    this.show(value);
  }
  private show(value: NativeUpdateSnapshot) {
    if (this.state && value.revision < this.state.revision) return;
    if (
      this.state &&
      value.revision === this.state.revision &&
      value.downloadedBytes === this.state.downloadedBytes &&
      value.stage === this.state.stage &&
      value.code === this.state.code &&
      value.nativeSuccess === this.state.nativeSuccess &&
      value.uiSuccess === this.state.uiSuccess
    )
      return;
    this.state = value;
    this.events.broadcast({ type: 'app-update:state', state: value });
    this.diagnose(value);
  }
  private diagnose(value: NativeUpdateSnapshot, nativeAtMs?: number, readback = false) {
    const diagnostic = `${value.attemptId}:${value.stage}:${value.code}`;
    if (diagnostic !== this.lastDiagnostic) {
      this.lastDiagnostic = diagnostic;
      this.options.diagnostics.record('update', 'native_update_stage', {
        stage: value.stage,
        last_proven_stage: value.lastProvenStage,
        outcome: value.uiSuccess
          ? 'ui_success'
          : value.nativeSuccess
            ? 'native_success'
            : value.stage,
        ...(value.operationId ? { operation_id: value.operationId } : {}),
        ...(value.attemptId ? { attempt_id: value.attemptId } : {}),
        installation_id: value.installationId,
        ...(value.candidate
          ? { target: value.candidate.target, artifact_sha256: value.candidate.archive.sha256 }
          : {}),
        ...(value.code ? { error_code: value.code } : {}),
        revision: value.revision,
        native_success: value.nativeSuccess,
        ui_success: value.uiSuccess,
        receipt_readback: readback,
        ...(nativeAtMs === undefined ? {} : { native_at_ms: nativeAtMs })
      });
    }
  }
  /** Asks the native side and shows nobody the answer. */
  private async read(action: string, payload: unknown = {}): Promise<NativeUpdateSnapshot> {
    const value = await this.bridge.request(action, payload);
    if (!isNativeUpdateSnapshot(value)) throw new AppUpdateError('APP_UPDATE_INVALID');
    return value;
  }
  private async refresh(action: string, payload: unknown = {}): Promise<NativeUpdateSnapshot> {
    const value = await this.read(action, payload);
    this.publish(value);
    return value;
  }
  /**
   * Shows the end of an attempt only once its hold on new work is gone.
   *
   * Whoever reads «failed», «deferred» or «cancelled» may ask for work in the same instant
   * and must be admitted. The state used to be published first and the hold lifted after a
   * durable receipt write, so an upload sent 25 ms after «failed» was refused with
   * UPDATE_PENDING (qualification of 08.12.2026, tampered-archive on a loaded Mac).
   *
   * `work` obtains the ending state, reports it with `ended` and lifts the hold. Until it
   * returns nothing else is published, so the state appears once, after the hold -- and
   * also when lifting the hold failed, exactly as it did before.
   */
  private async conclude(
    work: (ended: (state: NativeUpdateSnapshot) => void) => Promise<void>
  ): Promise<void> {
    this.concluding++;
    try {
      await work(state => {
        if (!this.concluded || state.revision >= this.concluded.revision) this.concluded = state;
      });
    } finally {
      this.concluding--;
      const state = this.concluded;
      if (!this.concluding && state) {
        this.concluded = null;
        this.show(state);
      }
    }
  }
  /** Lifts `hold`, unless somebody already has, after the receipt that makes it durable. */
  private async lift(hold: Hold, state: NativeUpdateSnapshot): Promise<void> {
    if (this.hold !== hold) return;
    await this.receipt('released', state);
    if (this.hold !== hold) return;
    if (hold.committed) this.options.barrier.releaseRejectedCommit(hold.attempt, hold.epoch);
    else this.options.barrier.release(hold.attempt, hold.epoch);
    this.hold = null;
    for (const release of this.helpers.values()) release();
    this.helpers.clear();
  }
  private async check() {
    if (!this.hello) throw new AppUpdateError('APP_UPDATE_UNSUPPORTED');
    const envelope = await fetchNativeUpdateManifest({
      ...this.hello,
      url: this.hello.url,
      signal: this.checkAbort.signal
    });
    return this.refresh('offer', { payload: envelope.payload, signature: envelope.signature });
  }
  async command(
    action: NativeUpdateAction,
    command: NativeUpdateCommand
  ): Promise<NativeUpdateSnapshot> {
    // A validated native defer must be able to win while the final network
    // freshness read is in flight. Native revision/consent is the linearizer;
    // a stale or refused command never aborts somebody else's attempt.
    if (action === 'defer' || action === 'cancel') {
      if (!this.available()) throw new AppUpdateError('APP_UPDATE_UNSUPPORTED');
      let snapshot!: NativeUpdateSnapshot;
      await this.conclude(async ended => {
        snapshot = await this.read('command', { action, command });
        ended(snapshot);
        this.abort.abort();
        if (this.hold) await this.lift(this.hold, snapshot);
      });
      return snapshot;
    }
    return this.mutate(async () => {
      if (!this.available()) throw new AppUpdateError('APP_UPDATE_UNSUPPORTED');
      if (this.hold && action !== 'ack-visible') throw new AppUpdateError('APP_UPDATE_BUSY');
      if (action === 'check') {
        const snapshot = await this.check();
        if (snapshot.automaticDownload && snapshot.stage === 'offered')
          queueMicrotask(() => {
            void this.command('prepare', this.nextCommand()).catch(() => undefined);
          });
        return snapshot;
      }
      if (this.job && !['ack-visible', 'set-auto-download'].includes(action))
        throw new AppUpdateError('APP_UPDATE_BUSY');
      if (action === 'accept') await this.check();
      const snapshot = await this.refresh('command', {
        action,
        command,
        bootId: this.options.bootId
      });
      if (action === 'prepare' && snapshot.stage === 'preparing')
        this.launch(() => this.prepare(snapshot));
      if (action === 'accept' && snapshot.stage === 'consented')
        this.launch(() => this.install(snapshot));
      // Once the result is acknowledged the update is finished: look for the next one now.
      if (action === 'ack-visible' && snapshot.stage === 'ui_visible')
        queueMicrotask(() => {
          void this.command('check', this.nextCommand()).catch(() => undefined);
        });
      return snapshot;
    });
  }
  private launch(work: () => Promise<void>) {
    this.abort = new AbortController();
    const signal = this.abort.signal;
    this.job = work()
      .catch(async error => {
        if (signal.aborted) return;
        const code = error instanceof AppUpdateError ? error.code : 'APP_UPDATE_INTERRUPTED';
        await this.conclude(async ended => {
          const failed = await this.read('failed', { code }).catch(() => null);
          if (this.hold && !this.hold.committed) {
            this.options.barrier.release(this.hold.attempt, this.hold.epoch);
            this.hold = null;
          }
          // A commit still held is the readback's to undo: it shows the failure with the
          // release, or without one when the native side cannot prove nothing was started.
          if (failed && !(this.hold?.committed && failed.stage === 'failed')) ended(failed);
        });
      })
      .finally(() => {
        this.job = null;
      });
  }
  private async prepare(snapshot: NativeUpdateSnapshot) {
    if (!snapshot.candidate) throw new AppUpdateError('APP_UPDATE_INVALID');
    const signal = this.abort.signal;
    const archive = await prepareNativeArchive(
      snapshot.candidate,
      path.join(this.options.host.receiptDirectory, 'cache'),
      signal,
      bytes => {
        if (!signal.aborted) void this.refresh('progress', { bytes }).catch(() => undefined);
      }
    );
    // Consent is offered only for a candidate whose own bytes carry the promised publisher.
    if (!signal.aborted)
      await this.verifyCandidate(
        archive,
        snapshot.candidate,
        this.options.host.receiptDirectory,
        signal
      );
    if (!signal.aborted) await this.refresh('prepared', { candidateId: snapshot.candidateId });
  }
  private async receipt(
    stage: 'drained' | 'released' | 'committed',
    snapshot: NativeUpdateSnapshot
  ) {
    if (!this.hold || !snapshot.candidateId) throw new AppUpdateError('APP_UPDATE_WRONG_STATE');
    const receipt = {
      schemaVersion: 1 as const,
      attemptId: this.hold.attempt,
      candidateId: snapshot.candidateId,
      installationId: snapshot.installationId,
      bootId: this.options.bootId,
      epoch: this.hold.epoch,
      stage
    };
    const write = this.receiptWrites
      .catch(() => undefined)
      .then(() => writeUpdateReceipt(this.options.host.receiptDirectory, receipt));
    this.receiptWrites = write;
    await write;
  }
  private async install(snapshot: NativeUpdateSnapshot) {
    if (!snapshot.attemptId || !snapshot.candidateId)
      throw new AppUpdateError('APP_UPDATE_INVALID');
    const epoch = this.options.barrier.acquire(snapshot.attemptId);
    this.hold = { attempt: snapshot.attemptId, epoch, committed: false };
    const signal = this.abort.signal;
    await this.refresh('draining');
    await this.options.barrier.drain(snapshot.attemptId, epoch, signal);
    await this.receipt('drained', snapshot);
    await this.refresh('drained', { epoch });
    await this.mutate(async () => {
      if (signal.aborted) throw new AppUpdateError('APP_UPDATE_INTERRUPTED');
      const fresh = await this.check();
      if (signal.aborted) throw new AppUpdateError('APP_UPDATE_INTERRUPTED');
      if (fresh.candidateId !== snapshot.candidateId || fresh.attemptId !== snapshot.attemptId)
        throw new AppUpdateError('APP_UPDATE_CANDIDATE_CHANGED');
      if (!this.options.power.throttlingSupported() && this.options.power.limitPercent() < 100)
        throw new AppUpdateError('APP_UPDATE_POWER_UNAVAILABLE');
      await this.receipt('committed', snapshot);
      if (signal.aborted) throw new AppUpdateError('APP_UPDATE_INTERRUPTED');
      this.options.barrier.commit(snapshot.attemptId!, epoch);
      this.hold!.committed = true;
      try {
        await this.refresh('install', {
          attemptId: snapshot.attemptId,
          preparationBudgetMs: this.options.power.scaleTimeout(
            NATIVE_UPDATE_LIMITS.downloadTimeoutMs
          )
        });
      } catch (error) {
        // A lost IPC reply is uncertain. Release only after native readback
        // positively proves the SDK was never started for this same attempt.
        const proof = await this.bridge.request('pending').catch(() => null);
        if (
          updateRecord(proof) &&
          proof.handoffStarted === false &&
          isNativeUpdateSnapshot(proof.state) &&
          proof.state.attemptId === snapshot.attemptId &&
          ['failed', 'drained'].includes(proof.state.stage) &&
          proof.state.lastProvenStage === 'drained'
        ) {
          const state = proof.state;
          await this.conclude(async ended => {
            ended(state);
            // The readback may have heard the same and lifted the hold already.
            if (this.hold) await this.lift(this.hold, state);
          });
        }
        throw error;
      }
    });
  }
  private async poll() {
    if (this.polling || this.closed) return;
    this.polling = true;
    try {
      const value = await this.bridge.request('pending');
      if (
        !updateRecord(value) ||
        !isNativeUpdateSnapshot(value.state) ||
        typeof value.installerReady !== 'boolean'
      )
        throw new AppUpdateError('APP_UPDATE_INVALID');
      const state = value.state;
      const hold = this.hold;
      const mine = hold !== null && state.attemptId === hold.attempt;
      // The updater refused the candidate and proves it handed nothing to the installer.
      const refused =
        mine &&
        hold.committed &&
        value.handoffStarted === false &&
        state.stage === 'failed' &&
        state.lastProvenStage === 'drained';
      // The native side took a defer whose answer never reached the agent: the attempt is
      // over there, and its hold would otherwise last until the drain ends.
      const withdrawn =
        mine &&
        !hold.committed &&
        !this.concluding &&
        (state.stage === 'deferred' || state.stage === 'cancelled') &&
        state.revision >= (this.state?.revision ?? 0);
      if (hold && (refused || withdrawn))
        await this.conclude(async ended => {
          ended(state);
          if (withdrawn) this.abort.abort();
          await this.lift(hold, state);
        });
      else this.publish(state);
      if (value.checkRequested === true)
        void this.command('check', this.nextCommand()).catch(() => undefined);
      if (awaitsReadiness(value.state) && this.hold && this.options.toolsReady()) {
        const ready = await this.refresh('target-ready', {
          pid: process.pid,
          buildId: this.options.buildId,
          sourceRevision: this.options.sourceRevision,
          attemptId: value.state.attemptId,
          installationId: value.state.installationId
        });
        if (ready.nativeSuccess) {
          this.options.barrier.release(this.hold.attempt, this.hold.epoch);
          this.hold = null;
        }
      }
      if (value.state.stage === 'install_committed') {
        const live = new Set(await nativeUpdateHelperPids(this.options.host));
        for (const [pid, release] of this.helpers)
          if (!live.has(pid)) {
            release();
            this.helpers.delete(pid);
          }
        for (const pid of live)
          if (!this.helpers.has(pid))
            this.helpers.set(pid, this.options.power.registerNativeHelper(pid));
        if (value.installerReady && !this.exiting && this.hold?.committed) {
          this.exiting = true;
          for (const release of this.helpers.values()) release();
          this.helpers.clear();
          await this.options.exitForUpdate();
        }
      }
    } catch {
      /* A lost native reply is not installation failure or success. */
    } finally {
      this.polling = false;
    }
  }
  register(app: FastifyInstance) {
    this.options.barrier.registerAdmission(app);
    app.get('/api/app-update', async (_request, reply) =>
      this.available() ? this.state : reply.code(501).send({ error: 'APP_UPDATE_UNSUPPORTED' })
    );
    for (const action of [
      'check',
      'prepare',
      'accept',
      'defer',
      'cancel',
      'ack-visible',
      'set-auto-download'
    ] as const) {
      app.post(
        `/api/app-update/${action}`,
        { bodyLimit: NATIVE_UPDATE_LIMITS.commandBodyBytes },
        async (request, reply) => {
          if (!isNativeUpdateCommand(request.body))
            return reply.code(400).send({ error: 'APP_UPDATE_INVALID' });
          try {
            return reply.code(202).send(await this.command(action, request.body));
          } catch (error) {
            const code =
              error instanceof AppUpdateError ? error.code : 'APP_UPDATE_NATIVE_UNAVAILABLE';
            return reply
              .code(
                code === 'APP_UPDATE_UNSUPPORTED' ? 501 : code === 'APP_UPDATE_INVALID' ? 400 : 409
              )
              .send({ error: code });
          }
        }
      );
    }
    // Public, read-only metadata only. No native credential is attached to any
    // Sparkle HTTP request (its headers also travel to the GitHub download CDN).
    app.get('/.well-known/soty/app-update.xml', async (_request, reply) => {
      const snapshot = await this.bridge.snapshot();
      if (!snapshot.candidate || snapshot.stage !== 'install_committed')
        return reply.code(404).send();
      return reply
        .header('cache-control', 'no-store')
        .type('application/xml')
        .send(nativeUpdateFeed(snapshot.candidate));
    });
  }
  async close() {
    this.closed = true;
    this.abort.abort();
    this.checkAbort.abort();
    if (this.timer) clearInterval(this.timer);
    if (this.checks) clearInterval(this.checks);
    for (const release of this.helpers.values()) release();
    this.helpers.clear();
  }
}
