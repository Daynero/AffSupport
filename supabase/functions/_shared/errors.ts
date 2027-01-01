import './deno-type-dependencies.ts';
// @deno-types="../../../packages/shared/dist/team/transport.d.ts"
import type {
  TeamErrorCode,
  TeamStructuredError
} from '../../../packages/shared/dist/team/transport.js';

const STATUS_BY_CODE: Readonly<Record<TeamErrorCode, number>> = {
  TEAM_TRANSPORT_UNAVAILABLE: 503,
  // A computer's own reading of a miss of this server; never raised here. Listed because
  // the map is total over the shared codes, with the status the miss itself would carry.
  BACKEND_UNREACHABLE: 503,
  CATALOG_STOP_TARGET_UNKNOWN: 409,
  CATALOG_PUBLICATION_PENDING: 409,
  CATALOG_WRITE_UNSUPPORTED: 501,
  CATALOG_LINK_UNAVAILABLE: 502,
  CATALOG_LINK_SHARING_UNCERTAIN: 409,
  CATALOG_LINK_REQUEST_EXPIRED: 409,
  CLIPBOARD_UNAVAILABLE: 409,
  CATALOG_LINK_UPDATE_REQUIRED: 501,
  CATALOG_ATTEMPT_STATE_INCONSISTENT: 409,
  CATALOG_COMMAND_STORAGE_UNAVAILABLE: 409,
  CATALOG_COMMAND_UNSUPPORTED: 501,
  GLOBAL_IMAGE_POOL_UNAVAILABLE: 503,
  GLOBAL_IMAGE_READINESS_UNKNOWN: 503,
  GLOBAL_IMAGE_ALLOCATION_UNKNOWN: 409,
  GLOBAL_IMAGE_SETTINGS_RETIRED: 410,
  GLOBAL_IMAGE_CLIENT_UPGRADE_REQUIRED: 409,
  GLOBAL_IMAGE_POLICY_CONFLICT: 409,
  GLOBAL_IMAGE_CLEANUP_UNKNOWN: 409,
  CATALOG_IMAGE_UPGRADE_REQUIRED: 409,
  CATALOG_IMAGE_IMPORT_DISABLED: 409,
  CATALOG_IMAGE_POOL_EMPTY: 409,
  IMAGE_QUOTA_EXCEEDED: 429,
  IMAGE_UPLOAD_CAPACITY_BUSY: 429,
  IMAGE_MANIFEST_INCOMPLETE: 409,
  IMAGE_SOURCE_UNAVAILABLE: 404,
  IMAGE_SOURCE_CHANGED: 409,
  IMAGE_LOCAL_SOURCE_REQUIRED: 409,
  IMAGE_UNSUPPORTED_FORMAT: 400,
  IMAGE_TOO_LARGE: 413,
  IMAGE_DIMENSIONS_INVALID: 400,
  IMAGE_ANIMATED_UNSUPPORTED: 400,
  IMAGE_ORIENTATION_UNSUPPORTED: 400,
  IMAGE_CONTENT_INVALID: 400,
  IMAGE_CLASSIFICATION_CONFLICT: 409,
  IMAGE_TEXT_PAIRING_CONFLICT: 409,
  IMAGE_PROVIDER_UNAVAILABLE: 503,
  IMAGE_PROVIDER_RATE_LIMITED: 429,
  IMAGE_PUBLIC_VERIFICATION_FAILED: 503,
  IMAGE_WRITE_UNCERTAIN: 409,
  IMAGE_DICTIONARY_COMMIT_FAILED: 503,
  IMAGE_PUBLICATION_REVOKED: 409,
  IMAGE_CLIPBOARD_UNAVAILABLE: 409,
  IDEMPOTENCY_CONFLICT: 409,
  // 050 — optional publication of a catalog video to R2.
  VIDEO_R2_DISABLED: 409,
  VIDEO_R2_POLICY_PENDING: 409,
  VIDEO_R2_NOT_CONFIGURED: 503,
  VIDEO_R2_SOURCE_UNAVAILABLE: 404,
  VIDEO_R2_UNSUPPORTED_FORMAT: 415,
  VIDEO_R2_QUOTA_EXCEEDED: 429,
  VIDEO_R2_PROVIDER_UNAVAILABLE: 503,
  VIDEO_R2_PROVIDER_RATE_LIMITED: 429,
  VIDEO_R2_TIMEOUT: 504,
  VIDEO_R2_UPLOAD_UNKNOWN: 409,
  VIDEO_R2_CHECKSUM_MISMATCH: 409,
  VIDEO_R2_PUBLIC_UNREACHABLE: 503,
  VIDEO_R2_CATALOG_WRITE_FAILED: 409,
  VIDEO_R2_CANCELED: 409,
  VIDEO_R2_INTERRUPTED: 409,
  VIDEO_R2_CLEANUP_PARTIAL: 409,

  ACCOUNT_ORDER_CONFLICT: 409,
  ACCOUNT_LIFECYCLE_CONFLICT: 409,
  ACCOUNT_SCOPE_CHANGED: 409,
  ACCOUNT_ARCHIVED: 409,
  PARENT_ARCHIVED: 409,
  HISTORICAL_CORRECTION_REQUIRED: 409,
  ACCOUNT_PREFERENCE_CONFLICT: 409,
  REQUEST_REPLAY_MISMATCH: 409,
  SEATS_FULL: 409,
  SEATS_IN_USE: 409,
  HELPER_NOT_ADMIN: 409,
  HELPER_SEATS_FULL: 409,
  POOL_CHANGED: 409,
  POOL_EMPTY: 409,
  SHARE_IN_USE: 409,
  CREW_NO_ROOM: 409,
  CREW_NO_SEATS: 409,
  CREW_SHARE_IN_USE: 409,
  CREW_NOT_ALONE: 409,
  CREW_ASKED: 409,
  CREW_PLAN_BOUGHT: 409,
  NO_ACTIVE_PLAN: 409,
  TRIAL_HAS_PAID: 409,
  SPACE_BLOCKED: 403,
  TARIFF_BOUND: 409,
  LEGACY_SPACES_REMAIN: 409,
  TARIFF_DATE_INVALID: 400,
  // 057 — Soty spaces on R2 (SPACE_STORAGE_ERROR_STATUS in packages/shared/src/team/space-storage.ts).
  STORAGE_BACKEND_MISMATCH: 409,
  R2_PILOT_REQUIRED: 403,
  SPACE_LIMIT_REACHED: 409,
  CLIENT_UPDATE_REQUIRED: 409,
  STORAGE_QUOTA_EXCEEDED: 409,
  STORAGE_OBJECT_TOO_LARGE: 413,
  REVISION_CONFLICT: 409,
  UPLOAD_EXPIRED: 409,
  CHECKSUM_MISMATCH: 409,
  SPACE_ARCHIVED: 403,
  SHARE_LINK_EXPIRED: 410,
  SHARE_LINK_LIMIT: 429,
  STORAGE_UNAVAILABLE: 503,
  LAUNCH_VERSION_CONFLICT: 409,
  LAUNCH_BUSY: 409,
  LAUNCH_URL_INVALID: 400,
  LAUNCH_SUB_INVALID: 400,
  LAUNCH_BUDGET_INVALID: 400,
  LAUNCH_RESULT_UNCERTAIN: 409,
  LAUNCH_INTERNAL_ERROR: 500,
  PROCESS_CANCELED: 409,
  PROCESS_FAILED: 500,
  FEATURE_RETIRED: 409,
  TRANSLATION_ALLOWANCE_EXCEEDED: 429,
  INSUFFICIENT_CREDITS: 429,
  AI_MONTH_EXHAUSTED: 429,
  PRICE_CHANGED: 409,
  CLIENT_UPGRADE: 426,
  ASSISTANT_DISABLED: 403,
  ASSISTANT_FORBIDDEN: 403,
  MESSAGE_TOO_LONG: 413,
  MODEL_UNAVAILABLE: 503,
  MODEL_OUTPUT_REJECTED: 502,
  PLAN_TOO_LARGE: 413,
  REVIEW_CHANGED: 409,
  EDIT_CONFLICT: 409,
  KEY_REUSED: 409,
  TRANSLATION_SOURCE_UNAVAILABLE: 409,
  TRANSLATION_UNAVAILABLE: 503,
  TRANSLATION_REFUSED: 422,
  TRANSLATION_FAILED: 502,
  TRANSLATION_TIMEOUT: 504,
  PROCESS_RESULT_UNCERTAIN: 409,
  FINANCE_CLIENT_UPGRADE_REQUIRED: 409,
  FINANCE_HISTORY_PROTECTED: 409,
  FINANCE_AMOUNT_INVALID: 400,
  FINANCE_CONFLICT: 409,
  FINANCE_UNDO_ALREADY_APPLIED: 409,
  FINANCE_EXPORT_FAILED: 503,
  REQUEST_REUSE_CONFLICT: 409,
  LEGACY_ALREADY_IMPORTED: 409,
  LEGACY_TARGET_OCCUPIED: 409,
  PLACEMENT_CONFLICT: 409,
  TRANSFER_DATE_INVALID: 400,
  AGENT_ID_CONFLICT: 409,
  FUTURE_FINANCE_DATE: 400,
  DATE_BEFORE_AGENT: 400,
  AUTH_REQUIRED: 401,
  PERMISSION_DENIED: 403,
  NOT_A_MEMBER: 403,
  ROOT_ESCAPE: 403,
  NOT_FOUND: 404,
  INVALID_INPUT: 400,
  INVALID_RESPONSE: 502,
  WRONG_STATE: 409,
  NAME_CONFLICT: 409,
  ALREADY_MEMBER: 409,
  ALREADY_INVITED: 409,
  EXPIRED: 409,
  TEAM_MEMBER_LIMIT: 409,
  OWNERSHIP_TRANSFER_REQUIRED: 409,
  // The shorter spelling the database has actually raised since 001, and the
  // one `leave_team` raises. Both are registered because the string on the wire
  // is the contract; neither can be renamed away.
  OWNER_TRANSFER_REQUIRED: 409,
  // `delete_draft_team` against a team that has ever had a drive connection:
  // the caller asked for something the team's state does not allow.
  TEAM_NOT_DRAFT: 409,
  SOURCE_CHANGED: 409,
  AGENT_REQUIRED: 409,
  AGENT_UPDATE_REQUIRED: 409,
  NO_WORK: 409,
  LEASE_EXPIRED: 409,
  LEASE_MISMATCH: 409,
  ALREADY_COMPLETED: 409,
  STALE_RESULT: 409,
  GROUP_RECONCILING: 409,
  SHARE_NOT_ALLOWED: 403,
  TOO_LARGE: 413,
  UNSUPPORTED_MEDIA: 415,
  CORRUPT_OR_PROTECTED: 422,
  RATE_LIMITED: 429,
  DRIVE_UNAVAILABLE: 503,
  DRIVE_STORAGE_FULL: 507,
  DISK_FULL: 507,
  AGENT_STALLED: 409,
  NEEDS_REAUTH: 503,
  GOOGLE_ACCOUNT_NOT_APPROVED: 403,
  DELIVERY_UNAVAILABLE: 503,
  OAUTH_APPROVAL_REQUIRED: 503,
  // 011 — storage selections, the folder tree, thumbnail sessions, scope gate.
  SELECTION_UNREACHABLE: 400,
  ROOT_SELECTION_REQUIRED: 409,
  ROOT_MISSING: 409,
  TREE_TOO_LARGE: 413,
  THUMBNAIL_SESSION_EXPIRED: 401,
  RESTRICTED_SCOPE_NOT_APPROVED: 503,
  /* Re-stitched delivery and resumable uploads. Without a status here the map
     was not a total function over the codes, and any function raising one of
     them had no answer to give. */
  RESTITCH_FORBIDDEN: 403,
  RESTITCH_NO_SCREENS: 409,
  RESTITCH_INVALID: 422,
  RESTITCH_POOL_EMPTY: 409,
  RESTITCH_SCREEN_SELECTION_LIMIT: 409,
  RESTITCH_SCREEN_CANDIDATES_EXHAUSTED: 409,
  RESTITCH_SCREEN_PREVIOUS_FAILURES: 409,
  RESTITCH_SCREEN_BYTE_LIMIT: 409,
  RESTITCH_SCREEN_IO_LIMIT: 409,
  RESTITCH_SCREEN_ACCOUNTING_UNCERTAIN: 409,

  CATALOG_EXPORT_TOO_LARGE: 413,
  CATALOG_UPDATE_RECONCILIATION_REQUIRED: 409,
  RESTITCH_SOURCE_FORBIDDEN: 403,
  RESTITCH_SOURCES_INVALID: 422,
  RESTITCH_SOURCES_TOO_MANY: 413,
  RESTITCH_CLIENT_OUTDATED: 409,
  UPLOAD_SESSION_UNAVAILABLE: 503,
  // 062 — several creatives and image creatives in catalog Launches.
  CREATIVES_MIXED: 400,
  CREATIVES_LIMIT: 400,
  CREATIVE_DUPLICATE: 400,
  DISTRIBUTION_INVALID: 400,
  VARIATIONS_RANGE: 400,
  CREATIVE_IMAGE_FORMAT: 400,
  CREATIVE_IMAGE_TOO_LARGE: 413,
  PUBLIC_READ_UNVERIFIED: 503,
  MULTI_CREATIVE_UNSUPPORTED: 409
};

