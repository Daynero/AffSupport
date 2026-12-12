/**
 * One qualification run, start to evidence.
 *
 * Installs the exact archive of a fixture build as the owned run copy, starts
 * the loopback fixture with the run's descriptors and fault, optionally the page
 * witness, runs the capture, and keeps what the product itself wrote -- native
 * receipts, the workload receipt, the agent's journal -- beside the capture's
 * record. It observes; it never calls a run passed (scripts/qualify/verdicts.mjs
 * does that, later, from the files).
 *
 * It owns exactly one thing on the machine: the bundle under `<run root>/run`
 * and the processes running from inside it. It refuses to start while anything
 * else listens on the beta port, and it never signals a process it did not
 * find inside that bundle.
 */
import { execFile, execFileSync, spawn } from 'node:child_process';
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { readBetaUpdateProfile } from '../lib/native-update-profile.mjs';
import { CLAIM_AGAIN, CLAIM_RUNNING } from './claimed-work.mjs';

const exec = promisify(execFile);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const AGENT_PORT = 43140;
const FIXTURE_PORT = 43141;
const APP_NAME = 'Soty Beta.app';
const FAULTS = fileURLToPath(new URL('./faults', import.meta.url));

/**
 * Where a qualification keeps its things; every path of a run comes from here.
 *
 * @param {{root: string, runRoot?: string, evidence?: string}} where
 */
export function qualifyContext({
  root,
  runRoot = path.join(os.homedir(), 'SotyQualification'),
  evidence
}) {
  return {
    repo: fileURLToPath(new URL('../..', import.meta.url)),
    builds: path.join(root, 'builds'),
    media: path.join(root, 'media'),
    evidence: evidence ?? path.join(root, 'evidence'),
    runRoot,
    app: path.join(runRoot, 'run', APP_NAME),
    state: path.join(runRoot, 'state'),
    movies: path.join(os.homedir(), 'Movies', 'Soty Qualification'),
    // Present only where the keys are not: manifests and entitlements signed on the release
    // machine and carried here as files (scripts/qualify/presign.mjs).
    manifests: path.join(root, 'builds', 'manifests'),
    tokens: path.join(root, 'builds', 'tokens')
  };
}

