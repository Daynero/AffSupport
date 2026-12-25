import { parseSpaceQuotaDetails } from '@video-compressor/shared';
import type { TeamPoolClient } from '../../api/team-pool';
import type { ToastInput } from '../../components/toast';
import { quietImport } from '../../lib/quiet-import';
import { teamErrorMessage } from '../errors';
import type { useStorageWords } from '../storage/useSpaceStorage';

/*
 * The little of the pool the first screen keeps: whether a failure is a refusal for room, and the
 * way to everything the pool has to say of it (`pieces.ts`, one chunk that comes on demand).
 */

export const poolPieces = () => quietImport(() => import('./pieces'));

const GB = 1_000_000_000n;
/** The server's own limit of one ask, GB. */
const ASK_LIMIT = 100_000;

/** A refusal for room (`STORAGE_QUOTA_EXCEEDED`): the numbers, when they are known. */
export interface QuotaRefusal {
  needBytes: bigint | null;
  freeBytes: bigint | null;
  /** It was the person's own share that ran out. */
  share: boolean;
}

/** The refusal for room a caught value is, or null for anything else. */
export function quotaRefusalOf(cause: unknown): QuotaRefusal | null {
  if (!cause || typeof cause !== 'object') return null;
  const { code, message, details } = cause as {
    code?: unknown;
    message?: unknown;
    details?: { share?: unknown };
  };
  if ((code ?? message) !== 'STORAGE_QUOTA_EXCEEDED') return null;
  const numbers = parseSpaceQuotaDetails(details);
  return {
    needBytes: numbers.ok ? numbers.value.needBytes : null,
    freeBytes: numbers.ok ? numbers.value.freeBytes : null,
    share: details?.share === true
  };
}

/** What to ask for, GB: the shortage rounded up to ten; undefined when it is not known. */
export function shortageGb(needBytes: bigint | null, freeBytes: bigint | null): number | undefined {
  if (needBytes === null || freeBytes === null || needBytes <= freeBytes) return undefined;
  const step = 10n * GB;
  const gb = Number((needBytes - freeBytes + step - 1n) / step) * 10;
  return Math.min(gb, ASK_LIMIT);
}

export type Words = Pick<ReturnType<typeof useStorageWords>, 't' | 'bytes'>;
export type Push = (toast: ToastInput) => unknown;

/** What the pool has to say of a refusal, for a toast; null text keeps the screen's own words. */
export interface RoomToast {
  text: string | null;
  action?: ToastInput['action'];
}

/** `roomToast` of `quotaRefusal.ts`; null, the screen's own words, when its code will not load. */
export const readRoomToast = (
  teamId: string,
  refusal: QuotaRefusal,
  words: Words,
  push: Push,
  client?: TeamPoolClient
): Promise<RoomToast | null> =>
  poolPieces().then(
    pool => pool.roomToast(teamId, refusal, words, push, client),
    () => null
  );

/** `askFromToast` of `quotaRefusal.ts`: a press that cannot be carried out says so. */
export const pressAsk = (teamId: string, gb: number, t: Words['t'], push: Push): void =>
  void poolPieces().then(
    pool => pool.askFromToast(teamId, gb, t, push),
    () => push({ tone: 'error', text: teamErrorMessage(null, t) })
  );

/** The line of a toast with what the pool says of it: as it was where the pool says nothing. */
export function withRoom<Line extends ToastInput>(line: Line, room: RoomToast | null): Line {
  if (!room) return line;
  const said = !room.text || line.text.includes(room.text);
  return {
    ...line,
    text: said ? line.text : `${line.text.replace(/\.?$/u, '.')} ${room.text}`,
    ...(room.action ? { action: room.action, sticky: true } : {})
  };
}

/** A failure's toast: `text` for everything the pool has nothing to say of. */
export function pushFailure(
  teamId: string,
  cause: unknown,
  text: string,
  words: Words,
  push: Push,
  client?: TeamPoolClient
): void {
  const refusal = quotaRefusalOf(cause);
  if (!refusal) {
    push({ tone: 'error', text });
    return;
  }
  void readRoomToast(teamId, refusal, words, push, client).then(room =>
    push(withRoom({ tone: 'error', text: room?.text ?? text }, room))
  );
}
