// The record scripts/sign-windows-installer-mac.mjs writes, and what the
// release runner does with it.
//
// The Windows evidence from CI names the digest of the installer it tested.
// Once the Mac has signed that installer, the file on the release has another
// digest; the record is the link between the two, and the evidence passed on
// to `manifest` and the platform baseline names the signed bytes.

const DIGEST = /^[a-f0-9]{64}$/u;

/** A signature record, checked against what the runner itself knows. */
export function validateWindowsSignatureRecord(record, { unsignedInstallerSha256, publisher }) {
  if (
    record?.schemaVersion !== 1 ||
    !DIGEST.test(record.unsignedInstallerSha256 ?? '') ||
    !DIGEST.test(record.signedInstallerSha256 ?? '') ||
    !DIGEST.test(record.authenticodeDigest ?? '') ||
    record.unsignedInstallerSha256 === record.signedInstallerSha256 ||
    record.unsignedInstallerSha256 !== unsignedInstallerSha256 ||
    typeof record.publisher !== 'string' ||
    record.publisher.toLowerCase() !== String(publisher ?? '').toLowerCase() ||
    record.timestamped !== true
  )
    throw new Error('WINDOWS_SIGNATURE_UNPROVEN');
  return {
    schemaVersion: 1,
    unsignedInstallerSha256: record.unsignedInstallerSha256,
    signedInstallerSha256: record.signedInstallerSha256,
    authenticodeDigest: record.authenticodeDigest,
    publisher: record.publisher,
    timestamped: true,
    tool: typeof record.tool === 'string' ? record.tool : null
  };
}

/** The CI evidence, re-pointed at the signed installer the record vouches for. */
export function signedWindowsEvidence(evidence, signature) {
  if (signature.unsignedInstallerSha256 !== evidence.installerSha256)
    throw new Error('WINDOWS_SIGNATURE_NOT_OF_THIS_INSTALLER');
  return { ...evidence, installerSha256: signature.signedInstallerSha256 };
}