const portBusy = port =>
  new Promise(resolve => {
    const socket = net.connect({ host: '127.0.0.1', port });
    const done = busy => {
      socket.destroy();
      resolve(busy);
    };
    socket.setTimeout(1500, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });

/** Processes running from inside the owned bundle: `[pid, command]`. */
/** @returns {Array<[number, string]>} */
function owned(app) {
  return execFileSync('/bin/ps', ['-axo', 'pid=,comm='], { encoding: 'utf8' })
    .split('\n')
    .flatMap(line => {
      const match = /^\s*(\d+)\s+(.+)$/u.exec(line);
      return match && match[2].startsWith(`${app}/Contents/`)
        ? [/** @type {[number, string]} */ ([Number(match[1]), match[2]])]
        : [];
    });
}

/** A run was observed when its capture ended, whatever it then said. */
function observed(directory) {
  try {
    return /^capture exit=/mu.test(readFileSync(path.join(directory, 'run.txt'), 'utf8'));
  } catch {
    return false;
  }
}

/** Keeps what an attempt left, out of the way of the run that replaces it. */
function setAside(evidence, run) {
  const directory = path.join(evidence, run.case, run.run);
  const aside = path.join(evidence, '_interrupted', run.case, `${run.run}-${Date.now()}`);
  mkdirSync(path.dirname(aside), { recursive: true });
  renameSync(directory, aside);
  return `${run.case}/${run.run}`;
}

/**
 * Before a walk: what an earlier walk started and never observed is set aside, so that
 * it runs again -- a stand that was killed, or a run that could not start, is not an
 * observation. A case whose runs continue one another is redone whole: the second half
 * means nothing on a state the first half did not leave.
 *
 * @returns {string[]} the runs set aside
 */
export function setAsideUnobserved(runs, evidence) {
  const cases = new Map();
  for (const run of runs) cases.set(run.case, [...(cases.get(run.case) ?? []), run]);
  const moved = [];
  for (const group of cases.values()) {
    const there = group.filter(run => existsSync(path.join(evidence, run.case, run.run)));
    const unobserved = run => !observed(path.join(evidence, run.case, run.run));
    const chain = group.some(run => run.continues) && group.some(unobserved);
    for (const run of chain ? there : there.filter(unobserved)) moved.push(setAside(evidence, run));
  }
  return moved;
}

/** The one archive and descriptor of a fixture build, by role. */
export function fixtureBuild(builds, role, arch) {
  const directory =
    role === 'FORGED'
      ? path.join(builds, 'forged')
      : role === 'XB'
        ? path.join(builds, 'x64', 'B')
        : path.join(builds, arch, role);
  let names;
  try {
    names = readdirSync(directory);
  } catch {
    throw new Error(`QUALIFY_BUILD_MISSING ${role} (${directory})`);
  }
  const descriptors = names.filter(name => name.endsWith('.zip.native-update.json'));
  if (descriptors.length !== 1) throw new Error(`QUALIFY_BUILD_AMBIGUOUS ${role} (${directory})`);
  const descriptor = path.join(directory, descriptors[0]);
  return { descriptor, archive: descriptor.slice(0, -'.native-update.json'.length) };
}

/**
 * Makes the fixture build the owned run copy. Refuses while the beta port is
 * taken or the previous copy still runs: replacing a running bundle is exactly
 * what the product under test must never see from its test.
 */
export async function install(context, archive, { reset }) {
  if (await portBusy(AGENT_PORT)) throw new Error('QUALIFY_BETA_PORT_BUSY');
  if (owned(context.app).some(([, command]) => !command.includes('/PlugIns/')))
    throw new Error('QUALIFY_RUN_COPY_STILL_RUNNING');
  mkdirSync(path.dirname(context.app), { recursive: true });
  // A run that made the bundle immutable and died before undoing it.
  if (existsSync(context.app))
    execFileSync('/usr/bin/chflags', ['-R', 'nouchg', context.app], { stdio: 'ignore' });
  rmSync(context.app, { recursive: true, force: true });
  execFileSync('/usr/bin/ditto', ['-x', '-k', archive, path.dirname(context.app)]);
  const profile = await readBetaUpdateProfile(context.app, { required: true });
  if (!profile) throw new Error('QUALIFY_FIXTURE_WITHOUT_PROFILE');
  const support = path.join(
    os.homedir(),
    'Library/Application Support',
    profile.supportDirectoryName
  );
  if (reset) rmSync(path.join(support, 'Updates'), { recursive: true, force: true });
  const release = JSON.parse(
    readFileSync(path.join(context.app, 'Contents/Resources/release.json'), 'utf8')
  );
  return { support, release };
}

/** An ordinary quit of the owned copy; whatever still runs from it afterwards is ended. */
export async function quit(context) {
  /** @type {{asked: boolean, forced: string[]}} */
  const report = { asked: false, forced: [] };
  if (owned(context.app).length) {
    report.asked = true;
    await exec('/usr/bin/osascript', ['-e', `tell application "${context.app}" to quit`], {
      timeout: 15_000
    }).catch(() => {});
  }
  // By the clock, not by the count: on a machine that has stopped answering, sixty
  // listings of its processes are not thirty seconds.
  for (const until = Date.now() + 30_000; Date.now() < until && owned(context.app).length;)
    await sleep(500);
  for (const [pid, command] of owned(context.app)) {
    try {
      process.kill(pid, 'SIGKILL');
      report.forced.push(path.basename(command));
    } catch {
      // Gone between the listing and the signal.
    }
  }
  for (let tick = 0; tick < 20 && (await portBusy(AGENT_PORT)); tick++) await sleep(500);
  return { ...report, portFree: !(await portBusy(AGENT_PORT)) };
}

/** One owner of the beta host on this machine at a time. */
async function hostLock(context, waitMs = 60 * 60_000) {
  const lock = path.join(context.state, '.host.lock');
  mkdirSync(context.state, { recursive: true });
  const started = Date.now();
  for (;;) {
    try {
      mkdirSync(lock);
      writeFileSync(path.join(lock, 'pid'), String(process.pid));
      return () => rmSync(lock, { recursive: true, force: true });
    } catch {
      let holder = NaN;
      try {
        holder = Number(readFileSync(path.join(lock, 'pid'), 'utf8'));
      } catch {
        // Being written.
      }
      let alive = false;
      if (Number.isInteger(holder)) {
        try {
          process.kill(holder, 0);
          alive = true;
        } catch {
          alive = false;
        }
      }
      if (!alive && Date.now() - started > 3000) rmSync(lock, { recursive: true, force: true });
      else if (Date.now() - started > waitMs) throw new Error('QUALIFY_HOST_LOCK_TIMEOUT');
      await sleep(alive ? 5000 : 500);
    }
  }
}

/**
 * Removes the copy of the app the runs were made with, and the update the last run left
 * downloaded beside its state. Both have to live on the internal disk, and nothing reads
 * them once the last run is over: every run installs its own copy and starts from no
 * update at all. A run that is going on keeps the host, and the copy with it.
 */
export async function removeRunCopy(context) {
  const unlock = await hostLock(context, 60_000);
  try {
    await quit(context);
    if (!existsSync(context.app)) return false;
    // Only the app says which folder is its own; read before the app goes.
    const profile = await readBetaUpdateProfile(context.app, { required: true }).catch(() => null);
    if (profile)
      rmSync(
        path.join(
          os.homedir(),
          'Library/Application Support',
          profile.supportDirectoryName,
          'Updates'
        ),
        { recursive: true, force: true }
      );
    // A run that made the bundle immutable and died before undoing it.
    execFileSync('/usr/bin/chflags', ['-R', 'nouchg', context.app], { stdio: 'ignore' });
    rmSync(path.dirname(context.app), { recursive: true, force: true });
    return true;
  } finally {
    unlock();
  }
}

const HOOKS = {
  /**
   * A computer that is nobody's worker yet. The app keeps its background-work state in
   * its support directory, and a run leaves it there: the second run of 08.12.2026 found
   * the work of the first one turned off and still being retired, and no page could make
   * the computer a worker again. Like the update's own state, it starts empty.
   */
  'fresh-worker': {
    before(context, { support }) {
      rmSync(path.join(support, 'Recovery'), { recursive: true, force: true });
    }
  },
  /** The stitcher takes a file by its place on this Mac, as a Finder drop gives it. */
  'stitch-input': {
    before(context) {
      mkdirSync(context.movies, { recursive: true });
      const target = path.join(context.movies, 'stitch-input.mp4');
      if (!existsSync(target)) cpSync(path.join(context.media, 'compress-input.mp4'), target);
    }
  },
  /** The update directory on a volume too small to hold the candidate. */
  'small-volume': {
    before(context, { support }) {
      const image = path.join(context.media, 'small-volume.sparseimage');
      const mount = path.join(context.runRoot, 'small');
      if (!existsSync(image))
        execFileSync(
          '/usr/bin/hdiutil',
          [
            'create',
            '-size',
            '10m',
            '-type',
            'SPARSE',
            '-fs',
            'HFS+',
            '-volname',
            'SotySmall',
            image.slice(0, -'.sparseimage'.length)
          ],
          { stdio: 'ignore' }
        );
      mkdirSync(mount, { recursive: true });
      execFileSync('/usr/bin/hdiutil', ['attach', '-nobrowse', '-mountpoint', mount, image], {
        stdio: 'ignore'
      });
      mkdirSync(path.join(mount, 'Updates'), { recursive: true, mode: 0o700 });
      mkdirSync(support, { recursive: true });
      rmSync(path.join(support, 'Updates'), { recursive: true, force: true });
      symlinkSync(path.join(mount, 'Updates'), path.join(support, 'Updates'));
    },
    after(context, { support }) {
      const mount = path.join(context.runRoot, 'small');
      rmSync(path.join(support, 'Updates'), { force: true });
      rmSync(path.join(mount, 'Updates'), { recursive: true, force: true });
      try {
        execFileSync('/usr/bin/hdiutil', ['detach', mount, '-force'], { stdio: 'ignore' });
      } catch {
        // Never attached.
      }
    }
  }
};

/** What a run leaves in the user's folders is the stand's own media, never evidence. */
function removeOutputs(context) {
  const downloads = path.join(os.homedir(), 'Downloads', 'Soty');
  let names = [];
  try {
    names = readdirSync(downloads);
  } catch {
    // No output folder: nothing was produced.
  }
  for (const name of names)
    if (/^(?:compress-input|late-input|transfer-input|landing-input)/u.test(name))
      rmSync(path.join(downloads, name), { recursive: true, force: true });
  rmSync(context.movies, { recursive: true, force: true });
}

export function expandSteps(steps, context) {
  return steps.map(step =>
    step
      .replaceAll('{media}', context.media)
      .replaceAll('{faults}', FAULTS)
      .replaceAll('{movies}', context.movies)
  );
}

async function waitForLine(file, pattern, timeoutMs) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    let text = '';
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      // Not created yet.
    }
    const match = pattern.exec(text);
    if (match) return match[0];
    await sleep(250);
  }
  return null;
}

