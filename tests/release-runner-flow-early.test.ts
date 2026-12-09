import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { executeReleaseFlow } from '../scripts/lib/release/flow.mjs';
import { createJournal, readJournal } from '../scripts/lib/release/journal.mjs';
import {
  ATTENDED_UNTIL,
  STEP_IDS,
  earlySteps,
  stepDefinition
} from '../scripts/lib/release/steps.mjs';
import { attentionFor } from '../scripts/lib/release/attention.mjs';
import { classifyTransient, transientRetryPolicy } from '../scripts/lib/release/transient.mjs';
import { failedWorkflowStep, watchWorkflow } from '../scripts/lib/release/github-watch.mjs';
import { runWorker } from '../scripts/release-worker.mjs';
import { saveSnapshot } from '../scripts/lib/release/store.mjs';
import { removeTemporaryDirectory } from './support/temp-dir.js';
import { itRequiring, requirePlatform } from './support/requires.js';

const posixReleaseHost = requirePlatform('darwin', 'linux');

/** A promise the test settles by hand, so the order of two things is chosen, not hoped for. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => {
    resolve = done;
  });
  return { promise, resolve };
}

const instant = { sleep: async () => {} };

describe('the Windows build starts with the release, not ninth', () => {
  it('names the hosted builds as the steps with a remote half to start early', () => {
    // The Mac packages joined the Windows build (release-runner-macos-cloud.test.ts).
    expect(earlySteps()).toEqual(['windows_smoke', 'macos_package']);
    // It still has its place in the order: publishing waits for its answer.
    expect(STEP_IDS.indexOf('windows_smoke')).toBeLessThan(STEP_IDS.indexOf('publish'));
  });

  it('starts the remote half before the first local step and still runs the step in order', async () => {
    const order: string[] = [];
    const result = await executeReleaseFlow({
      run: { targetKind: 'sandbox' },
      adapter: {
        early: async (stepId: string) => {
          order.push(`early:${stepId}`);
          return { ok: true };
        },
        execute: async (stepId: string) => {
          order.push(stepId);
          return { ok: true };
        }
      }
    });
    expect(result.ok).toBe(true);
    expect(order[0]).toBe('early:windows_smoke');
    expect(order.filter(entry => !entry.startsWith('early:'))).toEqual(
      STEP_IDS.filter(id => !['backend_beta', 'backend_apply'].includes(id))
    );
  });

  it('stops at the next step boundary when the remote half fails, and names that step', async () => {
    const ran: string[] = [];
    const phases: string[] = [];
    const red = deferred<{ ok: boolean; error?: unknown }>();
    const packaging = deferred<void>();
    const result = executeReleaseFlow({
      run: { targetKind: 'sandbox' },
      adapter: {
        early: (stepId: string) =>
          stepId === 'windows_smoke' ? red.promise : Promise.resolve({ ok: true, skipped: true }),
        execute: async (stepId: string) => {
          ran.push(stepId);
          // The Windows run goes red while the beta package is still building.
          if (stepId === 'beta_package') {
            red.resolve({
              ok: false,
              error: { code: 'GATE_FAILED', subject: 'Windows workflow run 7 ended failure' }
            });
            await packaging.promise;
          }
          return { ok: true };
        }
      },
      onStep: event => {
        phases.push(`${event.stepId}:${event.phase}`);
        // Said at once -- before the local step that is still running has ended.
        if (event.phase === 'early_failed') packaging.resolve();
      }
    });
    await expect(result).resolves.toMatchObject({
      ok: false,
      failedStep: 'windows_smoke',
      early: true,
      error: { code: 'GATE_FAILED' },
      // The step in progress was allowed to finish; nothing was started after it.
      completed: ['preflight', 'prepare', 'candidate_gate', 'beta_package']
    });
    expect(ran).toEqual(['preflight', 'prepare', 'candidate_gate', 'beta_package']);
    expect(phases.indexOf('windows_smoke:early_failed')).toBeLessThan(
      phases.indexOf('beta_package:completed')
    );
  });

  it('treats a watcher that broke, or could not say, as no news about the build', async () => {
    for (const early of [
      async () => {
        throw new Error('the watcher itself crashed');
      },
      async () => ({ ok: true, inconclusive: true }),
      async () => null
    ]) {
      const ran: string[] = [];
      const result = await executeReleaseFlow({
        run: { targetKind: 'sandbox' },
        adapter: {
          early,
          execute: async (stepId: string) => {
            ran.push(stepId);
            return { ok: true };
          }
        }
      });
      expect(result.ok).toBe(true);
      expect(ran).toContain('windows_smoke');
    }
  });

  it('does not start a remote half for a step the journal already vouches for', async () => {
    // Resumed after the Windows build was collected: only the Mac build, which
    // the journal does not vouch for yet, is asked to start. Resumed after both:
    // nothing is.
    for (const [last, expected] of [
      ['windows_smoke', ['macos_package']],
      ['macos_package', []]
    ] as const) {
      const started: string[] = [];
      const result = await executeReleaseFlow({
        run: { targetKind: 'sandbox' },
        completed: STEP_IDS.slice(0, STEP_IDS.indexOf(last) + 1),
        adapter: {
          early: async (stepId: string) => {
            started.push(stepId);
            return { ok: true };
          },
          execute: async () => ({ ok: true })
        }
      });
      expect(result.ok).toBe(true);
      expect(started).toEqual(expected);
    }
  });

  it('tells the watcher to stop when the walk ends, however it ends', async () => {
    for (const fails of [false, true]) {
      let signal: AbortSignal | null = null;
      await executeReleaseFlow({
        run: { targetKind: 'sandbox' },
        adapter: {
          early: (_stepId: string, _run: unknown, options: { signal: AbortSignal }) => {
            signal = options.signal;
            return new Promise(() => {});
          },
          execute: async (stepId: string) =>
            fails && stepId === 'prepare'
              ? { ok: false, error: { code: 'GATE_FAILED' } }
              : { ok: true }
        }
      });
      expect((signal as AbortSignal | null)?.aborted).toBe(true);
    }
  });

  it('no longer asks the machine for permission to wait on a hosted build', () => {
    expect(stepDefinition('windows_smoke')).toMatchObject({ heavy: false, early: true });
    // Everything that builds or hashes on this machine is still guarded.
    for (const stepId of ['beta_package', 'macos_package', 'publish', 'deploy'])
      expect(`${stepId}:${stepDefinition(stepId).heavy}`).toBe(`${stepId}:true`);
  });
});

describe('the release says when it can be left alone', () => {
  it('runs everything that has ever failed predictably before the long unattended half', () => {
    expect(ATTENDED_UNTIL).toBe('windows_smoke');
    const attended = STEP_IDS.filter(id => stepDefinition(id).phase === 1);
    expect(attended).toEqual([
      'preflight',
      'prepare',
      'candidate_gate',
      'beta_package',
      'beta_verify',
      'backend_beta',
      'readiness',
      'windows_smoke'
    ]);
    // The packaged beta is built and exercised while somebody is still here,
    // and the hosted suite's answer is collected before the Mac packaging starts.
    expect(STEP_IDS.indexOf('windows_smoke')).toBeLessThan(STEP_IDS.indexOf('macos_package'));
    expect(STEP_IDS.filter(id => stepDefinition(id).phase === 2)).toEqual([
      'macos_package',
      'publish',
      'manifest',
      'manifest_beta_verify',
      'backend_apply',
      'deploy',
      'live_verify'
    ]);
  });

  it('says where each step works and how hard it leans on this Mac', () => {
    for (const id of STEP_IDS) {
      const step = stepDefinition(id);
      expect(`${id}:${['mac', 'cloud'].includes(step.where)}`).toBe(`${id}:true`);
      expect(`${id}:${['high', 'medium', 'low'].includes(step.load)}`).toBe(`${id}:true`);
    }
    expect(stepDefinition('windows_smoke')).toMatchObject({ where: 'cloud', load: 'low' });
    expect(stepDefinition('macos_package')).toMatchObject({ where: 'mac', load: 'high' });
  });

  it('gives the verdict once, right after the last attended step, naming what vouches for it', async () => {
    const events: { stepId: string; phase: string; checks?: string[] }[] = [];
    const result = await executeReleaseFlow({
      run: { targetKind: 'sandbox' },
      adapter: { execute: async () => ({ ok: true }) },
      onStep: event => void events.push(event)
    });
    expect(result.ok).toBe(true);
    const verdicts = events.filter(event => event.phase === 'unattended_ready');
    expect(verdicts).toHaveLength(1);
    // A rehearsal nobody declared is not a check anybody ran.
    expect(verdicts[0].checks).toEqual([
      'preflight',
      'prepare',
      'candidate_gate',
      'beta_package',
      'beta_verify',
      'readiness',
      'windows_smoke'
    ]);
    const order = events.map(event => `${event.stepId}:${event.phase}`);
    expect(order.indexOf('windows_smoke:unattended_ready')).toBe(
      order.indexOf('windows_smoke:completed') + 1
    );
    expect(order.indexOf('windows_smoke:unattended_ready')).toBeLessThan(
      order.indexOf('macos_package:started')
    );
  });

  it('gives no verdict when an attended step fails, and none again on a later resume', async () => {
    const phases: string[] = [];
    const failed = await executeReleaseFlow({
      run: { targetKind: 'sandbox' },
      adapter: {
        execute: async (stepId: string) =>
          stepId === 'beta_verify' ? { ok: false, error: { code: 'GATE_FAILED' } } : { ok: true }
      },
      onStep: event => void phases.push(event.phase)
    });
    expect(failed.ok).toBe(false);
    expect(phases).not.toContain('unattended_ready');

    phases.length = 0;
    const resumed = await executeReleaseFlow({
      run: { targetKind: 'sandbox' },
      completed: STEP_IDS.slice(0, STEP_IDS.indexOf('macos_package') + 1),
      adapter: { execute: async () => ({ ok: true }) },
      onStep: event => void phases.push(event.phase)
    });
    expect(resumed.ok).toBe(true);
    // The walk that earned the verdict gave it.
    expect(phases).not.toContain('unattended_ready');
  });

  it('turns a stop into two sentences for the owner, without identifiers or commands', () => {
    const port = attentionFor({
      stepId: 'beta_package',
      error: {
        code: 'GATE_FAILED',
        subject: 'npm run beta:package — The target environment is running on port 43140.'
      }
    });
    expect(port).toMatchObject({ code: 'BETA_PORT_BUSY', stepId: 'beta_package', phase: 1 });
    const windows = attentionFor({
      stepId: 'windows_smoke',
      error: {
        code: 'GATE_FAILED',
        subject:
          'Windows workflow run 77 ended failure at validate-suite (1,2) › Verify — https://example.test/runs/77'
      }
    });
    expect(windows).toMatchObject({ code: 'WINDOWS_CI_FAILED', phase: 1 });
    const ambiguous = attentionFor({
      stepId: 'publish',
      error: { code: 'EFFECT_AMBIGUOUS', subject: 'gh release upload — connection reset' }
    });
    // The network sentence would send the owner to retry an upload that may have landed.
    expect(ambiguous).toMatchObject({ code: 'OUTCOME_UNKNOWN', phase: 2 });
    const unknown = attentionFor({
      stepId: 'deploy',
      error: { code: 'GATE_FAILED', subject: 'something nobody has seen before' }
    });
    expect(unknown).toMatchObject({ code: 'GATE_FAILED', phase: 2 });
    expect(unknown.reason).toContain('Викладка сайту');
    // A step can straddle the verdict: the Mac step of a run built on GitHub is
    // attended while its hosted build is out and unattended once that is proven.
    const signing = {
      stepId: 'macos_package',
      attendedUntil: 'macos_package',
      error: { code: 'GATE_FAILED', subject: 'zsh scripts/finish-mac-package.sh — NOTARIZE_FAILED' }
    };
    expect(attentionFor(signing)).toMatchObject({ stepId: 'macos_package', phase: 1 });
    expect(attentionFor({ ...signing, verdictGiven: true })).toMatchObject({ phase: 2 });
    for (const said of [port, windows, ambiguous, unknown])
      for (const sentence of [said.reason, said.action]) {
        expect(sentence).toMatch(/^[А-ЯІЇЄҐ].*\.$/u);
        // One sentence, in the owner's language: no run ids, URLs, paths or commands.
        expect(sentence).not.toMatch(/\d{2,}|https?:|npm |gh |\//u);
      }
  });
});

describe("a failure that is the network's is tried again by the run itself", () => {
  it('recognises what a timeout, a dropped connection and a busy port look like', () => {
    for (const subject of [
      "git ls-remote origin — fatal: unable to access 'https://github.com/x/y.git/': Could not resolve host: github.com",
      'gh run download 1 — error connecting to api.github.com: dial tcp: i/o timeout',
      'npm run package:mac — Error: read ECONNRESET',
      'node scripts/verify-production-config.mjs — HTTP 503 from the management API',
      'xcrun notarytool submit — The operation timed out',
      // Apple's tools, met after the owner was told the release can be left.
      'zsh scripts/finish-mac-package.sh x.zip signing.json --arch=arm64 — Soty.app: The timestamp service is not available. SIGN_FAILED: Soty.app',
      'zsh scripts/finish-mac-package.sh x.zip signing.json --arch=x64 — Error: HTTP status code: 503. Service Unavailable NOTARIZE_FAILED: submission did not complete',
      'zsh scripts/package-dmg.sh --arch=arm64 — Error: The network connection was lost. NOTARIZE_FAILED: Soty.dmg submission did not complete',
      'zsh scripts/package-dmg.sh --arch=x64 — Error: The Internet connection appears to be offline. NOTARIZE_FAILED: Soty.dmg submission did not complete',
      'zsh scripts/finish-mac-package.sh x.zip signing.json --arch=arm64 — Error: The request timed out. NOTARIZE_FAILED: submission did not complete'
    ])
      expect(`${classifyTransient({ code: 'GATE_FAILED', subject })?.reason}:${subject}`).toBe(
        `network:${subject}`
      );
    for (const subject of [
      'npm run beta:package — The target environment is running on port 43140. Finish its work and quit it before rebuilding; packaging never stops another app.',
      'npm run package:dmg — The target DMG volume is already mounted. Eject it before packaging.',
      // Finder was asked three times and was busy each time; the script left nothing mounted.
      'zsh scripts/package-dmg.sh --arch=arm64 — package-dmg: laying out the window package-dmg: Finder did not lay the window out (attempt 3 of 3) DMG_LAYOUT_FAILED: Finder did not lay out the disk window in 3 attempts'
    ])
      expect(`${classifyTransient({ code: 'GATE_FAILED', subject })?.reason}:${subject}`).toBe(
        `busy:${subject}`
      );
  });

  it('leaves a red gate, an ambiguous effect and a silent failure alone', () => {
    for (const error of [
      { code: 'GATE_FAILED', subject: 'npm run release:check — 3 tests failed in 1503 ms' },
      { code: 'GATE_FAILED', subject: 'verify-release: stable.json names version 1.2.3' },
      // Apple looked at the app and refused it: asking again gets the same answer.
      {
        code: 'GATE_FAILED',
        subject:
          'zsh scripts/finish-mac-package.sh x.zip signing.json --arch=arm64 — status: Invalid NOTARIZE_FAILED: status is not Accepted'
      },
      // An upload that may have landed is never repeated on a timer, whatever it says.
      { code: 'EFFECT_AMBIGUOUS', subject: 'gh release upload — connection reset by peer' },
      { code: 'RELEASE_CANCELLED', subject: 'the run was cancelled' },
      { code: 'GATE_FAILED' },
      null
    ])
      expect(classifyTransient(error)).toBeNull();
  });

  it('repeats only steps that change nothing outside this machine', () => {
    const policy = transientRetryPolicy(instant);
    const error = { code: 'GATE_FAILED', subject: 'read ECONNRESET' };
    expect(policy.next({ stepId: 'macos_package', error, attempt: 1 })).toMatchObject({
      reason: 'network',
      maxAttempts: 4
    });
    for (const stepId of ['publish', 'manifest', 'backend_apply', 'deploy', 'backend_beta'])
      expect(`${stepId}:${policy.next({ stepId, error, attempt: 1 })}`).toBe(`${stepId}:null`);
  });

  it('gives up after its bounded number of tries and after a quarter of an hour', () => {
    const error = { code: 'GATE_FAILED', subject: 'read ECONNRESET' };
    const policy = transientRetryPolicy(instant);
    expect(policy.next({ stepId: 'beta_package', error, attempt: 3 })).not.toBeNull();
    expect(policy.next({ stepId: 'beta_package', error, attempt: 4 })).toBeNull();

    let clock = 0;
    const timed = transientRetryPolicy({ ...instant, now: () => clock });
    const busy = {
      code: 'GATE_FAILED',
      subject: 'The target environment is running on port 43140.'
    };
    expect(timed.next({ stepId: 'beta_package', error: busy, attempt: 1 })).toMatchObject({
      reason: 'busy'
    });
    clock = 16 * 60_000;
    expect(timed.next({ stepId: 'beta_package', error: busy, attempt: 2 })).toBeNull();
  });

  it('runs the step again after a pause, says so, and carries on when it passes', async () => {
    const attempts: Record<string, number> = {};
    const phases: string[] = [];
    const pauses: number[] = [];
    const result = await executeReleaseFlow({
      run: { targetKind: 'sandbox' },
      retry: transientRetryPolicy({ sleep: async ms => void pauses.push(ms), random: () => 0.5 }),
      adapter: {
        execute: async (stepId: string) => {
          attempts[stepId] = (attempts[stepId] ?? 0) + 1;
          return stepId === 'macos_package' && attempts[stepId] < 3
            ? {
                ok: false,
                error: { code: 'GATE_FAILED', subject: 'git ls-remote — Could not resolve host' }
              }
            : { ok: true };
        }
      },
      onStep: event => void phases.push(`${event.stepId}:${event.phase}`)
    });
    expect(result.ok).toBe(true);
    expect(attempts.macos_package).toBe(3);
    expect(pauses).toEqual([15_000, 30_000]);
    expect(phases.filter(phase => phase.startsWith('macos_package:'))).toEqual([
      'macos_package:started',
      'macos_package:retry',
      'macos_package:started',
      'macos_package:retry',
      'macos_package:started',
      'macos_package:completed'
    ]);
  });

  it('never repeats anything when no policy is given, and never a failed gate', async () => {
    const gate = { ok: false, error: { code: 'GATE_FAILED', subject: 'read ECONNRESET' } };
    let calls = 0;
    const plain = await executeReleaseFlow({
      run: { targetKind: 'sandbox' },
      adapter: { execute: async () => ((calls += 1), gate) }
    });
    expect(plain).toMatchObject({ ok: false, failedStep: 'preflight' });
    expect(calls).toBe(1);

    calls = 0;
    const red = await executeReleaseFlow({
      run: { targetKind: 'sandbox' },
      retry: transientRetryPolicy(instant),
      adapter: {
        execute: async () => (
          (calls += 1),
          { ok: false, error: { code: 'GATE_FAILED', subject: 'format check failed' } }
        )
      }
    });
    expect(red).toMatchObject({ ok: false, failedStep: 'preflight' });
    expect(calls).toBe(1);
  });
});

describe('watching a hosted run', () => {
  it('says which job and step a finished run stopped in', () => {
    expect(
      failedWorkflowStep({
        jobs: [
          { name: 'validate-static', conclusion: 'success', steps: [] },
          {
            name: 'validate-suite (3,4)',
            conclusion: 'failure',
            steps: [
              { name: 'Install dependencies', conclusion: 'success' },
              { name: 'Verify', conclusion: 'failure' },
              { name: 'Post Run actions/setup-node@v4', conclusion: 'skipped' }
            ]
          },
          { name: 'build', conclusion: 'skipped', steps: [] }
        ]
      })
    ).toEqual({ job: 'validate-suite (3,4)', step: 'Verify' });
    expect(failedWorkflowStep({ jobs: [] })).toBeNull();
    expect(failedWorkflowStep(null)).toBeNull();
  });

  it('ends without a verdict when nobody is waiting any more', async () => {
    const stop = new AbortController();
    let reads = 0;
    const result = await watchWorkflow({
      signal: stop.signal,
      read: async () => {
        reads += 1;
        return { status: 'in_progress', conclusion: null, jobs: [] };
      },
      // The watch is told to stop while it sleeps between polls.
      sleep: () =>
        new Promise(resolve => {
          stop.abort();
          setTimeout(resolve, 50);
        })
    });
    expect(result).toEqual({ ok: false, error: 'WORKFLOW_WATCH_ABORTED' });
    expect(reads).toBe(1);
  });
});

describe('the journal keeps its chain when two things write at once', () => {
  // Forty appends, each fsynced, one after another by design: on a loaded Mac
  // or a USB TMPDIR that is past the default 5 s, and the time is not what is
  // tested here -- the order is. A bound against a hang only.
  it('orders appends that were asked for in the same moment', { timeout: 60_000 }, async () => {
    const root = await mkdtemp(join(tmpdir(), 'release-journal-order-'));
    try {
      const journal = await createJournal(root, 'run');
      // A watcher and a step, writing with no knowledge of each other.
      await Promise.all(
        Array.from({ length: 40 }, (_, index) =>
          journal.append(index % 2 ? 'remote_state' : 'step_phase', { index })
        )
      );
      const events = await readJournal(journal.journalPath, 'run');
      expect(events.map(event => event.sequence)).toEqual(
        Array.from({ length: 40 }, (_, index) => index + 1)
      );
      expect(events.map(event => event.payload.index)).toEqual(
        Array.from({ length: 40 }, (_, index) => index)
      );
    } finally {
      await removeTemporaryDirectory(root);
    }
  });
});

describe('the worker records what the flow did beside the walk', () => {
  async function seed() {
    const root = await mkdtemp(join(tmpdir(), 'release-worker-early-'));
    const runId = 'early-run';
    const previous = process.env.SOTY_RELEASE_RUNNER_DIR;
    process.env.SOTY_RELEASE_RUNNER_DIR = root;
    await saveSnapshot({
      runId,
      sourceSha: 'a'.repeat(40),
      state: 'queued',
      currentStep: null,
      completedSteps: [],
      generation: 1,
      publicationState: 'none',
      targetKind: 'sandbox',
      updatedAt: new Date().toISOString()
    });
    return {
      root,
      runId,
      restore: () => {
        if (previous === undefined) delete process.env.SOTY_RELEASE_RUNNER_DIR;
        else process.env.SOTY_RELEASE_RUNNER_DIR = previous;
      }
    };
  }

  itRequiring(
    posixReleaseHost,
    'writes a retry between the failure and the next attempt, and finishes the release',
    async () => {
      const { root, runId, restore } = await seed();
      let failures = 1;
      try {
        const result = await runWorker({
          runId,
          retry: transientRetryPolicy(instant),
          adapter: {
            execute: async (stepId: string) =>
              stepId === 'beta_package' && failures-- > 0
                ? {
                    ok: false,
                    error: {
                      code: 'GATE_FAILED',
                      subject: 'The target environment is running on port 43140.'
                    }
                  }
                : { ok: true }
          }
        });
        expect(result).toMatchObject({ ok: true });
        const events = await readJournal(join(root, runId, 'journal.ndjson'), runId);
        const story = events
          .filter(event => event.payload?.stepId === 'beta_package')
          .map(event => event.type);
        expect(story).toEqual([
          'step_started',
          'step_failed',
          'step_retry',
          'step_started',
          'step_completed'
        ]);
        expect(events.find(event => event.type === 'step_retry')?.payload).toMatchObject({
          attempt: 1,
          maxAttempts: 5,
          reason: 'busy'
        });
        // Nobody was asked to repair a failure the run dealt with itself.
        expect(events.some(event => event.type === 'handoff_enqueued')).toBe(false);
        expect(events.some(event => event.type === 'attention_needed')).toBe(false);
        // The verdict, between the last attended step and the first unattended one.
        const types = events.map(event => `${event.type}:${event.payload?.stepId ?? ''}`);
        const verdict = events.findIndex(event => event.type === 'unattended_ready');
        expect(events[verdict].payload).toMatchObject({
          afterStepId: 'windows_smoke',
          checks: expect.arrayContaining(['beta_package', 'beta_verify', 'windows_smoke'])
        });
        expect(types.indexOf('step_completed:windows_smoke')).toBeLessThan(verdict);
        expect(verdict).toBeLessThan(types.indexOf('step_started:macos_package'));
        // And every step says where it works, for whoever is watching the Mac.
        expect(
          events.find(
            event => event.type === 'step_started' && event.payload.stepId === 'macos_package'
          )?.payload
        ).toMatchObject({ where: 'mac', load: 'high', resourceClass: expect.any(String) });
      } finally {
        restore();
        await removeTemporaryDirectory(root);
      }
    },
    30_000
  );

  itRequiring(
    posixReleaseHost,
    'journals a red Windows run when it happens and blocks on that step',
    async () => {
      const { root, runId, restore } = await seed();
      const red = deferred<{ ok: boolean; error: Record<string, unknown> }>();
      // The worker's own journal, told to say when the red run has been written
      // down in full -- the failure and the sentence for the owner. The local
      // gate waits for that instead of sleeping and hoping the disk was quick.
      const written = deferred<void>();
      const own = await createJournal(join(root, runId), runId);
      const journal = {
        journalPath: own.journalPath,
        snapshot: (state: unknown) => own.snapshot(state),
        append: async (type: string, payload: unknown) => {
          const event = await own.append(type, payload);
          if (type === 'attention_needed') written.resolve();
          return event;
        }
      };
      try {
        const result = await runWorker({
          runId,
          journal,
          retry: transientRetryPolicy(instant),
          adapter: {
            // The red run is the Windows one; the Mac build has no news yet.
            early: (stepId: string) =>
              stepId === 'windows_smoke'
                ? red.promise
                : Promise.resolve({ ok: true, skipped: true }),
            execute: async (stepId: string) => {
              if (stepId === 'candidate_gate') {
                red.resolve({
                  ok: false,
                  error: {
                    code: 'GATE_FAILED',
                    subject:
                      'Windows workflow run 77 ended failure at validate-suite (1,2) › Verify',
                    workflowRunId: '77',
                    url: 'https://example.test/runs/77'
                  }
                });
                // The gate is still running when the watcher's report lands.
                await written.promise;
              }
              return { ok: true };
            }
          }
        });
        expect(result).toMatchObject({ ok: false, state: 'blocked', failedStep: 'windows_smoke' });
        const events = await readJournal(join(root, runId, 'journal.ndjson'), runId);
        const failed = events.findIndex(event => event.type === 'remote_failed');
        expect(events[failed].payload).toMatchObject({
          stepId: 'windows_smoke',
          workflowRunId: '77',
          url: 'https://example.test/runs/77',
          error: { code: 'GATE_FAILED' }
        });
        // Known while the local gate was still running, not after it.
        const gateDone = events.findIndex(
          event => event.type === 'step_completed' && event.payload.stepId === 'candidate_gate'
        );
        expect(failed).toBeGreaterThan(-1);
        expect(failed).toBeLessThan(gateDone);
        // And nothing heavy was started on top of a release already known not to ship.
        expect(
          events.some(
            event => event.type === 'step_started' && event.payload.stepId === 'beta_package'
          )
        ).toBe(false);
        expect(events.some(event => event.type === 'handoff_enqueued')).toBe(true);
        // Said to the owner once, when it happened -- not again when the walk stopped.
        const said = events.filter(event => event.type === 'attention_needed');
        expect(said).toHaveLength(1);
        expect(said[0].payload).toMatchObject({
          code: 'WINDOWS_CI_FAILED',
          stepId: 'windows_smoke',
          phase: 1
        });
        expect(events.indexOf(said[0])).toBe(failed + 1);
        expect(events.some(event => event.type === 'unattended_ready')).toBe(false);
      } finally {
        restore();
        await removeTemporaryDirectory(root);
      }
    },
    30_000
  );

  itRequiring(
    posixReleaseHost,
    'tells the owner what stopped a release, and whether they were told they could leave',
    async () => {
      for (const [failing, phase] of [
        ['candidate_gate', 1],
        ['deploy', 2]
      ] as const) {
        const { root, runId, restore } = await seed();
        try {
          const result = await runWorker({
            runId,
            retry: transientRetryPolicy(instant),
            adapter: {
              execute: async (stepId: string) =>
                stepId === failing
                  ? { ok: false, error: { code: 'GATE_FAILED', subject: 'format check failed' } }
                  : { ok: true }
            }
          });
          expect(result).toMatchObject({ ok: false, state: 'blocked', failedStep: failing });
          const events = await readJournal(join(root, runId, 'journal.ndjson'), runId);
          const said = events.filter(event => event.type === 'attention_needed');
          expect(said).toHaveLength(1);
          expect(said[0].payload).toMatchObject({ code: 'GATE_FAILED', stepId: failing, phase });
          expect(typeof said[0].payload.reason).toBe('string');
          expect(typeof said[0].payload.action).toBe('string');
          // Before the handoff: the person first, the repair second.
          expect(events.indexOf(said[0])).toBeLessThan(
            events.findIndex(event => event.type === 'handoff_enqueued')
          );
          expect(`${failing}:${events.some(event => event.type === 'unattended_ready')}`).toBe(
            `${failing}:${phase === 2}`
          );
        } finally {
          restore();
          await removeTemporaryDirectory(root);
        }
      }
    },
    30_000
  );
});
