// Authenticode-signs the Windows package on the hosted runner.
//
// Off unless the repository variable SOTY_WINDOWS_SIGNING names a provider;
// the rules (which files, which command, what a good signature is) are in
// scripts/lib/windows-signing.mjs. Used by .github/workflows/release-windows.yml:
//
//   node scripts/sign-windows-files.mjs plan
//       validates the configuration; writes `mode=` to $GITHUB_OUTPUT
//   node scripts/sign-windows-files.mjs fetch-tool <dir>
//       downloads the pinned CodeSignTool (packaging/windows/signing.json)
//   node scripts/sign-windows-files.mjs payload --stage <dir> --host <dir>
//       signs the tray host (and, in the `full` scope, unsigned runtime binaries)
//   node scripts/sign-windows-files.mjs --one <file>
//       signs one file: the command ISCC runs for the uninstaller and installer
//   node scripts/sign-windows-files.mjs verify --stage <dir> --host <dir> --installer <file>
//       refuses an installer whose signatures are not Valid, ours and timestamped
//
// Credentials arrive as environment variables from GitHub secrets. They are
// passed to CodeSignTool on its command line and are never printed.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  codeSignToolArguments,
  codeSignToolFailed,
  hasEmbeddedSignature,
  HOST_FILES_TO_SIGN,
  redactedCodeSignToolArguments,
  resolveWindowsSigning,
  selectFilesToSign,
  isSignedBy,
  signatureProblems,
  totpWindowWait
} from './lib/windows-signing.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(here, '..');
const pin = JSON.parse(
  readFileSync(path.join(repositoryRoot, 'packaging', 'windows', 'signing.json'), 'utf8')
).codeSignTool;

/**
 * @param {string} message
 * @returns {never}
 */
function fail(message) {
  process.stderr.write(`Windows signing failed: ${message}\n`);
  process.exit(1);
}

function option(argumentsList, name) {
  const index = argumentsList.indexOf(name);
  if (index === -1 || !argumentsList[index + 1]) fail(`${name} <path> is required`);
  return path.resolve(argumentsList[index + 1]);
}

function config() {
  try {
    return resolveWindowsSigning(process.env);
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
}

function enabledConfig() {
  const signing = config();
  if (signing.mode === 'off') fail('SOTY_WINDOWS_SIGNING is off; nothing may be signed');
  return signing;
}

function toolDirectory() {
  const directory = process.env.SOTY_CODESIGNTOOL_DIR;
  if (!directory || !existsSync(path.join(directory, pin.jar))) {
    fail('SOTY_CODESIGNTOOL_DIR does not hold the pinned CodeSignTool; run fetch-tool first');
  }
  return directory;
}

function javaExecutable() {
  const home = process.env.JAVA_HOME_17_X64 || process.env.JAVA_HOME;
  return home ? path.join(home, 'bin', process.platform === 'win32' ? 'java.exe' : 'java') : 'java';
}

function sleep(milliseconds) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}

function redact(text, credentials) {
  let result = text;
  for (const secret of Object.values(credentials)) {
    // A value this short is not a real credential, and masking it would mangle
    // every word that contains it.
    if (secret && secret.length >= 4) result = result.split(secret).join('***');
  }
  return result;
}

// eSigner refuses a one-time code it has already accepted, and every signing
// generates one from the same TOTP secret. ISCC runs this script once per file,
// so the last window used is kept beside the tool, not in memory.
function waitForFreshTotpWindow(directory) {
  const marker = path.join(directory, 'last-totp-window');
  const last = existsSync(marker) ? Number(readFileSync(marker, 'utf8')) : null;
  const wait = totpWindowWait(Date.now(), last);
  if (wait > 0) sleep(wait);
  return () => writeFileSync(marker, String(Math.floor(Date.now() / 30_000)));
}

