// The Authenticode digest of a PE image, and the proof that a signed installer
// is the unsigned one that passed the smoke, with a signature added.
//
// Signing a file changes three things and adds one: the optional header's
// CheckSum, the certificate-table entry (data directory 4), zero padding to an
// 8-byte boundary, and the certificate table itself at the end. The
// Authenticode digest skips the first two and stops before the table, so an
// unsigned image (padded the same way) and its signed copy have the same
// digest -- and that digest is what the signature signs. Pure functions; runs
// on any OS.
import { createHash } from 'node:crypto';
import { peSecurityDirectory } from './windows-signing.mjs';

const WIN_CERT_REVISION_2_0 = 0x0200;
const WIN_CERT_TYPE_PKCS_SIGNED_DATA = 0x0002;

/** Offsets of the fields the digest skips, or a failure. */
function digestLayout(buffer) {
  const directory = peSecurityDirectory(buffer);
  if (!directory.ok || !directory.value) return { ok: false, error: directory.error };
  const optionalHeader = buffer.readUInt32LE(0x3c) + 24;
  const magic = buffer.readUInt16LE(optionalHeader);
  const securityEntry = optionalHeader + (magic === 0x20b ? 112 : 96) + 4 * 8;
  return {
    ok: true,
    checksum: optionalHeader + 64,
    securityEntry,
    table: directory.value
  };
}

/**
 * SHA-256 Authenticode digest, hex. An unsigned image is hashed as it will be
 * once signed: padded with zeros to a multiple of 8 bytes.
 */
export function authenticodeDigest(buffer) {
  const layout = digestLayout(buffer);
  if (!layout.ok) throw new Error(`AUTHENTICODE_NOT_PE: ${layout.error}`);
  const table = layout.table ?? { offset: 0, size: 0 };
  const signed = table.size > 0;
  const end = signed ? table.offset : buffer.length;
  if (signed && table.offset + table.size !== buffer.length) {
    throw new Error('AUTHENTICODE_TRAILING_DATA: bytes follow the certificate table');
  }
  if (end < layout.securityEntry + 8) throw new Error('AUTHENTICODE_TRUNCATED');
  const hash = createHash('sha256');
  hash.update(buffer.subarray(0, layout.checksum));
  hash.update(buffer.subarray(layout.checksum + 4, layout.securityEntry));
  hash.update(buffer.subarray(layout.securityEntry + 8, end));
  if (!signed) hash.update(Buffer.alloc((8 - (end % 8)) % 8));
  return hash.digest('hex');
}

/** The DER PKCS#7 SignedData of the first (only) WIN_CERTIFICATE, or null. */
export function signatureBlob(buffer) {
  const layout = digestLayout(buffer);
  if (!layout.ok || !layout.table || layout.table.size === 0) return null;
  const { offset, size } = layout.table;
  if (offset + 8 > buffer.length || offset + size > buffer.length) return null;
  const length = buffer.readUInt32LE(offset);
  if (
    length < 8 ||
    length > size ||
    buffer.readUInt16LE(offset + 4) !== WIN_CERT_REVISION_2_0 ||
    buffer.readUInt16LE(offset + 6) !== WIN_CERT_TYPE_PKCS_SIGNED_DATA
  )
    return null;
  return buffer.subarray(offset + 8, offset + length);
}

/**
 * Problems with the claim "`signed` is `unsigned` plus a signature over it".
 * Empty means: same digest, and that digest is the one inside the signature.
 * Whether the signature itself verifies is osslsigncode's to say.
 */
export function signedCopyProblems(unsigned, signed) {
  let before;
  let after;
  try {
    before = authenticodeDigest(unsigned);
    after = authenticodeDigest(signed);
  } catch (error) {
    return [error instanceof Error ? error.message : String(error)];
  }
  const problems = [];
  const blob = signatureBlob(signed);
  if (peSecurityDirectory(unsigned).value?.size)
    problems.push('the input already carries a signature');
  if (!blob) problems.push('the signed file carries no PKCS#7 signature');
  if (before !== after)
    problems.push('the signed file is not the tested installer: its content differs');
  if (blob && !blob.includes(Buffer.from(after, 'hex')))
    problems.push('the signature does not sign this file');
  return problems;
}
