import type { TeamFunctionError } from '../_shared/errors.ts';
import { isRecord } from '../_shared/validation.ts';

/**
 * What the database answers, in HTTP. The program on a computer acts on these codes: a 403 it knows takes
 * the files of the folder away, a 401 asks the person to sign in, and anything it does not understand
 * must do neither. So an answer that is not in this table is a 500, never a 401 or a 403.
 *
 * Every refusal has `{error}`. A gateway or a proxy on the way answers without it, and the program takes
 * such an answer for a broken connection.
 *
 * The three that take the files away, `MOUNT_CLOSED`, `RIGHT_LOST` and `FOLDER_OFF`, name the `epoch` of the
 * history they were told from, the same one as in `CURSOR_EXPIRED`: a program that knows another one puts aside
 * what is only on its disk. A space deleted for good has none, and who has shown no pass is told none.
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
  ['VERSION_CHANGED', 409],
  // Not a plain 403: the program asks again after a refusal it does not know, and this one is the last word.
  ['NO_DELETE', 403],
  ['IN_USE', 409],
  ['CHANGED_SINCE', 409],
  ['CONFIRM_MANY', 409],
  ['BAD_UPLOAD', 400],
  ['QUOTA', 409],
  ['TOO_LARGE', 409],
  ['PARTS_MISSING', 409],
  ['UPLOAD_DONE', 409],
  ['UPLOAD_EXPIRED', 409],
  ['UPLOAD_GONE', 404],
  ['CHECKSUM', 422]
]);
/** What a refusal may say beside its code. */
const DETAILS = ['epoch', 'item', 'need', 'free', 'max', 'have', 'files', 'catalogs', 'refused'];

export const INTERNAL = refusal(500, 'INTERNAL');
export const UNAUTHORIZED = refusal(401, 'UNAUTHORIZED');
export const BUSY = refusal(429, 'BUSY', {}, { 'retry-after': '1' });
export const NO_STORAGE = refusal(503, 'STORAGE_UNAVAILABLE', {}, { 'retry-after': '5' });

/** R2 did not do it. What it will never do is a 500, which the program counts; the rest passes by itself. */
export const storageReply = (error: TeamFunctionError): Reply =>
  error.code === 'RATE_LIMITED'
    ? BUSY
    : error.code === 'STORAGE_UNAVAILABLE' && error.retryable
      ? NO_STORAGE
      : INTERNAL;

export function replyTo(answer: unknown): Reply {
  if (!isRecord(answer)) return INTERNAL;
  const { kind, reason, epoch } = answer;
  if (kind === 'ok') {
    const body = { ...answer };
    delete body.kind;
    return { status: 200, body };
  }
  if (kind === 'unknown') return UNAUTHORIZED;
  if (kind === 'closed' && typeof reason === 'string')
    return refusal(403, 'MOUNT_CLOSED', {
      reason,
      ...(typeof epoch === 'string' ? { epoch } : {})
    });
  if (kind === 'refused' && typeof reason === 'string') {
    const status = REFUSED.get(reason);
    if (!status) return INTERNAL;
    const details = DETAILS.filter(name => answer[name] !== undefined && answer[name] !== null);
    return refusal(status, reason, Object.fromEntries(details.map(name => [name, answer[name]])));
  }
  if (kind === 'expired' && typeof epoch === 'string')
    return refusal(410, 'CURSOR_EXPIRED', { epoch });
  if (kind === 'busy') return BUSY;
  return INTERNAL;
}