/**
 * Copies the agent's journal of a run into its evidence, whole.
 *
 * The agent keeps one journal for every run made with it and starts a new file at 1 MiB,
 * keeping the one before. A run that was going when it did has its first records in that
 * earlier file -- for a rule that reads the journal, work that began and never ended, or
 * ended and never began. The earlier file is put in front when it was still written to
 * after the run began; one that was full before the run says nothing of it and is left.
 *
 * @param {string} support the app's support directory
 * @param {string} directory the run's evidence
 * @param {number} began when the run began, in ms
 * @returns {boolean} whether the journal turned over during the run
 */
export function collectJournal(support, directory, began) {
  const journal = path.join(support, 'diagnostics.jsonl');
  if (!existsSync(journal)) return false;
  const earlier = `${journal}.1`;
  const turned = existsSync(earlier) && statSync(earlier).mtimeMs >= began;
  writeFileSync(
    path.join(directory, 'diagnostics.jsonl'),
    Buffer.concat([turned ? readFileSync(earlier) : Buffer.alloc(0), readFileSync(journal)])
  );
  return turned;
}

/**
 * @param {Readonly<Record<string, any>>} run one row of the matrix
 * @param {ReturnType<typeof qualifyContext>} context
 * @returns {Promise<{run: string, skipped?: string, captureExit?: number, directory: string}>}
 */
