/**
 * Where the Mac packages of a release are built, and what the hosted build needs.
 *
 * Packaging both Mac targets is the heaviest thing a release does, and until
 * now it was done on the owner's laptop: twenty minutes of compiling, signing
 * and waiting for Apple during which the machine could do nothing else and
 * could not be closed. The hosted build does the same work with the same
 * scripts on GitHub's Macs, started with the release rather than after
 * everything else, and the laptop only collects the result and checks it.
 *
 * This module is the one place that names the pieces, so the workflow, the
 * runner, the preflight and the owner's setup script cannot drift apart: a test
 * holds each of them to the names below.
 *
 * What is deliberately NOT here: the key that signs the release manifest and
 * the seed that signs update descriptors. Those stay on the release machine.
 * A hosted environment that leaks can then produce a signed, notarized app --
 * which is bad -- but cannot make a single installed copy accept it as an
 * update, because nothing it holds can sign what installed copies trust.
 */

/** The workflow file, as `gh workflow run` names it. */
export const MACOS_CLOUD_WORKFLOW = 'release-macos.yml';

/** The GitHub Environment that holds the signing secrets, and nothing else does. */
export const MACOS_CLOUD_ENVIRONMENT = 'release';

/** The Developer ID identity: both are needed, there is no alternative. */
export const MACOS_CLOUD_SIGNING_SECRETS = Object.freeze([
  'MACOS_CERTIFICATE_P12',
  'MACOS_CERTIFICATE_PASSWORD'
]);

/**
 * What `notarytool` authenticates with. Apple accepts either; one complete set
 * is required and a half of each is not a set.
 */
export const MACOS_CLOUD_NOTARY_SECRETS = Object.freeze({
  'api-key': Object.freeze(['MACOS_NOTARY_KEY_P8', 'MACOS_NOTARY_KEY_ID', 'MACOS_NOTARY_ISSUER_ID']),
  'apple-id': Object.freeze([
    'MACOS_NOTARY_APPLE_ID',
    'MACOS_NOTARY_TEAM_ID',
    'MACOS_NOTARY_PASSWORD'
  ])
});

/** Every name the environment may hold for this build. */
export const MACOS_CLOUD_SECRET_NAMES = Object.freeze([
  ...MACOS_CLOUD_SIGNING_SECRETS,
  ...Object.values(MACOS_CLOUD_NOTARY_SECRETS).flat()
]);

/** The two places a release may build its Mac packages. */
export const MACOS_BUILD_MODES = Object.freeze(['github', 'local']);

/**
 * `SOTY_RELEASE_MACOS_BUILD`: `github` (the default) or `local`.
 *
 * Anything else is a typo, and a typo must not quietly choose the laptop -- or
 * quietly choose the cloud for somebody who wrote `locl`.
 *
 * @param {Record<string, string | undefined>} [env]
 * @returns {'github' | 'local'}
 */
export function macosBuildMode(env = process.env) {
  const value = env.SOTY_RELEASE_MACOS_BUILD;
  if (value === undefined || value === '') return 'github';
  if (value === 'github' || value === 'local') return value;
  throw new Error('MACOS_BUILD_MODE_INVALID');
}

/**
 * Which required secrets the environment does not hold.
 *
 * Takes names only -- GitHub never returns a secret's value and nothing here
 * asks for one. With no notary set started, the API-key set is named, since it
 * is the one Apple recommends for automation; with one started, its own missing
 * members are named, so the answer is always "add exactly these".
 *
 * @param {Iterable<string>} present names the environment holds
 * @returns {string[]} names to add; empty when the build can sign and notarize
 */
export function missingCloudSecrets(present) {
  const held = new Set(present);
  const missing = MACOS_CLOUD_SIGNING_SECRETS.filter(name => !held.has(name));
  const sets = Object.values(MACOS_CLOUD_NOTARY_SECRETS);
  if (sets.some(set => set.every(name => held.has(name)))) return missing;
  const started = sets
    .map(set => set.filter(name => !held.has(name)))
    .filter((absent, index) => absent.length < sets[index].length)
    .sort((a, b) => a.length - b.length)[0];
  return [...missing, ...(started ?? MACOS_CLOUD_NOTARY_SECRETS['api-key'])];
}

/** The two targets a release ships, in the order they are named everywhere. */
export const MACOS_CLOUD_TARGETS = Object.freeze(['arm64', 'x64']);

/** The artifact of one target: the image, the archive and their digests. */
export const macosCloudPackageArtifact = arch => `macos-${arch}-package`;

/** The artifact that vouches for the whole run, published only after both targets passed. */
export const MACOS_CLOUD_EVIDENCE_ARTIFACT = 'macos-release-evidence';

/**
 * Update policies the hosted build can honour.
 *
 * `enabled` wants the qualification record at packaging time, and that record
 * is a file on the release machine about a package that already exists; a
 * release in that state packages locally.
 */
export const MACOS_CLOUD_NATIVE_UPDATE_POLICIES = Object.freeze(['disabled', 'deferred']);
