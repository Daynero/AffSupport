#!/usr/bin/env node
/**
 * The native-update qualification, as one tool.
 *
 *   plan    which runs a place with given capabilities takes, split over machines
 *   run     runs them: install, fixture, capture, evidence -- one after another
 *   judge   the verdict of every case from the evidence, by rule
 *   collect brings evidence observed elsewhere under this machine's evidence root
 *   trust   static trust proofs of the published Mac packages
 *   record  seals the cases and writes the record promote asks for
 *   tidy    removes the copy of the app the runs were made with, when all is over
 *
 * The same `run` serves a hosted Mac and the release machine: a hosted Mac
 * takes what needs nothing but the fixture builds, the release machine takes
 * what needs the beta backend and a desktop. `judge` and `record` always run on
 * the release machine, over the files, whoever observed them.
 *
 * Usage:
 *   node scripts/qualify/qualify.mjs plan [--capabilities=a,b] [--shards=N]
 *   node scripts/qualify/qualify.mjs run --root=<dir> --sha=<40 hex> [--capabilities=a,b]
 *        [--shard=<i>/<N>] [--only=<case>[/<run>],...] [--evidence=<dir>] [--max-load=<n>]
 *   node scripts/qualify/qualify.mjs collect --from=<downloaded artifacts> --evidence=<dir> --origin=<text>
 *   node scripts/qualify/qualify.mjs judge --evidence=<dir> --sha=<40 hex>
 *   node scripts/qualify/qualify.mjs trust --packages=<dir> --evidence=<dir> [--manifest=<file>]
 *   node scripts/qualify/qualify.mjs record --evidence=<dir> --sha=<40 hex> --out=<file>
 *        --version=<x.y.z> --build-id=<id> [--channel=next] [--allow-incomplete]
 *   node scripts/qualify/qualify.mjs tidy --root=<dir> [--run-root=<dir>]
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  statfsSync,
  writeFileSync
} from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FIXTURE_BACKEND } from './fixtures-release.mjs';
import { INTEL_RUN, allRuns, matrixProblems, runsFor, shards } from './matrix.mjs';
import { evidenceReader, judgeAll, judgeIntel } from './verdicts.mjs';
import { writeWindowsStatic } from './windows-fallback.mjs';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export function parseArguments(argv) {
  const [command, ...rest] = argv;
  const options = {};
  for (const value of rest) {
    const match = /^--([a-z-]+)(?:=(.*))?$/su.exec(value);
    if (!match) throw new Error(`QUALIFY_ARGUMENT ${value}`);
    options[match[1]] = match[2] ?? true;
  }
  return { command, options };
}

const list = value => (typeof value === 'string' && value ? value.split(',') : []);
const requireSha = value => {
  if (typeof value !== 'string' || !/^[a-f0-9]{40}$/u.test(value))
    throw new Error('QUALIFY_SHA_REQUIRED');
  return value;
};
const requirePath = (options, name) => {
  if (typeof options[name] !== 'string' || !options[name])
    throw new Error(`QUALIFY_${name.toUpperCase()}_REQUIRED`);
  return path.resolve(options[name]);
};

/** The runs a `plan` or `run` call is about. */
export function selectRuns(options) {
  let runs = runsFor(list(options.capabilities));
  const only = list(options.only);
  if (only.length)
    runs = runs.filter(run => only.includes(run.case) || only.includes(`${run.case}/${run.run}`));
  if (typeof options.shard === 'string') {
    const match = /^(\d+)\/(\d+)$/u.exec(options.shard);
    if (!match || Number(match[1]) < 1 || Number(match[1]) > Number(match[2]))
      throw new Error('QUALIFY_SHARD_INVALID');
    runs = shards(runs, Number(match[2]))[Number(match[1]) - 1];
  }
  return runs;
}

function plan(options) {
  const count = Number(options.shards ?? 1);
  if (!Number.isInteger(count) || count < 1 || count > 16)
    throw new Error('QUALIFY_SHARDS_INVALID');
  const runs = selectRuns({ ...options, shard: undefined });
  return {
    capabilities: list(options.capabilities),
    runs: runs.length,
    shards: shards(runs, count).map((shard, index) => ({
      shard: `${index + 1}/${count}`,
      runs: shard.map(run => `${run.case}/${run.run}`),
      boundMinutes: Math.ceil(shard.reduce((sum, run) => sum + run.timeoutMs, 0) / 60_000)
    })),
    notTaken: [
      ...new Set(
        allRuns()
          .filter(run => !runs.includes(run))
          .map(run => run.case)
      )
    ]
  };
}

