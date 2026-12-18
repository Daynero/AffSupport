// Signs the Windows installer on the maintainer's Mac with jsign, using a key on
// a card or token, and proves the result.
//
//   node scripts/sign-windows-installer-mac.mjs fetch-tool
//       downloads the pinned jsign (packaging/windows/signing.json)
//   node scripts/sign-windows-installer-mac.mjs sign --in <unsigned.exe> --out <signed.exe> --record <json>
//       signs a copy, verifies it, writes the record the release runner reads
//
// Configuration: scripts/lib/windows-mac-signing.mjs (SOTY_WINDOWS_MAC_SIGNING_*).
// The PIN comes from the login Keychain (service `soty-windows-signing`, account
// `pin`, stored by the maintainer), or from SOTY_WINDOWS_MAC_SIGNING_PIN when set
// (the tests). It reaches jsign through an environment variable only.
//
// Proof, all of it required before the record is written:
//   - the signed file's Authenticode digest is the tested installer's, and that
//     digest is inside the signature (scripts/lib/windows-authenticode.mjs);
//   - `osslsigncode verify` accepts the signature and its timestamp against the
//     macOS system roots (or SOTY_WINDOWS_MAC_SIGNING_CA_FILE);
//   - the signer's CN is SOTY_WINDOWS_SIGNING_PUBLISHER.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { authenticodeDigest, signedCopyProblems } from './lib/windows-authenticode.mjs';
import {
  DEFAULT_PIN_KEYCHAIN,
  jsignArguments,
  parseOsslsigncodeVerify,
  resolveMacSigning,
  verificationProblems
} from './lib/windows-mac-signing.mjs';
import { hasEmbeddedSignature } from './lib/windows-signing.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(here, '..');
const pin = JSON.parse(
  readFileSync(path.join(repositoryRoot, 'packaging', 'windows', 'signing.json'), 'utf8')
).jsign;
const PIN_VARIABLE = 'SOTY_JSIGN_PIN';

/**
 * @param {string} message
 * @returns {never}
 */
function fail(message) {
  process.stderr.write(`WINDOWS_MAC_SIGNING_FAILED: ${message}\n`);
  process.exit(1);
}

/**
 * @param {string[]} argumentsList
 * @param {string} name
 */
function option(argumentsList, name) {
  const index = argumentsList.indexOf(name);
  const value = index === -1 ? undefined : argumentsList[index + 1];
  if (!value) return fail(`${name} <path> is required`);
  return path.resolve(value);
}

