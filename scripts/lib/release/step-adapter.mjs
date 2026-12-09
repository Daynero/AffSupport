import { inspectCatalogGlobalRelease } from './catalog-global-cutover.mjs';
import { preflightGateIds, runFastGates } from './fast-gates.mjs';
import { mergePreflightChecks } from './preflight-env.mjs';
import { runDirectory, runnerRoot } from './store.mjs';
import {
  nativeUpdateInputsPreflight,
  nativeUpdatePolicy,
  nativeUpdatesDisabled
} from '../native-update-inputs.mjs';
import { writePlatformBaseline } from './platform-baseline.mjs';
import { macosTrustPreflight } from './macos-trust-preflight.mjs';
import {
  assertSigningMatchesPolicy,
  lastJsonObjectLine,
  parseTrustRecord,
  readSigningSummary
} from '../macos-signing-summary.mjs';
import { macosTrustPolicy } from '../../verify-macos-release-trust.mjs';
import { releaseArtifactName } from '../../../packages/shared/dist/release.js';
import { macosPaths } from '../macos-target.mjs';
import { openMacScratch } from './mac-scratch.mjs';
import { openQualificationLane, qualificationBeside } from './qualification-lane.mjs';
import { readFrozenNativeUpdates } from './native-updates-plan.mjs';
import {
  assertMacosBetaEvidence,
  betaPublicConfigDigest,
  validateWindowsEvidence,
  readEvidenceJSON
} from './platform-evidence.mjs';
import { betaEnvTag } from '../../release-beta-env.mjs';
import { betaPackageProvenance } from '../../beta-package-provenance.mjs';
import { sha256File } from './adapters/package.mjs';
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execute } from './execute.mjs';
import { ATTENDED_UNTIL, STEP_IDS, stepDefinition } from './steps.mjs';
import { applyBackendPlan } from './adapters/backend.mjs';
import { rehearseBackendBeta } from './adapters/backend-beta.mjs';
import { createSupabaseBackendAdapter } from './adapters/supabase-backend.mjs';
import { commitKnownFiles, promoteBeta, remoteBetaSha } from './adapters/git.mjs';
import { retryDelay } from './retry.mjs';
import { readJournal } from './journal.mjs';
import { releaseNotesForVersion } from './notes.mjs';
import { withLegacyBackendWriter, legacyBackendWriterAdapter } from '../mini-db-writer-lock.mjs';
import { failedWorkflowStep, watchWorkflow } from './github-watch.mjs';
import { BUILD_STAMP_FILE, verifyBuildStamp } from '../build-stamp.mjs';
import {
  MACOS_CLOUD_BETA_RECORD,
  MACOS_CLOUD_BUILD_TRUST,
  MACOS_CLOUD_EVIDENCE_ARTIFACT,
  MACOS_CLOUD_NATIVE_UPDATE_POLICIES,
  MACOS_CLOUD_TARGETS,
  MACOS_CLOUD_SUMMARY,
  MACOS_CLOUD_WORKFLOW,
  betaBuildMode,
  macosBuildMode,
  macosCloudBetaArtifact,
  macosCloudPackageArtifact,
  validateMacosCloudEvidence
} from './macos-cloud.mjs';

const exec = promisify(execFile);

/** The one file a release rewrites after its artifacts exist. */
const MANIFEST_PATH = 'apps/web/public/.well-known/wishly/stable.json';

/**
 * The committed half of the release environment.
 *
 * The runbook opens by telling a person to `set -a` and source these two files,
 * and everything after that assumes they did. An agent driving the same sequence
 * has no shell that was ever sourced into, so `package:mac` stopped on the first
 * thing it needs -- `PUBLIC_SITE_ORIGIN` -- with the runbook's own error message.
 * A requirement that lives in prose is not installed.
 *
 * They are read from the checkout being released, not from this one, and they
 * win over the surrounding shell: the origin baked into an artifact should come
 * from the commit that artifact is built from, not from what somebody exported
 * an hour ago. Both files are tracked and hold no secrets -- origins, a port, a
 * public key, and the web client's publishable values.
 */
const RELEASE_ENV_FILES = Object.freeze(['config/production.env', 'apps/web/.env.production']);

