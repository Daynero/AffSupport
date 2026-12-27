#!/usr/bin/env node
/**
 * The qualification of one release, from nothing to the record, as one command.
 *
 * A release that plans the native updater (`nativeUpdates: 'qualify'`) ships it
 * to `next` with the qualification deferred, and promote asks for the record.
 * For 1.7.2 that record was eight hours of a person at the release machine.
 * This walks the same road without one:
 *
 *   open      a draft release with the two public build settings   (here)
 *   build     hosted Macs build the five fixture apps, ad hoc      (GitHub)
 *   finish    Developer ID, notarization, descriptors, pre-signing (here, light)
 *   upload    the finished fixtures go to a draft release           (here)
 *   hosted    hosted Macs run the scenarios that need no backend    (GitHub)
 *   local     this Mac runs the ones that need the beta stack       (here)
 *   sweep     this Mac runs whatever a hosted Mac failed to observe (here)
 *   trust     static proofs of the release's own Mac packages       (here)
 *   record    verdicts by rule, sealed, written where promote looks (here)
 *   cleanup   the draft release is deleted                          (here)
 *
 * `hosted` and `local` run side by side; so does `trust`, as soon as the
 * release's packages exist. Every phase is written down in `<root>/state.json`
 * when it ends, and a phase that is done is never done twice: the command can
 * be stopped, or fail, and be given again. A phase that cannot start yet says
 * what it is waiting for instead of failing.
 *
 * It can be killed at any moment. What it asked GitHub for is written down before
 * it waits for the answer, so the next walk finds the same hosted run and does
 * not start a second one; a scenario that was running is run again.
 *
 * How it ends:
 *   0  the record is written
 *   2  nothing failed, and something outside is still missing (the release's
 *      packages): give the command again when it is there
 *   1  a phase failed: give the command again, it goes on from that phase
 *   3  the record was refused: a case did not pass, or waits for its written
 *      review. Repeating changes nothing; a person reads `<root>/state.json`
 *
 *   4  another walk of this qualification is alive: nothing was done, its
 *      state was not touched. (A walk with --local does not get this from a
 *      walk without it: it stops that one and goes on in its place.)
 *   143  it was stopped by a signal: give the command again
 *
 * Two things come from outside, and a walk goes as far as it can without them:
 *   --local           this Mac is free for the local half -- signing the fixtures
 *                     and the scenarios that take the beta agent's port. A release
 *                     gives it once its own heavy steps are over; until then only
 *                     the hosted builds run.
 *   --packages=<dir>  the release's Mac packages, for the trust proofs: each file
 *                     in <dir> or one directory below it (x64/), and the signed
 *                     manifest as <dir>/stable.json or --manifest=<file>.
 *                     With --packages-owned the directory is a copy made for this
 *                     qualification, under its root, and is removed once the proofs
 *                     are written; anywhere else the flag is refused.
 *
 * Whoever watches reads `<root>/state.json`, and only reads it:
 *   updatedAt  written at least every 30 seconds while a walk is alive -- its pulse
 *   walker     { pid, startedAt } of the walk that wrote it last
 *   phases     every phase, in order: status (pending | running | done | failed),
 *              waiting (why a pending phase cannot start), startedAt, endedAt,
 *              expectedSeconds, error
 *   result     null while a walk is alive; { exitCode, at, reason } when it ended.
 *              No result and a pulse older than two minutes is a walk that died.
 *
 * It never touches `next`, production, a tag or a real release. The only thing
 * it publishes is nothing: the draft it creates is deleted by `cleanup`.
 *
 * Usage:
 *   node scripts/qualify/qualify-release.mjs run --sha=<40 hex> --root=<dir> --ref=<branch>
 *        --version=<x.y.z> --build-id=<id> --record-dir=<dir> [--local]
 *        [--packages=<dir> [--packages-owned] [--manifest=<file>]]
 *        [--env=<.env.beta>] [--max-load=<n>] [--only=<phase>,...]
 *        [--builds-workflow=<file>] [--builds-ref=<branch>]
 *        [--scenarios-workflow=<file>] [--scenarios-ref=<branch>]
 *   node scripts/qualify/qualify-release.mjs status --root=<dir>
 */
