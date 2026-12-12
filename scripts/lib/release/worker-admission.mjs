import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { createProbeSampler, inspectInstalledProbe } from './probes-macos.mjs';
import { createLeaseBook } from './leases.mjs';
import { createResourceAdmission } from './resources.mjs';
import { readResidentReservations } from './adapters/beta.mjs';
import { stepDefinition } from './steps.mjs';

/**
 * The worker's own gate on the machine.
 *
 * The lease server exists for child commands that ask through a socket. This is
 * the other half: the worker itself must not start a heavy step on a machine
 * that cannot afford it, and without this the whole resource apparatus would be
 * a well-tested library nothing ever called.
 *
 * It fails closed. No installed probe means no measurement, and no measurement
 * means no heavy work — a release that guessed the machine was fine is exactly
 * the outcome this feature exists to prevent.
 */

const PROVENANCE = 'ResourceProbe.provenance.json';

/** Where a runner installation keeps the probe it was provisioned with. */
export async function installedProbeFrom(env = process.env, root = process.cwd()) {
  if (env.SOTY_RELEASE_PROBE && env.SOTY_RELEASE_PROBE_DIGEST) {
    return { executable: env.SOTY_RELEASE_PROBE, digest: env.SOTY_RELEASE_PROBE_DIGEST };
  }
  try {
    const manifest = JSON.parse(
      await readFile(path.join(root, 'release/automation/probe', PROVENANCE), 'utf8')
    );
    return { executable: manifest.executable, digest: manifest.digest };
  } catch {
    return null;
  }
}

/** How often a reading the gate already took is handed to `onSample`. */
export const SAMPLE_RECORD_INTERVAL_MS = 30_000;

/** How long a heavy step waits for a calm machine before it goes anyway. */
export const DEFAULT_MAX_WAIT_MS = 20 * 60_000;

/**
 * What a refused admission does once it has waited `waitedMs`.
 *
 * The wait has a bound. A release that waits for the machine forever is a
 * release nobody can tell from a stuck one, and on this machine -- other
 * sessions, a USB disk -- "forever" was fourteen hours summed over forty runs.
 * Past the bound the step goes (`override`), and the journal says it went over
 * a refusal and which one. Two refusals never lift: disk that is short now will
 * be short in the middle of a package (`fail`, with the numbers), and memory
 * under `critical` pressure is the kernel saying stop (`wait`).
 *
 * @param {{reason?: string, code?: string | null, detail?: string | null}} decision
 * @param {number} waitedMs
 * @param {number} maxWaitMs
 * @returns {'wait' | 'override' | 'fail'}
 */
export function boundedWait(decision, waitedMs, maxWaitMs) {
  if (waitedMs < maxWaitMs) return 'wait';
  const detail = decision.detail ?? '';
  if (decision.code === 'RESOURCE_INSUFFICIENT' && /^disk/u.test(detail)) return 'fail';
  if (/memory pressure is critical/u.test(detail)) return 'wait';
  return 'override';
}

/**
 * The exclusive (night) verdict on the newest reading.
 *
 * The owner's rule for a release left overnight: it gets the machine. Other
 * sessions stand behind the release-mode record and their load is not a reason
 * to wait; the only refusals left are the two that would break the step itself
 * -- `critical` memory pressure, and a disk too small for what the step writes.
 *
 * @param {{pressure?: string, diskFreeBytes?: number} | null} latest
 * @param {{diskReserveBytes: number}} profile
 * @param {{diskBytes?: number} | null | undefined} classProfile
 * @returns {'wait' | 'go' | 'fail'}
 */
export function exclusiveVerdict(latest, profile, classProfile) {
  if (!latest) return 'wait';
  if (latest.pressure === 'critical') return 'wait';
  const needed = profile.diskReserveBytes + (classProfile?.diskBytes ?? 0);
  if (Number.isFinite(latest.diskFreeBytes) && /** @type {number} */ (latest.diskFreeBytes) < needed) return 'fail';
  return 'go';
}