/**
 * Whether a run that is still to be made talks to the beta backend. One with evidence
 * is skipped, so it asks nothing of anyone.
 *
 * @param {ReadonlyArray<Readonly<Record<string, any>>>} runs entries of the matrix
 * @param {string} evidence the evidence root
 */
export function needsBetaBackend(runs, evidence) {
  return runs.some(
    entry =>
      entry.needs.some(need => need === 'sign-in' || need === 'backend') &&
      !existsSync(path.join(evidence, entry.case, entry.run))
  );
}

/** What the product keeps free before it downloads an update; a test pins it to the limit. */
export const PRODUCT_UPDATE_RESERVE_BYTES = 512 * 1024 ** 2;
/**
 * What somebody else may take from the disk while one run goes: the largest change seen
 * within one run on 08.12.2026, when the owner's own Soty encoded beside the walk -- free
 * space read 2.6 GiB and, ten seconds later, 3.9 GiB. Two latency samples of that walk
 * ended «disk full» instead of measuring anything.
 */
export const DISK_SWING_BYTES = 1_400_000_000;

/**
 * Free bytes one run needs where the app under test lives, the app already installed:
 * what the product itself asks for before an update (three archives and its reserve,
 * apps/agent/src/update/preparation.ts), and the swing above.
 *
 * @param {{archiveBytes: number}} sizes
 */
export function runDiskNeed({ archiveBytes }) {
  return archiveBytes * 3 + PRODUCT_UPDATE_RESERVE_BYTES + DISK_SWING_BYTES;
}

const gigabytes = bytes => `${(bytes / 1e9).toFixed(1)} GB`;
const freeBytes = directory => {
  const disk = statfsSync(directory);
  return disk.bavail * disk.bsize;
};

