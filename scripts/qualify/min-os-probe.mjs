#!/usr/bin/env node
/**
 * Does a published Mac package start on this macOS -- observed, not inferred.
 *
 *   node scripts/qualify/min-os-probe.mjs --tag=v1.8.1 --arch=arm64 --out=<dir> [--require-start] [--skip-app]
 *
 * The update descriptor of a release names a minimum macOS, and it is computed
 * from the load commands of the bundled runtime (scripts/sign-native-update.mjs).
 * 1.8.1's arm64 descriptor says 15.5 because ffmpeg, ffprobe and whisper-cli were
 * built with that deployment target, while Info.plist promises 13.0. A load
 * command is a claim; whether the binary runs on an older system is a fact only
 * that system can give. This downloads the release's own archive, on a runner
 * whose macOS is the question, and runs what a person's Mac would run:
 *
 *   - every bundled binary: its declared minimum, and whether it starts;
 *   - a real encode and a real probe of its result;
 *   - the app itself, until its agent answers on the loopback port.
 *
 * It reads public bytes and writes two files (`min-os-probe.json`, `summary.md`).
 * It holds no secret. The app is started only on a hosted runner (or with
 * `--start-app`): a published build refuses to run anywhere but Applications, so
 * for that one step a copy is put in `~/Applications/soty-min-os-probe/` and
 * removed again, and the app writes its first-run state as on any new Mac.
 *
 * Without `--require-start` the exit status says only that the probe ran: the
 * verdict is in the files. With it, anything short of «usable» is a failure --
 * the form a gate uses once the inputs are rebuilt for the promised minimum.
 * `--skip-app` leaves the app unstarted; a port already in use does the same by
 * itself, so a person's own running Soty is never joined or disturbed.
 */
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const option = name => args.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3);

/** Numeric dotted comparison: -1, 0 or 1. */
export function compareVersions(left, right) {
  const a = String(left).split('.').map(Number);
  const b = String(right).split('.').map(Number);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const x = a[index] ?? 0;
    const y = b[index] ?? 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

/** Every minimum macOS a Mach-O slice declares, from `otool -l` output. */
export function declaredMinimums(loadCommands) {
  return [
    ...loadCommands.matchAll(
      /cmd LC_(?:BUILD_VERSION|VERSION_MIN_MACOSX)\b(?:(?!\nLoad command)[\s\S])*?\b(?:minos|version) (\d+\.\d+(?:\.\d+)?)/gu
    )
  ].map(match => match[1]);
}

/** The largest of the declared minimums, or null when a file declares none. */
export function highestMinimum(values) {
  return values.reduce(
    (highest, value) => (highest === null || compareVersions(value, highest) > 0 ? value : highest),
    null
  );
}

/**
 * The one download prefix every published build has used, read from the shared
 * release authority instead of being spelled a second time here.
 */
export function artifactPrefix(releaseSource) {
  const origin = /RELEASE_ARTIFACT_ORIGIN = '([^']+)'/u.exec(releaseSource)?.[1];
  const prefix = /RELEASE_ARTIFACT_PATH_PREFIX = '([^']+)'/u.exec(releaseSource)?.[1];
  if (!origin || !prefix) throw new Error('MIN_OS_PROBE_RELEASE_AUTHORITY_UNREADABLE');
  return origin + prefix;
}

/**
 * What the probe concludes for one OS, from what it observed.
 *
 * Three answers, not two. A binary the system refused (killed by a signal, or
 * never spawned) does not start. A binary this probe gave up waiting for is
 * unknown: a slow disk is not a refusal. An app that was not started, because
 * its port belonged to somebody else, is unknown too. `usable` is false on any
 * refusal or failed required check, true only when nothing is unknown, and null
 * otherwise -- an inconclusive run never reads as a pass or as a failure.
 */
export function verdict({ osVersion, binaries, functional, app }) {
  const declared = highestMinimum(binaries.map(binary => binary.minimum).filter(Boolean));
  const below = declared !== null && compareVersions(osVersion, declared) < 0;
  const refused = binaries.filter(binary => binary.starts === false).map(binary => binary.name);
  const unknown = binaries.filter(binary => binary.timedOut).map(binary => binary.name);
  const broken = functional.filter(check => check.required && !check.ok).map(check => check.name);
  const appAnswers = app.skipped ? null : app.ok;
  const failed = refused.length > 0 || broken.length > 0 || appAnswers === false;
  return {
    osVersion,
    declaredMinimum: declared,
    osBelowDeclaredMinimum: below,
    everyBinaryStarts: refused.length === 0 && unknown.length === 0,
    binariesThatDoNotStart: refused,
    binariesNotObserved: unknown,
    requiredChecksFailed: broken,
    appAnswers,
    usable: failed ? false : unknown.length === 0 && appAnswers === true ? true : null
  };
}

