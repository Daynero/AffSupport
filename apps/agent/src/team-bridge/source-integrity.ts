/** Safe local diagnostic detail; contains no source identity or content. */
export type TeamSourceIntegrityReason = 'checksum_invalid' | 'checksum_mismatch' | 'size_mismatch';

/**
 * A source whose bytes are not the ones the server named. Its own module so both transfers —
 * Drive (`transfer.ts`) and R2 (`r2-transfer.ts`) — raise the same error without importing
 * each other.
 */
export class TeamSourceIntegrityError extends Error {
  readonly reason: TeamSourceIntegrityReason;
  constructor(reason: TeamSourceIntegrityReason) {
    super(reason === 'checksum_invalid' ? 'INVALID_RESPONSE' : 'SOURCE_CHANGED');
    this.reason = reason;
  }
}

/**
 * Whether what a re-stitch handed back is about the file that run downloaded.
 *
 * A profile carries the byte count of the file it was read from. The finding is stored under
 * the version of the downloaded bytes, so one read from any other file — a slot shared between
 * overlapping runs did exactly that before 1.8.2 — would be kept as this file's own, and every
 * later re-stitch of the video would be cut by it. Here, beside the error, so the upload
 * (`process.ts`) and the delivery to a folder (`download.ts`) ask the same question.
 */
export function discoveryDescribesSource(discovered: unknown, sourceSizeBytes: number): boolean {
  if (typeof discovered !== 'object' || discovered === null) return false;
  const profile = (discovered as { profile?: unknown }).profile;
  return (
    typeof profile === 'object' &&
    profile !== null &&
    (profile as { sizeBytes?: unknown }).sizeBytes === sourceSizeBytes
  );
}