function signOne(file, signing) {
  if (!existsSync(file)) fail(`${file} does not exist`);
  const directory = toolDirectory();
  const before = createHash('sha256').update(readFileSync(file)).digest('hex');
  const argumentsList = codeSignToolArguments({
    jarPath: path.join(directory, pin.jar),
    file,
    credentials: signing.credentials
  });
  process.stdout.write(
    `Signing ${file}\n  java ${redactedCodeSignToolArguments(argumentsList).join(' ')}\n`
  );
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const used = waitForFreshTotpWindow(directory);
    const result = spawnSync(javaExecutable(), argumentsList, {
      cwd: directory,
      encoding: 'utf8',
      timeout: 5 * 60_000
    });
    used();
    const output = redact(`${result.stdout ?? ''}${result.stderr ?? ''}`, signing.credentials);
    if (output.trim()) process.stdout.write(`${output.trimEnd().replace(/^/gmu, '  ')}\n`);
    const bytes = readFileSync(file);
    const changed = createHash('sha256').update(bytes).digest('hex') !== before;
    if (
      !codeSignToolFailed({ status: result.status, output }) &&
      changed &&
      hasEmbeddedSignature(bytes)
    ) {
      process.stdout.write(`  signed (attempt ${attempt})\n`);
      return;
    }
    process.stdout.write(`  attempt ${attempt} did not leave a signature\n`);
    if (attempt < 3) sleep(attempt * 15_000);
  }
  fail(`${file} could not be signed`);
}

function listFiles(root) {
  const files = [];
  const walk = directory => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const target = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(target);
      else files.push(path.relative(root, target).split(path.sep).join('/'));
    }
  };
  walk(root);
  return files;
}

function describeFiles(root, names) {
  return names.map(name => ({
    path: name,
    signed: /\.(?:exe|dll)$/iu.test(name)
      ? hasEmbeddedSignature(readFileSync(path.join(root, ...name.split('/'))))
      : false
  }));
}

function payloadTargets(argumentsList, signing) {
  const stage = option(argumentsList, '--stage');
  const host = option(argumentsList, '--host');
  const runtime = path.join(stage, 'runtime');
  const stageFiles = describeFiles(
    stage,
    listFiles(runtime).map(name => `runtime/${name}`)
  );
  const hostFiles = describeFiles(
    host,
    HOST_FILES_TO_SIGN.filter(name => existsSync(path.join(host, name)))
  );
  const roots = { stage, host };
  return selectFilesToSign({ scope: signing.scope, stageFiles, hostFiles }).map(file =>
    path.join(roots[file.root], ...file.path.split('/'))
  );
}

