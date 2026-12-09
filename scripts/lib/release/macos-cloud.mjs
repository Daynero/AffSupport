/**
 * Where the Mac packages of a release are built, and what the hosted build needs.
 *
 * Packaging both Mac targets is the heaviest thing a release does, and until
 * now all of it was done on the owner's laptop: twenty minutes of compiling,
 * signing and waiting for Apple during which the machine could do nothing else.
 *
 * The work is now divided by what it needs. Building the app -- the install,
 * the compile, the copying -- needs nothing secret, so GitHub's Macs do it,
 * started with the release rather than after everything else. Vouching for it
 * needs the Developer ID and the notary's credentials, and those stay where
 * they are: the release machine collects the app, signs over it, has Apple
 * notarize it, makes the disk image and signs that too
 * (scripts/finish-mac-package.sh, scripts/package-dmg.sh). No secret of the
 * release is given to GitHub at all.
 *
 * The workflow can also be asked to sign there (`trust=developer-id`), with
 * the identity in a GitHub Environment. The release runner does not ask for
 * that; it is kept for a day the owner decides otherwise, and has never been
 * proven with a real identity.
 *
 * This module is the one place that names the pieces, so the workflow, the
 * runner, the preflight and the owner's setup script cannot drift apart: a test
 * holds each of them to the names below.
 *
 * What is deliberately NOT here: the key that signs the release manifest and
 * the seed that signs update descriptors. Those stay on the release machine
 * whichever way the app is signed.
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

/** The two targets a release ships, in the order they are named everywhere. */
export const MACOS_CLOUD_TARGETS = Object.freeze(['arm64', 'x64']);

/**
 * What a hosted build may be asked to do about trust.
 *
 * `adhoc`: build the app, sign it ad-hoc so it is whole, and stop -- no disk
 * image, no secret. `developer-id`: sign, notarize and image it there, with the
 * environment's secrets.
 */
export const MACOS_CLOUD_TRUSTS = Object.freeze(['adhoc', 'developer-id']);

/** What the release runner asks for: the app only. The trust is added here. */
export const MACOS_CLOUD_BUILD_TRUST = 'adhoc';

/** The signing chain's own account of what it signed, which travels with the archive. */
export const MACOS_CLOUD_SUMMARY = 'signing.json';

/**
 * The artifact of one target: the archive of the app, its digest and the
 * signing summary -- and, from a build that signed there, the image too.
 */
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

/** The artifact of one target's record, read by `seal` and by nobody else. */
export const macosCloudRecordArtifact = arch => `macos-${arch}-record`;

/**
 * `SOTY_RELEASE_BETA_BUILD`: where `beta_package` gets Soty Beta.app.
 *
 * `github` asks the hosted macOS build (job `beta` of {@link MACOS_CLOUD_WORKFLOW})
 * for it and collects it; `local` (the default) builds it on this Mac as
 * before. The default stays local until the workflow with that job is on
 * main: the runner dispatches with `--ref main`, and an input main's copy does
 * not know would refuse the whole macOS dispatch. A hosted beta is only asked
 * for when the Mac apps are built on GitHub too -- it is the same run.
 *
 * @param {Record<string, string | undefined>} [env]
 * @returns {'github' | 'local'}
 */
export function betaBuildMode(env = process.env) {
  const value = env.SOTY_RELEASE_BETA_BUILD;
  if (value === undefined || value === '') return 'local';
  if (value === 'github' || value === 'local') return value;
  throw new Error('BETA_BUILD_MODE_INVALID');
}

/**
 * The hosted beta build of one target (job `beta`): Soty Beta.app's archive,
 * its digest, the signing summary and {@link MACOS_CLOUD_BETA_RECORD}.
 */
export const macosCloudBetaArtifact = arch => `macos-${arch}-beta`;

/** What a hosted beta job says it built (scripts/release-beta-env.mjs `record`). */
export const MACOS_CLOUD_BETA_RECORD = 'beta-record.json';

