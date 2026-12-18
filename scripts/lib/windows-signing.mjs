// Authenticode signing rules for the Windows package.
//
// Pure functions, so the rules can be unit tested from macOS: which mode is on,
// which files are signed, the exact command line, and what counts as a good
// signature. The CLI that runs them on the Windows runner is
// scripts/sign-windows-files.mjs. Signing is off until the repository variable
// SOTY_WINDOWS_SIGNING names a provider; with it off, the package is built
// exactly as before.

/** Providers the pipeline can sign with. `off` builds the installer unsigned. */
export const WINDOWS_SIGNING_MODES = ['off', 'sslcom-esigner'];

/**
 * What is signed.
 *
 * `installer`: the installer, its uninstaller and the tray host — what Windows
 * shows a publisher for (SmartScreen, UAC, Smart App Control).
 * `full`: also every runtime binary that arrives without a signature of its own
 * (ffmpeg, ffprobe, whisper and its libraries) — what antivirus quarantines.
 * Each file is one signature from the provider's monthly allowance.
 */
export const WINDOWS_SIGNING_SCOPES = ['installer', 'full'];

/** Credentials the SSL.com eSigner provider reads; GitHub secrets, never files. */
export const ESIGNER_CREDENTIAL_VARIABLES = [
  'ES_USERNAME',
  'ES_PASSWORD',
  'ES_CREDENTIAL_ID',
  'ES_TOTP_SECRET'
];

export class WindowsSigningConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'WindowsSigningConfigError';
  }
}

/**
 * The signing configuration from the environment.
 *
 * Off unless SOTY_WINDOWS_SIGNING names a provider. Once on, it is all or
 * nothing: a missing credential or an unset expected publisher is an error,
 * never a quiet fall back to an unsigned installer that looks like a signed one.
 */
export function resolveWindowsSigning(env) {
  const mode = (env.SOTY_WINDOWS_SIGNING ?? '').trim() || 'off';
  if (!WINDOWS_SIGNING_MODES.includes(mode)) {
    throw new WindowsSigningConfigError(
      `SOTY_WINDOWS_SIGNING is "${mode}"; expected one of ${WINDOWS_SIGNING_MODES.join(', ')}`
    );
  }
  if (mode === 'off') return { mode };

  const scope = (env.SOTY_WINDOWS_SIGNING_SCOPE ?? '').trim() || 'installer';
  if (!WINDOWS_SIGNING_SCOPES.includes(scope)) {
    throw new WindowsSigningConfigError(
      `SOTY_WINDOWS_SIGNING_SCOPE is "${scope}"; expected one of ${WINDOWS_SIGNING_SCOPES.join(', ')}`
    );
  }
  const expectedPublisher = (env.SOTY_WINDOWS_SIGNING_PUBLISHER ?? '').trim();
  if (!expectedPublisher) {
    throw new WindowsSigningConfigError(
      'SOTY_WINDOWS_SIGNING_PUBLISHER is not set: name the certificate subject CN, so a ' +
        'signature by any other certificate fails the build'
    );
  }
  if ([...expectedPublisher].some(character => character.charCodeAt(0) < 0x20)) {
    throw new WindowsSigningConfigError(
      'SOTY_WINDOWS_SIGNING_PUBLISHER contains a control character'
    );
  }
  const missing = ESIGNER_CREDENTIAL_VARIABLES.filter(name => !(env[name] ?? '').trim());
  if (missing.length > 0) {
    throw new WindowsSigningConfigError(
      `signing is on (${mode}) but these secrets are not set: ${missing.join(', ')}`
    );
  }
  return {
    mode,
    scope,
    expectedPublisher,
    credentials: {
      username: env.ES_USERNAME.trim(),
      password: env.ES_PASSWORD,
      credentialId: env.ES_CREDENTIAL_ID.trim(),
      totpSecret: env.ES_TOTP_SECRET.trim()
    }
  };
}

const IMAGE_DIRECTORY_ENTRY_SECURITY = 4;
const PE32_MAGIC = 0x10b;
const PE32_PLUS_MAGIC = 0x20b;

/**
 * The certificate table (data directory 4) of a PE image: where an Authenticode
 * signature is embedded. Size 0 means the file carries no signature.
 */
export function peSecurityDirectory(buffer) {
  if (buffer.length < 0x40 || buffer.subarray(0, 2).toString('ascii') !== 'MZ') {
    return { ok: false, error: 'not a Windows executable (no MZ header)' };
  }
  const peOffset = buffer.readUInt32LE(0x3c);
  const optionalHeader = peOffset + 24;
  if (optionalHeader + 2 > buffer.length) {
    return { ok: false, error: 'PE header offset is out of range' };
  }
  if (buffer.subarray(peOffset, peOffset + 4).toString('ascii') !== 'PE\0\0') {
    return { ok: false, error: 'no PE signature' };
  }
  const magic = buffer.readUInt16LE(optionalHeader);
  let countOffset;
  if (magic === PE32_PLUS_MAGIC) countOffset = optionalHeader + 108;
  else if (magic === PE32_MAGIC) countOffset = optionalHeader + 92;
  else return { ok: false, error: `unknown optional header magic 0x${magic.toString(16)}` };
  const directories = countOffset + 4;
  if (countOffset + 4 > buffer.length) return { ok: false, error: 'optional header is truncated' };
  const count = buffer.readUInt32LE(countOffset);
  if (count <= IMAGE_DIRECTORY_ENTRY_SECURITY) return { ok: true, value: { offset: 0, size: 0 } };
  const entry = directories + IMAGE_DIRECTORY_ENTRY_SECURITY * 8;
  if (entry + 8 > buffer.length) return { ok: false, error: 'data directories are truncated' };
  return {
    ok: true,
    value: { offset: buffer.readUInt32LE(entry), size: buffer.readUInt32LE(entry + 4) }
  };
}