const RETRYABLE_CODES = new Set<TeamErrorCode>([
  'STORAGE_UNAVAILABLE',
  'VIDEO_R2_PROVIDER_UNAVAILABLE',
  'VIDEO_R2_PROVIDER_RATE_LIMITED',
  'VIDEO_R2_TIMEOUT',
  'VIDEO_R2_PUBLIC_UNREACHABLE',
  'VIDEO_R2_INTERRUPTED',
  'IMAGE_UPLOAD_CAPACITY_BUSY',
  'IMAGE_PROVIDER_UNAVAILABLE',
  'IMAGE_PROVIDER_RATE_LIMITED',
  'IMAGE_PUBLIC_VERIFICATION_FAILED',
  'IMAGE_DICTIONARY_COMMIT_FAILED',
  'RATE_LIMITED',
  'TEAM_TRANSPORT_UNAVAILABLE',
  'BACKEND_UNREACHABLE',
  'DRIVE_UNAVAILABLE',
  'DELIVERY_UNAVAILABLE',
  'GROUP_RECONCILING',
  'PUBLIC_READ_UNVERIFIED',
  'TRANSLATION_UNAVAILABLE',
  'TRANSLATION_FAILED',
  'TRANSLATION_TIMEOUT',
  'MODEL_UNAVAILABLE'
]);

