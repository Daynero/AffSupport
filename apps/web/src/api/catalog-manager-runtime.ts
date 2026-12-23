/**
 * What the catalog manager's snapshot says about a row beyond its round (072, П5;
 * migration 20261224230000): the freshest sign that its work is moving, when a waiting round is
 * tried again, since when its last error stands, and which Drive folder the catalog belongs to.
 *
 * Every field is advisory. An older server sends none of them and the row falls back to what it
 * read before; a malformed value is dropped, never the row.
 */
export interface CatalogDriveConnectionInfo {
  /** The state of the Drive connection the catalog's sheet was found through. */
  state: string;
  /** That connection's folder. */
  folderName?: string;
  /** For a detached connection: the folder the space uses now, if any. */
  spaceFolderName?: string;
}

export interface CatalogManagerRuntime {
  lastUpdateErrorAt?: string | null;
  /** A variant heartbeat, a stage report or a re-stitch job's progress — the latest of them. */
  workHeartbeatAt?: string | null;
  /** When a running round is tried next. */
  roundNextAttemptAt?: string | null;
  /** A worker holds the round right now. */
  roundWorkerLive?: boolean;
  /**
   * When the computer holding this row's unfinished videos last talked to the server (a claim or
   * probe of its background work, or a variant beat); null when nothing waits or it never showed
   * (migration 20261230610000).
   */
  executorSeenAt?: string | null;
  /**
   * Why the catalog's latest round kept the previous video, when a person can act on it
   * (migration 20261231934500). `COMPUTER_SILENT` is sent only while the computer stays silent.
   */
  videoKept?: CatalogVideoKept | null;
  driveConnection?: CatalogDriveConnectionInfo | null;
  /**
   * How many of the running round's re-stitched videos are ready, while an R2 round has re-stitch
   * sets in the making (migration 20261231890000); absent otherwise and on an older server.
   */
  restitchRound?: CatalogRestitchCount;
}

export interface CatalogRestitchCount {
  ready: number;
  total: number;
}

function restitchCountFrom(value: unknown): CatalogRestitchCount | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const { ready, total } = value as Record<string, unknown>;
  return typeof ready === 'number' &&
    typeof total === 'number' &&
    Number.isSafeInteger(ready) &&
    Number.isSafeInteger(total) &&
    total > 0 &&
    ready >= 0 &&
    ready <= total
    ? { ready, total }
    : undefined;
}

export interface CatalogVideoKept {
  reason: 'PUBLICATION_HELD' | 'COMPUTER_SILENT';
  /** When the silent computer was last seen; absent if it never was. */
  computerSeenAt?: string;
  /** A current block reported by the identified executor. */
  blockCode?: string;
}

const date = (value: unknown): string | null =>
  typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null;
const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.length > 0 && value.length <= 255 ? value : undefined;

function connectionFrom(value: unknown): CatalogDriveConnectionInfo | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const state = text(row.state);
  if (!state || !/^[a-z_]{1,32}$/u.test(state)) return null;
  const folderName = text(row.folderName);
  const spaceFolderName = text(row.spaceFolderName);
  return {
    state,
    ...(folderName ? { folderName } : {}),
    ...(spaceFolderName ? { spaceFolderName } : {})
  };
}

function videoKeptFrom(value: unknown): CatalogVideoKept | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (row.reason !== 'PUBLICATION_HELD' && row.reason !== 'COMPUTER_SILENT') return null;
  const seen = date(row.computerSeenAt);
  const blockCode =
    row.reason === 'COMPUTER_SILENT' &&
    typeof row.blockCode === 'string' &&
    /^[A-Z][A-Z0-9_]{1,63}$/u.test(row.blockCode)
      ? row.blockCode
      : null;
  return {
    reason: row.reason,
    ...(seen ? { computerSeenAt: seen } : {}),
    ...(blockCode ? { blockCode } : {})
  };
}

/** The snapshot's runtime keys; the server drops each one that is null. */
const RUNTIME_KEYS = [
  'drive_connection',
  'last_update_error_at',
  'work_heartbeat_at',
  'round_next_attempt_at',
  'round_worker_live',
  'executor_seen_at',
  'video_kept'
] as const;

/**
 * The runtime fields of one snapshot row. Any of its keys tells a new server's «no sign of
 * life» (a key it left out: null) from an old server's silence (undefined). Not
 * `drive_connection` alone: an R2 catalog has no Drive connection, and its row used to lose the
 * computer's last sighting with it (perf-bench, beta R2-A, 2026-12-08).
 */
export function parseCatalogManagerRuntime(row: Record<string, unknown>): CatalogManagerRuntime {
  const restitchRound = restitchCountFrom(row.restitch_round);
  const restitch = restitchRound ? { restitchRound } : {};
  if (!RUNTIME_KEYS.some(key => Object.prototype.hasOwnProperty.call(row, key))) return restitch;
  return {
    ...restitch,
    lastUpdateErrorAt: date(row.last_update_error_at),
    workHeartbeatAt: date(row.work_heartbeat_at),
    roundNextAttemptAt: date(row.round_next_attempt_at),
    roundWorkerLive: row.round_worker_live === true,
    executorSeenAt: date(row.executor_seen_at),
    videoKept: videoKeptFrom(row.video_kept),
    driveConnection: connectionFrom(row.drive_connection)
  };
}