async function fetchTool(directory) {
  mkdirSync(directory, { recursive: true });
  const archive = path.join(directory, path.basename(new URL(pin.url).pathname));
  const response = await fetch(pin.url);
  if (!response.ok) fail(`${pin.url} answered ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length !== pin.sizeBytes)
    fail(`CodeSignTool is ${bytes.length} bytes, pinned ${pin.sizeBytes}`);
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (digest !== pin.sha256) fail(`CodeSignTool sha256 is ${digest}, pinned ${pin.sha256}`);
  writeFileSync(archive, bytes);
  const extracted = spawnSync('tar', ['-xf', archive, '-C', directory], { encoding: 'utf8' });
  if (extracted.status !== 0) fail(`could not extract CodeSignTool: ${extracted.stderr}`);
  if (!existsSync(path.join(directory, pin.jar))) fail(`${pin.jar} is not in the archive`);
  if (process.env.GITHUB_ENV)
    appendFileSync(process.env.GITHUB_ENV, `SOTY_CODESIGNTOOL_DIR=${directory}\n`);
  process.stdout.write(`CodeSignTool ${pin.version} verified in ${directory}\n`);
}

function verify(argumentsList, signing) {
  if (process.platform !== 'win32')
    fail('signatures are verified on Windows (Get-AuthenticodeSignature)');
  const installer = option(argumentsList, '--installer');
  const host = option(argumentsList, '--host');
  // Every file the payload step was due to sign is signed now, so the same
  // selection, run again, must come back empty of unsigned files; the files
  // themselves are checked for whose signature they carry.
  const expected = [
    installer,
    ...HOST_FILES_TO_SIGN.map(name => path.join(host, name)),
    ...(signing.scope === 'full'
      ? listFiles(path.join(option(argumentsList, '--stage'), 'runtime'))
          .filter(name => /\.(?:exe|dll)$/iu.test(name))
          .map(name => path.join(option(argumentsList, '--stage'), 'runtime', ...name.split('/')))
      : [])
  ];
  const script =
    '$paths = $env:SOTY_VERIFY_PATHS | ConvertFrom-Json; ' +
    '@($paths | ForEach-Object { $s = Get-AuthenticodeSignature -LiteralPath $_; ' +
    '[pscustomobject]@{ path = $_; status = [string]$s.Status; ' +
    'signer = $s.SignerCertificate.Subject; timestamper = $s.TimeStamperCertificate.Subject } }) ' +
    '| ConvertTo-Json -Depth 3';
  const result = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', script],
    {
      encoding: 'utf8',
      env: { ...process.env, SOTY_VERIFY_PATHS: JSON.stringify(expected) }
    }
  );
  if (result.status !== 0) fail(`Get-AuthenticodeSignature failed: ${result.stderr}`);
  const parsed = JSON.parse(result.stdout);
  const entries = Array.isArray(parsed) ? parsed : [parsed];
  // Runtime binaries that came signed by their own publisher (node.exe, the
  // Microsoft runtime) keep that publisher: only their validity is ours to check.
  // Everything else -- the installer, the host, what the payload step signed --
  // must be Valid, ours and timestamped.
  const ours = new Set([installer, ...HOST_FILES_TO_SIGN.map(name => path.join(host, name))]);
  const problems = entries.flatMap(entry =>
    ours.has(entry.path) || isSignedBy(entry, signing.expectedPublisher)
      ? signatureProblems([entry], signing.expectedPublisher)
      : entry.status === 'Valid'
        ? []
        : [`${entry.path}: signature status is ${entry.status}`]
  );
  for (const entry of entries) {
    process.stdout.write(`${entry.status}  ${entry.signer ?? '-'}  ${entry.path}\n`);
  }
  if (problems.length > 0) fail(`\n  ${problems.join('\n  ')}`);
  process.stdout.write(`Signatures verified: ${entries.length} files\n`);
}

const [command, ...rest] = process.argv.slice(2);
switch (command) {
  case 'plan': {
    const signing = config();
    if (process.env.GITHUB_OUTPUT)
      appendFileSync(process.env.GITHUB_OUTPUT, `mode=${signing.mode}\n`);
    // The later steps read the same configuration; the secrets they are given
    // again by the workflow, the rest is carried from here.
    if (signing.mode !== 'off' && process.env.GITHUB_ENV) {
      appendFileSync(
        process.env.GITHUB_ENV,
        `SOTY_WINDOWS_SIGNING=${signing.mode}\n` +
          `SOTY_WINDOWS_SIGNING_SCOPE=${signing.scope}\n` +
          `SOTY_WINDOWS_SIGNING_PUBLISHER=${signing.expectedPublisher}\n`
      );
    }
    process.stdout.write(
      signing.mode === 'off'
        ? '::notice title=Windows installer is unsigned::SOTY_WINDOWS_SIGNING is off for this run.\n'
        : `Windows signing: ${signing.mode}, scope ${signing.scope}, publisher CN=${signing.expectedPublisher}\n`
    );
    break;
  }
  case 'fetch-tool':
    enabledConfig();
    if (!rest[0]) fail('fetch-tool <dir> is required');
    await fetchTool(path.resolve(rest[0]));
    break;
  case 'payload': {
    const signing = enabledConfig();
    const targets = payloadTargets(rest, signing);
    process.stdout.write(`${targets.length} payload files to sign (scope ${signing.scope})\n`);
    for (const file of targets) signOne(file, signing);
    break;
  }
  case '--one':
    if (!rest[0]) fail('--one <file> is required');
    signOne(path.resolve(rest[0]), enabledConfig());
    break;
  case 'verify':
    verify(rest, enabledConfig());
    break;
  default:
    fail(
      `unknown command ${command ?? '(none)'}; expected plan, fetch-tool, payload, --one or verify`
    );
}
