/**
 * 080: the one server-side step of an operator's space copy (specs/080-space-copy-r2) — a
 * short-lived Google Drive access token for the connection of the OLD (Drive) space, so the
 * operator's script can read the files' bytes. The refresh token stays in Vault and
 * GOOGLE_CLIENT_ID/SECRET stay function secrets; only the access token leaves.
 *
 * There is no session and no user: the caller's bearer key itself calls
 * `service_space_copy_drive_credential`, which only `service_role` may execute. A user's JWT or
 * the anon key is refused by the database grant, not by a comparison here. The database also
 * refuses an R2 source and counts every hand-out on the run (the audit). The token is never
 * logged, and the response is never cached.
 *
 * Pure: the edge entry (index.ts) injects the database and Google calls.
 */

export type SpaceCopyErrorCode =
  | 'AUTH_REQUIRED'
  | 'INVALID_INPUT'
  | 'NOT_FOUND'
  | 'STORAGE_BACKEND_MISMATCH'
  | 'NEEDS_REAUTH'
  | 'RATE_LIMITED'
  | 'DRIVE_UNAVAILABLE';

const STATUS: Readonly<Record<SpaceCopyErrorCode, number>> = {
  AUTH_REQUIRED: 401,
  INVALID_INPUT: 400,
  NOT_FOUND: 404,
  STORAGE_BACKEND_MISMATCH: 409,
  NEEDS_REAUTH: 409,
  RATE_LIMITED: 429,
  DRIVE_UNAVAILABLE: 503
};

export class SpaceCopyError extends Error {
  readonly code: SpaceCopyErrorCode;
  constructor(code: SpaceCopyErrorCode) {
    super(code);
    this.name = 'SpaceCopyError';
    this.code = code;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/**
 * A database refusal → a code. Not being allowed to execute the function (42501 from the grant,
 * or PostgREST's 401/403 for a key it does not know) is AUTH_REQUIRED; a code the function
 * raised is passed on; anything else is an outage.
 */
export function databaseFailure(error: { code?: string; message?: string } | null): SpaceCopyError {
  const code = error?.code ?? '';
  const message = error?.message ?? '';
  if (
    code === '42501' ||
    code === 'PGRST301' ||
    code === 'PGRST302' ||
    /permission denied/iu.test(message)
  )
    return new SpaceCopyError('AUTH_REQUIRED');
  for (const known of ['NOT_FOUND', 'STORAGE_BACKEND_MISMATCH'] as const)
    if (message.includes(known)) return new SpaceCopyError(known);
  return new SpaceCopyError('DRIVE_UNAVAILABLE');
}

export interface DriveCredentialRef {
  credentialId: string;
  connectionId: string;
  sourceTeamId: string;
}

export function parseCredentialRef(value: unknown): DriveCredentialRef | null {
  const row = Array.isArray(value) ? value[0] : value;
  if (typeof row !== 'object' || row === null) return null;
  const { credentialId, connectionId, sourceTeamId } = row as Record<string, unknown>;
  if (
    typeof credentialId !== 'string' ||
    !UUID.test(credentialId) ||
    typeof connectionId !== 'string' ||
    !UUID.test(connectionId) ||
    typeof sourceTeamId !== 'string' ||
    !UUID.test(sourceTeamId)
  )
    return null;
  return { credentialId, connectionId, sourceTeamId };
}

export interface SpaceCopyDeps {
  /** service_space_copy_drive_credential, called with the caller's own key. */
  credentialFor(callerKey: string, runId: string): Promise<DriveCredentialRef>;
  /** Vault read + Google refresh, with the caller's key for the Vault read. */
  accessToken(
    callerKey: string,
    credentialId: string
  ): Promise<{ accessToken: string; expiresIn: number }>;
}

function respond(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store'
    }
  });
}

function codeOf(error: unknown): SpaceCopyErrorCode {
  const code =
    typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : null;
  return typeof code === 'string' && Object.hasOwn(STATUS, code)
    ? (code as SpaceCopyErrorCode)
    : 'DRIVE_UNAVAILABLE';
}

function callerKey(request: Request): string {
  const authorization = request.headers.get('authorization') ?? '';
  if (!authorization.startsWith('Bearer ')) throw new SpaceCopyError('AUTH_REQUIRED');
  const key = authorization.slice('Bearer '.length).trim();
  if (key.length < 16 || key.length > 8192) throw new SpaceCopyError('AUTH_REQUIRED');
  return key;
}

export async function handleSpaceCopyRequest(
  request: Request,
  deps: SpaceCopyDeps
): Promise<Response> {
  try {
    const path = new URL(request.url).pathname.replace(/\/+$/u, '');
    if (request.method !== 'POST' || !path.endsWith('/drive-token'))
      throw new SpaceCopyError('NOT_FOUND');
    const key = callerKey(request);
    const body: unknown = await request.json().catch(() => null);
    const runId =
      typeof body === 'object' && body !== null ? (body as { runId?: unknown }).runId : null;
    if (typeof runId !== 'string' || !UUID.test(runId)) throw new SpaceCopyError('INVALID_INPUT');
    const ref = await deps.credentialFor(key, runId);
    const token = await deps.accessToken(key, ref.credentialId);
    return respond(200, {
      ok: true,
      value: {
        accessToken: token.accessToken,
        expiresIn: token.expiresIn,
        connectionId: ref.connectionId,
        sourceTeamId: ref.sourceTeamId
      }
    });
  } catch (error) {
    const code = codeOf(error);
    return respond(STATUS[code], {
      ok: false,
      error: { code, retryable: code === 'DRIVE_UNAVAILABLE' || code === 'RATE_LIMITED' }
    });
  }
}
