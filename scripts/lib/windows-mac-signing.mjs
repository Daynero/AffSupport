// Signing the Windows installer on the maintainer's Mac, with a key that never
// leaves its card or token.
//
// The release runner downloads the installer the build-only Windows run
// smoke-tested and uploads it to the release itself (attachWindowsInstaller in
// scripts/lib/release/step-adapter.mjs). With SOTY_WINDOWS_MAC_SIGNING on, it
// signs that file in between, with jsign, and proves the signed file is the
// tested one plus a signature (scripts/lib/windows-authenticode.mjs). The CLI is
// scripts/sign-windows-installer-mac.mjs. Only the outer installer is signed
// here: what is inside it was compiled on Windows and stays as it was.

export const MAC_SIGNING_MODES = ['off', 'jsign'];

/**
 * jsign keystore types this pipeline accepts: the cards and tokens a person
 * can hold, plus Certum's cloud. `CRYPTOCERTUM` talks to a Certum card over
 * PC/SC directly; `PKCS11` takes a SunPKCS11 configuration file naming any
 * module (Certum's, OpenSC, SoftHSM in the tests).
 */
export const MAC_SIGNING_STORETYPES = [
  'CRYPTOCERTUM',
  'PKCS11',
  'OPENSC',
  'PIV',
  'YUBIKEY',
  'ETOKEN',
  'CERTUMCLOUD'
];

/** Certum's RFC 3161 timestamping service, free with its certificates. */
export const DEFAULT_TIMESTAMP_URL = 'http://time.certum.pl';

/** The login Keychain item the PIN is read from: service and account. */
export const DEFAULT_PIN_KEYCHAIN = { service: 'soty-windows-signing', account: 'pin' };

export class MacSigningConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'MacSigningConfigError';
  }
}

const hasControlCharacter = value => [...value].some(character => character.charCodeAt(0) < 0x20);

/**
 * The configuration from the environment. Off unless SOTY_WINDOWS_MAC_SIGNING
 * is `jsign`; once on, everything it needs must be named, or it refuses.
 */
export function resolveMacSigning(env) {
  const mode = (env.SOTY_WINDOWS_MAC_SIGNING ?? '').trim() || 'off';
  if (!MAC_SIGNING_MODES.includes(mode)) {
    throw new MacSigningConfigError(
      `SOTY_WINDOWS_MAC_SIGNING is "${mode}"; expected one of ${MAC_SIGNING_MODES.join(', ')}`
    );
  }
  if (mode === 'off') return { mode };
  const storetype = (env.SOTY_WINDOWS_MAC_SIGNING_STORETYPE ?? '').trim().toUpperCase();
  if (!MAC_SIGNING_STORETYPES.includes(storetype)) {
    throw new MacSigningConfigError(
      `SOTY_WINDOWS_MAC_SIGNING_STORETYPE is "${storetype}"; expected one of ${MAC_SIGNING_STORETYPES.join(', ')}`
    );
  }
  const keystore = (env.SOTY_WINDOWS_MAC_SIGNING_KEYSTORE ?? '').trim();
  if (storetype === 'PKCS11' && !keystore) {
    throw new MacSigningConfigError(
      'SOTY_WINDOWS_MAC_SIGNING_KEYSTORE must name the SunPKCS11 configuration file for PKCS11'
    );
  }
  const alias = (env.SOTY_WINDOWS_MAC_SIGNING_ALIAS ?? '').trim();
  if (!alias) throw new MacSigningConfigError('SOTY_WINDOWS_MAC_SIGNING_ALIAS is not set');
  const publisher = (env.SOTY_WINDOWS_SIGNING_PUBLISHER ?? '').trim();
  if (!publisher) {
    throw new MacSigningConfigError(
      'SOTY_WINDOWS_SIGNING_PUBLISHER is not set: name the certificate subject CN'
    );
  }
  for (const [name, value] of [
    ['SOTY_WINDOWS_MAC_SIGNING_ALIAS', alias],
    ['SOTY_WINDOWS_SIGNING_PUBLISHER', publisher],
    ['SOTY_WINDOWS_MAC_SIGNING_KEYSTORE', keystore]
  ]) {
    if (hasControlCharacter(value))
      throw new MacSigningConfigError(`${name} contains a control character`);
  }
  const timestampUrl = (env.SOTY_WINDOWS_MAC_SIGNING_TSA ?? '').trim() || DEFAULT_TIMESTAMP_URL;
  if (!/^https?:\/\/\S+$/u.test(timestampUrl)) {
    throw new MacSigningConfigError(`SOTY_WINDOWS_MAC_SIGNING_TSA is not a URL: ${timestampUrl}`);
  }
  return {
    mode,
    storetype,
    keystore: keystore || null,
    alias,
    publisher,
    timestampUrl,
    certfile: (env.SOTY_WINDOWS_MAC_SIGNING_CERTFILE ?? '').trim() || null,
    pinKeychain: {
      service:
        (env.SOTY_WINDOWS_MAC_SIGNING_PIN_SERVICE ?? '').trim() || DEFAULT_PIN_KEYCHAIN.service,
      account: DEFAULT_PIN_KEYCHAIN.account
    }
  };
}

/**
 * Arguments for `java -jar jsign.jar`, signing `file` in place. The PIN is
 * passed by the name of an environment variable (`env:`), never as a value, so
 * it is on no command line a process listing could show.
 */
export function jsignArguments({ jar, config, file, pinVariable }) {
  return [
    '-jar',
    jar,
    'sign',
    '--storetype',
    config.storetype,
    ...(config.keystore ? ['--keystore', config.keystore] : []),
    '--storepass',
    `env:${pinVariable}`,
    '--alias',
    config.alias,
    ...(config.certfile ? ['--certfile', config.certfile] : []),
    '--alg',
    'SHA-256',
    '--tsaurl',
    config.timestampUrl,
    '--tsmode',
    'RFC3161',
    '--tsretries',
    '3',
    '--tsretrywait',
    '10',
    file
  ];
}

/**
 * What `osslsigncode verify` established, from its report: the signature
 * verified against the trusted roots, the timestamp verified, and who signed.
 */
export function parseOsslsigncodeVerify(output) {
  const subjects = [...output.matchAll(/^\s*Subject:\s*(.+)$/gmu)].map(match => match[1].trim());
  return {
    signatureOk: /^Signature verification: ok$/mu.test(output),
    timestampOk: /^Timestamp Server Signature verification: ok$/mu.test(output),
    succeeded: /^Succeeded$/mu.test(output) && !/^Failed$/mu.test(output),
    signer: subjects[0] ?? null
  };
}

/** The CN of an OpenSSL one-line subject (`CN=x,O=y` or `C=UA, CN=x`). */
export function subjectCommonName(subject) {
  const part = (subject ?? '')
    .split(/,\s*/u)
    .find(candidate => candidate.trim().toUpperCase().startsWith('CN='));
  return part ? part.trim().slice(3) : null;
}

/** Problems with a verification report, for a release that must be signed by `publisher`. */
export function verificationProblems(report, publisher) {
  const problems = [];
  if (!report.signatureOk || !report.succeeded) problems.push('the signature does not verify');
  if (!report.timestampOk) problems.push('the signature carries no verified timestamp');
  const commonName = subjectCommonName(report.signer);
  if (!commonName || commonName.toLowerCase() !== publisher.toLowerCase())
    problems.push(`signed by "${report.signer ?? 'nobody'}", expected CN=${publisher}`);
  return problems;
}