function releaseEnvironment(cwd) {
  const loaded = {};
  for (const relative of RELEASE_ENV_FILES) {
    const file = path.join(cwd, relative);
    if (!existsSync(file)) continue;
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/u.exec(line);
      if (!match) continue;
      loaded[match[1]] = match[2].trim().replace(/^(['"])(.*)\1$/u, '$2');
    }
  }
  return loaded;
}

/**
 * The step adapter: what each registry step actually does.
 *
 * Everything here is a command the production runbook already tells a person to
 * type, in the order it tells them to type it. That is deliberate. The value of
 * this file is not a cleverer release — it is that the sequence, the waiting and
 * the bookkeeping stop depending on somebody not losing their place halfway
 * through a four-phase checklist on a laptop that keeps running out of memory.
 *
 * Two rules shape every entry:
 *
 *   - Commands run through `execute()`, so each one is `nice`d, has its output
 *     bounded and redacted, and passes through resource admission. Nothing here
 *     spawns a bare child process.
 *   - A step reports `{ok:false}` with a code; it never throws its way out and
 *     never "fixes" anything on its own. The worker owns what happens next,
 *     because it is the only thing holding the journal.
 */

/** Commands that change the outside world and must not be re-run casually. */
const REMOTE_STEPS = new Set(['publish', 'manifest', 'backend_apply', 'deploy']);

/**
 * Where a rehearsal is allowed to happen: the local beta stack, never a
 * destination that serves anybody. Declared as a binding so the rehearsal is
 * refused by the same check that refuses every other misdirected write.
 */
const BETA_REHEARSAL = Object.freeze({ kind: 'sandbox', bindingId: 'beta-local' });

/**
 * The release CLI token, from the environment or the untracked key file the
 * rest of the release reads. Absent, the backend steps report a blocker rather
 * than reaching for a project they cannot prove they may touch.
 */
function supabaseAccessToken(cwd) {
  if (process.env.SUPABASE_ACCESS_TOKEN?.trim()) return process.env.SUPABASE_ACCESS_TOKEN.trim();
  try {
    return (
      /^SUPABASE_ACCESS_TOKEN=(.+)$/mu
        .exec(readFileSync(path.join(cwd, 'config/keys/supabase-release-cli.env'), 'utf8'))?.[1]
        ?.trim() ?? null
    );
  } catch {
    return null;
  }
}

function fail(code, subject) {
  return { ok: false, error: { code, subject } };
}

/** @param {unknown} error */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

/** The code a thrown adapter error carries, when it carries one. */
function codeOf(error) {
  return error && typeof error === 'object' && 'code' in error ? String(error.code) : null;
}

/**
 * Runs one command and turns its exit status into a step result.
 *
 * The step's own timeout comes from the resource profile rather than a number
 * invented here, so raising an estimate after a slow run lengthens the deadline
 * and the reservation together.
 *
 * @param {any} stepId
 * @param {any} argv
 * @param {{cwd: any, env?: any, admission?: any, onRaw?: ((text: string) => void) | null}} options
 */
async function run(stepId, argv, { cwd, env = {}, admission = null, onRaw = null }) {
  const step = stepDefinition(stepId);
  const result = await execute(argv, {
    cwd,
    env,
    timeoutMs: step.timeoutMs,
    admission,
    onRaw
  });
  if (result.ok) return { ok: true, output: result.output };
  if (result.code === 'RESOURCE_WAIT') return fail('RESOURCE_WAIT', 'the machine was not admitted');
  return fail(
    result.timedOut ? 'STEP_TIMEOUT' : 'GATE_FAILED',
    `${argv.join(' ')} — ${result.output.slice(-3).join(' ').trim() || `exit ${result.code}`}`
  );
}

const npm = (...args) => ['npm', 'run', ...args];
const betaVerification = [
  'zsh',
  fileURLToPath(new URL('../../verify-beta-package.sh', import.meta.url))
];

/**
 * Locates the workflow run a dispatch just created.
 *
 * `gh workflow run` does not return a run id, which is why the runbook tells a
 * person to go and look it up. The correlation is the source SHA plus the
 * dispatch time: a run older than the dispatch belongs to somebody else.
 */
/**
 * Which of the workflow's runs is ours.
 *
 * It matched on `headSha`, and a dispatched run's head is the *ref it was
 * dispatched on*, never the commit it was asked to check out. That is the same
 * thing only when the release is the tip of `main` -- true of the last release
 * by accident, false of any release cut while development continues, which is
 * the case this runner exists for. So the dispatch succeeded, the build ran, and
 * the lookup returned nothing: `EFFECT_AMBIGUOUS`, a live Windows build nobody
 * was watching, and a release stopped for want of a name it already had.
 *
 * The workflow puts `release_id` in its own run name for exactly this purpose.
 * Correlating on it identifies the run we caused and no other, on any ref. The
 * head-sha match is kept as a fallback for runs started by a push, which carry
 * no release id.
 */
/**
 * Asking GitHub which runs exist, without that question being fatal.
 *
 * It is a read, so retrying it is free, and a release should not end because one
 * TLS handshake timed out on the way to an API -- which is exactly how one
 * attempt at this release ended. Only errors that read as transient are
 * retried; "not a git repository" is an answer, not a hiccup, and waiting nine
 * seconds to hear it again helps nobody.
 *
 * An exhausted lookup returns null rather than throwing. Before a dispatch that
 * means "nothing to adopt, go ahead"; after one it means the effect is
 * ambiguous, which is the truth and is what the step already says.
 */
const TRANSIENT =
  /timeout|timed out|TLS|handshake|ECONNRESET|ECONNREFUSED|EAI_AGAIN|ETIMEDOUT|connection reset|i\/o timeout|502|503|504|rate limit/iu;
const LIST_ATTEMPTS = 5;

/**
 * "GitHub could not be asked" is not "GitHub has no such run".
 *
 * findWorkflowRun used to return null for both. Before a dispatch, null means
 * "nothing to adopt, go ahead" -- so a lookup that merely timed out started a
 * second workflow beside one already building, and the concurrency group queued
 * it behind the first. 1.4.0 lost forty minutes to exactly that. An unanswered
 * lookup is now its own value, and nothing is dispatched on it.
 */
const RUNS_UNKNOWN = Symbol('RUNS_UNKNOWN');

async function listWorkflowRuns({ cwd, workflow }) {
  for (let attempt = 0; attempt < LIST_ATTEMPTS; attempt += 1) {
    try {
      const { stdout } = await exec(
        'gh',
        [
          'run',
          'list',
          '--workflow',
          workflow,
          '--limit',
          '10',
          '--json',
          'databaseId,headSha,createdAt,status,conclusion,displayTitle,url'
        ],
        { cwd, shell: false }
      );
      return JSON.parse(stdout);
    } catch (error) {
      if (attempt === LIST_ATTEMPTS - 1 || !TRANSIENT.test(messageOf(error))) return null;
      // The backoff policy is `retry.mjs`, which was written for exactly this
      // and had no caller -- the same shape as every other defect this release
      // turned up, and one I walked straight into by hand-rolling a fixed delay
      // here first. Jitter matters against an API that rate-limits: three
      // clients backing off in lockstep arrive together.
      await new Promise(resolve =>
        setTimeout(resolve, retryDelay(attempt + 1, { baseMs: 1500, maxMs: 8000 }))
      );
    }
  }
  return null;
}

async function findWorkflowRun({ cwd, workflow, sourceSha, releaseId, publish, dispatchedAt }) {
  const listed = await listWorkflowRuns({ cwd, workflow });
  if (!listed) return RUNS_UNKNOWN;
  const runs = listed.filter(candidate => Date.parse(candidate.createdAt) >= dispatchedAt - 60_000);
  // The workflow names itself "Windows <release id> publish|build-only", so the
  // two dispatches one release makes are told apart as well as one release is
  // told from another.
  const mine = candidate =>
    candidate.displayTitle?.includes(releaseId) &&
    candidate.displayTitle.endsWith(publish ? 'publish' : 'build-only');
  // When a release id is present, never fall back from publish to a successful
  // build-only run with the same SHA. The two jobs intentionally share the
  // commit but have different effects: build-only validates Windows, publish
  // attaches the installer to the immutable GitHub release.
  const candidates = (
    releaseId ? runs.filter(mine) : runs.filter(candidate => candidate.headSha === sourceSha)
  ).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  return candidates[0] ?? null;
}

/**
 * Reads the proof a finished Windows run left behind, and checks whose it is.
 *
 * The proof is only worth anything bound to this source and to the run it came
 * from: a file that names another commit, or another run, is somebody else's
 * evidence however green it looks.
 */
async function readWindowsEvidence(stepId, id, { cwd, env, admission, sourceSha }) {
  if (!/^\d{1,32}$/u.test(String(id))) return fail('GATE_FAILED', 'Windows workflow id invalid');
  const directory = path.join('release/windows/evidence', String(id));
  if (!existsSync(path.join(cwd, directory, 'release-evidence.json'))) {
    const downloaded = await run(
      stepId,
      [
        'gh',
        'run',
        'download',
        String(id),
        '--name',
        'windows-release-evidence',
        '--dir',
        directory
      ],
      { cwd, env, admission }
    );
    if (!downloaded.ok) return downloaded;
  }
  try {
    const proof = await readEvidenceJSON(path.join(cwd, directory, 'release-evidence.json'));
    if (proof.sourceSha !== sourceSha || proof.workflowRunId !== String(id))
      return fail('GATE_FAILED', 'Windows workflow evidence is not source/run bound');
    const normalized = validateWindowsEvidence(proof, {
      sourceSha,
      installerSha256: proof.installerSha256
    });
    return { ok: true, workflowRunId: String(id), windowsEvidence: normalized };
  } catch (error) {
    return fail('GATE_FAILED', messageOf(error));
  }
}

/**
 * Reads the proof a finished hosted Mac build left behind, and checks whose it is.
 *
 * Bound to more than the Windows proof is: to the commit and the run, and also
 * to the trust and the updater policy this release asked for, and to the names
 * its two images must have. A green run that built something else is not this
 * release's Mac build.
 *
 * @param {string} stepId
 * @param {string} id
 * @param {{cwd: string, env: any, admission: any, sourceSha: string, trust: string, nativeUpdates: string, names: Record<string, string>}} options
 */
async function readMacosCloudEvidence(
  stepId,
  id,
  { cwd, env, admission, sourceSha, trust, nativeUpdates, names }
) {
  if (!/^\d{1,32}$/u.test(String(id))) return fail('GATE_FAILED', 'macOS workflow id invalid');
  const directory = path.join('release/macos/evidence', String(id));
  if (!existsSync(path.join(cwd, directory, 'release-evidence.json'))) {
    const downloaded = await run(
      stepId,
      [
        'gh',
        'run',
        'download',
        String(id),
        '--name',
        MACOS_CLOUD_EVIDENCE_ARTIFACT,
        '--dir',
        directory
      ],
      { cwd, env, admission }
    );
    if (!downloaded.ok) return downloaded;
  }
  try {
    const proof = await readEvidenceJSON(path.join(cwd, directory, 'release-evidence.json'));
    return {
      ok: true,
      workflowRunId: String(id),
      macosEvidence: validateMacosCloudEvidence(proof, {
        sourceSha,
        workflowRunId: String(id),
        trust,
        nativeUpdates,
        names
      })
    };
  } catch (error) {
    return fail('GATE_FAILED', messageOf(error));
  }
}

async function watchWindowsEvidence(stepId, id, options) {
  const { cwd, env, admission } = options;
  if (!/^\d{1,32}$/u.test(String(id))) return fail('GATE_FAILED', 'Windows workflow id invalid');
  const watched = await run(
    stepId,
    [process.execPath, 'scripts/watch-github-run.mjs', String(id)],
    { cwd, env, admission }
  );
  if (!watched.ok) return watched;
  const evidence = await readWindowsEvidence(stepId, id, options);
  return evidence.ok ? { ...watched, ...evidence } : evidence;
}

/**
 * Makes sure this release has a Windows run, and says which one it is.
 *
 * Finding or starting the run is separate from waiting for it, because the two
 * happen at different times: the run is started as the release starts, and
 * waited for only when the walk reaches the step that needs its answer.
 *
 * @param {string} stepId
 * @param {{cwd: any, sourceSha: any, releaseId: any, publish: any, early?: boolean, journal?: {append: (type: string, payload: unknown) => Promise<unknown>} | null, workflow?: string, fields?: string[]}} options
 * @returns {Promise<{ok: true, id: string, url: string | null, adopted: boolean} | {ok: false, error: {code: string, subject: string}}>}
 */
async function ensureWorkflowRun(
  stepId,
  {
    cwd,
    sourceSha,
    releaseId,
    publish,
    early = false,
    journal = null,
    workflow = 'release-windows.yml',
    // Further `-f name=value` inputs of the workflow, beyond the three every
    // release workflow takes.
    fields = []
  }
) {
  const dispatchedAt = Date.now();
  /** `fail`, typed as the refusal this function promises. */
  const refuse = (code, subject) =>
    /** @type {{ok: false, error: {code: string, subject: string}}} */ (fail(code, subject));

  /**
   * A run already under way for this release is the one to watch.
   *
   * The release id names one dispatch of one release, so a run carrying it was
   * caused by this step and no other. Dispatching a second one would not be a
   * retry: the workflow serialises on a concurrency group, so the duplicate
   * would queue behind the build already running and the release would wait out
   * both. Adopting it is the same rule `publish` already applies to a release
   * tag that exists -- evidence the effect happened, not a reason to repeat it.
   *
   * A run that failed or was cancelled is not adopted; that one does need doing
   * again.
   */
  const started = await findWorkflowRun({
    cwd,
    workflow,
    sourceSha,
    releaseId,
    publish,
    dispatchedAt: 0
  });
  if (started === RUNS_UNKNOWN)
    return refuse(
      'ACCESS_UNAVAILABLE',
      `could not list ${workflow} runs; not dispatching a possible duplicate`
    );
  if (started && !['failure', 'cancelled', 'timed_out'].includes(started.conclusion ?? '')) {
    await journal?.append('remote_progress', {
      stepId,
      runId: started.databaseId,
      url: started.url ?? null,
      adopted: true,
      ...(early ? { early: true } : {})
    });
    return { ok: true, id: String(started.databaseId), url: started.url ?? null, adopted: true };
  }

  try {
    await exec(
      'gh',
      [
        'workflow',
        'run',
        workflow,
        '--ref',
        'main',
        // The Mac workflow has no such input: it never publishes.
        ...(workflow === 'release-windows.yml' ? ['-f', `publish=${publish}`] : []),
        '-f',
        `source_sha=${sourceSha}`,
        '-f',
        `release_id=${releaseId}`,
        ...fields.flatMap(field => ['-f', field])
      ],
      { cwd, shell: false }
    );
  } catch (error) {
    return refuse('ACCESS_UNAVAILABLE', `gh workflow run failed: ${messageOf(error)}`);
  }
  /**
   * The run exists a moment after the dispatch returns, not at it.
   *
   * `gh workflow run` reports that GitHub accepted the request; creating the run
   * is asynchronous, and for the first few seconds `gh run list` does not show
   * it. Looking once, immediately, is therefore a coin toss -- and it landed
   * badly on a release whose Windows build was already compiling: the step
   * declared the effect ambiguous while the effect was on screen.
   *
   * So the step waits for the run it just asked for, up to a minute. A dispatch
   * that produced nothing at all still ends as ambiguous, which is the honest
   * answer: the request was accepted and nothing can be found.
   *
   * Deliberately not `retry.mjs`: nothing here failed. This is waiting for
   * something expected to appear, and that module's policy -- five attempts,
   * growing delays -- is for a call that went wrong, not for a fact that has
   * not arrived yet.
   */
  let found = null;
  for (let attempt = 0; attempt < 10 && !found; attempt += 1) {
    if (attempt > 0) await new Promise(resolve => setTimeout(resolve, 6000));
    const lookup = await findWorkflowRun({
      cwd,
      workflow,
      sourceSha,
      releaseId,
      publish,
      dispatchedAt
    });
    found = lookup === RUNS_UNKNOWN ? null : lookup;
  }
  if (!found)
    return refuse(
      'EFFECT_AMBIGUOUS',
      `dispatched ${workflow} for ${sourceSha} but no run was found`
    );
  await journal?.append('remote_progress', {
    stepId,
    runId: found.databaseId,
    url: found.url ?? null,
    adopted: false,
    ...(early ? { early: true } : {})
  });
  return { ok: true, id: String(found.databaseId), url: found.url ?? null, adopted: false };
}

/** @param {string} stepId @param {{cwd: any, env: any, admission: any, sourceSha: any, releaseId: any, publish: any, journal?: {append: (type: string, payload: unknown) => Promise<unknown>} | null}} options */
async function dispatchAndWatch(
  stepId,
  { cwd, env, admission, sourceSha, releaseId, publish, journal = null }
) {
  const started = await ensureWorkflowRun(stepId, { cwd, sourceSha, releaseId, publish, journal });
  if (!started.ok) return started;
  return watchWindowsEvidence(stepId, started.id, { cwd, env, admission, sourceSha });
}

/**
 * Steps of the Windows workflow that fail for the runner's reasons, not the
 * source's: the machine was not handed over, the checkout or a download did not
 * arrive. A run that stopped there has said nothing about the release, and is
 * worth starting once more before anybody is told the build is red.
 */
const WORKFLOW_INFRASTRUCTURE_STEP =
  /^(?:set up job|(?:run )?actions\/(?:checkout|setup-node|cache|download-artifact|upload-artifact)|install dependencies|install media test dependencies|restore the compiled ffmpeg|set up msys2|download the (?:windows build record|installer|records)|fetch and verify the approved runtime inputs|upload the (?:package|record)|complete job)/iu;

/**
 * Whether a run is red only because GitHub never found a machine for a job.
 *
 * A job that waits a quarter of an hour for a hosted runner is cancelled by
 * GitHub, and the run is called a failure. Such a job has no steps: nothing of
 * the release was ever run in it. (Hosted Mac run 47926674248: the Intel job
 * was green in seven minutes, the ARM one was never taken; asked again, it was
 * taken in three seconds.) That is the runner's reason, not the source's --
 * unless some other job failed for real, in which case the unstarted one was
 * only swept away with it.
 *
 * @param {{jobs?: Array<{conclusion?: string | null, steps?: unknown[]}>} | null | undefined} run
 */
export function neverGivenARunner(run) {
  const unsuccessful = (run?.jobs ?? []).filter(
    job => Boolean(job.conclusion) && !['success', 'skipped', 'neutral'].includes(String(job.conclusion))
  );
  return (
    unsuccessful.length > 0 &&
    unsuccessful.every(job => job.conclusion === 'cancelled' && !(job.steps ?? []).length)
  );
}

/**
 * Watches the Windows run from the moment the release starts.
 *
 * This is the early half of `windows_smoke`: it starts (or adopts) the
 * build-only run and follows it in this process while the local steps run. It
 * reports `{ok: false}` only for the one thing that is certain -- GitHub says
 * the run finished and did not succeed. Everything short of that (the run could
 * not be listed, the network dropped, the watch was told to stop) ends quietly,
 * because none of it is news about the build; the step asks again, properly,
 * when its turn comes.
 *
 * Polling here costs this machine one small `gh` call every half minute, which
 * is why it does not go through resource admission.
 *
 * @param {{cwd: string, env: Record<string, string | undefined>, sourceSha: string, releaseId: string, journal?: {append: (type: string, payload: unknown) => Promise<unknown>} | null, signal?: AbortSignal | null, pollMs?: number, onEvidence?: (evidence: any) => void | Promise<void>, stepId?: string, substepId?: string, label?: string, workflow?: string, fields?: string[], readEvidence?: (stepId: string, id: string, options: any) => Promise<any>}} options
 */
async function watchEarlyRun({
  cwd,
  env,
  sourceSha,
  releaseId,
  journal = null,
  signal = null,
  pollMs = 30_000,
  onEvidence = () => {},
  // Which hosted build this is. The defaults are the Windows one, which was the
  // first; the Mac packages are watched by the same eyes.
  stepId = 'windows_smoke',
  substepId = 'windows-ci',
  label = 'Windows',
  workflow = 'release-windows.yml',
  fields = [],
  readEvidence = readWindowsEvidence
}) {
  const note = (workflowRunId, summary) =>
    journal?.append('remote_state', { stepId, workflowRunId, summary }).catch(() => {});
  // The cloud lane, for whoever draws where the work is: it runs beside the
  // local steps and costs this Mac nothing.
  const lane = { stepId, substepId, where: 'cloud', load: 'low' };
  let laneOpenedAt = 0;
  const openLane = () => {
    laneOpenedAt = Date.now();
    return journal?.append('substep_started', lane).catch(() => {});
  };
  const closeLane = ok =>
    laneOpenedAt
      ? journal
          ?.append('substep_completed', { ...lane, durationMs: Date.now() - laneOpenedAt, ok })
          .catch(() => {})
      : undefined;
  for (let dispatch = 1; ; dispatch += 1) {
    if (signal?.aborted) return { ok: true, inconclusive: true };
    const started = await ensureWorkflowRun(stepId, {
      cwd,
      sourceSha,
      releaseId,
      publish: false,
      early: true,
      journal,
      workflow,
      fields
    });
    if (!started.ok) {
      await note(null, `not started: ${started.error.subject}`);
      return { ok: true, inconclusive: true };
    }
    const startedAt = Date.now();
    await openLane();
    const watched = await watchWorkflow({
      pollMs,
      signal,
      read: async () => {
        try {
          const { stdout } = await exec(
            'gh',
            ['run', 'view', started.id, '--json', 'status,conclusion,jobs,url'],
            { cwd, shell: false, timeout: 60_000, ...(signal ? { signal } : {}) }
          );
          return JSON.parse(stdout);
        } catch (error) {
          const stderr = /** @type {{stderr?: unknown}} */ (error)?.stderr;
          throw new Error(String(stderr ?? '').trim() || messageOf(error), { cause: error });
        }
      },
      onState: ({ summary }) => void note(started.id, summary)
    });
    if (watched.ok) {
      // The proof comes home now, so the step has nothing left to fetch.
      const evidence = await readEvidence(stepId, started.id, {
        cwd,
        env,
        admission: null,
        sourceSha
      });
      if (!evidence.ok) {
        await note(started.id, `evidence not read: ${evidence.error.subject}`);
        await closeLane(false);
        return { ok: true, inconclusive: true };
      }
      await onEvidence(evidence);
      await closeLane(true);
      await journal
        ?.append('remote_completed', {
          stepId,
          workflowRunId: started.id,
          durationMs: Date.now() - startedAt
        })
        .catch(() => {});
      return { ok: true, workflowRunId: started.id };
    }
    // No verdict from GitHub: the watch ended, the run did not.
    if (!watched.run) {
      if (watched.error !== 'WORKFLOW_WATCH_ABORTED')
        await note(started.id, `unwatched: ${watched.error}`);
      await closeLane(false);
      return { ok: true, inconclusive: true };
    }
    await closeLane(false);
    const where = failedWorkflowStep(watched.run);
    const url = watched.run.url ?? started.url ?? null;
    const unstarted = neverGivenARunner(watched.run);
    const subject =
      `${label} workflow run ${started.id} ended ${watched.run.conclusion ?? 'without success'}` +
      (where ? ` at ${where.job}${where.step ? ` › ${where.step}` : ''}` : '') +
      (unstarted ? ' (GitHub cancelled it before any runner took it)' : '') +
      (url ? ` — ${url}` : '');
    const infrastructure =
      watched.run.conclusion === 'cancelled' ||
      unstarted ||
      Boolean(where?.step && WORKFLOW_INFRASTRUCTURE_STEP.test(where.step));
    if (dispatch === 1 && infrastructure) {
      // Once, and said out loud. A failed run is not adopted, so asking again
      // dispatches a fresh one.
      await journal
        ?.append('remote_retry', { stepId, workflowRunId: started.id, reason: subject })
        .catch(() => {});
      continue;
    }
    return {
      ok: false,
      error: { code: 'GATE_FAILED', subject, workflowRunId: started.id, url }
    };
  }
}


/**
 * Builds the executor the worker drives.
 *
 * @param {{
 *   runId: string,
 *   version: string,
 *   sourceSha: string,
 *   cwd?: string,
 *   env?: Record<string, string>,
 *   binding: {bindingId: string, kind: string, digest?: string},
 *   backendPlan?: {changes: readonly object[]} | null,
 *   backendAdapter?: object | null,
 *   journal?: {journalPath?: string, append: (type: string, payload: unknown) => Promise<unknown>} | null,
 *   admission?: object | null,
 *   allowRemote?: boolean,
 *   remotePollMs?: number | null,
 *   macScratchProbe?: import('./mac-scratch.mjs').MacScratchProbe | null
 * }} options
 */
export async function createStepAdapter({
  runId,
  version,
  sourceSha,
  cwd = process.cwd(),
  env = {},
  binding,
  backendPlan = null,
  backendAdapter = null,
  journal = null,
  admission = null,
  allowRemote = true,
  // How often the early watch asks GitHub. Null reads RELEASE_POLL_SECONDS, as
  // the step's own watcher does; a number is for a caller that knows better.
  remotePollMs = null,
  // What the place the Mac apps are worked in is told about this machine
  // (mac-scratch.mjs). Null asks the machine itself.
  macScratchProbe = null
}) {
  if (!version || !/^[a-f0-9]{40}$/u.test(sourceSha ?? ''))
    throw new Error('STEP_ADAPTER_IDENTITY_INVALID');
  if (!binding?.bindingId) throw new Error('STEP_ADAPTER_BINDING_MISSING');

  /**
   * The real Supabase adapter, unless a caller supplied one.
   *
   * Before this, nothing anywhere constructed a backend adapter, so every
   * release carrying a declared server change reached `backend_apply` and
   * reported ACCESS_UNAVAILABLE — the whole server half of the runbook was
   * wired up and inert, and the migrations went on being applied by hand.
   *
   * Construction does no I/O and reaches nothing remote; it only refuses an
   * unusable configuration, which the step then reports as the blocker it is.
   */
  const resolvedBackendAdapter =
    backendAdapter ??
    (() => {
      const projectRef = /** @type {{supabaseProject?: string}} */ (binding).supabaseProject;
      const token = supabaseAccessToken(cwd);
      if (!backendPlan?.changes?.length || !projectRef || !token) return null;
      try {
        return createSupabaseBackendAdapter({
          projectRef,
          targetId: binding.bindingId,
          root: cwd,
          accessToken: token
        });
      } catch {
        return null;
      }
    })();

  const releaseId = `${runId}:${version}`;
  const dmg = path.relative(
    cwd,
    path.join(
      macosPaths(cwd, 'production', 'arm64').root,
      releaseArtifactName('macos-arm64', version)
    )
  );
  const intelDmg = path.relative(
    cwd,
    path.join(macosPaths(cwd, 'production', 'x64').root, releaseArtifactName('macos-x64', version))
  );
  const macArtifacts = [
    [dmg, 'macos-arm64'],
    [intelDmg, 'macos-x64']
  ];
  const macUpdateArtifacts = macArtifacts.map(([file, target]) => [file.replace(/\.dmg$/u, '.zip'), target]);

  /**
   * The qualification of the native updater rides beside a release that plans
   * it, and is nothing to every other release (qualification-lane.mjs). The
   * walks are started from `execute`, below; no step waits for one.
   */
  const qualification = openQualificationLane({
    checkout: cwd,
    env,
    sourceSha,
    version,
    runnerRoot: runnerRoot(),
    decision: readFrozenNativeUpdates(runDirectory(runId)),
    allowRemote,
    journal
  });
  const besideQualification = qualificationBeside(qualification, {
    preflight: STEP_IDS[0],
    lastStep: STEP_IDS[STEP_IDS.length - 1],
    // What the second walk is handed as its own copy: the release's checkout
    // is removed when the release has succeeded. Laid out as `release/` is.
    files: () => [
      ...[...macArtifacts, ...macUpdateArtifacts].map(([file, target]) => ({
        from: path.join(cwd, file),
        as: target === 'macos-x64' ? path.join('x64', path.basename(file)) : path.basename(file)
      })),
      { from: path.join(cwd, MANIFEST_PATH), as: 'stable.json' }
    ]
  });
  let windowsPublishedEvidence;
  /**
   * The build-only run that passed for this release, and the proof it left.
   * Publishing attaches the installer that run built and smoke-tested, so the
   * run and its proof are carried from `windows_smoke` to `publish` -- in memory
   * within one worker, through the journal across a resume.
   * @type {{workflowRunId: string, windowsEvidence: any} | undefined}
   */
  let windowsSmoke;
  /**
   * The early watch of the build-only run, once it has been started. The step
   * waits on this rather than beside it: two watchers that each decided, at the
   * same moment, that no run existed would each dispatch one.
   * @type {Promise<{ok: boolean, workflowRunId?: string, inconclusive?: boolean, error?: {code: string, subject: string}}> | null}
   */
  let earlyWindows = null;
  const windowsAsset = releaseArtifactName('windows-x64', version);
  const exe = path.join(
    'release',
    'windows',
    `download-${version}`,
    releaseArtifactName('windows-x64', version)
  );
  // The binding travels into every child, so a sandbox release reaches sandbox
  // destinations without any command here naming one. The release environment is
  // read out of the checkout being released rather than out of whichever shell
  // started the run.
  const childEnv = { ...env, ...releaseEnvironment(cwd), SOTY_RELEASE_RUN_ID: runId };
  /** The same environment read as what it is: the release machine's variables (048). */
  const trustEnv = /** @type {NodeJS.ProcessEnv} */ (childEnv);

  /**
   * Where this release builds its Mac apps: on GitHub's Macs (the default) or
   * here (`SOTY_RELEASE_MACOS_BUILD=local`). Either way they are signed,
   * notarized and imaged here: the identity never leaves this machine. Read
   * once -- a run does not change its mind halfway -- and a value that is
   * neither is reported by the step rather than guessed at.
   * @type {'github' | 'local'}
   */
  let macosBuild = 'local';
  /** @type {string | null} */
  let macosBuildInvalid = null;
  try {
    macosBuild = macosBuildMode(childEnv);
  } catch {
    macosBuildInvalid =
      'MACOS_BUILD_MODE_INVALID: SOTY_RELEASE_MACOS_BUILD must be "github" or "local"';
  }
  /**
   * The hosted Mac build that passed for this release, and the proof it left --
   * in memory within one worker, through the journal across a resume.
   * @type {{workflowRunId: string, macosEvidence: any} | undefined}
   */
  let macosCloud;
  /**
   * The early watch of the hosted Mac build, once started. As with Windows,
   * the step waits on this rather than beside it.
   * @type {Promise<{ok: boolean, workflowRunId?: string, inconclusive?: boolean, error?: {code: string, subject: string}}> | null}
   */
  let earlyMacos = null;

  /**
   * Where `beta_package` gets Soty Beta.app: from the hosted macOS run
   * (`SOTY_RELEASE_BETA_BUILD=github`, job `beta`) or built here (the default).
   *
   * Built here it stopped 1.8.2 three times for this Mac's reasons -- an old
   * ffmpeg in the installed app it borrows a runtime from, a dependency tree
   * past a buffer, a node_modules of symlinks -- while the hosted Macs were
   * already building the same commit from a clean install. Hosted, the beta is
   * asked of the run the release starts anyway, and this Mac only collects,
   * checks and seals it; `beta_verify` still runs it here. Whatever the hosted
   * build could not give, the step builds here as before, and says so.
   * @type {'github' | 'local'}
   */
  let betaBuild = 'local';
  try {
    betaBuild = betaBuildMode(childEnv);
  } catch {
    // A typo is not a reason to stop a release: the beta is built here, as always.
    betaBuild = 'local';
  }
  const hostedBeta = () => betaBuild === 'github' && macosBuild === 'github' && allowRemote;
  /** The draft holding this run's public beta settings, once opened. @type {string | null} */
  let betaEnvDraft = null;
  /** @type {Promise<string | null> | null} */
  let betaEnvOpening = null;
  /** Once the beta is collected, a later dispatch does not ask for it again. */
  let betaCollected = false;
  /**
   * Puts the public beta settings where the hosted job reads them, before the
   * hosted build is dispatched (scripts/release-beta-env.mjs). A draft that
   * could not be made means the hosted build is not asked for the beta.
   */
  const openBetaEnv = () => {
    if (!hostedBeta()) return Promise.resolve(null);
    betaEnvOpening ??= (async () => {
      try {
        const tag = betaEnvTag(runId);
        await exec(process.execPath, ['scripts/release-beta-env.mjs', 'open', `--run=${runId}`], {
          cwd,
          env: childEnv,
          timeout: 120_000,
          shell: false
        });
        betaEnvDraft = tag;
        await journal?.append('beta_build', { mode: 'github', draft: tag }).catch(() => {});
        return tag;
      } catch (error) {
        await journal
          ?.append('beta_build', {
            mode: 'local',
            reason: `the hosted build was not asked for the beta: ${messageOf(error).slice(0, 300)}`
          })
          .catch(() => {});
        return null;
      }
    })();
    return betaEnvOpening;
  };

  /** The newest journal payload of one type, or null: what an earlier worker of this run left. */
  const lastJournaled = async type => {
    if (!journal?.journalPath) return null;
    try {
      const events = await readJournal(journal.journalPath, runId);
      for (let index = events.length - 1; index >= 0; index -= 1)
        if (events[index].type === type && events[index].payload) return events[index].payload;
    } catch {
      /* An unreadable journal is reported where its evidence is required. */
    }
    return null;
  };

  /**
   * Says which part of a step is running, where, and how hard it works this Mac.
   *
   * `macos_package` was twenty-two minutes of one journal entry: a build, four
   * notarizations and two disk images, with nothing recording which of them the
   * time went to. What cannot be seen cannot be shortened, an estimate of time
   * remaining made from it is a guess, and somebody watching cannot tell a Mac
   * that is compiling from one that is waiting for Apple.
   *
   * Parts of one step follow each other; they never overlap. A command may
   * announce its own inner boundaries by writing a line
   * `SOTY_SUBSTEP <name> <mac|cloud> <high|medium|low>` -- the signing chain does,
   * around its wait for the notary -- and each such line ends the part before it
   * and begins the next, at the moment it is written.
   *
   * These are notes beside the step, never a second verdict: the work's own
   * result is returned as it is, and a journal that cannot be written does not
   * fail the work.
   *
   * @template T
   * @param {string} stepId
   * @param {string} substepId
   * @param {{where?: 'mac' | 'cloud', load?: 'high' | 'medium' | 'low', suffix?: string, onPart?: ((part: {substepId: string, where: string, load: string}) => void) | null}} placement
   * @param {(onRaw: (text: string) => void) => Promise<T>} work
   * @returns {Promise<T>}
   */
  const substep = async (
    stepId,
    substepId,
    { where = 'mac', load = 'high', suffix = '', onPart = null },
    work
  ) => {
    let current = { substepId, where, load, started: Date.now() };
    const note = (type, payload) => journal?.append(type, payload).catch(() => {});
    const open = part =>
      note('substep_started', {
        stepId,
        substepId: part.substepId,
        where: part.where,
        load: part.load
      });
    const close = (part, ok) =>
      note('substep_completed', {
        stepId,
        substepId: part.substepId,
        where: part.where,
        load: part.load,
        durationMs: Date.now() - part.started,
        ok
      });
    let pending = '';
    const onRaw = text => {
      pending += text;
      const lines = pending.split(/\r?\n/u);
      pending = lines.pop() ?? '';
      // A line longer than any marker is not one; keep the buffer small.
      if (pending.length > 256) pending = '';
      for (const line of lines) {
        const marker = /^SOTY_SUBSTEP ([a-z0-9-]{1,40}) (mac|cloud) (high|medium|low)$/u.exec(
          line.trim()
        );
        if (!marker) continue;
        void close(current, true);
        current = {
          substepId: `${marker[1]}${suffix}`,
          where: /** @type {'mac' | 'cloud'} */ (marker[2]),
          load: /** @type {'high' | 'medium' | 'low'} */ (marker[3]),
          started: Date.now()
        };
        void open(current);
        try {
          onPart?.(current);
        } catch {
          /* Whoever listens for a part never fails the command that announced it. */
        }
      }
    };
    await open(current);
    const result = await work(onRaw);
    await close(current, Boolean(/** @type {{ok?: boolean}} */ (result)?.ok));
    return result;
  };

  /**
   * The inputs a signed release needs at its end, proven at its beginning.
   *
   * 048 T019 put this before the first production build "not discovered after
   * forty minutes of packaging". It is asked earlier still now, in the attended
   * phase, and again where it always was: the identity in the keychain, the
   * certificate's team and expiry, the notary's answer, the updater key and its
   * pin. Nothing is signed or submitted.
   */
  const trustInputs = async () => {
    // A release the hosted build cannot package is told so here, at the first
    // attended step, not twenty minutes later where the packages are collected.
    if (macosBuildInvalid) return fail('INTENT_INVALID', macosBuildInvalid);
    if (macosBuild === 'github') {
      const request = hostedMacosRequest();
      if (!request.ok) return request;
    }
    try {
      // Wherever the app is built, it is signed here: the identity in this
      // keychain and the notary's answer are asked for in both modes.
      const inputs = await macosTrustPreflight(trustEnv);
      // A deferred updater qualification is only acceptable where promote enforces it:
      // a run that lands on the next address first (051).
      const updaterInputs = await nativeUpdateInputsPreflight(cwd, sourceSha, trustEnv, {
        publishesToNext: Boolean(/** @type {{previewBranch?: string}} */ (binding).previewBranch)
      });
      if (journal) await journal.append('native_update_preflight', updaterInputs);
      if (journal) await journal.append('macos_trust_preflight', inputs);
      return { ok: true };
    } catch (error) {
      return fail('GATE_FAILED', messageOf(error));
    }
  };

  const windowsOptions = { cwd, env: childEnv, admission, sourceSha };

  /**
   * What the hosted Mac build is asked for, derived from this release's own
   * policy -- so the proof can be held to the same words.
   *
   * The build is always asked for the app alone, signed ad-hoc: `trust` is what
   * the hosted build does, `releaseTrust` is what this release ships under, and
   * the difference between the two is made here, on this machine.
   *
   * An ad-hoc release has no updater to speak of, whatever the variable says.
   * A release whose updater wants its qualification record at packaging time
   * cannot be built away from the machine that holds the record.
   */
  const hostedMacosRequest = () => {
    try {
      const releaseTrust =
        macosTrustPolicy(trustEnv.SOTY_MACOS_TRUST_POLICY) === 'developer-id'
          ? 'developer-id'
          : 'adhoc';
      const nativeUpdates =
        releaseTrust === 'developer-id' ? nativeUpdatePolicy(trustEnv) : 'disabled';
      if (!MACOS_CLOUD_NATIVE_UPDATE_POLICIES.includes(nativeUpdates))
        return fail(
          'GATE_FAILED',
          `MACOS_CLOUD_POLICY_UNSUPPORTED: the hosted build cannot package with the updater policy "${nativeUpdates}"; run this release with SOTY_RELEASE_MACOS_BUILD=local`
        );
      return {
        ok: /** @type {const} */ (true),
        trust: MACOS_CLOUD_BUILD_TRUST,
        releaseTrust,
        nativeUpdates,
        fields: [
          `trust=${MACOS_CLOUD_BUILD_TRUST}`,
          `native_updates=${nativeUpdates}`,
          // Soty Beta.app beside the release's apps, while it is still wanted.
          ...(betaEnvDraft && !betaCollected ? ['beta=true', `beta_env=${betaEnvDraft}`] : [])
        ],
        names: { 'macos-arm64': path.basename(dmg), 'macos-x64': path.basename(intelDmg) }
      };
    } catch (error) {
      return fail('GATE_FAILED', messageOf(error));
    }
  };

  /** Remembers the hosted Mac build that passed, here and in the journal. */
  const rememberMacosCloud = async evidence => {
    if (macosCloud?.workflowRunId === evidence.workflowRunId) return;
    macosCloud = { workflowRunId: evidence.workflowRunId, macosEvidence: evidence.macosEvidence };
    await journal
      ?.append('macos_evidence', {
        stepId: 'macos_package',
        workflowRunId: evidence.workflowRunId,
        trust: evidence.macosEvidence.trust,
        nativeUpdates: evidence.macosEvidence.nativeUpdates,
        // What was built, not yet what ships: the app as the hosted build left it.
        archives: Object.fromEntries(
          Object.entries(evidence.macosEvidence.targets).map(([target, made]) => [
            target,
            made.archive.sha256
          ])
        )
      })
      .catch(() => {});
  };

  /** A file its maker finished: present, beside the digest written last. */
  const sealedFile = async file => {
    if (!existsSync(file) || !existsSync(`${file}.sha256`)) return false;
    const recorded = readFileSync(`${file}.sha256`, 'utf8').trim().split(/\s+/u)[0];
    return recorded === (await sha256File(file));
  };

  /**
   * Starts the second target's work while Apple looks at the first.
   *
   * `work(target, onCloudWait)` calls `onCloudWait` when it reaches a wait for
   * the notary. The second target starts then, so what it does on this Mac
   * happens inside time that was already being spent; a first target that fails
   * before that fails the step alone, and the second is never started.
   *
   * @template T
   * @param {T} first
   * @param {T} second
   * @param {(target: T, onCloudWait?: () => void) => Promise<{ok: boolean, error?: unknown}>} work
   */
  const secondDuringFirstWait = async (first, second, work) => {
    let reachedApple = () => {};
    const waiting = new Promise(resolve => {
      reachedApple = () => resolve(undefined);
    });
    // Held in an object: the checker does not follow an assignment made in a
    // callback, and would read a plain variable as still unset below.
    const outcome = {
      first: /** @type {{ok: boolean, error?: unknown} | null} */ (null)
    };
    const leading = work(first, reachedApple)
      .catch(error => fail('GATE_FAILED', messageOf(error)))
      .then(result => {
        outcome.first = result;
        reachedApple();
        return result;
      });
    await waiting;
    if (outcome.first && !outcome.first.ok) return outcome.first;
    const following = await work(second).catch(error => fail('GATE_FAILED', messageOf(error)));
    const led = await leading;
    if (!led.ok) return led;
    return following.ok ? { ok: true } : following;
  };

  /**
   * Brings home the apps the hosted build made, and makes them this release's.
   *
   * The hosted run was started with the release and has usually finished by
   * now; this is where its answer is collected. For each target:
   *
   *   - the archive and the signing summary are downloaded beside their final
   *     place and compared with the digests in the run's own proof;
   *   - the app is signed over with the Developer ID, notarized and stapled,
   *     and archived (`scripts/finish-mac-package.sh`) -- or, under the owner's
   *     ad-hoc policy, kept as it was built;
   *   - the disk image is made from that app, and signed and notarized too
   *     (`scripts/package-dmg.sh`, the script a local build uses);
   *   - the image passes the Gatekeeper gate `publish` applies -- here, where
   *     it was made, rather than as the first surprise of the next step.
   *
   * What ships is what was signed here, and its digests are written here, last.
   * The journal ties them to the bytes that were built (`macos_packaged`).
   *
   * Finished work is kept. An archive beside its digest is not signed again and
   * an image beside its digest is not made again, so a resumed run downloads
   * nothing twice and asks Apple nothing twice.
   *
   * The app itself is not finished work. It is unpacked, signed and staged on
   * the internal disk while that has room (`mac-scratch.mjs`), because the
   * release folder lies on a disk that spins. The disk image is made there too
   * when there is room for it as well, and `package-dmg.sh` brings it to the
   * release folder whole; everything else that ships is written straight to the
   * release folder. Nothing is left on the internal disk when the step ends. A
   * resumed run that needs the app again unpacks the archive it sealed.
   */
  const collectHostedMacos = async () => {
    await openBetaEnv();
    const request = hostedMacosRequest();
    if (!request.ok) return request;
    const trusted = await trustInputs();
    if (!trusted.ok) return trusted;
    const early = earlyMacos ? await earlyMacos : null;
    if (early && early.ok === false) return { ok: false, error: early.error };
    if (!(early?.workflowRunId && macosCloud?.workflowRunId === early.workflowRunId)) {
      const watched = await substep(
        'macos_package',
        'macos-ci',
        { where: 'cloud', load: 'low' },
        async () => {
          const started = await ensureWorkflowRun('macos_package', {
            cwd,
            sourceSha,
            releaseId,
            publish: false,
            journal,
            workflow: MACOS_CLOUD_WORKFLOW,
            fields: request.fields
          });
          if (!started.ok) return started;
          const seen = await run(
            'macos_package',
            [process.execPath, 'scripts/watch-github-run.mjs', started.id],
            { cwd, env: childEnv, admission }
          );
          if (!seen.ok)
            return fail(
              seen.error.code,
              `macOS workflow run ${started.id} ended without success${started.url ? ` — ${started.url}` : ''}: ${seen.error.subject}`
            );
          return readMacosCloudEvidence('macos_package', started.id, {
            cwd,
            env: childEnv,
            admission,
            sourceSha,
            trust: request.trust,
            nativeUpdates: request.nativeUpdates,
            names: request.names
          });
        }
      );
      if (!watched.ok) return watched;
      await rememberMacosCloud(watched);
    }
    const { workflowRunId, macosEvidence } = /** @type {NonNullable<typeof macosCloud>} */ (
      macosCloud
    );

    const scratch = openMacScratch({
      env: childEnv,
      runId,
      cwd,
      journal,
      ...(macScratchProbe ? { probe: macScratchProbe } : {})
    });

    /** @param {string} arch @param {() => void} [onCloudWait] */
    const finishTarget = async (arch, onCloudWait) => {
      const made = macosEvidence.targets[`macos-${arch}`];
      const { root, app } = macosPaths(cwd, 'production', arch);
      const archive = path.join(root, made.archive.name);
      const image = archive.replace(/\.zip$/u, '.dmg');
      const staging = path.join(root, `hosted-${workflowRunId}-${arch}`);
      const packageEnv = targetEnv(arch);
      /**
       * Where this target's app lies while it is worked on, and the environment
       * that tells the two scripts so. Asked for when the app is first needed:
       * a target with nothing left to make takes no room.
       * @type {{dir: string, app: string, env: NodeJS.ProcessEnv} | null}
       */
      let placed = null;
      const place = async () => {
        if (!placed) {
          const dir = await scratch.forTarget(arch);
          placed = dir
            ? {
                dir,
                app: path.join(dir, path.basename(app)),
                env: { ...packageEnv, SOTY_MAC_WORK_DIR: dir }
              }
            : { dir: root, app, env: packageEnv };
        }
        return placed;
      };
      const onPart = part => {
        if (part.where === 'cloud') onCloudWait?.();
      };
      const discard = async (file, reason) => {
        await rm(file, { force: true });
        await rm(`${file}.sha256`, { force: true });
        if (journal)
          await journal.append('artifact_discarded', {
            stepId: 'macos_package',
            artifact: path.relative(cwd, file),
            reason
          });
      };
      let worked = false;
      if (!(await sealedFile(archive))) {
        const builtArchive = path.join(staging, made.archive.name);
        const builtSummary = path.join(staging, made.summary.name);
        const asRecorded = async (file, expected) =>
          existsSync(file) && (await sha256File(file)) === expected.sha256;
        if (
          !(
            (await asRecorded(builtArchive, made.archive)) &&
            (await asRecorded(builtSummary, made.summary))
          )
        ) {
          await rm(staging, { recursive: true, force: true });
          const downloaded = await substep(
            'macos_package',
            `download-${arch}`,
            { load: 'low' },
            () =>
              run(
                'macos_package',
                [
                  'gh',
                  'run',
                  'download',
                  workflowRunId,
                  '--name',
                  macosCloudPackageArtifact(arch),
                  '--dir',
                  staging
                ],
                { cwd, env: childEnv, admission }
              )
          );
          if (!downloaded.ok) return downloaded;
          // Compared before anything is unpacked, let alone signed.
          for (const { file, expected } of [
            { file: builtArchive, expected: made.archive },
            { file: builtSummary, expected: made.summary }
          ]) {
            if (!existsSync(file))
              return fail(
                'GATE_FAILED',
                `MACOS_CLOUD_PACKAGE_INCOMPLETE: run ${workflowRunId} left no ${expected.name} for macos-${arch}`
              );
            if (!(await asRecorded(file, expected)))
              return fail(
                'GATE_FAILED',
                `MACOS_CLOUD_BYTES_MISMATCH: ${expected.name} is not the file run ${workflowRunId} recorded`
              );
          }
          if (journal)
            await journal.append('macos_collected', {
              stepId: 'macos_package',
              target: `macos-${arch}`,
              workflowRunId,
              archive: made.archive.name,
              sha256: made.archive.sha256
            });
        }
        // An archive without its digest is one an interrupted attempt did not
        // finish. It was never published, and the finisher refuses to write
        // over it, so it is set aside and made again from what was built.
        if (existsSync(archive))
          await discard(archive, 'unfinished archive from an interrupted attempt');
        const signedAt = await place();
        const finished = await substep(
          'macos_package',
          `sign-${arch}`,
          { load: 'medium', suffix: `-${arch}`, onPart },
          onRaw =>
            run(
              'macos_package',
              ['zsh', 'scripts/finish-mac-package.sh', builtArchive, builtSummary, `--arch=${arch}`],
              { cwd, env: signedAt.env, admission, onRaw }
            )
        );
        if (!finished.ok) return finished;
        if (!(await sealedFile(archive)))
          return fail(
            'GATE_FAILED',
            `MACOS_PACKAGE_INCOMPLETE: ${path.relative(cwd, archive)} was not left whole beside its digest`
          );
        worked = true;
      }
      const descriptor = `${archive}.native-update.json`;
      const undescribed =
        request.releaseTrust === 'developer-id' &&
        request.nativeUpdates !== 'disabled' &&
        !existsSync(descriptor);
      const imaged = await sealedFile(image);
      // What is still to be made is made from the app. A run that sealed the
      // archive and then stopped has none: the place it was signed in is gone.
      // The sealed archive holds the app exactly as it ships -- signed and
      // stapled -- so it is unpacked from that, never from the built one again.
      if ((undescribed || !imaged) && !existsSync((await place()).app)) {
        const unpacked = await run(
          'macos_package',
          ['ditto', '-x', '-k', archive, (await place()).dir],
          { cwd, env: childEnv, admission }
        );
        if (!unpacked.ok) return unpacked;
      }
      // The updater seed never left this machine, so the descriptor is signed
      // here, over the archive that ships and the app inside it. The app may lie
      // on the internal disk; the chain's summary is always in the target
      // folder, where `finish-mac-package.sh` wrote it, so it is named.
      if (undescribed) {
        const describedApp = (await place()).app;
        const described = await substep(
          'macos_package',
          `native-update-${arch}`,
          { load: 'low' },
          () =>
            run(
              'macos_package',
              [
                process.execPath,
                'scripts/sign-native-update.mjs',
                archive,
                describedApp,
                `macos-${arch}`,
                'stable',
                `--signing=${path.join(root, 'signing.json')}`
              ],
              { cwd, env: packageEnv, admission }
            )
        );
        if (!described.ok) return described;
      }
      if (!imaged) {
        // The digest is the last thing `package-dmg.sh` writes, after signing
        // and stapling; an image without one was not finished.
        if (existsSync(image))
          await discard(image, 'unfinished disk image from an interrupted attempt');
        const imagedFrom = await place();
        // Beside the app, when the app lies on the internal disk and that has
        // room for the image as well; in the release folder otherwise.
        const imageDir = imagedFrom.dir === root ? null : await scratch.forImage(arch);
        // From its wait for Apple on, `package-dmg.sh` reads only the image: it
        // has made it from the app, signed it, and found the app's own ticket
        // stapled. The app on the internal disk is given back then, to a target
        // that may be waiting for its room -- once the archive that ships, the
        // one copy of the app left, is found whole beside its digest again. If
        // it is not, the app stays, and is given back when the target is done.
        // Held in an object, as in `secondDuringFirstWait`: it is set in a callback.
        const freeing = { done: /** @type {Promise<void> | null} */ (null) };
        const freeApp = async () => {
          try {
            if (await sealedFile(archive)) await scratch.freeApp(arch, imagedFrom.app);
            else
              await scratch.keepApp(
                arch,
                `${path.relative(cwd, archive)} is not whole beside its digest`
              );
          } catch (error) {
            await scratch.keepApp(arch, messageOf(error)).catch(() => {});
          }
        };
        const onImagePart = part => {
          onPart(part);
          if (part.substepId === `notarize-dmg-${arch}` && imagedFrom.dir !== root)
            freeing.done ??= freeApp();
        };
        const packaged = await substep(
          'macos_package',
          `package-dmg-${arch}`,
          { load: 'medium', suffix: `-${arch}`, onPart: onImagePart },
          onRaw =>
            run('macos_package', ['zsh', 'scripts/package-dmg.sh', `--arch=${arch}`], {
              cwd,
              env: imageDir
                ? { ...imagedFrom.env, SOTY_MAC_IMAGE_DIR: imageDir }
                : imagedFrom.env,
              admission,
              onRaw
            })
        );
        if (freeing.done) await freeing.done;
        if (!packaged.ok) return packaged;
        if (!(await sealedFile(image)))
          return fail(
            'GATE_FAILED',
            `MACOS_PACKAGE_INCOMPLETE: ${path.relative(cwd, image)} was not left whole beside its digest`
          );
        worked = true;
      }
      // Nothing half-collected is left beside what ships, and nothing reads the
      // app again: the gate below opens the image.
      await rm(staging, { recursive: true, force: true });
      await scratch.release(arch);
      if (worked && journal)
        await journal.append('macos_packaged', {
          stepId: 'macos_package',
          target: `macos-${arch}`,
          trust: request.releaseTrust,
          workflowRunId,
          // The app as the hosted build left it, and what was made of it here.
          builtSha256: made.archive.sha256,
          archive: made.archive.name,
          archiveSha256: await sha256File(archive),
          image: path.basename(image),
          imageSha256: await sha256File(image)
        });
      // The gate `publish` applies, asked now. /tmp for the reason given there.
      return substep('macos_package', `verify-${arch}`, { load: 'low' }, () =>
        run(
          'macos_package',
          [process.execPath, 'scripts/verify-macos-release-trust.mjs', image, `--arch=${arch}`],
          { cwd, env: { ...childEnv, TMPDIR: '/tmp' }, admission }
        )
      );
    };

    const [first, second] = MACOS_CLOUD_TARGETS;
    try {
      return await secondDuringFirstWait(first, second, async (arch, onCloudWait) => {
        try {
          return await finishTarget(arch, onCloudWait);
        } finally {
          // However a target ended, it gives back no more room than it has: the
          // other one, if it waits for that room, waits no longer.
          scratch.settle(arch);
        }
      });
    } finally {
      // However the step ended, the internal disk gets its room back.
      await scratch.close();
    }
  };

  /** Remembers the build-only run that passed, here and in the journal. */
  const rememberWindowsSmoke = async evidence => {
    if (windowsSmoke?.workflowRunId === evidence.workflowRunId) return;
    windowsSmoke = { workflowRunId: evidence.workflowRunId, windowsEvidence: evidence.windowsEvidence };
    await journal
      ?.append('windows_evidence', {
        stepId: 'windows_smoke',
        workflowRunId: evidence.workflowRunId,
        installerSha256: evidence.windowsEvidence.installerSha256,
        smokeInstallerSha256: evidence.windowsEvidence.smokeInstallerSha256
      })
      .catch(() => {});
  };

  /**
   * The build-only run whose installer this release may publish.
   *
   * Null means there is none to be had -- not an error, the caller falls back to
   * building one. A failure means the question could not be answered.
   */
  const smokedWindowsBuild = async () => {
    if (windowsSmoke) return { ok: true, ...windowsSmoke };
    const recorded = await lastJournaled('windows_evidence');
    let id = typeof recorded?.workflowRunId === 'string' ? recorded.workflowRunId : null;
    if (!id) {
      const listed = await findWorkflowRun({
        cwd,
        workflow: 'release-windows.yml',
        sourceSha,
        releaseId,
        publish: false,
        dispatchedAt: 0
      });
      if (listed === RUNS_UNKNOWN)
        return fail('ACCESS_UNAVAILABLE', 'could not list release-windows.yml runs');
      if (!listed || listed.conclusion !== 'success') return null;
      id = String(listed.databaseId);
    }
    const evidence = await readWindowsEvidence('publish', id, windowsOptions);
    if (!evidence.ok) return evidence;
    windowsSmoke = { workflowRunId: evidence.workflowRunId, windowsEvidence: evidence.windowsEvidence };
    return { ok: true, ...windowsSmoke };
  };

  /** The second, complete Windows workflow: validate, build, smoke and attach. */
  const publishThroughWorkflow = async reason => {
    if (journal) await journal.append('windows_publish_fallback', { reason });
    const published = await dispatchAndWatch('publish', {
      cwd,
      env: childEnv,
      admission,
      sourceSha,
      releaseId,
      publish: true,
      journal
    });
    if (published.ok && journal)
      await journal.append('windows_published', {
        mode: 'workflow',
        workflowRunId: published.workflowRunId,
        installerSha256: published.windowsEvidence.installerSha256,
        asset: windowsAsset
      });
    return published;
  };

  /**
   * Puts the Windows installer on the release: the one already built and tested.
   *
   * The build-only run does everything the publishing run does except the last
   * line. It compiles the installer with the smoke key, installs, uses and
   * uninstalls it, rebuilds it with the production entitlement key, verifies
   * that package and uploads it as an artifact beside the proof naming its
   * digest. Publishing then dispatched the whole workflow again -- the full
   * suite and a second build, fifty-five minutes at the median -- to produce a
   * different file of the same source and attach that one instead.
   *
   * So the installer that passed is the one that ships. Its bytes are checked
   * against the digest in the run's own proof before they are uploaded, and
   * `manifest` checks them again after downloading the published asset, so what
   * is signed is what was smoke-tested -- a stronger statement than before, when
   * the published file was a rebuild the first run had never seen.
   *
   * What was true of the Mac assets stays true here: an asset already on the
   * release is read back and compared, never replaced, and an upload whose
   * outcome is unknown is ambiguous rather than repeated.
   */
  const attachWindowsInstaller = async () => {
    if (trustEnv.SOTY_RELEASE_WINDOWS_PUBLISH === 'workflow')
      return publishThroughWorkflow('SOTY_RELEASE_WINDOWS_PUBLISH=workflow');
    const smoked = await smokedWindowsBuild();
    if (smoked === null)
      return publishThroughWorkflow('no successful build-only run of this release was found');
    if (!smoked.ok) return smoked;
    const { workflowRunId, windowsEvidence } =
      /** @type {{workflowRunId: string, windowsEvidence: any}} */ (smoked);
    const attached = async adopted => {
      if (journal)
        await journal.append('windows_published', {
          mode: 'attached',
          workflowRunId,
          installerSha256: windowsEvidence.installerSha256,
          asset: windowsAsset,
          adopted
        });
      return { ok: true, workflowRunId, windowsEvidence };
    };

    const release = await exec('gh', ['release', 'view', `v${version}`, '--json', 'assets'], {
      cwd,
      shell: false
    })
      .then(({ stdout }) => JSON.parse(stdout))
      .catch(() => null);
    if (!release)
      return fail(
        'ACCESS_UNAVAILABLE',
        'the release could not be read back before attaching the Windows installer'
      );
    if (release.assets?.some(asset => asset.name === windowsAsset)) {
      const inspection = await mkdtemp(path.join(cwd, 'release', '.published-readback-'));
      try {
        const downloaded = await run(
          'publish',
          ['gh', 'release', 'download', `v${version}`, '--pattern', windowsAsset, '--dir', inspection],
          { cwd, env: childEnv, admission }
        );
        if (!downloaded.ok)
          return fail('EFFECT_AMBIGUOUS', 'Published Windows asset readback unavailable');
        if ((await sha256File(path.join(inspection, windowsAsset))) === windowsEvidence.installerSha256)
          return attached(true);
      } finally {
        await rm(inspection, { recursive: true, force: true });
      }
      // Published, and not the installer the build-only run produced: the only
      // honest source left is a publishing run of this release, if there was one.
      const existing = await findWorkflowRun({
        cwd,
        workflow: 'release-windows.yml',
        sourceSha,
        releaseId,
        publish: true,
        dispatchedAt: 0
      });
      if (existing === RUNS_UNKNOWN)
        return fail('ACCESS_UNAVAILABLE', 'could not list release-windows.yml runs');
      if (!existing || ['failure', 'cancelled', 'timed_out'].includes(existing.conclusion ?? ''))
        return fail(
          'EFFECT_AMBIGUOUS',
          'A Windows asset is already published and matches no evidence of this release'
        );
      return publishThroughWorkflow('a Windows asset is already published by a publishing run');
    }

    const directory = path.join('release/windows/installer', workflowRunId);
    const file = path.join(directory, windowsAsset);
    const held = async () =>
      existsSync(path.join(cwd, file)) &&
      (await sha256File(path.join(cwd, file))) === windowsEvidence.installerSha256;
    if (!(await held())) {
      // `gh run download` refuses to write over what is there; a partial
      // download from an interrupted attempt is not worth keeping.
      await rm(path.join(cwd, directory), { recursive: true, force: true });
      const downloaded = await run(
        'publish',
        ['gh', 'run', 'download', workflowRunId, '--name', 'windows-installer', '--dir', directory],
        { cwd, env: childEnv, admission }
      );
      if (!downloaded.ok) {
        if (/no (?:valid )?artifacts?\b|artifact[^\n]*(?:not found|expired)/iu.test(downloaded.error.subject))
          return publishThroughWorkflow(
            `build-only run ${workflowRunId} no longer carries its installer artifact`
          );
        return fail(
          'ACCESS_UNAVAILABLE',
          `the smoked Windows installer could not be downloaded: ${downloaded.error.subject}`
        );
      }
      if (!existsSync(path.join(cwd, file)))
        return fail(
          'GATE_FAILED',
          `WINDOWS_INSTALLER_ARTIFACT_INVALID: run ${workflowRunId} carries no ${windowsAsset}`
        );
      if (!(await held()))
        return fail(
          'GATE_FAILED',
          `WINDOWS_INSTALLER_ARTIFACT_MISMATCH: ${windowsAsset} from run ${workflowRunId} is not the installer its evidence names`
        );
    }
    const uploaded = await run('publish', ['gh', 'release', 'upload', `v${version}`, file], {
      cwd,
      env: childEnv,
      admission
    });
    if (!uploaded.ok)
      return fail('EFFECT_AMBIGUOUS', 'Windows installer upload outcome requires readback');
    return attached(false);
  };

  /**
   * The proof for the installer that is on the release.
   *
   * A resumed worker has no memory of what `publish` established, so it reads
   * what `publish` wrote down; a release published before that record existed
   * is found the way it always was, by its publishing run.
   */
  const publishedWindowsEvidence = async (stepId, missing) => {
    if (windowsPublishedEvidence) return { ok: true, windowsEvidence: windowsPublishedEvidence };
    const recorded = await lastJournaled('windows_published');
    if (typeof recorded?.workflowRunId === 'string') {
      const evidence = await readWindowsEvidence(stepId, recorded.workflowRunId, windowsOptions);
      if (evidence.ok) windowsPublishedEvidence = evidence.windowsEvidence;
      return evidence;
    }
    const existing = await findWorkflowRun({
      cwd,
      workflow: 'release-windows.yml',
      sourceSha,
      releaseId,
      publish: true,
      dispatchedAt: 0
    });
    if (existing === RUNS_UNKNOWN)
      return fail('ACCESS_UNAVAILABLE', 'could not list release-windows.yml runs');
    if (!existing) return fail('GATE_FAILED', missing);
    const adopted = await watchWindowsEvidence(stepId, existing.databaseId, windowsOptions);
    if (adopted.ok) windowsPublishedEvidence = adopted.windowsEvidence;
    return adopted;
  };

  /**
   * 048 T013: what publish found out about each Mac artifact's signature — the gate's
   * trust record and the chain's summary — kept for the platform baseline. A resumed
   * run reads them back from the journal instead of trusting memory it no longer has.
   * @type {Record<string, {trust: Record<string, unknown>, signing: Record<string, unknown> | null}>}
   */
  const macosTrust = {};
  const collectMacosTrust = async () => {
    if (macArtifacts.every(([, target]) => macosTrust[target])) return macosTrust;
    if (journal?.journalPath) {
      try {
        for (const event of await readJournal(journal.journalPath, runId)) {
          const payload = /** @type {Record<string, unknown> | null} */ (
            event.type === 'macos_trust' && event.payload && typeof event.payload === 'object'
              ? event.payload
              : null
          );
          if (payload && typeof payload.target === 'string' && payload.trust)
            macosTrust[payload.target] = {
              trust: /** @type {Record<string, unknown>} */ (payload.trust),
              signing: /** @type {Record<string, unknown> | null} */ (payload.signing ?? null)
            };
        }
      } catch {
        /* An unreadable journal is reported where its evidence is required. */
      }
    }
    return macosTrust;
  };

  const targetEnv = arch => {
    /** @type {NodeJS.ProcessEnv} */
    const next = { ...childEnv };
    if (arch === 'x64')
      for (const key of [
        'NODE_BINARY',
        'FFMPEG_BINARY',
        'FFPROBE_BINARY',
        'WHISPER_BINARY',
        'WHISPER_VAD_MODEL',
        'FFMPEG_SOURCE_ARCHIVE',
        'X264_SOURCE_ARCHIVE',
        'SOTY_CHROMIUM_SOURCE_ROOT'
      ]) {
        if (childEnv[`${key}_MACOS_X64`]) next[key] = childEnv[`${key}_MACOS_X64`];
        else if (
          [
            'NODE_BINARY',
            'FFMPEG_BINARY',
            'FFPROBE_BINARY',
            'WHISPER_BINARY',
            // Corresponding sources ship beside the binaries they built; the ARM
            // archives are not the Intel recipe's.
            'FFMPEG_SOURCE_ARCHIVE',
            'X264_SOURCE_ARCHIVE'
          ].includes(key)
        )
          delete next[key];
      }
    // The beta runtime source is an installed app of one architecture (the
    // ARM production Soty). Intel takes its own, or its approved inputs.
    if (arch === 'x64') {
      const intelSource = next.BETA_RUNTIME_SOURCE_APP_MACOS_X64;
      if (intelSource) next.BETA_RUNTIME_SOURCE_APP = intelSource;
      // Empty, not deleted: execute() layers this over the worker's own
      // environment, which carries the ARM source app.
      else next.BETA_RUNTIME_SOURCE_APP = '';
    }
    const inputRoot = path.join(cwd, 'release/inputs', arch);
    if (existsSync(path.join(inputRoot, 'approved-inputs.json'))) {
      next.MACOS_RUNTIME_INPUT_ROOT = inputRoot;
      const resources = path.join(inputRoot, 'Contents/Resources');
      for (const [key, relative] of Object.entries({
        NODE_BINARY: 'runtime/node',
        FFMPEG_BINARY: 'runtime/bin/ffmpeg',
        FFPROBE_BINARY: 'runtime/bin/ffprobe',
        WHISPER_BINARY: 'runtime/bin/whisper-cli',
        WHISPER_VAD_MODEL: 'runtime/models/ggml-silero-v5.1.2.bin',
        FFMPEG_SOURCE_ARCHIVE: 'licenses/sources/ffmpeg-source.tar.xz',
        X264_SOURCE_ARCHIVE: 'licenses/sources/x264-source.tar.gz'
      }))
        next[key] ??= path.join(resources, relative);
    }
    return next;
  };
  /**
   * Brings home the Soty Beta.app the hosted run built, and seals it here.
   *
   * The run is the one the release started for its Mac apps (job `beta`). Its
   * verdict is about the release's packages; the beta is judged by what its
   * job left: an archive whose digest matches the job's record, built from this
   * commit, with the beta settings this Mac's `.env.beta` has (the digest the
   * beta provenance binds), and an app that says so of itself. Then it is laid
   * out where a local build leaves it, its payload is checked, and the
   * provenance is recorded here -- `beta_verify` runs it next, as before.
   *
   * @param {string[]} archs the targets not sealed yet
   * @returns {Promise<{ok: true} | {ok: false, error: {code: string, subject: string}}>}
   */
  const collectHostedBeta = async archs => {
    const draft = await openBetaEnv();
    if (!draft)
      return /** @type {{ok: false, error: {code: string, subject: string}}} */ (
        fail('ACCESS_UNAVAILABLE', 'the hosted build was not asked for the beta')
      );
    // The run's answer is waited for, not raced: the early watch follows it.
    if (earlyMacos) await earlyMacos;
    const listed = await findWorkflowRun({
      cwd,
      workflow: MACOS_CLOUD_WORKFLOW,
      sourceSha,
      releaseId,
      publish: false,
      dispatchedAt: 0
    });
    if (listed === RUNS_UNKNOWN || !listed)
      return /** @type {{ok: false, error: {code: string, subject: string}}} */ (
        fail('ACCESS_UNAVAILABLE', 'no hosted macOS run of this release to collect the beta from')
      );
    const id = String(listed.databaseId);
    if (listed.status !== 'completed')
      // Whatever it says of the release's packages, the beta is judged by its job's files.
      await substep('beta_package', 'beta-ci', { where: 'cloud', load: 'low' }, () =>
        run('beta_package', [process.execPath, 'scripts/watch-github-run.mjs', id], {
          cwd,
          env: childEnv,
          admission
        })
      );
    let config;
    try {
      config = await betaPublicConfigDigest(cwd);
    } catch (error) {
      return /** @type {{ok: false, error: {code: string, subject: string}}} */ (
        fail('GATE_FAILED', messageOf(error))
      );
    }
    for (const arch of archs) {
      const collected = await substep(
        'beta_package',
        `collect-beta-${arch}`,
        { where: 'mac', load: 'low' },
        () => installHostedBeta(id, arch, config)
      );
      if (!collected.ok) return collected;
    }
    betaCollected = true;
    // Nothing reads the draft any more; one left behind is harmless, so a
    // failure to remove it is not the release's.
    await exec(process.execPath, ['scripts/release-beta-env.mjs', 'delete', `--tag=${draft}`], {
      cwd,
      env: childEnv,
      timeout: 120_000,
      shell: false
    }).catch(() => {});
    return { ok: true };
  };

  /**
   * One target of the hosted beta: downloaded, checked, laid out and sealed.
   *
   * @param {string} id the workflow run
   * @param {string} arch
   * @param {string} config this Mac's beta settings digest
   * @returns {Promise<{ok: true} | {ok: false, error: {code: string, subject: string}}>}
   */
  const installHostedBeta = async (id, arch, config) => {
    /** @param {string} subject */
    const refuse = subject =>
      /** @type {{ok: false, error: {code: string, subject: string}}} */ (fail('GATE_FAILED', subject));
    const { root, app } = macosPaths(cwd, 'beta', arch);
    const staging = path.join(root, `hosted-beta-${id}-${arch}`);
    await rm(staging, { recursive: true, force: true });
    await mkdir(root, { recursive: true });
    const downloaded = await run(
      'beta_package',
      ['gh', 'run', 'download', id, '--name', macosCloudBetaArtifact(arch), '--dir', staging],
      { cwd, env: childEnv, admission }
    );
    if (!downloaded.ok) {
      await rm(staging, { recursive: true, force: true });
      return refuse(
        `the hosted beta (${arch}) left nothing to collect in run ${id}: ${downloaded.error?.subject ?? ''}`
      );
    }
    let digest;
    try {
      const record = JSON.parse(await readFile(path.join(staging, MACOS_CLOUD_BETA_RECORD), 'utf8'));
      if (
        record?.schemaVersion !== 1 ||
        record.target !== `macos-${arch}` ||
        record.sourceSha !== sourceSha
      )
        throw new Error(
          'BETA_HOSTED_RECORD_MISMATCH: built from another commit or for another target'
        );
      if (record.publicConfigDigest !== config)
        throw new Error(
          "BETA_HOSTED_CONFIG_MISMATCH: built with other beta settings than this Mac's .env.beta"
        );
      const name = record.archive?.name;
      if (typeof name !== 'string' || !new RegExp(`^Soty-Beta-[^/]+-macOS-${arch}\\.zip$`, 'u').test(name))
        throw new Error('BETA_HOSTED_RECORD_MISMATCH: no archive named');
      const archive = path.join(staging, name);
      digest = await sha256File(archive);
      const said = readFileSync(`${archive}.sha256`, 'utf8').trim().split(/\s+/u)[0];
      if (digest !== record.archive.sha256 || digest !== said)
        throw new Error('BETA_HOSTED_ARCHIVE_CHANGED: the archive is not the one the job recorded');
      if (!existsSync(path.join(staging, MACOS_CLOUD_SUMMARY)))
        throw new Error('BETA_HOSTED_SUMMARY_MISSING');
      // Whatever beta this Mac had for the target gives way to this one.
      await rm(app, { recursive: true, force: true });
      await rm(path.join(root, 'package-provenance.json'), { force: true });
      const stale = new RegExp(`^Soty-Beta-.+-macOS-${arch}\\.zip(?:\\.sha256)?$`, 'u');
      for (const file of readdirSync(root).filter(entry => stale.test(entry)))
        await rm(path.join(root, file), { force: true });
      const unpacked = await run('beta_package', ['ditto', '-x', '-k', archive, root], {
        cwd,
        env: childEnv,
        admission
      });
      if (!unpacked.ok) throw new Error(unpacked.error?.subject ?? 'the archive did not unpack');
      for (const file of [name, `${name}.sha256`, MACOS_CLOUD_SUMMARY])
        await rename(path.join(staging, file), path.join(root, file));
      const release = JSON.parse(
        await readFile(path.join(app, 'Contents/Resources/release.json'), 'utf8')
      );
      if (
        release.sourceRevision !== sourceSha ||
        release.channel !== 'beta' ||
        (release.architecture ?? 'arm64') !== arch
      )
        throw new Error('BETA_HOSTED_APP_MISMATCH: the app does not say it is this beta');
    } catch (error) {
      return refuse(messageOf(error));
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
    if (process.platform === 'darwin') {
      const cleared = await run('beta_package', ['xattr', '-cr', app], {
        cwd,
        env: childEnv,
        admission
      });
      if (!cleared.ok) return cleared;
    }
    const payload = await run(
      'beta_package',
      [process.execPath, 'scripts/verify-macos-payload.mjs', app, `--arch=${arch}`],
      { cwd, env: childEnv, admission }
    );
    if (!payload.ok) return payload;
    const sealed = await run(
      'beta_package',
      [process.execPath, 'scripts/beta-package-provenance.mjs', '--record', `--arch=${arch}`],
      { cwd, env: childEnv, admission }
    );
    if (!sealed.ok) return sealed;
    await journal
      ?.append('beta_collected', { target: `macos-${arch}`, workflowRunId: id, sha256: digest })
      .catch(() => {});
    return { ok: true };
  };

  const verifyNativeAndAggregate = async step => {
    // Every Mac target is re-verified at the current HEAD: the manifest commit moves
    // HEAD between beta_verify and manifest_beta_verify, and a proof recorded at the
    // previous commit no longer binds. ARM keeps its native runtime journey; Intel is
    // static qualification under intel-user-feedback-v1 and never executes x64 code.
    // A non-ARM runner cannot produce the ARM proof, so the aggregate below fails closed.
    for (const arch of process.arch === 'arm64' ? ['arm64', 'x64'] : ['x64']) {
      // ARM launches the packaged app and drives it; Intel is inspected, never run.
      const verified = await substep(
        step,
        `beta-verify-${arch}`,
        { load: arch === 'arm64' ? 'medium' : 'low' },
        () =>
          run(step, [...betaVerification, `--arch=${arch}`], {
            cwd,
            env: { ...childEnv, TMPDIR: '/tmp' },
            admission
          })
      );
      if (!verified.ok) return verified;
    }
    try {
      const head = (await exec('git', ['rev-parse', 'HEAD'], { cwd, shell: false })).stdout.trim();
      for (const target of ['macos-arm64', 'macos-x64'])
        await assertMacosBetaEvidence(cwd, target, { sourceSha: head });
      return { ok: true };
    } catch (error) {
      return fail('GATE_FAILED', messageOf(error));
    }
  };
  const steps = {
    /**
     * Preflight reads: the local build environment, then the live project.
     *
     * The second half is the one that was missing. Everything before it can
     * pass on a machine whose code is perfect and a project that is missing the
     * secret, function or migration that code needs — and the first thing to
     * notice would be a user meeting a 503. Declared migrations are named so a
     * release that intends to apply them is not mistaken for drift.
     */
    preflight: async () => {
      const globalImages=inspectCatalogGlobalRelease(binding,sourceSha);
      if(!globalImages.ok)return fail('GATE_FAILED',`Global image cutover evidence is incomplete: ${globalImages.failures.join(', ')}`);
      const webEnv = await run('preflight', [process.execPath, 'scripts/verify-web-env.mjs'], {
        cwd,
        env: childEnv,
        admission: null
      });
      if (!webEnv.ok) return webEnv;
      /**
       * CI's fast gates, before anything is packaged (relspeed/preflight).
       *
       * Windows CI runs them too, an hour and a half later; a formatting slip
       * found there cost 1.8.1 a full restart. Cached per commit, so a resume
       * pays nothing. They run when `SOTY_RELEASE_FAST_GATES=1`, which the
       * worker sets for a production target; a sandbox, a rehearsal (`=0`) or
       * an adapter driven by a test does not run the repository's gates.
       */
      if (/** @type {NodeJS.ProcessEnv} */ (childEnv).SOTY_RELEASE_FAST_GATES === '1') {
        const gates = await runFastGates({
          cwd,
          sourceSha,
          gateIds: await preflightGateIds(),
          cacheDirectory: path.join(runnerRoot(), 'preflight-cache'),
          env: childEnv
        });
        await mergePreflightChecks(runDirectory(runId), {
          runId,
          sourceSha,
          checks: gates.checks
        }).catch(() => {});
        if (journal)
          await journal.append('preflight_gates', {
            ok: gates.ok,
            cached: gates.cached,
            base: gates.base,
            checks: gates.checks.map(check => ({ id: check.id, ok: check.ok, durationMs: check.durationMs }))
          });
        if (!gates.ok) return fail('GATE_FAILED', gates.summary ?? 'fast gates failed');
      }
      // The live half is a remote read. A dry configuration walks the whole
      // sequence without touching anything outside this machine, so it stops
      // here rather than reaching for a project it was told not to contact.
      if (!allowRemote) return webEnv;
      const pending = (backendPlan?.changes ?? [])
        .filter(change => change.kind === 'migration')
        .map(change => change.id);
      const functions = (backendPlan?.changes ?? [])
        .filter(change => change.kind === 'function')
        .map(change => change.id);
      return run(
        'preflight',
        [
          process.execPath,
          'scripts/verify-production-config.mjs',
          ...(pending.length ? [`--expect-pending=${pending.join(',')}`] : []),
          ...(functions.length ? [`--expect-functions=${functions.join(',')}`] : [])
        ],
        { cwd, env: childEnv, admission: null }
      );
    },

    prepare: async () => {
      // Asked while somebody is still here to answer it (steps.mjs ATTENDED_UNTIL).
      const trusted = await trustInputs();
      if (!trusted.ok) return trusted;
      return run('prepare', npm('build', '-w', '@video-compressor/shared'), {
        cwd,
        env: childEnv,
        admission
      });
    },

    candidate_gate: () =>
      run('candidate_gate', npm('release:check'), { cwd, env: childEnv, admission }),

    beta_package: async () => {
      /** @type {string[]} */
      const unsealed = [];
      for (const arch of ['arm64', 'x64']) {
        try {
          await betaPackageProvenance({ cwd, action: 'verify', arch });
        } catch {
          /* Build only the unsealed target; never overwrite a verified sibling. */
          unsealed.push(arch);
        }
      }
      if (!unsealed.length) return { ok: true };
      if (hostedBeta()) {
        const hosted = await collectHostedBeta(unsealed);
        if (hosted.ok) return hosted;
        // What the hosted build could not give is built here, as before.
        await journal
          ?.append('beta_build_fallback', {
            stepId: 'beta_package',
            reason: hosted.error?.subject ?? 'the hosted beta could not be collected'
          })
          .catch(() => {});
      }
      for (const arch of unsealed) {
        try {
          // The hosted beta may have sealed one target before the other failed.
          await betaPackageProvenance({ cwd, action: 'verify', arch });
          continue;
        } catch {
          /* Not sealed: built here. */
        }
        const built = await substep('beta_package', `beta-package-${arch}`, {}, () =>
          run('beta_package', npm('beta:package', '--', `--arch=${arch}`), {
            cwd,
            env: targetEnv(arch),
            admission
          })
        );
        if (!built.ok) return built;
      }
      return { ok: true };
    },

    // LaunchServices cannot redirect a GUI launch into removable-volume temp
    // files reliably. Keep only the small runtime journey on the local volume.
    beta_verify: () => verifyNativeAndAggregate('beta_verify'),

    backend_beta: async () => {
      if (!backendPlan?.changes?.length) return { ok: true, skipped: true };
      if (!resolvedBackendAdapter)
        return fail(
          'ACCESS_UNAVAILABLE',
          'no backend adapter: the release has server changes but no usable Supabase access'
        );
      try {
        const result = await rehearseBackendBeta({
          // Where the rehearsal happens is the beta stack; what the plan is for
          // is the release destination. Naming both keeps the check that the
          // changes are aimed where the release is aimed.
          binding: BETA_REHEARSAL,
          releaseTargetId: binding.bindingId,
          plan: backendPlan,
          lease: { leaseId: `${runId}:backend-beta` },
          adapter: resolvedBackendAdapter
        });
        return result.ok
          ? { ok: true }
          : fail('GATE_FAILED', `backend rehearsal failed: ${result.error}`);
      } catch (error) {
        return fail('TARGET_MISMATCH', messageOf(error));
      }
    },

    readiness: () =>
      run('readiness', [process.execPath, 'scripts/verify-beta-promotion.mjs'], {
        cwd,
        env: childEnv,
        admission
      }),

    macos_package: async () => {
      if (macosBuildInvalid) return fail('INTENT_INVALID', macosBuildInvalid);
      // Built on GitHub's Macs since the release began; what is left is to
      // collect the apps, sign them and make their images. Everything below is
      // the other way: built on this Mac as well.
      if (macosBuild === 'github') return collectHostedMacos();
      // 048 T019: the trust inputs a developer-id release needs at publish are proven
      // before the first build, not discovered after forty minutes of packaging.
      // `prepare` asked the same question an hour ago; a keychain can lock since.
      const trusted = await trustInputs();
      if (!trusted.ok) return trusted;
      // A retry after a later failure finds the earlier target sealed in this
      // run's own worktree; its identities are immutable, so keep it rather
      // than refuse the whole step. Sealed = the file beside a matching digest,
      // which each packager writes last.
      const sealed = sealedFile;
      const targets = [];
      for (const arch of ['arm64', 'x64']) {
        const image = path.join(cwd, arch === 'x64' ? intelDmg : dmg);
        const archive = image.replace(/\.dmg$/u, '.zip');
        const archiveSealed = await sealed(archive);
        if (archiveSealed && (await sealed(image))) continue;
        targets.push({ arch, image, archive, archiveSealed });
      }
      if (!targets.length) return { ok: true };

      /**
       * One build, checked once, for both targets.
       *
       * Each target's `package:mac` built the web, the shared package and the
       * agent and ran the gates that read them -- the same bundle twice, the
       * same questions four times. `package:mac:prepare` does that once and
       * leaves a stamp naming the commit and a digest of what it built; the
       * packagers are handed the stamp, prove it still describes the tree, and
       * skip what it covers (scripts/lib/build-stamp.mjs).
       *
       * Only a stamp this attempt just wrote is used. One left by an earlier
       * attempt may predate whatever was repaired in between.
       *
       * `SOTY_RELEASE_MACOS_SERIAL=1` is the way back to one target after the
       * other, each building for itself.
       */
      const serial = trustEnv.SOTY_RELEASE_MACOS_SERIAL === '1';
      let stampFile = null;
      if (!serial && targets.some(target => !target.archiveSealed)) {
        const prepared = await substep('macos_package', 'mac-build', {}, () =>
          // The ARM environment, as the first build always had; nothing the
          // build or its gates run reads the variables that differ per target.
          run('macos_package', npm('package:mac:prepare'), {
            cwd,
            env: targetEnv('arm64'),
            admission
          })
        );
        if (!prepared.ok) return prepared;
        const candidate = path.join(cwd, BUILD_STAMP_FILE);
        // No stamp, or one that does not verify, is not a failure: the packagers
        // then build for themselves, one after the other, exactly as before.
        if (await verifyBuildStamp(cwd, candidate).then(
          () => true,
          () => false
        ))
          stampFile = candidate;
      }

      /** @param {{arch: string, image: string, archive: string, archiveSealed: boolean}} target @param {() => void} [onCloudWait] */
      const packageTarget = async ({ arch, image, archive, archiveSealed }, onCloudWait) => {
        /** @type {NodeJS.ProcessEnv} */
        const packageEnv = {
          ...targetEnv(arch),
          ...(stampFile ? { SOTY_PACKAGE_BUILD_STAMP: stampFile } : {})
        };
        const onPart = part => {
          if (part.where === 'cloud') onCloudWait?.();
        };
        /**
         * The two halves are retried separately, because they fail separately.
         *
         * The archive and the image were one question -- "is this target done" --
         * so an image that failed (a Soty volume left mounted, a notarization
         * that timed out) sent the retry back to `package:mac`, which refuses to
         * rebuild an archive that exists: "published build identities are
         * immutable". The step could then neither go on nor go back, and the
         * release was abandoned for a new one. Four releases ended that way.
         *
         * A sealed archive is finished work and is kept. Only what is missing is
         * made.
         */
        if (!archiveSealed) {
          const built = await substep(
            'macos_package',
            `package-mac-${arch}`,
            { suffix: `-${arch}`, onPart },
            onRaw =>
              run('macos_package', npm('package:mac', '--', `--arch=${arch}`), {
                cwd,
                env: packageEnv,
                admission,
                onRaw
              })
          );
          if (!built.ok) return built;
        } else {
          const app = macosPaths(cwd, 'production', arch).app;
          if (!existsSync(app))
            return fail(
              'GATE_FAILED',
              `MACOS_PACKAGE_INCOMPLETE: ${path.relative(cwd, archive)} is sealed but ${path.relative(cwd, app)} is gone, so its disk image cannot be made`
            );
          // The update descriptor is written after the archive is sealed; a
          // package that stopped between the two is missing only that.
          const descriptor = `${archive}.native-update.json`;
          if (
            (packageEnv.SOTY_SIGNING_IDENTITY ?? '-') !== '-' &&
            !nativeUpdatesDisabled(packageEnv) &&
            !existsSync(descriptor)
          ) {
            const described = await substep(
              'macos_package',
              `native-update-${arch}`,
              { load: 'low' },
              () =>
                run(
                  'macos_package',
                  [
                    process.execPath,
                    'scripts/sign-native-update.mjs',
                    archive,
                    app,
                    `macos-${arch}`,
                    'stable'
                  ],
                  { cwd, env: packageEnv, admission }
                )
            );
            if (!described.ok) return described;
          }
        }
        // An image without its digest is one `package:dmg` did not finish: the
        // digest is the last thing it writes, after signing and stapling. It was
        // never published -- publishing follows this step -- and the packager
        // refuses to write over it, so it is set aside and made again.
        if (existsSync(image) && !(await sealed(image))) {
          await rm(image, { force: true });
          await rm(`${image}.sha256`, { force: true });
          if (journal)
            await journal.append('artifact_discarded', {
              stepId: 'macos_package',
              artifact: path.relative(cwd, image),
              reason: 'unfinished disk image from an interrupted attempt'
            });
        }
        return substep(
          'macos_package',
          `package-dmg-${arch}`,
          { suffix: `-${arch}`, onPart },
          onRaw =>
            run('macos_package', npm('package:dmg', '--', `--arch=${arch}`), {
              cwd,
              env: packageEnv,
              admission,
              onRaw
            })
        );
      };

      /**
       * The second target is built while Apple looks at the first.
       *
       * Eleven of the thirty-six minutes this step took were four waits for the
       * notary, during which the Mac did nothing. The second target starts when
       * the first reaches its first such wait, so its compiling and copying
       * happen inside time that was already being spent.
       *
       * Only with the stamp: without it each target rebuilds the bundle the
       * other is packaging from. And only once the first has got as far as
       * Apple -- a target that fails before that fails the step alone, as it
       * always did.
       */
      if (!stampFile || targets.length < 2) {
        for (const target of targets) {
          const packaged = await packageTarget(target);
          if (!packaged.ok) return packaged;
        }
        return { ok: true };
      }
      const [first, second] = targets;
      return secondDuringFirstWait(first, second, packageTarget);
    },

    // Usually there is nothing left to wait for: the run was started when the
    // release was (see `early` below), and this step is where its answer is
    // collected. Only when that watch could not say -- or never ran, as on a
    // resume by an adapter without one -- does the step find or start the run
    // itself, exactly as it always did.
    windows_smoke: async () => {
      const early = earlyWindows ? await earlyWindows : null;
      if (early && early.ok === false) return { ok: false, error: early.error };
      if (early?.workflowRunId && windowsSmoke?.workflowRunId === early.workflowRunId)
        return { ok: true, ...windowsSmoke };
      const smoked = await substep(
        'windows_smoke',
        'windows-ci',
        { where: 'cloud', load: 'low' },
        () =>
          dispatchAndWatch('windows_smoke', {
            cwd,
            env: childEnv,
            admission,
            sourceSha,
            releaseId,
            publish: false,
            journal
          })
      );
      if (smoked.ok) await rememberWindowsSmoke(smoked);
      return smoked;
    },

    publish: async () => {
      for (const [file] of macArtifacts)
        if (!existsSync(path.join(cwd, file))) return fail('GATE_FAILED', `${file} was not built`);
      for (const [file, target] of macArtifacts) {
        const trust = await run(
          'publish',
          [
            process.execPath,
            'scripts/verify-macos-release-trust.mjs',
            path.join(cwd, file),
            `--arch=${target === 'macos-x64' ? 'x64' : 'arm64'}`
          ],
          // The gate mounts the DMG under TMPDIR, and macOS refuses (EACCES) a
          // mountpoint on the external release volume the runner's TMPDIR points
          // at -- which is how 1.4.0 stopped at publish. beta_verify already
          // mounts under /tmp for the same reason.
          { cwd, env: { ...childEnv, TMPDIR: '/tmp' }, admission }
        );
        if (!trust.ok) return trust;
        // 048 T013: the gate's record and the chain's summary beside the image must agree
        // with the policy before anything leaves the machine, and both go to the journal.
        const record = parseTrustRecord(lastJsonObjectLine(trust.output));
        if (!record.ok)
          return fail('GATE_FAILED', `MACOS_TRUST_RECORD_INVALID: ${record.error} (${file})`);
        if (record.value.target !== target)
          return fail('GATE_FAILED', `MACOS_TRUST_RECORD_INVALID: ${record.value.target} for ${file}`);
        const signing = await readSigningSummary(
          path.join(cwd, path.dirname(file), 'signing.json')
        );
        try {
          assertSigningMatchesPolicy(signing, record.value, trustEnv.MACOS_EXPECTED_TEAM_ID);
        } catch (error) {
          return fail('GATE_FAILED', `${messageOf(error)} (${file})`);
        }
        macosTrust[target] = {
          trust: record.value,
          // The summary names the bundle by its absolute build path; the baseline keeps
          // the name only.
          signing: signing.ok ? { ...signing.value, app: path.basename(signing.value.app) } : null
        };
        if (journal) await journal.append('macos_trust', { target, ...macosTrust[target] });
      }
      // An existing release is not an error to overwrite: it is evidence this
      // step already ran. Creating it twice is what must never happen.
      const existing = await exec('gh', ['release', 'view', `v${version}`, '--json', 'assets'], {
        cwd,
        shell: false
      })
        .then(({ stdout }) => JSON.parse(stdout))
        .catch(() => null);
      if (existing) {
        // Read back the immutable tag and asset bytes before adopting a retry.
        const fetched = await run(
          'publish',
          ['git', 'fetch', '--no-tags', 'origin', `refs/tags/v${version}`],
          { cwd, env: childEnv, admission }
        );
        if (!fetched.ok)
          return fail('EFFECT_AMBIGUOUS', 'Published tag source could not be read back');
        const { stdout: tagSha } = await exec('git', ['rev-parse', 'FETCH_HEAD^{commit}'], {
          cwd,
          shell: false
        });
        if (tagSha.trim() !== sourceSha)
          return fail('EFFECT_AMBIGUOUS', 'Published tag names another source');
        const names = new Set(existing.assets?.map(asset => asset.name));
        const inspection = await mkdtemp(path.join(cwd, 'release', '.published-readback-'));
        try {
          for (const [file] of [...macArtifacts, ...macUpdateArtifacts]) {
            const name = path.basename(file);
            if (names.has(name)) {
              const downloaded = await run(
                'publish',
                [
                  'gh',
                  'release',
                  'download',
                  `v${version}`,
                  '--pattern',
                  name,
                  '--dir',
                  inspection
                ],
                { cwd, env: childEnv, admission }
              );
              if (!downloaded.ok)
                return fail('EFFECT_AMBIGUOUS', 'Published asset readback unavailable');
              if (
                (await sha256File(path.join(inspection, name))) !==
                (await sha256File(path.join(cwd, file)))
              )
                return fail(
                  'EFFECT_AMBIGUOUS',
                  'Immutable published asset differs from sealed local output'
                );
            }
          }
          for (const [file] of [...macArtifacts, ...macUpdateArtifacts])
            if (!names.has(path.basename(file))) {
              const uploaded = await run(
                'publish',
                ['gh', 'release', 'upload', `v${version}`, file],
                { cwd, env: childEnv, admission }
              );
              if (!uploaded.ok)
                return fail('EFFECT_AMBIGUOUS', 'Missing asset upload outcome requires readback');
            }
        } finally {
          await rm(inspection, { recursive: true, force: true });
        }
      }
      if (!existing) {
        try {
          // `--target` is not optional. Without it `gh` creates the tag at the
          // default branch's tip, which during a release is wherever development
          // has got to -- so the tag would name commits the artifacts beside it
          // were not built from, and every later question ("what shipped in
          // 1.1.1?") would be answered with somebody else's work.
          const notesPath = path.join(cwd, 'release', `notes-${version}.md`);
          await writeFile(
            notesPath,
            releaseNotesForVersion(
              readFileSync(path.join(cwd, 'RELEASE_NOTES.md'), 'utf8'),
              version
            ),
            { mode: 0o600 }
          );
          await exec(
            'gh',
            [
              'release',
              'create',
              `v${version}`,
              ...[...macArtifacts, ...macUpdateArtifacts].map(([file]) => file),
              '--target',
              sourceSha,
              '--title',
              `Soty v${version}`,
              '--notes-file',
              notesPath
            ],
            { cwd, shell: false }
          );
        } catch (error) {
          return fail('EFFECT_AMBIGUOUS', `gh release create failed: ${messageOf(error)}`);
        }
      }
      // The tag exists on GitHub the moment the release does; it exists here
      // only if somebody fetches it. `deploy:web` requires it locally -- a
      // deployment must be able to name the artifacts it is advertising -- so a
      // release that created its own tag and never brought it home stopped one
      // step from shipping, with the tag visible in a browser.
      await exec(
        'git',
        ['fetch', '--no-tags', 'origin', `refs/tags/v${version}:refs/tags/v${version}`],
        {
          cwd,
          shell: false
        }
      ).catch(() => {});
      const published = await substep(
        'publish',
        'windows-installer',
        { where: 'cloud', load: 'low' },
        attachWindowsInstaller
      );
      if (published.ok)
        windowsPublishedEvidence = /** @type {{windowsEvidence?: any}} */ (published).windowsEvidence;
      return published;
    },

    manifest: async () => {
      if (!existsSync(path.join(cwd, exe))) {
        const downloaded = await run(
          'manifest',
          [
            'gh',
            'release',
            'download',
            `v${version}`,
            '--pattern',
            releaseArtifactName('windows-x64', version),
            '--dir',
            path.dirname(exe)
          ],
          { cwd, env: childEnv, admission }
        );
        if (!downloaded.ok) return downloaded;
      }
      try {
        const evidence = await publishedWindowsEvidence(
          'manifest',
          'Windows publication evidence unavailable'
        );
        if (!evidence.ok) return evidence;
        validateWindowsEvidence(windowsPublishedEvidence, {
          sourceSha,
          installerSha256: await sha256File(path.join(cwd, exe))
        });
      } catch (error) {
        return fail('GATE_FAILED', messageOf(error));
      }
      for (const [file, platform] of [...macArtifacts, [exe, 'windows-x64']]) {
        if (platform.startsWith('macos-') && macosTrustPolicy(trustEnv.SOTY_MACOS_TRUST_POLICY) === 'developer-id' &&
            !nativeUpdatesDisabled(trustEnv) &&
            !existsSync(path.join(cwd, `${file.replace(/\.dmg$/u, '.zip')}.native-update.json`))) return fail('GATE_FAILED', 'NATIVE_UPDATE_DESCRIPTOR_MISSING');
        const signed = await run(
          'manifest',
          [
            process.execPath,
            'scripts/sign-release-manifest.mjs',
            '--dmg',
            file,
            '--platform',
            platform,
            // Never under a disabled policy, whatever is lying beside the archive:
            // a descriptor signed into the manifest is an update offered to every
            // installed app, and promotion then demands its qualification.
            ...(platform.startsWith('macos-') &&
            !nativeUpdatesDisabled(trustEnv) &&
            existsSync(path.join(cwd, `${file.replace(/\.dmg$/u, '.zip')}.native-update.json`))
              ? ['--native-update', `${file.replace(/\.dmg$/u, '.zip')}.native-update.json`]
              : [])
          ],
          { cwd, env: childEnv, admission }
        );
        if (!signed.ok) return signed;
      }
      const published = await run(
        'manifest',
        [process.execPath, 'scripts/verify-published-release.mjs'],
        { cwd, env: childEnv, admission }
      );
      if (!published.ok) return published;

      /**
       * The signed manifest has to join the release line, not sit in a checkout.
       *
       * Signing rewrites `stable.json` with the digests of artifacts that did
       * not exist when the release was prepared. Left uncommitted it makes the
       * worktree dirty, and `deploy:web` refuses a dirty worktree -- so the
       * release would build everything, publish everything, and then decline to
       * ship on the grounds that it had modified itself.
       *
       * `commitKnownFiles` and `promoteBeta` were written for exactly this and
       * never called from anywhere, which is why no release had reached the step
       * that needed them. The commit moves the beta line with it, and
       * `manifest_beta_verify` then re-verifies the sealed package at that commit:
       * what ships is verified after the digests are recorded, not before.
       */
      const expectedBetaSha = await remoteBetaSha({ cwd, env: childEnv });
      await commitKnownFiles({
        cwd,
        files: [MANIFEST_PATH],
        message: `release: record ${version} artifact digests`,
        env: childEnv
      });
      /**
       * The commit may already exist, and the promotion may still be owed.
       *
       * A first attempt that committed the manifest and then failed to push
       * leaves the checkout ahead of `beta` with nothing left to commit. Keying
       * the promotion off "did I just commit" then skips it forever, and the
       * release ends with a beta line that does not contain what shipped. What
       * matters is where the two refs are, not which attempt moved them.
       */
      const { stdout: headSha } = await exec('git', ['rev-parse', 'HEAD'], { cwd, shell: false });
      const manifestSha = headSha.trim();
      if (manifestSha === expectedBetaSha) return { ok: true };
      const promoted = await promoteBeta({
        cwd,
        sourceSha: manifestSha,
        expectedBetaSha,
        env: childEnv
      });
      if (!promoted.ok)
        return fail(
          promoted.code === 'REMOTE_NOT_FAST_FORWARD' ? 'TARGET_MISMATCH' : 'EFFECT_AMBIGUOUS',
          `the manifest commit could not be promoted to beta: ${promoted.code}` +
            ('subject' in promoted && promoted.subject ? ` — ${promoted.subject}` : '')
        );
      // The promotion gate consults the local ref before the remote one, and
      // refs are shared with the checkout this worktree was cut from.
      await exec('git', ['update-ref', 'refs/heads/beta', manifestSha], { cwd, shell: false });
      return { ok: true };
    },

    manifest_beta_verify: async () => {
      const verified = await verifyNativeAndAggregate('manifest_beta_verify');
      if (!verified.ok) return verified;
      try {
        const evidence = await publishedWindowsEvidence(
          'manifest_beta_verify',
          'Windows baseline evidence unavailable'
        );
        if (!evidence.ok) return evidence;
        const head = (
          await exec('git', ['rev-parse', 'HEAD'], { cwd, shell: false })
        ).stdout.trim();
        // 048 T013: a developer-id release carries publish's trust evidence into the
        // baseline for both Mac targets; without it the baseline would claim less than
        // the policy did.
        const trust = await collectMacosTrust();
        const missing = macArtifacts.map(([, target]) => target).filter(target => !trust[target]);
        if (missing.length && macosTrustPolicy(trustEnv.SOTY_MACOS_TRUST_POLICY) === 'developer-id')
          return fail('GATE_FAILED', `MACOS_TRUST_RECORD_MISSING: ${missing.join(', ')}`);
        await writePlatformBaseline(cwd, head, windowsPublishedEvidence, { macosTrust: trust });
        return { ok: true };
      } catch (error) {
        return fail('GATE_FAILED', messageOf(error));
      }
    },

    backend_apply: async () => {
      if (!backendPlan?.changes?.length) return { ok: true, skipped: true };
      if (!resolvedBackendAdapter || !journal)
        return fail('ACCESS_UNAVAILABLE', 'no backend adapter or journal is configured');
      try {
        const result = await withLegacyBackendWriter(
          {
            root: cwd,
            owner: `full-backend:${runId}`,
            sourceSha,
            binding,
            journalPath: journal.journalPath ?? '',
            runId,
            inheritedToken:
              env.SOTY_WEB_RELEASE_LOCK_TOKEN ?? process.env.SOTY_WEB_RELEASE_LOCK_TOKEN ?? null
          },
          async ({ markWriting }) => {
            const appliedResult = await applyBackendPlan({
              binding,
              plan: backendPlan,
              sourceSha,
              previousReceipts: (journal.journalPath
                ? await readJournal(journal.journalPath, runId)
                : []
              )
                .filter(event => event.type === 'backend_receipt')
                .map(event => event.payload),
              adapter: legacyBackendWriterAdapter(resolvedBackendAdapter, markWriting),
              /**
               * The receipt sink `applyBackendPlan` has always asked for.
               *
               * It writes one receipt per change before making it -- "a crash after
               * this line is interpretable" -- through a method called `flush` that
               * nothing in this repository implemented. Declared in two JSDoc blocks
               * and provided nowhere, so the step that applies a release to the
               * production database failed on `journal.flush is not a function`,
               * having first proved every digest and compatibility check and
               * touched nothing.
               *
               * The run journal is the durable record this run already keeps, and
               * its `append` fsyncs, which is what flushing a receipt before an
               * irreversible write is for.
               */
              journal: {
                flush: async receipt => {
                  await journal.append('backend_receipt', receipt);
                }
              }
            });
            if (
              appliedResult.ok &&
              appliedResult.applied.every(item =>
                ['observed', 'already-applied'].includes(item.state ?? '')
              )
            )
              await journal.append('backend_write_confirmed', {
                sourceSha,
                bindingDigest: binding.digest,
                applied: appliedResult.applied
              });
            return appliedResult;
          }
        );
        return result.ok ? { ok: true } : fail('GATE_FAILED', 'backend apply did not complete');
      } catch (error) {
        return fail(codeOf(error) ?? 'GATE_FAILED', messageOf(error));
      }
    },

    deploy: () => run('deploy', npm('deploy:web'), { cwd, env: childEnv, admission }),

    /**
     * The release is not finished when the upload succeeds; it is finished when
     * the deployed thing works. The first half proves the published artifacts
     * are downloadable, the second asks the live site the questions a person
     * used to ask by hand — and asks them every time, not when someone
     * remembers to.
     */
    live_verify: async () => {
      const published = await run(
        'live_verify',
        [process.execPath, 'scripts/verify-published-release.mjs'],
        { cwd, env: childEnv, admission }
      );
      if (!published.ok) return published;
      // 051: the deploy step published the candidate to `next`. It is judged
      // there against this release's own manifest, and the main site -- still
      // serving the previous build on the migrated database -- must also pass.
      const candidate = await run(
        'live_verify',
        [process.execPath, 'scripts/verify-live-smoke.mjs', '--channel=next'],
        { cwd, env: childEnv, admission }
      );
      if (!candidate.ok) return candidate;
      return run(
        'live_verify',
        [process.execPath, 'scripts/verify-live-smoke.mjs', '--served-only'],
        { cwd, env: childEnv, admission }
      );
    }
  };

  return {
    execute: besideQualification(async stepId => {
      const step = steps[stepId];
      if (!step) return fail('INTENT_INVALID', `no adapter for release step ${stepId}`);
      // A dry configuration can walk the whole sequence without touching
      // anything outside this machine, which is how the ordering is exercised
      // before real credentials exist.
      if (
        !allowRemote &&
        (REMOTE_STEPS.has(stepId) || (stepId === 'macos_package' && macosBuild === 'github'))
      )
        return fail(
          'ACCESS_UNAVAILABLE',
          `${stepId} needs remote access, which this run disallows`
        );
      return step();
    }),

    /** The qualification walk this worker started last, or null (qualification-lane.mjs). */
    qualification: () => qualification.current(),

    /**
     * The remote half of a step that can start with the run (steps.mjs `early`).
     *
     * Resolves when that work is finished, `{ok: false}` only if it is known to
     * have failed. A run that may not reach outside this machine has no remote
     * half to start.
     *
     * @param {string} stepId
     * @param {unknown} [_run]
     * @param {{signal?: AbortSignal | null}} [options]
     */
    async early(stepId, _run, { signal = null } = {}) {
      if (!allowRemote) return { ok: true, skipped: true };
      const seconds = Number.parseInt(trustEnv.RELEASE_POLL_SECONDS ?? '30', 10);
      const pollMs =
        remotePollMs ?? (Number.isFinite(seconds) && seconds >= 15 ? seconds : 30) * 1000;
      if (stepId === 'windows_smoke') {
        earlyWindows ??= watchEarlyRun({
          cwd,
          env: childEnv,
          sourceSha,
          releaseId,
          journal,
          signal,
          pollMs,
          onEvidence: rememberWindowsSmoke
          // A watcher that broke has learned nothing about the build.
        }).catch(() => ({ ok: true, inconclusive: true }));
        return earlyWindows;
      }
      if (stepId === 'macos_package' && macosBuild === 'github') {
        // The beta's settings are in place before the run that builds it is asked for.
        await openBetaEnv();
        // A request the hosted build cannot honour is the step's to report,
        // with its reason; nothing is started for it.
        const request = hostedMacosRequest();
        if (!request.ok) return { ok: true, skipped: true };
        earlyMacos ??= watchEarlyRun({
          cwd,
          env: childEnv,
          sourceSha,
          releaseId,
          journal,
          signal,
          pollMs,
          stepId: 'macos_package',
          substepId: 'macos-ci',
          label: 'macOS',
          workflow: MACOS_CLOUD_WORKFLOW,
          fields: request.fields,
          readEvidence: (step, id, options) =>
            readMacosCloudEvidence(step, id, {
              ...options,
              trust: request.trust,
              nativeUpdates: request.nativeUpdates,
              names: request.names
            }),
          onEvidence: rememberMacosCloud
        }).catch(() => ({ ok: true, inconclusive: true }));
        return earlyMacos;
      }
      return { ok: true, skipped: true };
    },

    /**
     * The last step whose answer the verdict waits for.
     *
     * With the Mac apps built on GitHub, their build can fail for a reason only
     * a person can fix -- a red job -- so the release may not be left before it
     * has answered. It runs from the first minute, and its answer is the early
     * half of `macos_package`: the flow gives the verdict once Windows is
     * collected and that half has said yes, which it says only after the run's
     * sealed proof was read and held to this release. The signing that follows
     * is what a local build does after the verdict too; its inputs -- the
     * identity, the notary's answer, a key that signs without a dialog -- were
     * proven at the start. If the early half could not say, the verdict waits
     * for the step itself.
     */
    attendedUntil() {
      return macosBuild === 'github' ? 'macos_package' : ATTENDED_UNTIL;
    },

    /**
     * Where a step's work happens in this run, when that differs from the registry.
     *
     * The compiling is GitHub's; what this Mac does in `macos_package` is sign,
     * archive and image two apps between waits for Apple. Its parts say which
     * is which as they go (`substep`).
     */
    placement(stepId) {
      return stepId === 'macos_package' && macosBuild === 'github'
        ? { where: 'mac', load: 'medium' }
        : null;
    }
  };
}