export class TeamFunctionError extends Error {
  readonly code: TeamErrorCode;
  readonly status: number;
  readonly retryable: boolean;
  readonly details?: Record<string, string | number | boolean | null>;

  constructor(
    code: TeamErrorCode,
    options: {
      status?: number;
      retryable?: boolean;
      details?: Record<string, string | number | boolean | null>;
    } = {}
  ) {
    super(code);
    this.name = 'TeamFunctionError';
    this.code = code;
    this.status = options.status ?? STATUS_BY_CODE[code];
    this.retryable = options.retryable ?? RETRYABLE_CODES.has(code);
    this.details = sanitizeErrorDetails(options.details);
  }
}

const SENSITIVE_KEY =
  /(authorization|token|secret|grant|ticket|session|cookie|pkce|email|file|path|query|transcript|content|metadata|drive|provider)/i;
const SENSITIVE_STRING =
  /(?:\b[^@\s]+@[^@\s]+\b|https?:\/\/|(?:^|\s)[/\\]|[a-z]:\\|\/(?:Users|home|private|tmp)\/|\bbearer\s|(?:access|refresh)[_ -]?token|upload_id|session_uri|pkce|oauth|\b[\w -]+\.(?:mp4|mov|m4v|zip|txt|srt|vtt|png|jpe?g|webp)\b|\b[0-9a-f]{8}-[0-9a-f-]{27,}\b|\b[A-Za-z0-9_-]{32,}\b)/i;