import { execFile, execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { INTEL_RUN, NEEDS, allRuns, runsFor } from './matrix.mjs';
import { QUALIFY_WORKFLOWS } from './workflows.mjs';

const repo = fileURLToPath(new URL('../..', import.meta.url));
const realSleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export { QUALIFY_WORKFLOWS };

/** What a hosted Mac can give a scenario; everything else needs this Mac. */
export const HOSTED_CAPABILITIES = Object.freeze(['entitlement', 'apple-events']);

/** What decides how a fixture is signed: read from the qualified commit, not this checkout. */
export const SIGNING_SOURCE = Object.freeze([
  'scripts/sign-mac-app.sh',
  'packaging',
  'config/native-updates.json'
]);

/**
 * Each phase, what must be done before it, what it needs from outside, and how long it
 * is expected to take -- for whoever watches, never a limit. `hosted` and `trust` were
 * measured (14.5 and 8 minutes); the rest are estimates until a whole qualification ran.
 */
/** @type {Readonly<Record<string, {after: string[], needs?: 'local' | 'packages', expectedSeconds: number}>>} */
export const PHASES = Object.freeze({
  open: { after: [], expectedSeconds: 30 },
  build: { after: ['open'], expectedSeconds: 1800 },
  finish: { after: ['build'], needs: 'local', expectedSeconds: 1800 },
  upload: { after: ['finish'], expectedSeconds: 600 },
  hosted: { after: ['upload'], expectedSeconds: 900 },
  local: { after: ['finish'], needs: 'local', expectedSeconds: 4500 },
  sweep: { after: ['hosted', 'local'], expectedSeconds: 300 },
  trust: { after: [], needs: 'packages', expectedSeconds: 480 },
  record: { after: ['sweep', 'trust'], expectedSeconds: 60 },
  // Once nothing can ask a hosted Mac again.
  cleanup: { after: ['sweep'], expectedSeconds: 30 }
});

/** What a phase needs from outside, as it is said to whoever waits for it. */
const NEEDED = Object.freeze({
  local: 'this Mac, free of the release (--local)',
  packages: "the release's Mac packages (--packages)"
});

/** Entitlements signed for the scenarios live a day; older than this they are signed again. */
const TOKENS_FRESH_MS = 20 * 3600_000;

/** The runs this Mac takes at once: those a hosted Mac cannot, the Intel one aside. */
export function localRuns() {
  const hosted = new Set(runsFor([...HOSTED_CAPABILITIES]));
  return allRuns().filter(run => !hosted.has(run) && run !== INTEL_RUN);
}

/** Every capability but a real Intel processor: what this Mac is, for the sweep. */
export const LOCAL_CAPABILITIES = Object.freeze(NEEDS.filter(need => need !== 'intel'));

/**
 * Whether a packages directory is this qualification's to remove: only one strictly
 * inside its root. A release's own `release/` never is, whatever flag came with it.
 */
export function ownedPackages(root, packages) {
  if (typeof packages !== 'string' || !packages) return false;
  const inside = path.relative(path.resolve(root), path.resolve(packages));
  return Boolean(inside) && !inside.startsWith('..') && !path.isAbsolute(inside);
}

/**
 * What can start now, and why the rest cannot.
 *
 * @param {Record<string, {status?: string}>} phases the state file's phases
 * @param {{packages: boolean, local?: boolean, only?: string[]}} have what exists outside the state
 * @returns {{start: string[], waiting: Record<string, string>, finished: boolean}}
 */
export function planPhases(phases, have) {
  const done = name => phases[name]?.status === 'done';
  const wanted = name => !have.only?.length || have.only.includes(name);
  const start = [];
  /** @type {Record<string, string>} */
  const waiting = {};
  for (const [name, { after, needs }] of Object.entries(PHASES)) {
    if (done(name) || !wanted(name)) continue;
    const missing = after.filter(other => !done(other));
    if (missing.length) waiting[name] = `after ${missing.join(', ')}`;
    else if (needs && !have[needs]) waiting[name] = NEEDED[needs];
    else start.push(name);
  }
  return {
    start,
    waiting,
    finished: Object.keys(PHASES).filter(wanted).every(done)
  };
}

export function readState(root) {
  try {
    return JSON.parse(readFileSync(path.join(root, 'state.json'), 'utf8'));
  } catch {
    return null;
  }
}

function writeState(root, state) {
  const file = path.join(root, 'state.json');
  writeFileSync(`${file}.partial`, `${JSON.stringify(state, null, 2)}\n`);
  renameSync(`${file}.partial`, file);
}

/** Whether a process of that number is a walk of a qualification, not something that took the number since. */
function realWalkerAlive(pid) {
  try {
    return execFileSync('/bin/ps', ['-p', String(pid), '-o', 'command='], {
      encoding: 'utf8'
    }).includes('qualify-release.mjs');
  } catch {
    // ps ends with 1 when there is no such process.
    return false;
  }
}

/**
 * Ends a walk and what it started, and waits until it is gone.
 *
 * A number in a lock file is never a reason to signal a process: this looks at the
 * process itself first, whatever its caller believes, and leaves alone anything that is
 * not a walk of a qualification.
 */
async function realStopWalker(pid) {
  const alive = realWalkerAlive;
  if (!alive(pid)) return;
  const signal = name => {
    try {
      // The walk and its children, when it leads a group of its own.
      process.kill(-pid, name);
    } catch {
      try {
        process.kill(pid, name);
      } catch {
        // Gone already.
      }
    }
  };
  signal('SIGTERM');
  for (let tick = 0; tick < 100 && alive(pid); tick += 1) await realSleep(200);
  if (alive(pid)) {
    signal('SIGKILL');
    await realSleep(500);
  }
}

/**
 * One walk of a qualification at a time: a second would ask GitHub and Apple for the
 * same things again. The lock is a directory that appears with its owner already
 * written in it, so it is never seen half made. What a dead walk left is taken over.
 *
 * A walk that brings this Mac (`local`) does not wait behind one that does not: that
 * one can only be waiting for hosted Macs, a walk may be stopped at any moment, and the
 * release that sends the second walk sends no third. Any other second walk is refused.
 *
 * @param {string} root
 * @param {{local?: boolean, alive?: (pid: number) => boolean, stop?: (pid: number) => Promise<void>}} [options]
 * @returns {Promise<() => void>} gives the lock back
 */
export async function takeWalk(
  root,
  { local = false, alive = realWalkerAlive, stop = realStopWalker } = {}
) {
  const lock = path.join(root, 'walk.lock');
  const mine = `${lock}.${process.pid}`;
  rmSync(mine, { recursive: true, force: true });
  mkdirSync(mine);
  writeFileSync(path.join(mine, 'pid'), `${process.pid}\n`);
  if (local) writeFileSync(path.join(mine, 'local'), '');
  try {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        renameSync(mine, lock);
        return () => {
          if (walkHolder(root) === process.pid) rmSync(lock, { recursive: true, force: true });
        };
      } catch (error) {
        const code = /** @type {NodeJS.ErrnoException} */ (error).code ?? '';
        // Windows says EPERM where macOS says that a directory already has this name.
        const taken =
          ['ENOTEMPTY', 'EEXIST'].includes(code) || (code === 'EPERM' && existsSync(lock));
        if (!taken) throw error;
        const holder = walkHolder(root);
        if (holder !== null && holder !== process.pid && alive(holder)) {
          if (!local || existsSync(path.join(lock, 'local')))
            throw new Error(`QUALIFY_RELEASE_ALREADY_WALKING ${holder}`, { cause: error });
          await stop(holder);
        }
        rmSync(lock, { recursive: true, force: true });
      }
    }
    throw new Error('QUALIFY_RELEASE_WALK_LOCK_CONTENDED');
  } finally {
    rmSync(mine, { recursive: true, force: true });
  }
}