function config() {
  try {
    const signing = resolveMacSigning(process.env);
    if (signing.mode === 'off')
      return fail('SOTY_WINDOWS_MAC_SIGNING is off; nothing may be signed');
    return signing;
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
}

const sha256 = (/** @type {Buffer} */ bytes) => createHash('sha256').update(bytes).digest('hex');

function jarPath() {
  return (
    process.env.SOTY_JSIGN_JAR ||
    path.join(repositoryRoot, 'release', 'tools', `jsign-${pin.version}.jar`)
  );
}

/** The pinned jsign, downloaded once and checked every time it is used. */
async function ensureJsign() {
  const jar = jarPath();
  if (!existsSync(jar)) {
    const response = await fetch(pin.url);
    if (!response.ok) return fail(`${pin.url} answered ${response.status}`);
    mkdirSync(path.dirname(jar), { recursive: true });
    writeFileSync(jar, Buffer.from(await response.arrayBuffer()));
  }
  const bytes = readFileSync(jar);
  if (bytes.length !== pin.sizeBytes || sha256(bytes) !== pin.sha256) {
    rmSync(jar, { force: true });
    return fail(`${jar} is not jsign ${pin.version} as pinned (size or sha256 differ); removed`);
  }
  return jar;
}

function javaExecutable() {
  return process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', 'java') : 'java';
}

/** @param {{service: string, account: string}} keychain */
function readPin(keychain) {
  if (process.env.SOTY_WINDOWS_MAC_SIGNING_PIN) return process.env.SOTY_WINDOWS_MAC_SIGNING_PIN;
  const found = spawnSync(
    'security',
    ['find-generic-password', '-s', keychain.service, '-a', keychain.account, '-w'],
    { encoding: 'utf8' }
  );
  const value = (found.stdout ?? '').replace(/\n$/u, '');
  if (found.status !== 0 || !value) {
    return fail(
      `no PIN in the login Keychain (service "${keychain.service}", account "${keychain.account}"); ` +
        `the maintainer stores it once: security add-generic-password -s ${keychain.service} -a ${keychain.account} -w`
    );
  }
  return value;
}

/** The roots osslsigncode checks the signature and the timestamp against. */
function trustedRoots(scratch) {
  if (process.env.SOTY_WINDOWS_MAC_SIGNING_CA_FILE)
    return process.env.SOTY_WINDOWS_MAC_SIGNING_CA_FILE;
  const exported = spawnSync(
    'security',
    ['find-certificate', '-a', '-p', '/System/Library/Keychains/SystemRootCertificates.keychain'],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
  );
  if (exported.status !== 0 || !exported.stdout.includes('BEGIN CERTIFICATE'))
    return fail('could not export the macOS system roots');
  const file = path.join(scratch, 'roots.pem');
  writeFileSync(file, exported.stdout);
  return file;
}

/** @param {string[]} argumentsList */
async function sign(argumentsList) {
  const signing = config();
  const input = option(argumentsList, '--in');
  const output = option(argumentsList, '--out');
  const recordFile = option(argumentsList, '--record');
  if (!existsSync(input)) return fail(`${input} does not exist`);
  const unsigned = readFileSync(input);
  if (hasEmbeddedSignature(unsigned)) return fail(`${input} is already signed`);
  if (spawnSync('osslsigncode', ['--version'], { encoding: 'utf8' }).status !== 0)
    return fail('osslsigncode is not installed (brew install osslsigncode)');
  const jar = await ensureJsign();
  const scratch = mkdtempSync(path.join(tmpdir(), 'soty-windows-sign-'));
  try {
    mkdirSync(path.dirname(output), { recursive: true });
    rmSync(recordFile, { force: true });
    copyFileSync(input, output);
    const signed = spawnSync(
      javaExecutable(),
      jsignArguments({ jar, config: signing, file: output, pinVariable: PIN_VARIABLE }),
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          [PIN_VARIABLE]: readPin(signing.pinKeychain ?? DEFAULT_PIN_KEYCHAIN)
        },
        timeout: 5 * 60_000
      }
    );
    process.stdout.write(`${signed.stdout ?? ''}${signed.stderr ?? ''}`);
    if (signed.status !== 0) throw new Error(`jsign exited ${signed.status}`);

    const signedBytes = readFileSync(output);
    const problems = signedCopyProblems(unsigned, signedBytes);
    const roots = trustedRoots(scratch);
    const verified = spawnSync(
      'osslsigncode',
      ['verify', '-in', output, '-CAfile', roots, '-TSA-CAfile', roots],
      { encoding: 'utf8' }
    );
    const report = parseOsslsigncodeVerify(`${verified.stdout ?? ''}${verified.stderr ?? ''}`);
    if (verified.status !== 0) problems.push(`osslsigncode verify exited ${verified.status}`);
    problems.push(...verificationProblems(report, signing.publisher));
    if (problems.length > 0) throw new Error(problems.join('; '));

    const record = {
      schemaVersion: 1,
      unsignedInstallerSha256: sha256(unsigned),
      signedInstallerSha256: sha256(signedBytes),
      authenticodeDigest: authenticodeDigest(signedBytes),
      publisher: signing.publisher,
      timestamped: true,
      tool: `jsign ${pin.version} (${signing.storetype})`,
      signedAt: new Date().toISOString()
    };
    writeFileSync(recordFile, JSON.stringify(record, null, 2) + '\n');
    process.stdout.write(
      `Signed ${path.basename(output)}: ${record.signedInstallerSha256} (CN=${signing.publisher}, timestamped)\n`
    );
  } catch (error) {
    rmSync(output, { force: true });
    return fail(error instanceof Error ? error.message : String(error));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

const [command, ...rest] = process.argv.slice(2);
if (command === 'fetch-tool') {
  process.stdout.write(`jsign ${pin.version} verified at ${await ensureJsign()}\n`);
} else if (command === 'sign') {
  await sign(rest);
} else {
  fail(`unknown command ${command ?? '(none)'}; expected fetch-tool or sign`);
}