function isSafeDetailValue(value: string | number | boolean | null): boolean {
  if (value === null || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value) && Math.abs(value) <= 1_000_000_000;
  return value.length <= 64 && !SENSITIVE_STRING.test(value);
}

export function sanitizeErrorDetails(
  details: Record<string, string | number | boolean | null> | undefined
): Record<string, string | number | boolean | null> | undefined {
  if (!details) return undefined;
  const safe = Object.fromEntries(
    Object.entries(details)
      .slice(0, 20)
      .filter(([key, value]) => !SENSITIVE_KEY.test(key) && isSafeDetailValue(value))
  );
  return Object.keys(safe).length > 0 ? safe : undefined;
}

export function jsonResponse(
  status: number,
  body: unknown,
  headers: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...headers
    }
  });
}

export function successResponse(
  value: unknown,
  headers: Record<string, string> = {},
  status = 200
): Response {
  return jsonResponse(status, { ok: true, value }, headers);
}

export function errorResponse(
  error: TeamFunctionError | TeamStructuredError,
  headers: Record<string, string> = {}
): Response {
  const normalized =
    error instanceof TeamFunctionError
      ? error
      : new TeamFunctionError(error.code, {
          retryable: error.retryable,
          details: error.details
        });
  return jsonResponse(
    normalized.status,
    {
      ok: false,
      error: {
        code: normalized.code,
        retryable: normalized.retryable,
        ...(normalized.details ? { details: normalized.details } : {})
      }
    },
    headers
  );
}