/** The process a walk's lock names, or null. */
function walkHolder(root) {
  try {
    const pid = Number(readFileSync(path.join(root, 'walk.lock', 'pid'), 'utf8'));
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

/** Who listens on a port, as a person would look for it; null when nobody can be named. */
function realPortHolder(port) {
  try {
    const said = execFileSync('/usr/sbin/lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fpc'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    });
    const pid = /^p(\d+)$/mu.exec(said)?.[1];
    return pid ? `${/^c(.+)$/mu.exec(said)?.[1] ?? 'a process'} (pid ${pid})` : null;
  } catch {
    return null;
  }
}

const realPortBusy = port =>
  new Promise(resolve => {
    const socket = net.connect({ host: '127.0.0.1', port });
    const done = value => {
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(2000, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });

/**
 * The phases themselves. Each is a short composition of a tool that has its own
 * tests; `run` is how a command is started, so that a test can stand in for it.
 */
export function phaseActions({
  options,
  root,
  state,
  run,
  log = console.log,
  sleep = realSleep,
  portBusy = realPortBusy,
  portHolder = realPortHolder,
  save = () => {}
}) {
  const sha = state.sha;
  const node = (script, ...args) => run(process.execPath, [script, ...args], { cwd: repo });
  const gh = (...args) => run('gh', args, { cwd: repo });
  const betaEnv = path.resolve(options.env ?? path.join(repo, '.env.beta'));
  /**
   * The signer, its profiles and the updater pins as the qualified commit holds them.
   * This checkout is the qualification's tooling and need not be that commit: a
   * release's runner works from wherever it was started. What decides how a fixture is
   * signed is therefore taken from the commit itself, once, into the root.
   */
  const signingSource = async () => {
    const source = path.join(root, 'signing-source');
    if (existsSync(source)) return source;
    const git = (...args) => run('git', args, { cwd: repo });
    try {
      await git('cat-file', '-e', `${sha}^{commit}`);
    } catch {
      await git('fetch', '--quiet', 'origin', sha);
    }
    const partial = `${source}.partial`;
    const tar = `${source}.tar`;
    rmSync(partial, { recursive: true, force: true });
    mkdirSync(partial, { recursive: true });
    await git('archive', '--format=tar', `--output=${tar}`, sha, ...SIGNING_SOURCE);
    await run('/usr/bin/tar', ['-xf', tar, '-C', partial], { cwd: repo });
    rmSync(tar, { force: true });
    // The updater's signing tool is unpacked from a pinned archive kept beside where
    // the signer stands: the one this checkout already holds, not a second download.
    const cache = path.join(repo, 'release/.cache');
    if (existsSync(cache)) {
      mkdirSync(path.join(partial, 'release'), { recursive: true });
      symlinkSync(cache, path.join(partial, 'release/.cache'));
    }
    renameSync(partial, source);
    return source;
  };
  const uploadFixtures = () =>
    node(
      'scripts/qualify/fixtures-release.mjs',
      'create',
      `--root=${root}`,
      `--run=${state.phases.open.tag.slice('qualify-fixtures-'.length)}`
    );

  /**
   * The entitlements the scenarios present were signed when the fixtures were finished,
   * and live a day. A qualification taken up later than that signs them again, once a
   * walk -- otherwise every scenario that asks for work would be refused, and would look
   * like a fault of the product.
   *
   * @returns {Promise<boolean>} whether they were signed again
   */
  let signing = null;
  const freshTokens = () =>
    (signing ??= (async () => {
      const signedAt = Date.parse(state.tokensSignedAt ?? state.phases.finish?.endedAt ?? '');
      if (Date.now() - signedAt < TOKENS_FRESH_MS) return false;
      log('the scenario entitlements are a day old; signing them again');
      await node(
        'scripts/qualify/presign.mjs',
        `--root=${root}`,
        `--entitlement-key=${
          process.env.SOTY_BETA_ENTITLEMENT_KEY ??
          path.join(path.dirname(betaEnv), 'config/keys/beta-agent-entitlement.private.pem')
        }`
      );
      state.tokensSignedAt = new Date().toISOString();
      save();
      return true;
    })());
  const evidence = path.join(root, 'evidence');

  /**
   * The hosted run of a phase: found by its name, never guessed, and asked for once.
   * The moment of asking is written down first, so a walk that was killed between
   * asking and finding looks for that run before it asks again.
   */
  async function dispatch(phase, workflow, ref, title, flags) {
    if (phase.runId) return phase.runId;
    const find = async () => {
      const runs = JSON.parse(
        await gh(
          'run',
          'list',
          `--workflow=${workflow}`,
          '--event=workflow_dispatch',
          '--limit=20',
          '--json=databaseId,createdAt,displayTitle'
        )
      );
      return runs
        .filter(
          entry =>
            entry.displayTitle === title && Date.parse(entry.createdAt) >= phase.askedAt - 60_000
        )
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0];
    };
    let found = phase.askedAt ? await find() : null;
    if (!found) {
      phase.askedAt = Date.now();
      save();
      await gh('workflow', 'run', workflow, '--ref', ref, ...flags);
    }
    for (let attempt = 0; attempt < 30 && !found; attempt += 1) {
      await sleep(attempt ? 10_000 : 5000);
      found = await find();
    }
    if (!found) throw new Error(`QUALIFY_RELEASE_RUN_NOT_FOUND ${title}`);
    phase.runId = String(found.databaseId);
    save();
    return phase.runId;
  }

  /** A hosted run's artifacts, whole or not at all: a download that broke off is not kept. */
  async function download(runId, directory) {
    if (existsSync(directory)) return;
    const partial = `${directory}.partial`;
    rmSync(partial, { recursive: true, force: true });
    await gh('run', 'download', runId, '--dir', partial);
    renameSync(partial, directory);
  }

  /** Waits for a hosted run to end; its conclusion is returned, never assumed. */
  async function conclusion(runId, limitMs = 90 * 60_000) {
    const started = Date.now();
    while (Date.now() - started < limitMs) {
      const view = JSON.parse(await gh('run', 'view', runId, '--json=status,conclusion'));
      if (view.status === 'completed') return view.conclusion;
      await sleep(30_000);
    }
    throw new Error(`QUALIFY_RELEASE_RUN_TIMED_OUT ${runId}`);
  }

  return {
    async open(phase) {
      // Named before it is made: a walk killed in between makes this draft, not another.
      phase.tag ??= `qualify-fixtures-${sha.slice(0, 8)}-${Date.now().toString(36)}`;
      save();
      await node(
        'scripts/qualify/fixtures-release.mjs',
        'open',
        `--run=${phase.tag.slice('qualify-fixtures-'.length)}`,
        `--env=${betaEnv}`
      );
    },

    async build(phase) {
      await dispatch(
        phase,
        options['builds-workflow'] ?? QUALIFY_WORKFLOWS.builds,
        options['builds-ref'] ?? options.ref,
        `qualify fixtures ${sha}`,
        ['-f', `source_sha=${sha}`, '-f', `fixtures=${state.phases.open.tag}`]
      );
      const result = await conclusion(phase.runId);
      if (result !== 'success') {
        // That run is over and gave nothing: the next walk asks for a new one.
        phase.failedRuns = [...(phase.failedRuns ?? []), phase.runId];
        delete phase.runId;
        delete phase.askedAt;
        throw new Error(`QUALIFY_RELEASE_BUILDS_${String(result).toUpperCase()}`);
      }
      await download(phase.runId, path.join(root, 'incoming-fixtures'));
    },

    async finish() {
      await run(
        '/bin/zsh',
        [
          'scripts/qualify/finish-fixtures.sh',
          path.join(root, 'incoming-fixtures'),
          root,
          betaEnv,
          await signingSource()
        ],
        { cwd: repo }
      );
    },

    async upload() {
      await freshTokens();
      await uploadFixtures();
    },

    async hosted(phase) {
      const tag = state.phases.open.tag;
      // Signed again after the upload: the hosted Macs must be given the new ones.
      if (!phase.runId && (await freshTokens())) await uploadFixtures();
      await dispatch(
        phase,
        options['scenarios-workflow'] ?? QUALIFY_WORKFLOWS.scenarios,
        options['scenarios-ref'] ?? options.ref,
        `qualify ${tag}`,
        ['-f', `fixtures=${tag}`, '-f', `source_sha=${sha}`]
      );
      // A run that could not start one scenario ends red and still holds the others'
      // evidence: what it observed is collected whatever it concluded, and `sweep`
      // observes the rest here.
      phase.conclusion = await conclusion(phase.runId);
      const incoming = path.join(root, `incoming-evidence-${phase.runId}`);
      try {
        await download(phase.runId, incoming);
      } catch (error) {
        if (phase.conclusion === 'success') throw error;
        // It ended badly and left nothing to read: the next walk asks for a new one.
        phase.failedRuns = [...(phase.failedRuns ?? []), phase.runId];
        delete phase.runId;
        delete phase.askedAt;
        throw new Error(`QUALIFY_RELEASE_SCENARIOS_${String(phase.conclusion).toUpperCase()}`, {
          cause: error
        });
      }
      phase.collected = JSON.parse(
        await node(
          'scripts/qualify/qualify.mjs',
          'collect',
          `--from=${incoming}`,
          `--evidence=${evidence}`,
          `--origin=GitHub hosted run ${phase.runId}`
        )
      ).taken.length;
    },

    async local(phase) {
      // The fixture app is a beta app: it takes the packaged beta's port. A release's own
      // beta steps hold it for a while; this waits its turn instead of failing.
      for (let waited = 0; await portBusy(43140); waited += 1) {
        if (waited >= 120) throw new Error('QUALIFY_RELEASE_BETA_PORT_NEVER_FREE');
        if (waited % 10 === 0) log('local: the beta agent port is in use; waiting for it');
        // Never ended from here: whoever listens there is somebody else's, and is named.
        phase.waiting = `the beta agent port (43140), held by ${portHolder(43140) ?? 'a process'}`;
        save();
        await sleep(60_000);
      }
      delete phase.waiting;
      await freshTokens();
      const only = [...new Set(localRuns().map(entry => entry.case))].join(',');
      await node(
        'scripts/qualify/qualify.mjs',
        'run',
        `--root=${root}`,
        `--sha=${sha}`,
        `--capabilities=${LOCAL_CAPABILITIES.join(',')}`,
        `--only=${only}`,
        `--max-load=${options['max-load'] ?? 6}`
      );
    },

    async sweep() {
      await freshTokens();
      // Runs that already have evidence are skipped, so this is only what is missing.
      await node(
        'scripts/qualify/qualify.mjs',
        'run',
        `--root=${root}`,
        `--sha=${sha}`,
        `--capabilities=${LOCAL_CAPABILITIES.join(',')}`,
        `--max-load=${options['max-load'] ?? 6}`
      );
    },

    async trust(phase) {
      const packages = path.resolve(options.packages);
      const owned = Boolean(options['packages-owned']);
      // A walk that was stopped between the proofs and the note that they are written
      // finds its own copy already removed: the proofs are there, and that is the phase.
      if (owned && !existsSync(packages) && existsSync(path.join(evidence, 'trust/trust.json'))) {
        phase.packages = 'removed';
        return;
      }
      await node(
        'scripts/qualify/qualify.mjs',
        'trust',
        `--packages=${packages}`,
        `--evidence=${evidence}`,
        ...(typeof options.manifest === 'string'
          ? [`--manifest=${path.resolve(options.manifest)}`]
          : [])
      );
      if (!owned) return;
      // Three quarters of a gigabyte nothing reads again, on a disk that has no room for
      // it. A copy that will not go is said, not a reason to call the proofs unwritten.
      try {
        rmSync(packages, { recursive: true });
        phase.packages = 'removed';
      } catch (error) {
        phase.packages = `kept: ${error instanceof Error ? error.message : String(error)}`;
      }
    },

    async record(phase) {
      const out = path.join(
        path.resolve(options['record-dir']),
        `qualification-${sha.slice(0, 8)}.json`
      );
      mkdirSync(path.dirname(out), { recursive: true });
      // A record that is refused is an answer, not a crash: it names the cases, and
      // the phase stays open for the review or the rerun they need. Asked to report, the
      // command says what it refuses and why; it writes a record only when it accepts one.
      const said = await node(
        'scripts/qualify/qualify.mjs',
        'record',
        `--evidence=${evidence}`,
        `--sha=${sha}`,
        `--out=${out}`,
        `--version=${options.version}`,
        `--build-id=${options['build-id']}`,
        '--allow-incomplete'
      ).catch(error => error.stdout ?? '');
      const report = JSON.parse(said || '{}');
      phase.report = {
        accepted: report.accepted === true,
        notPassed: report.notPassed ?? [],
        refusal: report.refusal ?? null,
        trustOfAnotherSource: report.trustOfAnotherSource ?? [],
        p95ReadyMs: report.p95ReadyMs ?? null,
        intelEvidence: report.intelEvidence ?? null
      };
      if (!phase.report.accepted)
        throw new Error(
          `QUALIFY_RELEASE_RECORD_REFUSED ${phase.report.refusal ?? ''} ${phase.report.notPassed.join(',')}`.trim()
        );
      phase.record = out;
    },

    async cleanup(phase) {
      await node(
        'scripts/qualify/fixtures-release.mjs',
        'delete',
        `--tag=${state.phases.open.tag}`
      );
      // The app the runs were made with has to live on the internal disk: 0.4 GB of a disk
      // that ran full under this very walk on 08.12.2026. A copy that will not go is said,
      // and is no reason to call the qualification unfinished.
      try {
        const said = await node('scripts/qualify/qualify.mjs', 'tidy', `--root=${root}`);
        phase.runCopy = JSON.parse(said || '{}').runCopy ?? 'unknown';
      } catch (error) {
        phase.runCopy = `kept: ${error instanceof Error ? error.message : String(error)}`;
      }
    }
  };
}

/** Why a walk ended as it did, in one line. */
function reason(outcome) {
  const { phases } = outcome.state;
  if (outcome.finished)
    return phases.record?.status === 'done'
      ? `record written: ${phases.record.record}`
      : 'the phases asked for are done';
  if (outcome.failed.length)
    return outcome.failed.map(name => `${name}: ${phases[name].error}`).join('; ');
  return Object.entries(outcome.waiting)
    .map(([name, why]) => `${name} waits for ${why}`)
    .join('; ');
}

/**
 * Starts every phase that can start, side by side, until none can.
 *
 * @param {{
 *   options: Record<string, any>,
 *   root: string,
 *   run: any,
 *   log?: any,
 *   sleep?: any,
 *   portBusy?: any,
 *   portHolder?: any,
 *   pulseMs?: number,
 *   walkerAlive?: any,
 *   stopWalker?: any
 * }} stand the real commands or a test's stand-ins; `pulseMs` is how often the state is
 *   rewritten while nothing happens
 */
export async function runQualification({
  options,
  root,
  run,
  log = console.log,
  sleep,
  portBusy,
  portHolder,
  pulseMs = 30_000,
  walkerAlive,
  stopWalker
}) {
  if (!/^[a-f0-9]{40}$/u.test(options.sha ?? '')) throw new Error('QUALIFY_SHA_REQUIRED');
  for (const name of ['ref', 'version', 'build-id', 'record-dir'])
    if (typeof options[name] !== 'string' || !options[name])
      throw new Error(`QUALIFY_RELEASE_${name.toUpperCase().replace('-', '_')}_REQUIRED`);
  if (options['packages-owned'] && !ownedPackages(root, options.packages))
    throw new Error('QUALIFY_RELEASE_PACKAGES_NOT_UNDER_ROOT');
  mkdirSync(root, { recursive: true });
  // Before the state is read: what a living walk wrote is not this walk's to change.
  const giveBack = await takeWalk(root, {
    local: Boolean(options.local),
    alive: walkerAlive,
    stop: stopWalker
  });
  try {
    return await walk({ options, root, run, log, sleep, portBusy, portHolder, pulseMs });
  } finally {
    giveBack();
  }
}

async function walk({ options, root, run, log, sleep, portBusy, portHolder, pulseMs }) {
  const state = readState(root) ?? { schemaVersion: 1, sha: options.sha, phases: {} };
  if (state.sha !== options.sha) throw new Error('QUALIFY_RELEASE_ROOT_OF_ANOTHER_SOURCE');
  const only = typeof options.only === 'string' ? options.only.split(',') : [];
  const have = { packages: Boolean(options.packages), local: Boolean(options.local), only };
  // Every phase is in the file from the first moment, in the order of the table.
  state.phases = Object.fromEntries(
    Object.entries(PHASES).map(([name, { expectedSeconds }]) => [
      name,
      Object.assign(state.phases[name] ?? { status: 'pending' }, { expectedSeconds })
    ])
  );
  state.walker = { pid: process.pid, startedAt: new Date().toISOString() };
  state.result = null;
  const save = () => {
    const { waiting } = planPhases(state.phases, have);
    for (const [name, phase] of Object.entries(state.phases)) {
      if (phase.status === 'running') continue;
      if (phase.status !== 'done' && waiting[name]) phase.waiting = waiting[name];
      else delete phase.waiting;
    }
    state.updatedAt = new Date().toISOString();
    writeState(root, state);
  };
  const actions = phaseActions({
    options,
    root,
    state,
    run,
    log,
    sleep,
    portBusy,
    portHolder,
    save
  });
  const failed = new Set();
  const running = new Map();
  save();
  const pulse = setInterval(save, pulseMs);
  pulse.unref();
  try {
    for (;;) {
      const plan = planPhases(state.phases, have);
      for (const name of plan.start) {
        if (running.has(name) || failed.has(name)) continue;
        const phase = state.phases[name];
        phase.status = 'running';
        phase.startedAt = new Date().toISOString();
        delete phase.endedAt;
        delete phase.error;
        delete phase.waiting;
        save();
        log(`start ${name}`);
        running.set(
          name,
          actions[name](phase).then(
            () => ({ name, ok: true }),
            error => ({ name, ok: false, error })
          )
        );
      }
      if (!running.size) {
        const outcome = {
          finished: plan.finished,
          failed: [...failed],
          waiting: plan.waiting,
          state
        };
        state.result = {
          exitCode: exitCode(outcome),
          at: new Date().toISOString(),
          reason: reason(outcome)
        };
        save();
        return outcome;
      }
      const ended = await Promise.race(running.values());
      running.delete(ended.name);
      const phase = state.phases[ended.name];
      phase.endedAt = new Date().toISOString();
      if (ended.ok) phase.status = 'done';
      else {
        phase.status = 'failed';
        phase.error = ended.error instanceof Error ? ended.error.message : String(ended.error);
        failed.add(ended.name);
      }
      save();
      log(`${ended.ok ? 'done' : 'FAILED'} ${ended.name}${ended.ok ? '' : ` ${phase.error}`}`);
    }
  } finally {
    clearInterval(pulse);
  }
}

/** How a walk ends, for whoever started it (see the top of this file). */
export function exitCode(result) {
  if (result.finished) return 0;
  if (!result.failed.length) return 2;
  // A refused record is a verdict, not a fault: only when nothing else failed with it.
  const refused =
    result.failed.length === 1 &&
    result.failed[0] === 'record' &&
    result.state.phases.record?.report?.accepted === false;
  return refused ? 3 : 1;
}

/** A person's view of a qualification: one line a phase. */
export function describeState(state, have = { packages: false }) {
  if (!state) return ['no qualification has started here'];
  const plan = planPhases(state.phases, have);
  return Object.keys(PHASES).map(name => {
    const phase = state.phases[name];
    const said =
      phase?.status === 'done'
        ? 'done'
        : phase?.status === 'failed'
          ? `FAILED ${phase.error}`
          : phase?.status === 'running'
            ? state.result
              ? 'stopped while running'
              : 'running'
            : plan.waiting[name]
              ? `waiting: ${plan.waiting[name]}`
              : 'can start';
    return `${name.padEnd(8)} ${said}`;
  });
}

const exec = promisify(execFile);
/** Runs a command; what it printed is the answer, and comes back with a failure too. */
async function command(file, args, { cwd }) {
  const { stdout } = await exec(file, args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024
  });
  return stdout;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [action, ...rest] = process.argv.slice(2);
  const options = {};
  for (const value of rest) {
    const match = /^--([a-z-]+)(?:=(.*))?$/su.exec(value);
    if (!match) throw new Error(`QUALIFY_ARGUMENT ${value}`);
    options[match[1]] = match[2] ?? true;
  }
  if (typeof options.root !== 'string') throw new Error('QUALIFY_ROOT_REQUIRED');
  const root = path.resolve(options.root);
  const have = { packages: Boolean(options.packages), local: Boolean(options.local) };
  if (action === 'status') {
    console.log(describeState(readState(root), have).join('\n'));
  } else if (action === 'run') {
    // Stopped from outside: say so where the watcher reads, and leave the rest as it is.
    for (const signal of ['SIGTERM', 'SIGINT'])
      process.once(signal, () => {
        const state = readState(root);
        if (state && state.walker?.pid === process.pid && !state.result) {
          const at = new Date().toISOString();
          state.result = { exitCode: 143, at, reason: `stopped by ${signal}` };
          state.updatedAt = at;
          writeState(root, state);
        }
        if (walkHolder(root) === process.pid)
          rmSync(path.join(root, 'walk.lock'), { recursive: true, force: true });
        process.exit(143);
      });
    try {
      const result = await runQualification({ options, root, run: command });
      console.log(describeState(result.state, have).join('\n'));
      process.exitCode = exitCode(result);
    } catch (error) {
      const said = error instanceof Error ? error.message : String(error);
      if (!said.startsWith('QUALIFY_RELEASE_ALREADY_WALKING')) throw error;
      // Not this walk's qualification to speak for: the living one's state says how it goes.
      console.error(said);
      process.exitCode = 4;
    }
  } else throw new Error('QUALIFY_COMMAND (run | status)');
}