const DIGEST = /^[a-f0-9]{64}$/u;
const sealedFile = file =>
  typeof file?.name === 'string' &&
  /^[A-Za-z0-9][A-Za-z0-9._-]{0,200}$/u.test(file.name) &&
  DIGEST.test(file.sha256 ?? '') &&
  Number.isSafeInteger(file.bytes) &&
  file.bytes > 0;

/**
 * Checks the proof a hosted Mac build left, and returns it normalized.
 *
 * The proof is worth something only bound to the commit, to the run it came
 * from, and to the trust and update policy that were asked for: a green run of
 * another commit, or an ad-hoc build offered where a Developer ID one was
 * requested, is somebody else's evidence however well formed. The same check
 * is made where the proof is written (`seal`) and where it is read (the release
 * runner), so the two cannot disagree about what a proof is.
 *
 * What a proof names depends on what was asked. An ad-hoc build made the app
 * and nothing else: its proof names the archive and the signing summary, and
 * an image in it would be one nobody asked for. A Developer ID build made the
 * image as well, and its proof must name it.
 *
 * @param {any} proof
 * @param {{sourceSha: string, workflowRunId: string, trust: string, nativeUpdates: string, names?: Record<string, string>}} binding
 */
export function validateMacosCloudEvidence(proof, binding) {
  const targets = MACOS_CLOUD_TARGETS.map(arch => `macos-${arch}`);
  const imaged = binding.trust === 'developer-id';
  const signedAsAsked = signing =>
    imaged
      ? signing?.identity === 'developer-id' &&
        signing.notarized === true &&
        signing.stapled === true &&
        /^[A-Z0-9]{10}$/u.test(signing.teamId ?? '')
      : signing?.identity === 'adhoc' && signing.notarized === false;
  if (
    proof?.schemaVersion !== 1 ||
    !/^[a-f0-9]{40}$/u.test(binding.sourceSha ?? '') ||
    !/^\d{1,32}$/u.test(binding.workflowRunId ?? '') ||
    !MACOS_CLOUD_TRUSTS.includes(binding.trust) ||
    !MACOS_CLOUD_NATIVE_UPDATE_POLICIES.includes(binding.nativeUpdates) ||
    proof.sourceSha !== binding.sourceSha ||
    proof.workflowRunId !== binding.workflowRunId ||
    proof.trust !== binding.trust ||
    proof.nativeUpdates !== binding.nativeUpdates ||
    proof.validation !== 'passed' ||
    Number.isNaN(Date.parse(proof.sealedAt ?? '')) ||
    !proof.targets ||
    Object.keys(proof.targets).sort().join() !== [...targets].sort().join() ||
    targets.some(target => {
      const made = proof.targets[target];
      // The release names its images; an archive is the same name with `.zip`.
      const archiveName = binding.names?.[target]?.replace(/\.dmg$/u, '.zip');
      return (
        !sealedFile(made?.archive) ||
        !made.archive.name.endsWith('.zip') ||
        (archiveName && made.archive.name !== archiveName) ||
        !sealedFile(made.summary) ||
        made.summary.name !== MACOS_CLOUD_SUMMARY ||
        (imaged
          ? !sealedFile(made.image) ||
            made.image.name !== made.archive.name.replace(/\.zip$/u, '.dmg')
          : made.image !== undefined) ||
        !signedAsAsked(made.signing)
      );
    })
  )
    throw new Error('MACOS_RELEASE_EVIDENCE_UNPROVEN');
  return {
    schemaVersion: 1,
    sourceSha: proof.sourceSha,
    workflowRunId: proof.workflowRunId,
    trust: proof.trust,
    nativeUpdates: proof.nativeUpdates,
    validation: 'passed',
    sealedAt: proof.sealedAt,
    targets: Object.fromEntries(
      targets.map(target => {
        const made = proof.targets[target];
        const file = ({ name, sha256, bytes }) => ({ name, sha256, bytes });
        return [
          target,
          {
            ...(imaged ? { image: file(made.image) } : {}),
            archive: file(made.archive),
            summary: file(made.summary),
            signing: {
              identity: made.signing.identity,
              teamId: made.signing.teamId ?? null,
              notarized: made.signing.notarized,
              stapled: made.signing.stapled === true
            }
          }
        ];
      })
    )
  };
}
