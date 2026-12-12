import { execFile, execFileSync, spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { mainCheckout } from './adapters/git-worktree.mjs';

const exec = promisify(execFile);

/**
 * The qualification of the native updater, run beside a release.
 *
 * A release that plans the updater (`nativeUpdates: 'qualify'` in its intent)
 * ships it to `next` with the qualification deferred, and promote refuses until
 * the record exists. Producing that record is one command that can be given
 * again and again (`scripts/qualify/qualify-release.mjs run`); it goes as far
 * as it can each time and says, by how it ends, what it still waits for.
 *
 * The release gives the command twice and waits for neither:
 *
 *   - `initial`, once the release is known to be able to go (its first step
 *     after the preflight): only hosted Macs work, building the fixture apps.
 *     It ends by itself (2) when all that is left needs this machine or the
 *     release's packages.
 *   - `packages`, when the last step is done: this Mac is free of the release
 *     (`--local`) and the packages exist (`--packages`). It signs the fixtures,
 *     runs the scenarios, proves the packages and writes the record -- an hour
 *     or two, after the release is over.
 *
 * Neither may lean on the release's own checkout: the worker removes it the
 * moment the release succeeds. So the walks run from the checkout the runner
 * itself runs from (`home`), and the second is handed the packages and the
 * signed manifest as its own copy, in the qualification's directory.
 *
 * That directory lies beside the release's checkout, not with the runner's
 * records: the fixture apps and the unpacked packages are gigabytes, and a
 * release is given a volume with room for its checkout (`TMPDIR`) precisely
 * because the runner's own may have none. Being on the checkout's volume also
 * makes the copy of the packages a clone, which costs nothing.
 *
 * Both are started detached, without the release's lease and without its
 * temporary folder: a lease lives as long as the step that holds it, and this
 * work outlives every step and the worker. What it does to this machine it
 * paces itself (the beta agent's port, the load).
 *
 * Nothing here can stop a release. A walk that could not be started, or that
 * failed, is an event and a note for the owner (`QUALIFICATION_FAILED`); the
 * release goes on, and promote will ask for the record as it always does.
 *
 * Whoever watches reads `<root>/state.json`, which the command keeps; the
 * journal says only that a walk was started, where its state is, and -- if the
 * worker is still there to see it -- how it ended.
 */

/** The command, relative to the checkout it is run from. */
export const QUALIFICATION_SCRIPT = 'scripts/qualify/qualify-release.mjs';

/**
 * What GitHub's hosted jobs take from the branch a qualification is run on: the
 * workflows themselves and the harness they check out beside the build. A branch
 * without them fails the hosted jobs only after the fixtures were built (1.8.3:
 * `main` had the workflows and not the harness, "Cannot find module").
 */
export const QUALIFICATION_HARNESS = Object.freeze([
  '.github/workflows/qualify-fixture-builds.yml',
  '.github/workflows/qualify-macos-updates.yml',
  'scripts/qualify/qualify-release.mjs',
  'scripts/qualify/fixtures-release.mjs',
  'scripts/qualify/windows-fallback.mjs'
]);

/**
 * The branch GitHub takes the qualification's workflows and harness from: the
 * one named by `SOTY_QUALIFICATION_REF`, else the release's own branch, which
 * is the one that is known to hold the harness the release was built with.
 *
 * @param {{env?: NodeJS.ProcessEnv, version: string}} facts
 */
export function qualificationRef({ env, version }) {
  const given = String(env?.SOTY_QUALIFICATION_REF ?? '').trim();
  return given || `release/${version}`;
}

/**
 * What a branch lacks of the harness, with the words that say how to mend it;
 * null when it has everything.
 *
 * @param {string} ref
 * @param {readonly string[]} present  those of `QUALIFICATION_HARNESS` found on the branch
 * @returns {{missing: string[], fix: string} | null}
 */
export function harnessGap(ref, present) {
  const missing = QUALIFICATION_HARNESS.filter(file => !present.includes(file));
  if (!missing.length) return null;
  return {
    missing,
    fix:
      `На гілці ${ref} немає файлів кваліфікації: ${missing.join(', ')}. ` +
      'Хмарні задачі беруть workflow і харнес саме з цієї гілки, а не з SHA релізу. ' +
      'Запуште гілку релізу з цими файлами або задайте SOTY_QUALIFICATION_REF=<гілка, де вони є>.'
  };
}

/**
 * Which of the harness files exist on `origin/<ref>`, as they are there now.
 *
 * @param {string} ref
 * @param {string} home  a checkout of the repository
 * @returns {Promise<string[]>}
 */
export async function harnessOnRef(ref, home) {
  await exec('git', ['-C', home, 'fetch', '--quiet', 'origin', ref], { timeout: 60_000 });
  const { stdout } = await exec(
    'git',
    ['-C', home, 'ls-tree', '--name-only', 'FETCH_HEAD', '--', ...QUALIFICATION_HARNESS],
    { timeout: 15_000 }
  );
  return stdout.split('\n').filter(Boolean);
}

/** The note a failed or refused qualification leaves; it never stops a run. */
export const QUALIFICATION_FAILED = 'QUALIFICATION_FAILED';

/** The deferred policy this lane exists for (`native-updates-plan.mjs`). */
const DEFERRED = 'deferred';

/** The checkout this module was loaded from: the runner's own. */
const RUNNER_CHECKOUT = fileURLToPath(new URL('../../..', import.meta.url));

/**
 * How a walk ended, by the command's own exit codes.
 *
 * `attention` is true only where a person has something to read: a phase that
 * failed, or a record that was refused. Waiting for the packages, finding
 * another walk alive, or being stopped by a signal are all ordinary.
 *
 * @param {number | null} exitCode
 * @returns {{outcome: 'recorded' | 'waiting' | 'failed' | 'refused' | 'already_running' | 'stopped' | 'unknown', attention: boolean}}
 */
export function qualificationOutcome(exitCode) {
  switch (exitCode) {
    case 0:
      return { outcome: 'recorded', attention: false };
    case 2:
      return { outcome: 'waiting', attention: false };
    case 4:
      return { outcome: 'already_running', attention: false };
    case 1:
      return { outcome: 'failed', attention: true };
    case 3:
      return { outcome: 'refused', attention: true };
    case 143:
    case 130:
    case null:
      return { outcome: 'stopped', attention: false };
    default:
      return { outcome: 'unknown', attention: true };
  }
}

/**
 * Where a qualification keeps its state, its copy of the packages, and where
 * its record goes.
 *
 * The state is kept by source commit, not by run: a release of the same commit
 * started again -- its checkouts are made in one folder -- goes on with the
 * qualification the first one began.
 *
 * @param {{runnerRoot: string, checkout: string, sourceSha: string}} run
 */
export function qualificationPaths({ runnerRoot, checkout, sourceSha }) {
  const root = path.join(path.dirname(checkout), 'soty-qualification', sourceSha);
  return {
    root,
    stateFile: path.join(root, 'state.json'),
    packages: path.join(root, 'packages'),
    // Where promote looks (`qualificationDirectories`).
    recordDir: path.join(runnerRoot, 'native-update-qualification')
  };
}

/**
 * The build a record is written for, as the 1.7.2 record names it: `1.8.2+111`.
 * A field for the reader -- promote does not compare it -- so a source that
 * cannot be read gives the version alone rather than a reason to stop.
 *
 * @param {string} checkout  the release's checkout
 * @param {string} version
 */
export function releaseBuildId(checkout, version) {
  try {
    const build = readFileSync(
      path.join(checkout, 'packages/shared/src/release.ts'),
      'utf8'
    ).match(/^export const BUILD_NUMBER = '(\d+)';$/mu)?.[1];
    return build ? `${version}+${build}` : version;
  } catch {
    return version;
  }
}

/**
 * The command's arguments for one of the two walks.
 *
 * @param {{
 *   which: 'initial' | 'packages',
 *   sourceSha: string,
 *   version: string,
 *   buildId: string,
 *   ref: string,
 *   root: string,
 *   recordDir: string,
 *   envFile: string | null,
 *   packagesDir: string
 * }} facts
 * @returns {string[]}
 */
export function qualificationArguments({
  which,
  sourceSha,
  version,
  buildId,
  ref,
  root,
  recordDir,
  envFile,
  packagesDir
}) {
  return [
    QUALIFICATION_SCRIPT,
    'run',
    `--sha=${sourceSha}`,
    `--root=${root}`,
    `--ref=${ref}`,
    `--version=${version}`,
    `--build-id=${buildId}`,
    `--record-dir=${recordDir}`,
    // Without one the command looks beside itself, and says what it did not find.
    ...(envFile ? [`--env=${envFile}`] : []),
    // The copy is the walk's own, inside its root: it removes it once the
    // packages are proven, which is the last anybody reads of them.
    ...(which === 'packages' ? ['--local', `--packages=${packagesDir}`, '--packages-owned'] : [])
  ];
}

/** What a step's child is told about its lease (admission-client.mjs). */
const LEASE_VARIABLES = new Set([
  'SOTY_RELEASE_CAPABILITY_FD',
  'SOTY_RELEASE_RUN_ID',
  'SOTY_RELEASE_GENERATION',
  'SOTY_RELEASE_CHILD_IDENTITY',
  'SOTY_RELEASE_CHILD_PID',
  'SOTY_RELEASE_CHILD_STARTED_AT',
  'SOTY_RELEASE_PARENT_LEASE'
]);

/**
 * The environment of a walk: the worker's, without the release's lease.
 *
 * A child that still carried the lease's socket would ask it for admission
 * after the worker had gone, find nobody there, and fail for that alone.
 *
 * @param {NodeJS.ProcessEnv} env
 * @returns {NodeJS.ProcessEnv}
 */
export function leaselessEnvironment(env) {
  return Object.fromEntries(
    Object.entries(env).filter(
      ([name]) => !name.startsWith('SOTY_RELEASE_ADMIT_') && !LEASE_VARIABLES.has(name)
    )
  );
}

/**
 * The temporary folder this user has when no release has named another: what
 * macOS itself answers. Null where it cannot be asked.
 *
 * @returns {string | null}
 */
function userTemporaryFolder() {
  if (process.platform !== 'darwin') return null;
  try {
    return (
      execFileSync('getconf', ['DARWIN_USER_TEMP_DIR'], { encoding: 'utf8' }).trim() || null
    );
  } catch {
    return null;
  }
}

/**
 * The environment of a walk: no lease, and the user's own temporary folder.
 *
 * A release is given a temporary folder on the volume of its checkout. A walk
 * outlives the release, and the scenarios start the app as a person would: an
 * app that inherited a release's folder on an external volume would not be
 * running in a user's environment, which is the one being qualified.
 *
 * @param {NodeJS.ProcessEnv} env
 * @param {string | null} userTemp
 * @returns {NodeJS.ProcessEnv}
 */
export function walkEnvironment(env, userTemp) {
  const own = leaselessEnvironment(env);
  if (userTemp) own.TMPDIR = userTemp;
  else delete own.TMPDIR;
  return own;
}

/**
 * Gives the qualification its own copy of what the release made.
 *
 * Each file arrives under another name and is renamed into place, so the
 * directory never holds half a package under a package's name. `cp -c` asks
 * the volume for a clone and copies where it cannot make one.
 *
 * @param {{from: string, as: string}[]} files  `as` is relative to `into`
 * @param {string} into
 */
export async function takePackages(files, into) {
  for (const { from, as } of files) {
    const target = path.join(into, as);
    const partial = `${target}.partial`;
    await mkdir(path.dirname(target), { recursive: true });
    await rm(partial, { force: true });
    try {
      await exec('cp', ['-c', from, partial]);
      await rename(partial, target);
    } finally {
      await rm(partial, { force: true });
    }
  }
}

/**
 * The beta environment a walk reads: the runner checkout's, or the main
 * checkout's -- the two places the release's own copy was made from.
 *
 * @param {string} home
 * @returns {Promise<string | null>}
 */
async function betaEnvironmentOf(home) {
  for (const root of [home, await mainCheckout(home).catch(() => null)]) {
    if (root && existsSync(path.join(root, '.env.beta'))) return path.join(root, '.env.beta');
  }
  return null;
}

const messageOf = error => (error instanceof Error ? error.message : String(error));

/**
 * Opens the lane for one worker.
 *
 * `start` never throws and never waits for the walk: it resolves once the walk
 * was started (or it is known why none was), with what was journalled.
 *
 * @param {object} options
 * @param {string} options.checkout  the release's checkout: where the build is read from
 * @param {NodeJS.ProcessEnv} options.env
 * @param {string} options.sourceSha
 * @param {string} options.version
 * @param {string} options.runnerRoot
 * @param {{policy?: string, reason?: string} | null} options.decision  what start froze for the updater
 * @param {boolean} [options.allowRemote]  a run kept on this machine starts nothing on GitHub
 * @param {string} [options.ref]  the branch GitHub takes the qualification's workflows and harness from
 *   (default: `SOTY_QUALIFICATION_REF`, else `release/<version>`)
 * @param {((ref: string, home: string) => Promise<string[]>) | null} [options.harnessOn]
 *   which harness files that branch holds; when given, a branch without them starts no walk
 * @param {string} [options.home]  the checkout the walks run from
 * @param {(home: string) => Promise<string | null>} [options.betaEnvironment]
 * @param {() => string | null} [options.temporaryFolder]  the user's own, for the walk
 * @param {{append: (type: string, payload: object) => Promise<unknown>} | null} [options.journal]
 * @param {typeof spawn} [options.spawnProcess]
 */
export function openQualificationLane({
  checkout,
  env,
  sourceSha,
  version,
  runnerRoot,
  decision,
  allowRemote = true,
  ref = qualificationRef({ env, version }),
  harnessOn = null,
  home = RUNNER_CHECKOUT,
  betaEnvironment = betaEnvironmentOf,
  temporaryFolder = userTemporaryFolder,
  journal = null,
  spawnProcess = spawn
}) {
  const paths = qualificationPaths({ runnerRoot, checkout, sourceSha });
  /** The walk this worker started last. @type {{run: string, pid: number, stateFile: string, root: string} | null} */
  let current = null;
  /** Said once: why this release starts no qualification. */
  let declined = false;

  const say = async (type, payload) => {
    try {
      await journal?.append(type, payload);
    } catch {
      // A journal that cannot be written is not a reason to stop a release either.
    }
  };

  /** Why no walk is started for this release, or null when one should be. */
  const reasonNot = () => {
    if (decision?.policy !== DEFERRED) return 'not-deferred';
    if (!allowRemote) return 'remote-disallowed';
    // A runner from before the command existed has nothing to run.
    if (!existsSync(path.join(home, QUALIFICATION_SCRIPT))) return 'no-command';
    return null;
  };

  return {
    paths,

    /**
     * @param {'initial' | 'packages'} which
     * @param {{files?: {from: string, as: string}[]}} [given]  the packages and the manifest, for the second walk
     * @returns {Promise<{started: true, pid: number} | {started: false, reason: string}>}
     */
    async start(which, { files = [] } = {}) {
      const reason = reasonNot();
      if (reason) {
        // A release that does not plan the updater says nothing at all; one that
        // does, and still starts nothing, says why -- once.
        if (reason !== 'not-deferred' && !declined) {
          declined = true;
          await say('qualification_skipped', { run: which, reason });
        }
        return { started: false, reason };
      }
      if (harnessOn) {
        // A branch that cannot be read (no network) is not proof it lacks the harness: the
        // walk goes on and says what it finds. One that is read and lacks it is refused here,
        // with the way to mend it, instead of failing the hosted jobs after the builds.
        const present = await harnessOn(ref, home).catch(() => null);
        const gap = present ? harnessGap(ref, present) : null;
        if (gap) {
          if (!declined) {
            declined = true;
            await say('qualification_skipped', { run: which, reason: 'harness-missing', ref, ...gap });
          }
          return { started: false, reason: 'harness-missing' };
        }
      }
      try {
        mkdirSync(paths.root, { recursive: true });
        mkdirSync(paths.recordDir, { recursive: true });
        if (which === 'packages') {
          try {
            await takePackages(files, paths.packages);
          } catch (error) {
            throw new Error(`the packages could not be taken: ${messageOf(error)}`, {
              cause: error
            });
          }
        }
        const log = path.join(paths.root, `walk-${which}.log`);
        const out = openSync(log, 'a');
        let child;
        try {
          child = spawnProcess(
            process.execPath,
            qualificationArguments({
              which,
              sourceSha,
              version,
              buildId: releaseBuildId(checkout, version),
              ref,
              root: paths.root,
              recordDir: paths.recordDir,
              envFile: await betaEnvironment(home),
              packagesDir: paths.packages
            }),
            // Its own group and no pipe to this process: it is to outlive it.
            {
              cwd: home,
              env: walkEnvironment(env, temporaryFolder()),
              detached: true,
              stdio: ['ignore', out, out]
            }
          );
        } finally {
          closeSync(out);
        }
        // Heard before anything else is asked of it. What the system would not
        // start (no more processes, no more files) comes back without a pid and
        // says why a tick later, as an `error` -- and one that nobody hears ends
        // the worker, which is the release.
        /** @type {unknown} */
        let refused = null;
        child.once('error', error => {
          refused = error;
        });
        const pid = child.pid;
        if (!pid) {
          await new Promise(resolve => setImmediate(resolve));
          throw new Error(refused ? messageOf(refused) : 'the command could not be started');
        }
        const startedAt = new Date().toISOString();
        current = { run: which, pid, stateFile: paths.stateFile, root: paths.root };
        // Seen only if this worker is still alive; the state file says it to everybody else.
        child.once('exit', (code, signal) => {
          const exitCode = code ?? (signal === 'SIGTERM' ? 143 : signal === 'SIGINT' ? 130 : null);
          const ended = qualificationOutcome(exitCode);
          void (async () => {
            await say('qualification_finished', {
              run: which,
              exitCode,
              outcome: ended.outcome,
              stateFile: paths.stateFile
            });
            if (ended.attention) await say('attention_needed', failedNote(which, paths.stateFile));
          })();
        });
        child.unref();
        await say('qualification_started', {
          run: which,
          root: paths.root,
          stateFile: paths.stateFile,
          pid,
          startedAt,
          log
        });
        return { started: true, pid };
      } catch (error) {
        const subject = messageOf(error);
        await say('qualification_skipped', { run: which, reason: 'could-not-start', subject });
        await say('attention_needed', failedNote(which, paths.stateFile, subject));
        return { started: false, reason: 'could-not-start' };
      }
    },

    /** The walk this worker started last, for whoever points at a finished run. */
    current: () => current
  };
}

/**
 * Lets the lane ride along a step adapter's `execute`.
 *
 * The first walk starts with the first step that is not the preflight: by then
 * the release has been found able to go, and a run that the preflight refuses
 * has asked no hosted Mac for anything. The second starts when the last step
 * has succeeded. A step's own result is returned untouched.
 *
 * @template {(stepId: any) => Promise<any>} Execute
 * @param {{start: ReturnType<typeof openQualificationLane>['start']}} lane
 * @param {{preflight: string, lastStep: string, files: () => {from: string, as: string}[]}} plan
 * @returns {(execute: Execute) => Execute}
 */
export function qualificationBeside(lane, { preflight, lastStep, files }) {
  let begun = false;
  /**
   * The lane says its own failures and promises not to throw. No step pays if
   * that promise is ever broken: a walk is beside the release, never in it.
   *
   * @param {'initial' | 'packages'} which
   */
  const start = async which => {
    try {
      if (which === 'packages') await lane.start(which, { files: files() });
      else await lane.start(which);
    } catch {
      // Nothing to add: the step's own result is what the release goes by.
    }
  };
  return execute =>
    /** @type {any} */ (
      async stepId => {
        // A run resumed for its last step alone goes straight to the second walk.
        if (!begun && stepId !== preflight && stepId !== lastStep) {
          begun = true;
          await start('initial');
        }
        const result = await execute(stepId);
        if (stepId === lastStep && result?.ok) await start('packages');
        return result;
      }
    );
}

/**
 * The note for the owner. Advisory: the monitor lists it and the run goes on.
 *
 * @param {string} which
 * @param {string} stateFile
 * @param {string} [subject]
 */
function failedNote(which, stateFile, subject) {
  return {
    code: QUALIFICATION_FAILED,
    reason: subject
      ? `Кваліфікацію автооновлення не вдалося запустити: ${subject}`
      : 'Кваліфікація автооновлення зупинилась з помилкою.',
    action: `Реліз іде далі. Причина — у ${stateFile}. Без запису кваліфікації promote відмовить.`,
    stepId: null,
    phase: 2,
    run: which,
    stateFile
  };
}