/** Exclusive unless the installation says otherwise: the owner's rule for a night run. */
export function exclusiveFromEnvironment(env = process.env) {
  return env.SOTY_RELEASE_EXCLUSIVE !== '0';
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms).unref?.());

/**
 * @param {{
 *   runId: string,
 *   profile: object,
 *   volumePath?: string,
 *   probe?: {executable: string, digest: string} | null,
 *   reservationsDirectory?: string,
 *   onWait?: (event: {stepId: string, reason: string, code?: string | null, detail?: string | null, waitedMs: number, nextCheckAt: number}) => void | Promise<void>,
 *   maxWaitMs?: number,
 *   exclusive?: boolean,
 *   onSample?: (reading: Record<string, unknown>) => void | Promise<void>
 * }} options
 *   `onSample` receives one of the gate's own readings every
 *   {@link SAMPLE_RECORD_INTERVAL_MS}: the load timeline costs no extra probe.
 */
export async function createWorkerAdmission({
  runId,
  profile,
  probe,
  volumePath = '/',
  reservationsDirectory = 'release/automation',
  onWait = () => {},
  maxWaitMs = Number(process.env.SOTY_RELEASE_MAX_RESOURCE_WAIT_MS) || DEFAULT_MAX_WAIT_MS,
  exclusive = exclusiveFromEnvironment(),
  onSample = () => {}
}) {
  let lastRecorded = 0;
  let report = onWait;
  if (!probe) {
    return {
      setWaitReporter(reporter) {
        report = reporter;
      },
      async withAdmission(stepId) {
        throw new Error(`PROBE_UNAVAILABLE: no installed resource probe, refusing to start ${stepId}`);
      },
      stop() {}
    };
  }
  const inspected = await inspectInstalledProbe({ ...probe, volumePath });
  if (!inspected.ok) {
    return {
      setWaitReporter(reporter) {
        report = reporter;
      },
      async withAdmission(stepId) {
        throw new Error(`PROBE_UNAVAILABLE: ${inspected.reason} — refusing to start ${stepId}`);
      },
      stop() {}
    };
  }

  const sampler = createProbeSampler({ executable: probe.executable, volumePath });
  const scheduler = createResourceAdmission(profile, createLeaseBook(), {
    standingReservation: () => standing
  });
  // A resident beta stack's claim is re-read rather than cached: it can start or
  // stop while this release is waiting.
  let standing = { ramBytes: 0, diskBytes: 0 };
  let running = true;

  /**
   * How many readings in a row may fail before the release stops waiting.
   *
   * A sample is a spawned binary, so it can fail for reasons that have nothing
   * to do with the machine being unfit: a moment of memory pressure, a
   * temporarily unavailable fork. Those recover on their own and a release
   * should ride them out.
   *
   * What it must not do is ride them out forever. This loop used to stop on the
   * first failure and let admission stay closed — safe against admitting
   * wrongly, and a release that hangs with no explanation and no end. It
   * happened on the first real release this runner ever attempted: eighty
   * minutes of a live worker using two seconds of CPU, one `resource_wait` in
   * the journal, and nothing after it.
   */
  const MAX_CONSECUTIVE_SAMPLE_FAILURES = 12;
  let sampleFailures = 0;
  /** Set once sampling has failed long enough that waiting is no longer honest. */
  let samplingLost = null;

  const pump = (async () => {
    while (running) {
      try {
        const reading = await sampler.sample();
        scheduler.sample(reading);
        if (Date.now() - lastRecorded >= SAMPLE_RECORD_INTERVAL_MS) {
          lastRecorded = Date.now();
          // A timeline for the monitor; never a reason to stop sampling.
          Promise.resolve(onSample(reading)).catch(() => {});
        }
        standing = await readResidentReservations(reservationsDirectory);
        sampleFailures = 0;
      } catch (error) {
        sampleFailures += 1;
        if (sampleFailures >= MAX_CONSECUTIVE_SAMPLE_FAILURES) {
          samplingLost = error instanceof Error ? error.message : 'unknown error';
          running = false;
          break;
        }
      }
      await sleep(profile.sampleIntervalMs);
    }
  })();
  pump.catch(error => {
    // The loop handles its own sampling failures; anything reaching here is the
    // loop itself breaking, and a release must not wait on a pump that is gone.
    samplingLost = error instanceof Error ? error.message : 'unknown error';
    running = false;
  });

  return {
    /** The worker owns the journal, so it replaces the reporter once it has one. */
    setWaitReporter(reporter) {
      report = reporter;
    },
    async withAdmission(stepId, run) {
      const resourceClass = stepDefinition(stepId).resourceClass;
      const startedWaiting = Date.now();
      let lease = null;
      let announced = '';
      while (!lease) {
        // Waiting is only honest while the machine is still being measured. A
        // release that cannot be measured is refused with a reason, never left
        // to wait on readings that will never arrive.
        if (samplingLost)
          throw new Error(
            `PROBE_UNAVAILABLE: the resource probe stopped answering (${samplingLost}) — ` +
              `refusing to keep ${stepId} waiting on readings that will not arrive`
          );
        const decision = scheduler.request({ runId, resourceClass });
        if (decision.ok) {
          lease = decision;
          break;
        }
        if (exclusive) {
          const latest = scheduler.latest();
          const verdict = exclusiveVerdict(latest, profile, profile.classes?.[resourceClass]);
          if (verdict === 'fail')
            throw new Error(
              `RESOURCE_DISK_INSUFFICIENT: disk ${((latest?.diskFreeBytes ?? 0) / 1024 ** 3).toFixed(2)} GiB free — free disk space, then resume the run`
            );
          if (verdict === 'go') {
            const forced = scheduler.request({ runId, resourceClass }, { overrideWindow: true });
            if (forced.ok) {
              // Said once per step, so the journal shows the run took the machine.
              await report({
                stepId,
                reason: 'RESOURCE_WAIT_OVERRIDDEN',
                code: 'EXCLUSIVE',
                detail: `exclusive release mode; the gate said: ${decision.detail ?? decision.code ?? decision.reason}`,
                waitedMs: Date.now() - startedWaiting,
                nextCheckAt: Date.now()
              });
              lease = forced;
              break;
            }
          }
        }
        // The wait has a bound; see boundedWait.
        const waited = Date.now() - startedWaiting;
        const bound = boundedWait(decision, waited, maxWaitMs);
        if (bound === 'fail')
          throw new Error(
            `RESOURCE_DISK_INSUFFICIENT: ${decision.detail} — free disk space, then resume the run`
          );
        if (bound === 'override') {
          const forced = scheduler.request({ runId, resourceClass }, { overrideWindow: true });
          if (forced.ok) {
            await report({
              stepId,
              reason: 'RESOURCE_WAIT_OVERRIDDEN',
              code: decision.code ?? null,
              detail: `started after ${Math.round(waited / 60_000)} min over: ${decision.detail ?? decision.reason}`,
              waitedMs: waited,
              nextCheckAt: Date.now()
            });
            lease = forced;
            break;
          }
        }
        // The wait itself is normal progress, not a failure; it is reported so
        // status can say what the release is waiting for. Announced again
        // whenever the reason underneath changes -- a wait that turns from "not
        // enough readings yet" into "ram short by two gigabytes" is a different
        // wait, and the one that will not end by itself.
        const signature = `${decision.reason}:${decision.code ?? ''}`;
        if (signature !== announced) {
          announced = signature;
          await report({
            stepId,
            reason: decision.reason,
            code: decision.code ?? null,
            detail: decision.detail ?? null,
            waitedMs: Date.now() - startedWaiting,
            nextCheckAt: Date.now() + profile.sampleIntervalMs
          });
        }
        await sleep(profile.sampleIntervalMs);
      }
      try {
        return await run();
      } finally {
        scheduler.release({ leaseId: lease.leaseId });
      }
    },
    stop() {
      running = false;
    }
  };
}
