import { isRecord } from '../_shared/validation.ts';

/**
 * What the database answers, in HTTP. The program on a computer acts on these codes: a 403 it knows takes
 * the files of the folder away, a 401 asks the person to sign in, and anything it does not understand
 * must do neither. So an answer that is not in this table is a 500, never a 401 or a 403.
 *
 * Every refusal has `{error}`. A gateway or a proxy on the way answers without it, and the program takes
 * such an answer for a broken connection.
 */
export interface Reply {
  status: number;
  body: Record<string, unknown>;
  headers?: Record<string, string>;
}

export const refusal = (
  status: number,
  error: string,
  details: Record<string, unknown> = {},
  headers?: Record<string, string>
): Reply => ({ status, body: { error, ...details }, headers });

/** The pass is good and the answer is still no: about the person, the space, the token, or the change. */
const REFUSED = new Map([
  ['RIGHT_LOST', 403],
  ['FOLDER_OFF', 403],
  ['SPACE_BLOCKED', 409],
  ['TOKEN_USED', 409],
  ['BAD_NAME', 400],
  ['TOO_DEEP', 400],
  ['GONE', 404],
  ['PARENT_GONE', 404],
  ['CYCLE', 409],
  ['OP_REUSED', 409],
  ['VERSION_CHANGED', 409]
]);

export const INTERNAL = refusal(500, 'INTERNAL');
export const UNAUTHORIZED = refusal(401, 'UNAUTHORIZED');
export const BUSY = refusal(429, 'BUSY', {}, { 'retry-after': '1' });

export function replyTo(answer: unknown): Reply {
  if (!isRecord(answer)) return INTERNAL;
  const { kind, reason, epoch, item } = answer;
  if (kind === 'ok') {
    const body = { ...answer };
    delete body.kind;
    return { status: 200, body };
  }
  if (kind === 'unknown') return UNAUTHORIZED;
  if (kind === 'closed' && typeof reason === 'string')
    return refusal(403, 'MOUNT_CLOSED', { reason });
  if (kind === 'refused' && typeof reason === 'string') {
    const status = REFUSED.get(reason);
    return status ? refusal(status, reason, item ? { item } : {}) : INTERNAL;
  }
  if (kind === 'expired' && typeof epoch === 'string')
    return refusal(410, 'CURSOR_EXPIRED', { epoch });
  if (kind === 'busy') return BUSY;
  return INTERNAL;
}