const SECRET_KEY =
  /(authorization|token|secret|grant|ticket|session|cookie|pkce|code|email|file|path|query|transcript|content|metadata|drive|provider)/i;

export function redactForLog(value: unknown, depth = 0): unknown {
  if (depth > 3) return '[REDACTED]';
  if (Array.isArray(value)) return value.slice(0, 20).map(entry => redactForLog(entry, depth + 1));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .slice(0, 30)
        .map(([key, entry]) => [
          key,
          SECRET_KEY.test(key) ? '[REDACTED]' : redactForLog(entry, depth + 1)
        ])
    );
  }
  if (typeof value === 'string') {
    if (SENSITIVE_STRING.test(value)) return '[REDACTED]';
    return value.length <= 160 ? value : `${value.slice(0, 157)}...`;
  }
  return value;
}

/** A code the registry knows, as a database function raises it in its message; else null. */
export function knownTeamErrorCode(value: unknown): TeamErrorCode | null {
  return typeof value === 'string' && Object.hasOwn(STATUS_BY_CODE, value)
    ? (value as TeamErrorCode)
    : null;
}

/**
 * The numbers a database refusal for room carries in its DETAIL (20270331120000): how much was
 * needed, how much is left, and whether it was the person's own share that ran out. Nothing for any
 * other code or text: a DETAIL written by Postgres itself is not for a client.
 */
export function quotaRefusalDetails(
  code: TeamErrorCode | null | undefined,
  detail: unknown
): { needBytes: string; freeBytes: string; share?: true } | undefined {
  if (code !== 'STORAGE_QUOTA_EXCEEDED' || typeof detail !== 'string') return undefined;
  let value: unknown;
  try {
    value = JSON.parse(detail);
  } catch {
    return undefined;
  }
  if (typeof value !== 'object' || value === null) return undefined;
  const { needBytes, freeBytes, share } = value as Record<string, unknown>;
  const count = (raw: unknown): raw is string =>
    typeof raw === 'string' && /^(?:0|[1-9]\d{0,18})$/u.test(raw);
  if (!count(needBytes) || !count(freeBytes)) return undefined;
  return { needBytes, freeBytes, ...(share === true ? { share } : {}) };
}

export function mapUnknownError(error: unknown): TeamFunctionError {
  if (error instanceof TeamFunctionError) return error;
  if (error instanceof Error && error.message === 'AbortError') {
    return new TeamFunctionError('DRIVE_UNAVAILABLE', { retryable: true });
  }
  /*
   * Everything else becomes one retryable 503, which is the right answer to
   * give a caller and the wrong thing to leave in a log. Unlogged, an upload
   * that fails on every attempt is indistinguishable from Drive being busy —
   * from outside, and from inside too. Redacted, so a token in a message or a
   * URL never reaches the log line.
   */
  console.error(
    'unmapped-error',
    JSON.stringify(
      redactForLog(
        error instanceof Error
          ? { name: error.name, message: error.message, cause: error.cause }
          : { value: error }
      )
    )
  );
  return new TeamFunctionError('DRIVE_UNAVAILABLE', { retryable: true });
}

/** A space without product pictures. Sites older than the code know it by the reason beside it. */
export const emptyPicturePool = () =>
  new TeamFunctionError('CATALOG_IMAGE_POOL_EMPTY', { details: { reason: 'settings_missing' } });
