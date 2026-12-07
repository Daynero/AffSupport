import { inspectCatalogGlobalRelease } from './catalog-global-cutover.mjs';
import { preflightGateIds, runFastGates } from './fast-gates.mjs';
import { mergePreflightChecks } from './preflight-env.mjs';
import { runDirectory, runnerRoot } from './store.mjs';
import { nativeUpdateInputsPreflight, nativeUpdatesDisabled } from '../native-update-inputs.mjs';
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
import {
  assertMacosBetaEvidence,
  validateWindowsEvidence,
  readEvidenceJSON
} from './platform-evidence.mjs';
import { betaPackageProvenance } from '../../beta-package-provenance.mjs';
import { sha256File } from './adapters/package.mjs';
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { writeFile, mkdtemp, rm } from 'node:fs/promises';
import { promisify } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execute } from './execute.mjs';
import { stepDefinition } from './steps.mjs';
import { applyBackendPlan } from './adapters/backend.mjs';
import { rehearseBackendBeta } from './adapters/backend-beta.mjs';
import { createSupabaseBackendAdapter } from './adapters/supabase-backend.mjs';
import { commitKnownFiles, promoteBeta, remoteBetaSha } from './adapters/git.mjs';
import { retryDelay } from './retry.mjs';
import { readJournal } from './journal.mjs';
import { releaseNotesForVersion } from './notes.mjs';
import { withLegacyBackendWriter, legacyBackendWriterAdapter } from '../mini-db-writer-lock.mjs';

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
 */
