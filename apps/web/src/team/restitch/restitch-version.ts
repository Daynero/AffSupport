/**
 * The version a re-stitch preparation record of a video is keyed to (owner, 2026-12-04).
 *
 * A record describes bytes, so it is valid only while the file holds them. A file of a Drive
 * space names its bytes by its Drive version; a file of an R2 space has none and names them by
 * its content id — the version the server compares an R2 record with (20261226950000) and the
 * one the agent reports for an R2 source. Null when neither is known: nothing is reused or
 * stored for such a file, it is simply read again.
 */

import { spaceMaterialOf } from '../../api/space-storage';

export function restitchSourceVersion(
  teamId: string,
  material: { id: string; driveVersion: string | null | undefined }
): string | null {
  if (material.driveVersion) return material.driveVersion;
  return spaceMaterialOf(teamId, material.id)?.contentId ?? null;
}
