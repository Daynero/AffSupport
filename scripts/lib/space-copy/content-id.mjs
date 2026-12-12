/**
 * 080: content identity of an R2 space file, the same arithmetic as
 * packages/shared/src/team/space-storage.ts (spacePartBytes, spacePartCount, spaceContentId)
 * and space-storage/uploads.ts (multipartObjectEtag). The script cannot import the shared
 * package (it is not built in an operator's checkout), so it carries this copy;
 * tests/space-copy-script.test.ts holds the two equal.
 */
import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';

const MIB = 1024 * 1024;
const GIB = 1024 * MIB;
export const MAX_OBJECT_BYTES = 100 * GIB;
export const DEFAULT_PART_BYTES = 16 * MIB;
export const LARGE_PART_BYTES = 64 * MIB;
export const LARGE_FILE_THRESHOLD_BYTES = 50 * GIB;
export const CONTENT_ID_SCHEME = 'soty-space-content/1';

/** @param {number} totalBytes */
function assertSize(totalBytes) {
  if (!Number.isSafeInteger(totalBytes) || totalBytes < 0 || totalBytes > MAX_OBJECT_BYTES)
    throw new RangeError('Object size out of range');
}

/** @param {number} totalBytes */
export function partBytes(totalBytes) {
  assertSize(totalBytes);
  return totalBytes > LARGE_FILE_THRESHOLD_BYTES ? LARGE_PART_BYTES : DEFAULT_PART_BYTES;
}

/** An empty file is still one (empty) part. @param {number} totalBytes */
export function partCount(totalBytes) {
  return Math.max(1, Math.ceil(totalBytes / partBytes(totalBytes)));
}

/**
 * Byte range of one part (1-based), end exclusive.
 * @param {number} totalBytes
 * @param {number} partNumber
 */
export function partRange(totalBytes, partNumber) {
  const count = partCount(totalBytes);
  if (!Number.isSafeInteger(partNumber) || partNumber < 1 || partNumber > count)
    throw new RangeError('Part number out of range');
  const size = partBytes(totalBytes);
  const start = (partNumber - 1) * size;
  return {
    start,
    end: Math.min(totalBytes, start + size),
    bytes: Math.min(size, totalBytes - start)
  };
}

/**
 * content_id = SHA-256 over the scheme, part size, total length and the ordered part MD5s.
 * @param {number} totalBytes
 * @param {readonly string[]} partMd5s 32 lowercase hex each
 */
export function contentId(totalBytes, partMd5s) {
  if (partMd5s.length !== partCount(totalBytes)) throw new RangeError('Part count mismatch');
  for (const md5 of partMd5s)
    if (!/^[0-9a-f]{32}$/u.test(md5)) throw new TypeError('A part MD5 is 32 lowercase hex');
  const canonical = [
    CONTENT_ID_SCHEME,
    String(partBytes(totalBytes)),
    String(totalBytes),
    ...partMd5s
  ].join('\n');
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

/** The ETag R2 gives a multipart object: MD5 over the parts' binary MD5s, then `-N`. */
export function multipartObjectEtag(/** @type {readonly string[]} */ partMd5s) {
  const joined = Buffer.concat(partMd5s.map(md5 => Buffer.from(md5, 'hex')));
  return `${createHash('md5').update(joined).digest('hex')}-${partMd5s.length}`;
}

/** A part ETag as R2 lists it (quoted or bare) → 32 lowercase hex, else null. */
export function normalizePartEtag(/** @type {unknown} */ value) {
  if (typeof value !== 'string') return null;
  const bare = /^"?([0-9a-fA-F]{32})"?$/u.exec(value.replace(/&quot;/gu, '"'))?.[1];
  return bare ? bare.toLowerCase() : null;
}

/**
 * Reads a local file once: each part's MD5 (and base64 for Content-MD5), the whole file's MD5
 * (what Drive calls md5Checksum), its SHA-256, and the content id.
 * @param {string} path
 * @param {number} totalBytes
 */
export async function hashFile(path, totalBytes) {
  const handle = await open(path, 'r');
  try {
    const whole = createHash('md5');
    const sha = createHash('sha256');
    const parts = [];
    const count = partCount(totalBytes);
    const buffer = Buffer.allocUnsafe(Math.min(partBytes(totalBytes), Math.max(totalBytes, 1)));
    for (let number = 1; number <= count; number += 1) {
      const range = partRange(totalBytes, number);
      const part = createHash('md5');
      let offset = 0;
      while (offset < range.bytes) {
        const { bytesRead } = await handle.read(
          buffer,
          0,
          range.bytes - offset,
          range.start + offset
        );
        if (bytesRead === 0) throw new Error('File shorter than declared');
        const chunk = buffer.subarray(0, bytesRead);
        part.update(chunk);
        whole.update(chunk);
        sha.update(chunk);
        offset += bytesRead;
      }
      parts.push(part.digest('hex'));
    }
    const { size } = await handle.stat();
    if (size !== totalBytes) throw new Error('File length differs from declared');
    return {
      partMd5s: parts,
      md5: whole.digest('hex'),
      sha256: sha.digest('hex'),
      contentId: contentId(totalBytes, parts)
    };
  } finally {
    await handle.close();
  }
}