export async function runCase(run, context) {
  const name = `${run.case}/${run.run}`;
  const directory = path.join(context.evidence, run.case, run.run);
  if (existsSync(directory)) {
    if (observed(directory)) return { run: name, skipped: 'evidence-exists', directory };
    setAside(context.evidence, run);
  }
  const unlock = await hostLock(context);
  const began = Date.now();
  const note = line => appendFileSync(path.join(directory, 'run.txt'), `${line}\n`);
  let support = null;
  let journalDue = false;
  const hook = run.prepare ? HOOKS[run.prepare] : null;
  const children = [];
  try {
    mkdirSync(directory, { recursive: true });
    note(
      `case=${run.case} run=${run.run} arch=${run.arch} continues=${Boolean(run.continues)} started=${new Date().toISOString()}`
    );
    note(
      `host: ${os.arch()} macOS ${execFileSync('/usr/bin/sw_vers', ['-productVersion'], { encoding: 'utf8' }).trim()} load ${os.loadavg()[0].toFixed(2)}`
    );
    if (run.continues) {
      const profile = await readBetaUpdateProfile(context.app, { required: true });
      if (!profile) throw new Error('QUALIFY_FIXTURE_WITHOUT_PROFILE');
      support = path.join(
        os.homedir(),
        'Library/Application Support',
        profile.supportDirectoryName
      );
    } else {
      const installed = await install(
        context,
        fixtureBuild(context.builds, 'A', run.arch).archive,
        {
          reset: true
        }
      );
      support = installed.support;
      note(
        `installed ${installed.release.buildId} ${installed.release.sourceRevision.slice(0, 8)} ${installed.release.target}`
      );
    }
    for (const file of [...run.collect, '.stop-stub', '.ui-signed-in', CLAIM_RUNNING, CLAIM_AGAIN])
      rmSync(path.join(context.state, file), { force: true });
    if (run.select) writeFileSync(path.join(context.state, '.select'), '0\n');
    hook?.before?.(context, { support });

    const profile = await readBetaUpdateProfile(context.app, { required: true });
    if (!profile) throw new Error('QUALIFY_FIXTURE_WITHOUT_PROFILE');
    const fixtureArgs = [
      'scripts/native-update-fixture.mjs',
      `--port=${FIXTURE_PORT}`,
      `--profile=${profile.profileId}`,
      `--log=${path.join(directory, 'fixture.ndjson')}`,
      `--stop-file=${path.join(directory, '.stop-fixture')}`,
      ...run.descriptors.map(
        role => `--descriptor=${fixtureBuild(context.builds, role, run.arch).descriptor}`
      ),
      ...(run.fault ? [`--fault=${run.fault}`] : []),
      ...(run.select ? [`--select=${path.join(context.state, '.select')}`] : []),
      ...(existsSync(context.manifests) ? [`--manifests=${context.manifests}`] : [])
    ];
    note(`fixture: ${fixtureArgs.slice(1).join(' ')}`);
    const fixtureOut = path.join(directory, 'fixture.out');
    const fixtureLog = openSync(fixtureOut, 'a');
    children.push(
      spawn(process.execPath, fixtureArgs, {
        cwd: context.repo,
        stdio: ['ignore', fixtureLog, fixtureLog]
      })
    );
    if (!(await waitForLine(fixtureOut, /serving/u, 60_000)))
      throw new Error(`QUALIFY_FIXTURE_FAILED ${readFileSync(fixtureOut, 'utf8').slice(0, 400)}`);

    if (run.ui) {
      const uiLog = openSync(path.join(directory, 'ui.out'), 'a');
      const where = [
        `--out=${path.join(directory, 'ui')}`,
        `--stop-file=${path.join(directory, '.stop-ui')}`
      ];
      children.push(
        spawn(
          process.execPath,
          // One witness watches a person's page see the update. The other asks a real
          // space for background work and watches this computer do it.
          run.ui === 'claimed-work'
            ? [
                'scripts/qualify/claimed-work-witness.mjs',
                ...where,
                // A witness that gives up ends the capture: nothing is left to judge.
                `--give-up-file=${path.join(directory, '.stop-probe')}`,
                `--state=${context.state}`,
                `--support=${support}`
              ]
            : [
                'scripts/qualify/ui-witness.mjs',
                ...where,
                `--signed-in-file=${path.join(context.state, '.ui-signed-in')}`
              ],
          { cwd: context.repo, stdio: ['ignore', uiLog, uiLog] }
        )
      );
    }

    const captureArgs = [
      'scripts/verify-native-update-probe.mjs',
      '--capture',
      `--scenario=${run.scenario ?? run.case}`,
      `--output=${path.join(directory, 'probe.json')}`,
      `--launch=${context.app}`,
      '--pair',
      `--host-log=${path.join(directory, 'host.log')}`,
      `--stop-file=${path.join(directory, '.stop-probe')}`,
      ...expandSteps(run.steps, context).map(step => `--step=${step}`),
      `--until=${run.until}`,
      `--settle-ms=${run.settleMs}`,
      `--timeout-ms=${run.timeoutMs}`
    ];
    note(`capture: ${captureArgs.slice(2).join(' ')}`);
    const captureLog = openSync(path.join(directory, 'probe.out'), 'a');
    const captureExit = await new Promise(resolve => {
      const child = spawn(process.execPath, captureArgs, {
        cwd: context.repo,
        stdio: ['ignore', captureLog, captureLog],
        env: {
          ...process.env,
          ...(existsSync(context.tokens) ? { SOTY_PROBE_ENTITLEMENT_TOKENS: context.tokens } : {})
        }
      });
      // The capture bounds itself; this is for a capture that stopped answering at all.
      const guard = setTimeout(() => child.kill('SIGKILL'), run.timeoutMs + 15 * 60_000);
      child.once('exit', (code, signal) => {
        clearTimeout(guard);
        resolve(code ?? `signal ${signal}`);
      });
    });
    note(`capture exit=${captureExit}`);
    const captured = Date.now();

    for (const stop of ['.stop-fixture', '.stop-ui']) writeFileSync(path.join(directory, stop), '');
    const native = path.join(directory, 'native');
    mkdirSync(native, { recursive: true });
    const updates = path.join(support, 'Updates/beta');
    for (const file of ['native.json', 'workload.json', 'installation-id'])
      if (existsSync(path.join(updates, file)))
        cpSync(path.join(updates, file), path.join(native, file));
    if (existsSync(path.join(updates, 'history')))
      cpSync(path.join(updates, 'history'), path.join(native, 'history'), { recursive: true });
    journalDue = true;
    for (const file of run.collect)
      if (existsSync(path.join(context.state, file)))
        cpSync(path.join(context.state, file), path.join(directory, file));
    try {
      const after = JSON.parse(
        readFileSync(path.join(context.app, 'Contents/Resources/release.json'), 'utf8')
      );
      note(`bundle after run: ${after.buildId}`);
      // Bounded: a hosted Mac once held a run ten minutes between its capture and its
      // end, and nothing in its evidence could say where. Now the bound and the line
      // below say it.
      execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', context.app], {
        stdio: 'ignore',
        timeout: 180_000
      });
      note('bundle signature after run: valid');
    } catch (error) {
      note(
        `bundle after run: ${(error instanceof Error ? error.message : String(error)).slice(0, 200)}`
      );
    }
    note(
      `after capture: ${Math.round((Date.now() - captured) / 1000)}s to collect and verify, load ${os.loadavg()[0].toFixed(2)}`
    );
    return { run: name, captureExit, directory };
  } finally {
    for (const child of children) {
      await sleep(300);
      if (child.exitCode === null) child.kill('SIGTERM');
    }
    try {
      if (existsSync(context.app))
        execFileSync('/usr/bin/chflags', ['nouchg', context.app], { stdio: 'ignore' });
      const asked = Date.now();
      const ended = await quit(context);
      if (existsSync(directory))
        note(
          `quit: ${JSON.stringify(ended)} took=${Math.round((Date.now() - asked) / 1000)}s finished=${new Date().toISOString()}`
        );
      // After the quit, never before it: the agent writes its journal every five seconds
      // and whole only as it closes. A copy taken while it still ran lost the updated app's
      // last records (1.8.2, recovery-claim: `settled` written 3 s before the copy, on disk
      // 2 s after it).
      if (journalDue && support && collectJournal(support, directory, began))
        note('journal: turned over during the run; the earlier file is in front');
      if (support) hook?.after?.(context, { support });
      removeOutputs(context);
    } finally {
      unlock();
    }
  }
}

/** Copies the journals two other cases left: what `late-journal` is judged from. */
export function deriveLateJournal(context) {
  const target = path.join(context.evidence, 'late-journal');
  const copied = [];
  for (const source of ['ui-visible/r1-a-to-b', 'successive-a-b-c/r2-b-to-c']) {
    const journal = path.join(context.evidence, source, 'diagnostics.jsonl');
    if (!existsSync(journal)) continue;
    mkdirSync(target, { recursive: true });
    const name = `${source.replace('/', '_')}.diagnostics.jsonl`;
    cpSync(journal, path.join(target, name));
    copied.push(name);
  }
  return copied;
}