async function run(stepId, argv, { cwd, env = {}, admission = null }) {
  const step = stepDefinition(stepId);
  const result = await execute(argv, {
    cwd,
    env,
    timeoutMs: step.timeoutMs,
    admission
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
          'databaseId,headSha,createdAt,status,conclusion,displayTitle'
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

async function watchWindowsEvidence(stepId, id, options) {
  const { cwd, env, admission, sourceSha } = options;
  if (!/^\d{1,32}$/u.test(String(id))) return fail('GATE_FAILED', 'Windows workflow id invalid');
  const watched = await run(
    stepId,
    [process.execPath, 'scripts/watch-github-run.mjs', String(id)],
    { cwd, env, admission }
  );
  if (!watched.ok) return watched;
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
    return { ...watched, workflowRunId: String(id), windowsEvidence: normalized };
  } catch (error) {
    return fail('GATE_FAILED', messageOf(error));
  }
}

/** @param {string} stepId @param {{cwd: any, env: any, admission: any, sourceSha: any, releaseId: any, publish: any, journal?: {append: (type: string, payload: unknown) => Promise<unknown>} | null}} options */
async function dispatchAndWatch(
  stepId,
  { cwd, env, admission, sourceSha, releaseId, publish, journal = null }
) {
  const workflow = 'release-windows.yml';
  const dispatchedAt = Date.now();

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
    return fail(
      'ACCESS_UNAVAILABLE',
      `could not list ${workflow} runs; not dispatching a possible duplicate`
    );
  if (started && !['failure', 'cancelled', 'timed_out'].includes(started.conclusion ?? '')) {
    await journal?.append('remote_progress', {
      stepId,
      runId: started.databaseId,
      url: started.url ?? null,
      adopted: true
    });
    return watchWindowsEvidence(stepId, started.databaseId, { cwd, env, admission, sourceSha });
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
        '-f',
        `publish=${publish}`,
        '-f',
        `source_sha=${sourceSha}`,
        '-f',
        `release_id=${releaseId}`
      ],
      { cwd, shell: false }
    );
  } catch (error) {
    return fail('ACCESS_UNAVAILABLE', `gh workflow run failed: ${messageOf(error)}`);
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
    return fail('EFFECT_AMBIGUOUS', `dispatched ${workflow} for ${sourceSha} but no run was found`);
  await journal?.append('remote_progress', {
    stepId,
    runId: found.databaseId,
    url: found.url ?? null,
    adopted: false
  });
  return watchWindowsEvidence(stepId, found.databaseId, { cwd, env, admission, sourceSha });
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
 *   allowRemote?: boolean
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
  allowRemote = true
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
  let windowsPublishedEvidence;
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
  const verifyNativeAndAggregate = async step => {
    // Every Mac target is re-verified at the current HEAD: the manifest commit moves
    // HEAD between beta_verify and manifest_beta_verify, and a proof recorded at the
    // previous commit no longer binds. ARM keeps its native runtime journey; Intel is
    // static qualification under intel-user-feedback-v1 and never executes x64 code.
    // A non-ARM runner cannot produce the ARM proof, so the aggregate below fails closed.
    for (const arch of process.arch === 'arm64' ? ['arm64', 'x64'] : ['x64']) {
      const verified = await run(step, [...betaVerification, `--arch=${arch}`], {
        cwd,
        env: { ...childEnv, TMPDIR: '/tmp' },
        admission
      });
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

    prepare: () =>
      run('prepare', npm('build', '-w', '@video-compressor/shared'), {
        cwd,
        env: childEnv,
        admission
      }),

    candidate_gate: () =>
      run('candidate_gate', npm('release:check'), { cwd, env: childEnv, admission }),

    beta_package: async () => {
      for (const arch of ['arm64', 'x64']) {
        try {
          await betaPackageProvenance({ cwd, action: 'verify', arch });
          continue;
        } catch {
          /* Build only the unsealed target; never overwrite a verified sibling. */
        }
        const built = await run('beta_package', npm('beta:package', '--', `--arch=${arch}`), {
          cwd,
          env: targetEnv(arch),
          admission
        });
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
      // 048 T019: the trust inputs a developer-id release needs at publish are proven
      // before the first build, not discovered after forty minutes of packaging.
      try {
        const inputs = await macosTrustPreflight(trustEnv);
        // A deferred updater qualification is only acceptable where promote enforces it:
        // a run that lands on the next address first (051).
        const updaterInputs = await nativeUpdateInputsPreflight(cwd, sourceSha, trustEnv, {
          publishesToNext: Boolean(/** @type {{previewBranch?: string}} */ (binding).previewBranch)
        });
        if (journal) await journal.append('native_update_preflight', updaterInputs);
        if (journal) await journal.append('macos_trust_preflight', inputs);
      } catch (error) {
        return fail('GATE_FAILED', messageOf(error));
      }
      // A retry after a later failure finds the earlier target sealed in this
      // run's own worktree; its identities are immutable, so keep it rather
      // than refuse the whole step. Sealed = zip and DMG beside matching digests.
      const sealed = async arch => {
        const image = path.join(cwd, arch === 'x64' ? intelDmg : dmg);
        const archive = image.replace(/\.dmg$/u, '.zip');
        for (const file of [image, archive]) {
          if (!existsSync(file) || !existsSync(`${file}.sha256`)) return false;
          const recorded = readFileSync(`${file}.sha256`, 'utf8').trim().split(/\s+/u)[0];
          if (recorded !== (await sha256File(file))) return false;
        }
        return true;
      };
      for (const arch of ['arm64', 'x64']) {
        if (await sealed(arch)) continue;
        const built = await run('macos_package', npm('package:mac', '--', `--arch=${arch}`), {
          cwd,
          env: targetEnv(arch),
          admission
        });
        if (!built.ok) return built;
        const image = await run('macos_package', npm('package:dmg', '--', `--arch=${arch}`), {
          cwd,
          env: targetEnv(arch),
          admission
        });
        if (!image.ok) return image;
      }
      return { ok: true };
    },

    windows_smoke: () =>
      dispatchAndWatch('windows_smoke', {
        cwd,
        env: childEnv,
        admission,
        sourceSha,
        releaseId,
        publish: false,
        journal
      }),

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
      const published = await dispatchAndWatch('publish', {
        cwd,
        env: childEnv,
        admission,
        sourceSha,
        releaseId,
        publish: true,
        journal
      });
      if (published.ok) windowsPublishedEvidence = published.windowsEvidence;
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
        if (!windowsPublishedEvidence) {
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
          if (!existing) return fail('GATE_FAILED', 'Windows publication evidence unavailable');
          const adopted = await watchWindowsEvidence('manifest', existing.databaseId, {
            cwd,
            env: childEnv,
            admission,
            sourceSha
          });
          if (!adopted.ok) return adopted;
          windowsPublishedEvidence = adopted.windowsEvidence;
        }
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
            ...(platform.startsWith('macos-') && existsSync(path.join(cwd, `${file.replace(/\.dmg$/u, '.zip')}.native-update.json`)) ? ['--native-update', `${file.replace(/\.dmg$/u, '.zip')}.native-update.json`] : [])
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
        if (!windowsPublishedEvidence) {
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
          if (!existing) return fail('GATE_FAILED', 'Windows baseline evidence unavailable');
          const adopted = await watchWindowsEvidence('manifest_beta_verify', existing.databaseId, {
            cwd,
            env: childEnv,
            admission,
            sourceSha
          });
          if (!adopted.ok) return adopted;
          windowsPublishedEvidence = adopted.windowsEvidence;
        }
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
    async execute(stepId) {
      const step = steps[stepId];
      if (!step) return fail('INTENT_INVALID', `no adapter for release step ${stepId}`);
      // A dry configuration can walk the whole sequence without touching
      // anything outside this machine, which is how the ordering is exercised
      // before real credentials exist.
      if (!allowRemote && REMOTE_STEPS.has(stepId))
        return fail(
          'ACCESS_UNAVAILABLE',
          `${stepId} needs remote access, which this run disallows`
        );
      return step();
    }
  };
}