function run(command, commandArgs, options = {}) {
  const { timeout = 60_000, cwd } = /** @type {{timeout?: number, cwd?: string}} */ (options);
  return new Promise(resolve => {
    execFile(
      command,
      commandArgs,
      { timeout, cwd, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' },
      (error, stdout, stderr) => {
        resolve({
          ok: !error,
          exitCode: error ? (typeof error.code === 'number' ? error.code : null) : 0,
          signal: error?.signal ?? null,
          // `killed` is set when execFile's own timeout ended the process.
          timedOut: Boolean(error?.killed),
          spawnError: error && typeof error.code === 'string' ? error.code : null,
          stdout: stdout ?? '',
          stderr: stderr ?? ''
        });
      }
    );
  });
}

const tail = (text, lines = 6) => text.trim().split('\n').slice(-lines).join('\n').slice(-1200);

async function sha256(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function download(url, file) {
  const response = await fetch(url, {
    redirect: 'follow',
    signal: AbortSignal.timeout(15 * 60_000)
  });
  if (!response.ok || !response.body)
    throw new Error(`MIN_OS_PROBE_DOWNLOAD_FAILED ${response.status}`);
  await pipeline(
    Readable.fromWeb(/** @type {import('node:stream/web').ReadableStream} */ (response.body)),
    createWriteStream(file, { flags: 'wx' })
  );
}

/** Anything at all listening on the loopback port. */
function portInUse(port) {
  return new Promise(resolve => {
    const socket = net.connect({ host: '127.0.0.1', port });
    const done = value => {
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(3000, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

/** The agent's public account of itself; the token-guarded /api/health is not ours to ask. */
async function health(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/health`, {
      signal: AbortSignal.timeout(3000)
    });
    return response.ok ? await response.json() : null;
  } catch {
    return null;
  }
}

/** Waits for the agent of exactly this build, started by this probe and no earlier. */
async function agentAnswers(port, release, launchedAt, deadlineMs) {
  const started = Date.now();
  while (Date.now() - started < deadlineMs) {
    const value = await health(port);
    if (
      value &&
      value.buildId === release.buildId &&
      value.sourceRevision === release.sourceRevision &&
      Date.parse(value.startedAt) >= launchedAt - 5000
    )
      return { ok: true, afterMs: Date.now() - started, health: value };
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  return { ok: false, afterMs: Date.now() - started, health: null };
}

async function main() {
  const tag = option('tag');
  const arch = option('arch');
  const out = option('out');
  if (!/^v\d+\.\d+\.\d+$/u.test(tag ?? '') || !['arm64', 'x64'].includes(arch ?? '') || !out)
    throw new Error(
      'Usage: min-os-probe.mjs --tag=v<version> --arch=<arm64|x64> --out=<dir> [--require-start]'
    );
  if (process.platform !== 'darwin') throw new Error('MIN_OS_PROBE_MACOS_REQUIRED');
  const requireStart = args.includes('--require-start');
  const machine = arch === 'arm64' ? 'arm64' : 'x86_64';
  await mkdir(out, { recursive: true });
  const work = path.join(out, 'work');
  await rm(work, { recursive: true, force: true });
  await mkdir(work, { recursive: true });

  const osVersion = (await run('/usr/bin/sw_vers', ['-productVersion'])).stdout.trim();
  const hardware = (await run('/usr/bin/uname', ['-m'])).stdout.trim();
  const prefix = artifactPrefix(
    await readFile(path.join(root, 'packages/shared/src/release.ts'), 'utf8')
  );
  const name = `Soty-${tag}-macOS-${arch}.zip`;
  const archive = path.join(work, name);
  await download(`${prefix}${tag}/${name}`, archive);
  const archiveSha256 = await sha256(archive);
  const unpacked = await run('/usr/bin/ditto', ['-x', '-k', archive, work], {
    timeout: 5 * 60_000
  });
  if (!unpacked.ok) throw new Error(`MIN_OS_PROBE_UNPACK_FAILED ${tail(unpacked.stderr)}`);
  const appName = (await readdir(work)).find(entry => entry.endsWith('.app'));
  if (!appName) throw new Error('MIN_OS_PROBE_NO_APP');
  const app = path.join(work, appName);
  const runtime = path.join(app, 'Contents/Resources/runtime');
  const release = JSON.parse(
    await readFile(path.join(app, 'Contents/Resources/release.json'), 'utf8')
  );
  const info = await run('/usr/libexec/PlistBuddy', [
    '-c',
    'Print :LSMinimumSystemVersion',
    '-c',
    'Print :CFBundleExecutable',
    path.join(app, 'Contents/Info.plist')
  ]);
  const [lsMinimum, executable] = info.stdout.trim().split('\n');

  // Each bundled binary: what it declares, and whether this system starts it.
  const binaries = [];
  /** @type {Array<[string, string, string[] | null]>} */
  const bundled = [
    ['launcher', path.join('Contents/MacOS', executable ?? ''), null],
    ['node', 'Contents/Resources/runtime/node', ['--version']],
    ['ffmpeg', 'Contents/Resources/runtime/bin/ffmpeg', ['-hide_banner', '-version']],
    ['ffprobe', 'Contents/Resources/runtime/bin/ffprobe', ['-hide_banner', '-version']],
    ['whisper-cli', 'Contents/Resources/runtime/bin/whisper-cli', ['--help']]
  ];
  for (const [label, relative, startArgs] of bundled) {
    const file = path.join(app, relative);
    const load = await run('/usr/bin/otool', ['-arch', machine, '-l', file]);
    const entry = {
      name: label,
      minimum: highestMinimum(declaredMinimums(load.stdout)),
      starts: /** @type {boolean | null} */ (null),
      timedOut: false,
      exitCode: null,
      signal: null,
      output: ''
    };
    if (startArgs) {
      // Generous: the first start of a hundred-megabyte binary from a cold disk is slow,
      // and the system's own first-run assessment is slower still.
      const started = await run(file, startArgs, { timeout: 180_000 });
      // A help screen may exit non-zero; a binary the system refuses dies by a signal
      // or never spawns. Those, and only those, are «does not start». One this probe
      // stopped waiting for is not observed either way.
      entry.timedOut = started.timedOut;
      entry.starts = started.timedOut
        ? null
        : started.signal === null && started.spawnError === null;
      entry.exitCode = started.exitCode;
      entry.signal = started.timedOut ? 'timeout' : (started.signal ?? started.spawnError);
      entry.output = tail(started.stderr || started.stdout, 3);
    }
    binaries.push(entry);
  }

  // What a person's first job does: encode a second of video, then read it back.
  const functional = [];
  const ffmpeg = path.join(runtime, 'bin/ffmpeg');
  const ffprobe = path.join(runtime, 'bin/ffprobe');
  const sample = path.join(work, 'sample.mp4');
  const encoded = await run(
    ffmpeg,
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc=duration=1:size=320x240:rate=30',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=1',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      sample
    ],
    { timeout: 120_000 }
  );
  functional.push({
    name: 'ffmpeg encodes H.264 + AAC (software)',
    required: true,
    ok: encoded.ok,
    detail: tail(encoded.stderr, 3)
  });
  const probed = await run(
    ffprobe,
    ['-v', 'error', '-show_entries', 'stream=codec_name', '-of', 'json', sample],
    { timeout: 30_000 }
  );
  let codecs = [];
  try {
    codecs = JSON.parse(probed.stdout).streams.map(stream => stream.codec_name);
  } catch {
    // Reported below as a failed check.
  }
  functional.push({
    name: 'ffprobe reads the result',
    required: true,
    ok: probed.ok && codecs.includes('h264') && codecs.includes('aac'),
    detail: codecs.join(', ') || tail(probed.stderr, 3)
  });
  // A hosted runner is a virtual machine and may have no hardware encoder: told, never required.
  const hardwareEncode = await run(
    ffmpeg,
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc=duration=1:size=320x240:rate=30',
      '-c:v',
      'h264_videotoolbox',
      path.join(work, 'hardware.mp4')
    ],
    { timeout: 120_000 }
  );
  functional.push({
    name: 'ffmpeg encodes with VideoToolbox (hardware)',
    required: false,
    ok: hardwareEncode.ok,
    detail: tail(hardwareEncode.stderr, 3)
  });

  // The app as a person opens it: the launcher starts the agent, the agent answers.
  // A port somebody already holds (a person's own Soty on a workstation) is left
  // alone: the app is then not started, and the result says so instead of passing.
  const port = Number(option('port') ?? 43120);
  let appResult;
  // A workstation has a person's own Soty state; only a hosted runner is a new Mac.
  const startsHere = process.env.GITHUB_ACTIONS === 'true' || args.includes('--start-app');
  if (args.includes('--skip-app') || !startsHere || (await portInUse(port))) {
    appResult = {
      ok: false,
      skipped: args.includes('--skip-app')
        ? 'asked'
        : startsHere
          ? 'port-in-use'
          : 'not-a-hosted-runner',
      afterMs: 0,
      launcherExited: null,
      toolsFound: null,
      launcherSaid: null
    };
  } else {
    // Where a person keeps it: a published build shows «Move Soty to Applications»
    // and starts nothing from anywhere else (Launcher.swift, installedLocationAllowed).
    const home = path.join(os.homedir(), 'Applications', 'soty-min-os-probe');
    await rm(home, { recursive: true, force: true });
    await mkdir(home, { recursive: true });
    const installed = path.join(home, appName);
    await run('/usr/bin/ditto', [app, installed], { timeout: 300_000 });
    const launcherLog = path.join(out, 'launcher.log');
    const said = createWriteStream(launcherLog);
    await new Promise(resolve => said.once('open', resolve));
    const launchedAt = Date.now();
    const child = spawn(path.join(installed, 'Contents/MacOS', executable), [], {
      stdio: ['ignore', said, said],
      detached: true
    });
    let exited = null;
    child.once('exit', (code, signal) => {
      exited = { code, signal };
    });
    const answered = await agentAnswers(port, release, launchedAt, 120_000);
    appResult = {
      ok: answered.ok && answered.health?.ready === true,
      skipped: null,
      afterMs: answered.afterMs,
      launcherExited: exited,
      // The agent's own account of the tools it found and could run.
      toolsFound: answered.health?.tools ?? null,
      launcherSaid: null
    };
    try {
      if (child.pid) process.kill(-child.pid, 'SIGTERM');
    } catch {
      // Already gone.
    }
    await new Promise(resolve => setTimeout(resolve, 2000));
    // Only what runs from this probe's own installed copy.
    await run('/usr/bin/pkill', ['-f', `${installed}/Contents/`]);
    said.end();
    // A start that failed has to say why, or the next run is a guess too.
    if (!appResult.ok)
      appResult.launcherSaid = tail(await readFile(launcherLog, 'utf8').catch(() => ''), 12);
    await rm(home, { recursive: true, force: true });
  }

  const result = {
    schemaVersion: 1,
    kind: 'macos-min-os-probe',
    tag,
    arch,
    runner: {
      label: process.env.MACOS_RUNNER_LABEL ?? null,
      osVersion,
      hardware,
      hostname: os.hostname()
    },
    archive: { name, sha256: archiveSha256, bytes: (await stat(archive)).size },
    release: {
      buildId: release.buildId,
      sourceRevision: release.sourceRevision,
      target: release.target
    },
    infoPlistMinimum: lsMinimum ?? null,
    binaries,
    functional,
    app: appResult,
    verdict: verdict({ osVersion, binaries, functional, app: appResult }),
    declaredMinimumOfAllBinaries: highestMinimum(
      binaries.map(binary => binary.minimum).filter(Boolean)
    ),
    recordedAt: new Date().toISOString()
  };
  await rm(work, { recursive: true, force: true });
  await writeFile(path.join(out, 'min-os-probe.json'), `${JSON.stringify(result, null, 2)}\n`);
  const mark = ok => (ok ? 'yes' : '**NO**');
  const summary = [
    `### ${tag} ${arch} on macOS ${osVersion} (${hardware})`,
    '',
    `Declared minimum of the bundled runtime: **${result.declaredMinimumOfAllBinaries}**; Info.plist promises ${lsMinimum}. ` +
      `This macOS is ${result.verdict.osBelowDeclaredMinimum ? '**below**' : 'at or above'} the declared minimum.`,
    '',
    '| binary | declares | starts here | exit | output |',
    '|---|---|---|---|---|',
    ...binaries.map(
      binary =>
        `| ${binary.name} | ${binary.minimum ?? '—'} | ${binary.timedOut ? 'not observed' : binary.starts === null ? '(see app)' : mark(binary.starts)} | ${binary.signal ?? binary.exitCode ?? '—'} | ${String(binary.output).split('\n').at(-1)?.replaceAll('|', '\\|').slice(0, 100) ?? ''} |`
    ),
    '',
    '| check | required | passes | detail |',
    '|---|---|---|---|',
    ...functional.map(
      check =>
        `| ${check.name} | ${check.required ? 'yes' : 'no'} | ${mark(check.ok)} | ${String(check.detail).split('\n').at(-1)?.replaceAll('|', '\\|').slice(0, 100) ?? ''} |`
    ),
    appResult.skipped
      ? `| the app starts and its agent answers | yes | not run | ${appResult.skipped} |`
      : `| the app starts and its agent answers with its tools | yes | ${mark(appResult.ok)} | ${appResult.ok ? `${appResult.afterMs} ms` : `no answer of this build in ${appResult.afterMs} ms`} |`,
    ...(appResult.launcherSaid
      ? ['', 'What the launcher said:', '', '```', appResult.launcherSaid, '```']
      : []),
    '',
    `**Verdict: ${result.verdict.usable === true ? 'usable' : result.verdict.usable === false ? 'NOT usable' : 'inconclusive'} on macOS ${osVersion}.**`,
    ''
  ].join('\n');
  await writeFile(path.join(out, 'summary.md'), summary);
  process.stdout.write(summary);
  if (requireStart && result.verdict.usable !== true) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await main();