/** Whether something accepts a connection where `url` points. */
const listens = url =>
  new Promise(resolve => {
    const { hostname, port } = new URL(url);
    const socket = net.connect({ host: hostname, port: Number(port) });
    const done = value => {
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(3000, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });

async function run(options) {
  const {
    deriveLateJournal,
    fixtureBuild,
    install,
    qualifyContext,
    quit,
    runCase,
    setAsideUnobserved
  } = await import('./run-case.mjs');
  const { makeMedia } = await import('./media.mjs');
  const sha = requireSha(options.sha);
  const context = qualifyContext({
    root: requirePath(options, 'root'),
    ...(typeof options.evidence === 'string' ? { evidence: path.resolve(options.evidence) } : {}),
    ...(typeof options['run-root'] === 'string'
      ? { runRoot: path.resolve(options['run-root']) }
      : {})
  });
  const runs = selectRuns(options);
  if (!runs.length) throw new Error('QUALIFY_NOTHING_TO_RUN');
  const maxLoad = options['max-load'] ? Number(options['max-load']) : null;

  // A walk that was killed leaves its copy of the app running and a run half written.
  await quit(context);
  const aside = setAsideUnobserved(runs, context.evidence);
  if (aside.length) console.log(`set aside, to run again: ${aside.join(' ')}`);
  // The fixtures' page signs in to the beta backend of this machine. One that is not
  // there is said once, here -- not by every run in its turn, two hours of them.
  if (needsBetaBackend(runs, context.evidence) && !(await listens(FIXTURE_BACKEND)))
    throw new Error(`QUALIFY_BETA_BACKEND_DOWN ${FIXTURE_BACKEND}`);

  // The installed build must be of the source being qualified, and its tools make the media.
  const arch = runs[0].arch;
  const first = await install(context, fixtureBuild(context.builds, 'A', arch).archive, {
    reset: false
  });
  if (first.release.sourceRevision !== sha) throw new Error('QUALIFY_BUILD_OF_ANOTHER_SOURCE');
  const made = makeMedia(
    context.media,
    path.join(context.app, 'Contents/Resources/runtime/bin/ffmpeg'),
    {
      speech: runs.some(entry => entry.needs.includes('whisper-model'))
    }
  );
  if (made.length) console.log(`media: ${made.join(' ')}`);
  await quit(context);

  // The app is installed by now, so what is free is free for the update: the largest
  // fixture is the largest one a run downloads.
  const archiveBytes = Math.max(
    ...['A', 'B', 'C'].flatMap(role => {
      try {
        return [statSync(fixtureBuild(context.builds, role, arch).archive).size];
      } catch {
        return [];
      }
    })
  );
  const need = runDiskNeed({ archiveBytes });
  const home = path.dirname(context.app);
  console.log(`disk: ${gigabytes(freeBytes(home))} free, a run needs ${gigabytes(need)}`);
  const todo = entry => !existsSync(path.join(context.evidence, entry.case, entry.run));
  // Said before the first run, not by a sample that ends «disk full» an hour in.
  if (runs.some(todo) && freeBytes(home) < need)
    throw new Error(`QUALIFY_DISK_LOW ${gigabytes(freeBytes(home))} free of ${gigabytes(need)}`);

  const results = [];
  for (const entry of runs) {
    while (maxLoad !== null && os.loadavg()[0] >= maxLoad) {
      console.log(`waiting: load ${os.loadavg()[0].toFixed(1)} ≥ ${maxLoad}`);
      await sleep(30_000);
    }
    // Room that somebody else took mid-walk usually comes back; ten minutes are given to it.
    for (let waited = 0; todo(entry) && freeBytes(home) < need; waited++) {
      if (waited >= 20)
        throw new Error(
          `QUALIFY_DISK_LOW ${gigabytes(freeBytes(home))} free of ${gigabytes(need)}`
        );
      console.log(`waiting: disk ${gigabytes(freeBytes(home))} free < ${gigabytes(need)}`);
      await sleep(30_000);
    }
    const started = Date.now();
    /** @type {{run: string, skipped?: string, error?: string, captureExit?: unknown, directory?: string}} */
    let result;
    try {
      result = await runCase(entry, context);
    } catch (error) {
      result = {
        run: `${entry.case}/${entry.run}`,
        error: error instanceof Error ? error.message : String(error)
      };
    }
    results.push(result);
    console.log(
      `${result.skipped ? 'skip' : result.error ? 'FAIL' : 'done'} ${result.run} ${Math.round((Date.now() - started) / 1000)}s` +
        (result.error
          ? ` ${result.error}`
          : result.skipped
            ? ` ${result.skipped}`
            : ` capture=${result.captureExit}`)
    );
  }
  const journals = deriveLateJournal(context);
  if (journals.length) console.log(`late-journal: ${journals.join(' ')}`);
  // A run that could not even start is the stand's failure; the verdicts are judge's to give.
  return {
    ran: results.length,
    failedToRun: results.filter(result => result.error).map(result => result.run)
  };
}

/**
 * Brings runs observed on other machines under this evidence root. `from` holds
 * one directory per machine (a downloaded workflow artifact), each laid out as
 * an evidence root. A run already here is never replaced: two observations of
 * one run are a question for a person, not something to settle by copy order.
 * Where each case came from is written down, and ends up in the record.
 */
export function collectEvidence(from, evidence, origin) {
  const entries = (name, wanted) => {
    try {
      return readdirSync(name)
        .filter(entry => !entry.startsWith('.') && wanted(statSync(path.join(name, entry))))
        .sort();
    } catch {
      return [];
    }
  };
  const directories = name => entries(name, stat => stat.isDirectory());
  const files = name => entries(name, stat => stat.isFile());
  const originsFile = path.join(evidence, 'origins.json');
  let origins = {};
  try {
    origins = JSON.parse(readFileSync(originsFile, 'utf8'));
  } catch {
    // The first collection.
  }
  const taken = [];
  const refused = [];
  for (const machine of directories(from))
    for (const name of directories(path.join(from, machine)))
      // A run is a directory. A case that rests on files and not on runs
      // (windows-fallback) brings them loose; both are taken, neither replaces.
      for (const run of [
        ...directories(path.join(from, machine, name)),
        ...files(path.join(from, machine, name))
      ]) {
        const target = path.join(evidence, name, run);
        if (existsSync(target)) {
          refused.push(`${name}/${run}`);
          continue;
        }
        mkdirSync(path.dirname(target), { recursive: true });
        cpSync(path.join(from, machine, name, run), target, { recursive: true });
        taken.push(`${name}/${run}`);
        origins[name] = `${origin} (${machine})`;
      }
  mkdirSync(evidence, { recursive: true });
  writeFileSync(originsFile, `${JSON.stringify(origins, null, 2)}\n`);
  return { taken, refused };
}

function judge(options) {
  const sha = requireSha(options.sha);
  const root = requirePath(options, 'evidence');
  const verdicts = judgeAll(root, sha);
  const intel = judgeIntel(evidenceReader(root), sha);
  const notPassed = Object.entries(verdicts)
    .filter(([, verdict]) => verdict.status !== 'passed')
    .map(([name, verdict]) => ({
      case: name,
      status: verdict.status,
      why: [
        ...verdict.failed,
        ...verdict.missing.map(entry => `missing ${entry}`),
        ...verdict.unbound.map(entry => `${entry} of another source`)
      ]
    }));
  return {
    passed: Object.values(verdicts).filter(verdict => verdict.status === 'passed').length,
    of: Object.keys(verdicts).length,
    notPassed,
    intel
  };
}

async function record(options) {
  const { assembleRecord, writeRecord } = await import('./record.mjs');
  const sha = requireSha(options.sha);
  const root = requirePath(options, 'evidence');
  const out = requirePath(options, 'out');
  const trustFile = path.join(root, 'trust', 'trust.json');
  const trust = existsSync(trustFile) ? JSON.parse(readFileSync(trustFile, 'utf8')).proofs : [];
  const intel = judgeIntel(evidenceReader(root), sha);
  /** @type {Record<string, string>} */
  let origins = {};
  try {
    origins = JSON.parse(readFileSync(path.join(root, 'origins.json'), 'utf8'));
  } catch {
    // Every run was observed on this machine.
  }
  const result = assembleRecord({
    root,
    sourceSha: sha,
    release: {
      version: String(options.version ?? ''),
      buildId: String(options['build-id'] ?? ''),
      channel: String(options.channel ?? 'next')
    },
    trust,
    intelEvidence: intel.status === 'passed' ? 'native' : 'static-intel-user-feedback-v1',
    intelObservation: { run: `${INTEL_RUN.case}/${INTEL_RUN.run}`, ...intel },
    host: `${os.arch()} macOS ${os.release()}`,
    origins,
    allowIncomplete: options['allow-incomplete'] === true
  });
  // Only an accepted record is put where a release would find it.
  if (result.accepted) writeRecord(out, result.record);
  return {
    accepted: result.accepted,
    refusal: result.refusal,
    notPassed: result.notPassed,
    latencySamples: result.record.latencySamples.length,
    p95ReadyMs: result.p95ReadyMs,
    intelEvidence: result.record.intelEvidence,
    trust: trust.map(proof => proof.target),
    trustOfAnotherSource: result.foreignTrust,
    written: result.accepted ? out : null
  };
}

async function main(argv) {
  const { command, options } = parseArguments(argv);
  const problems = matrixProblems();
  if (problems.length) throw new Error(`QUALIFY_MATRIX_BROKEN ${problems.join('; ')}`);
  let result;
  if (command === 'plan') result = plan(options);
  else if (command === 'run') {
    const ran = await run(options);
    if (ran.failedToRun.length) process.exitCode = 1;
    result = ran;
  } else if (command === 'collect')
    result = collectEvidence(
      requirePath(options, 'from'),
      requirePath(options, 'evidence'),
      String(options.origin ?? 'another machine')
    );
  else if (command === 'judge') result = judge(options);
  else if (command === 'trust') {
    const trust = await import('./trust.mjs');
    const packages = requirePath(options, 'packages');
    const evidence = requirePath(options, 'evidence');
    const given =
      typeof options.manifest === 'string' ? { manifest: path.resolve(options.manifest) } : {};
    result = trust.trustProofs(packages, evidence, given);
    // The same signed manifest says what the release leaves to Windows: the static half
    // of the one case that is not about a Mac.
    result.windowsStatic = writeWindowsStatic(trust.signedManifest(packages, given), evidence);
  } else if (command === 'record') {
    const recorded = await record(options);
    if (!recorded.accepted) process.exitCode = 1;
    result = recorded;
  } else if (command === 'tidy') {
    const { qualifyContext, removeRunCopy } = await import('./run-case.mjs');
    const context = qualifyContext({
      root: requirePath(options, 'root'),
      ...(typeof options['run-root'] === 'string'
        ? { runRoot: path.resolve(options['run-root']) }
        : {})
    });
    result = { runCopy: (await removeRunCopy(context)) ? 'removed' : 'absent' };
  } else throw new Error('QUALIFY_COMMAND (plan | run | collect | judge | trust | record | tidy)');
  console.log(JSON.stringify(result, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await main(process.argv.slice(2));