/** True when the image carries an embedded Authenticode signature. */
export function hasEmbeddedSignature(buffer) {
  const directory = peSecurityDirectory(buffer);
  return directory.ok && (directory.value?.size ?? 0) > 0;
}

/** The tray host: Windows shows its publisher on every start. */
export const HOST_FILES_TO_SIGN = ['SotyAgentHost.exe'];

const PORTABLE_EXECUTABLE = /\.(?:exe|dll)$/iu;

/**
 * The payload files to sign before the installer is compiled, as
 * `{ root: 'host' | 'stage', path }`.
 *
 * Only what ships without a signature is signed. A third-party binary that has
 * its own (node.exe from the OpenJS Foundation, the Microsoft runtime DLLs) is
 * left alone: re-signing would replace the original publisher's signature with
 * ours and spend a signature on it. The installer and its uninstaller are not
 * here: Inno Setup signs those itself while compiling, through the same command.
 *
 * `stageFiles`/`hostFiles` are `{ path, signed }` with `/` separated paths
 * relative to their root.
 */
export function selectFilesToSign({ scope, stageFiles, hostFiles }) {
  if (!WINDOWS_SIGNING_SCOPES.includes(scope))
    throw new WindowsSigningConfigError(`unknown scope ${scope}`);
  const selected = [];
  for (const name of HOST_FILES_TO_SIGN) {
    const file = hostFiles.find(candidate => candidate.path === name);
    if (!file) throw new WindowsSigningConfigError(`the tray host ${name} is missing`);
    if (!file.signed) selected.push({ root: 'host', path: name });
  }
  if (scope === 'full') {
    for (const file of stageFiles) {
      if (!file.path.startsWith('runtime/') || !PORTABLE_EXECUTABLE.test(file.path)) continue;
      if (!file.signed) selected.push({ root: 'stage', path: file.path });
    }
  }
  return selected;
}

/**
 * Arguments for `java` running SSL.com's CodeSignTool on one file, signed in
 * place and timestamped by the provider's TSA (CodeSignTool always does). The
 * credentials are on this command line, so it is never printed: callers log
 * `redactedCodeSignToolArguments` instead.
 */
export function codeSignToolArguments({ jarPath, file, credentials }) {
  return [
    '-jar',
    jarPath,
    'sign',
    `-username=${credentials.username}`,
    `-password=${credentials.password}`,
    `-credential_id=${credentials.credentialId}`,
    `-totp_secret=${credentials.totpSecret}`,
    `-input_file_path=${file}`,
    '-override=true'
  ];
}

export function redactedCodeSignToolArguments(argumentsList) {
  return argumentsList.map(argument =>
    /^-(?:username|password|credential_id|totp_secret)=/u.test(argument)
      ? argument.replace(/=.*$/su, '=***')
      : argument
  );
}

/**
 * CodeSignTool has been seen to print an error and still exit 0, so its exit
 * code is not the verdict: the output is read for the failure words too, and
 * the caller checks the file for an embedded signature afterwards.
 */
export function codeSignToolFailed({ status, output }) {
  if (status !== 0) return true;
  return /\berror\b|\bexception\b|\bfailed\b|invalid credentials/iu.test(output);
}

/**
 * The `/S` definition ISCC needs to sign the uninstaller and the installer with
 * the same script that signed the payload. `$q` is Inno's quote and `$f` the
 * quoted file it substitutes.
 */
export const ISCC_SIGN_TOOL_NAME = 'sotysign';

export function isccSignToolDefinition({ nodePath, scriptPath }) {
  return `/S${ISCC_SIGN_TOOL_NAME}=$q${nodePath}$q $q${scriptPath}$q --one $f`;
}

function commonName(subject) {
  return (subject ?? '')
    .split(/,\s*/u)
    .find(part => part.toLowerCase().startsWith('cn='))
    ?.slice(3);
}

/** True when the signer certificate's CN is the expected publisher. */
export function isSignedBy(entry, expectedPublisher) {
  const name = commonName(entry.signer);
  return name !== undefined && name.toLowerCase() === expectedPublisher.toLowerCase();
}

/**
 * Problems with what Get-AuthenticodeSignature reported, one line per fault.
 * Each entry: `{ path, status, signer, timestamper }`. A good signature is
 * Valid, made by the expected publisher's certificate, and timestamped — the
 * certificate expires long before the installer stops being downloaded, and an
 * untimestamped signature dies with it.
 */
export function signatureProblems(entries, expectedPublisher) {
  const problems = [];
  for (const entry of entries) {
    if (entry.status !== 'Valid') {
      problems.push(`${entry.path}: signature status is ${entry.status}`);
      continue;
    }
    if (!isSignedBy(entry, expectedPublisher)) {
      problems.push(
        `${entry.path}: signed by "${entry.signer ?? 'nobody'}", expected CN=${expectedPublisher}`
      );
    }
    if (!entry.timestamper) problems.push(`${entry.path}: signature carries no timestamp`);
  }
  return problems;
}

const TOTP_WINDOW_MS = 30_000;

/**
 * How long to wait before the next signing so its one-time code comes from a
 * window not used yet. `lastWindow` is the window (`floor(ms / 30 s)`) of the
 * previous signing, or null. A second of margin covers clock skew.
 */
export function totpWindowWait(now, lastWindow) {
  const current = Math.floor(now / TOTP_WINDOW_MS);
  if (lastWindow === null || !Number.isFinite(lastWindow) || lastWindow < current) return 0;
  return (lastWindow + 1) * TOTP_WINDOW_MS - now + 1_000;
}
