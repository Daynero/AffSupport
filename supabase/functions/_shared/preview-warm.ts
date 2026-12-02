import { TeamFunctionError } from './errors.ts';
import {
  classifyThumbnailResponse,
  thumbnailCachePath,
  type ThumbnailUnavailableReason
} from './thumbnails.ts';

/**
 * One pass of the preview warm worker (011, FR-014): for each pending
 * material, fetch the provider's thumbnail into the cache and record the
 * outcome against the catalog's version of the file. Provider pressure (rate
 * limit, outage, lost authorization) stops the pass and leaves the rest
 * pending; their leases lapse and the next tick picks them up.
 *
 * A picture is ready against the version the catalog holds, not the one Drive
 * reports (production, 2026-12-03). Drive raises a file's `version` for changes
 * that leave its bytes alone — a rename, a move, a share — and the catalog does
 * not follow every one of them. `service_commit_thumbnail` keeps `ready` only
 * for the catalog's own version, so a thumbnail committed against Drive's
 * newer number came back `pending`, and the next tick downloaded and stored it
 * again: every ten minutes, for good, with the tile still empty. Now the same
 * bytes (one checksum) are the same file whatever number Drive gives them, and
 * a file whose bytes really moved on waits for the sync without a download.
 */
export interface PreviewWarmRow {
  materialId: string;
  teamId: string;
  connectionId: string;
  credentialId: string;
  driveFileId: string;
  resourceKey: string | null;
  driveVersion: string | null;
  mimeType: string | null;
}

export interface PreviewWarmLiveFile {
  trashed: boolean;
  mimeType: string;
  version: string | null;
  checksum: string | null;
  thumbnailLink: string | null;
}

export type PreviewWarmCommit =
  | { state: 'ready'; version: string }
  | { state: 'unavailable'; reason: ThumbnailUnavailableReason };

export interface PreviewWarmDependencies {
  getFile: (row: PreviewWarmRow) => Promise<PreviewWarmLiveFile>;
  /**
   * The checksum the catalog holds for the version this row was claimed at, or
   * null when it holds none or the row has moved on since the claim. Asked only
   * when Drive's version is not the catalog's.
   */
  catalogChecksum: (row: PreviewWarmRow) => Promise<string | null>;
  fetchThumbnail: (
    row: PreviewWarmRow,
    thumbnailLink: string
  ) => Promise<{ status: number; mimeType: string; bytes: Uint8Array }>;
  store: (path: string, bytes: Uint8Array, mimeType: string, row: PreviewWarmRow) => Promise<void>;
  commit: (row: PreviewWarmRow, outcome: PreviewWarmCommit) => Promise<void>;
}

export interface PreviewWarmSummary {
  ready: number;
  unavailable: number;
  /** Left pending because the provider pushed back; retried on the next tick. */
  deferred: number;
  /**
   * Left pending because Drive holds other bytes than the catalog knows: the
   * sync has to bring the new version first. Nothing was downloaded or stored;
   * the claim's lease keeps the row out of the next tick's way.
   */
  behind: number;
  stoppedEarly: 'RATE_LIMITED' | 'DRIVE_UNAVAILABLE' | 'NEEDS_REAUTH' | null;
}

const STOP_CODES = new Set(['RATE_LIMITED', 'DRIVE_UNAVAILABLE', 'NEEDS_REAUTH']);

export async function runPreviewWarmSlice(
  rows: PreviewWarmRow[],
  dependencies: PreviewWarmDependencies
): Promise<PreviewWarmSummary> {
  const summary: PreviewWarmSummary = {
    ready: 0,
    unavailable: 0,
    deferred: 0,
    behind: 0,
    stoppedEarly: null
  };
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]!;
    try {
      const outcome = await warmOne(row, dependencies);
      if (outcome.state === 'behind') {
        // Not committed on purpose: a commit would free the row for the very
        // next tick, ahead of newer files. Its lease lapses by itself.
        summary.behind += 1;
        continue;
      }
      await dependencies.commit(row, outcome);
      if (outcome.state === 'ready') summary.ready += 1;
      else summary.unavailable += 1;
    } catch (cause) {
      const code = cause instanceof TeamFunctionError ? cause.code : null;
      if (code && STOP_CODES.has(code)) {
        summary.stoppedEarly = code as PreviewWarmSummary['stoppedEarly'];
        summary.deferred += rows.length - index;
        return summary;
      }
      // Anything else is this one file's problem, not the provider's: the
      // catalog says so and moves on rather than retrying it forever.
      await dependencies.commit(row, {
        state: 'unavailable',
        reason: code === 'TOO_LARGE' ? 'too_large' : 'provider_missing'
      });
      summary.unavailable += 1;
    }
  }
  return summary;
}

/**
 * Whether Drive's file is the one the catalog row describes. The version is
 * the quick answer; when Drive's number has moved, the bytes decide.
 */
async function catalogHoldsLiveFile(
  row: PreviewWarmRow,
  live: PreviewWarmLiveFile,
  dependencies: PreviewWarmDependencies
): Promise<boolean> {
  if (live.version === null || live.version === row.driveVersion) return true;
  if (row.driveVersion === null || live.checksum === null) return false;
  const known = await dependencies.catalogChecksum(row);
  return known !== null && known.toLowerCase() === live.checksum.toLowerCase();
}

async function warmOne(
  row: PreviewWarmRow,
  dependencies: PreviewWarmDependencies
): Promise<PreviewWarmCommit | { state: 'behind' }> {
  const live = await dependencies.getFile(row);
  if (live.trashed || !live.thumbnailLink) {
    return { state: 'unavailable', reason: 'provider_missing' };
  }
  if (!(await catalogHoldsLiveFile(row, live, dependencies))) return { state: 'behind' };
  const response = await dependencies.fetchThumbnail(row, live.thumbnailLink);
  const verdict = classifyThumbnailResponse({
    status: response.status,
    mimeType: response.mimeType,
    contentLength: response.bytes.byteLength
  });
  if (verdict.state === 'unavailable') return verdict;
  // The catalog's version names the picture: it is what the commit keeps as
  // ready and where the prepared read (drive-transfer) looks for the bytes.
  const version = row.driveVersion ?? live.version;
  const path = await thumbnailCachePath({
    teamId: row.teamId,
    materialId: row.materialId,
    sourceIdentity: version ?? live.checksum,
    mimeType: row.mimeType
  });
  if (!version || !path) return { state: 'unavailable', reason: 'provider_missing' };
  await dependencies.store(path, response.bytes, response.mimeType, row);
  return { state: 'ready', version };
}
