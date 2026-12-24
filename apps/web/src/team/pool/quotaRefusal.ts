import { parseSpaceQuotaDetails, type TeamPool } from '@video-compressor/shared';
import { teamPoolApi, type TeamPoolClient } from '../../api/team-pool';
import type { ToastInput } from '../../components/toast';
import { navigateTo } from '../../lib/navigation';
import { teamErrorMessageFor } from '../errors';
import { spaceRouteFor } from '../SpaceSettingsLink';
import type { useStorageWords } from '../storage/useSpaceStorage';

const GB = 1_000_000_000n;
/** The server's own limit of one ask, GB. */
const ASK_LIMIT = 100_000;
/** What is asked for when the shortage is not known, GB. */
const ASK_LEAST = 10;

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

type Words = Pick<ReturnType<typeof useStorageWords>, 't' | 'bytes'>;

/**
 * The refusal in the words of the pool. Null where there is no pool: the caller's own words stay.
 * Who runs the pool gets the numbers alone, and null when they are not known.
 */
export function quotaRefusalText(
  refusal: QuotaRefusal,
  view: TeamPool | null,
  { t, bytes }: Words
): string | null {
  const mine = view?.pool ? view.scope === 'share' : refusal.share;
  if (!mine && !view?.pool) return null;
  const numbers =
    refusal.needBytes === null || refusal.freeBytes === null
      ? null
      : t('shareNeeds', { need: bytes(refusal.needBytes), left: bytes(refusal.freeBytes) });
  if (!mine) return numbers;
  return numbers ? `${t('shareWontFit')}. ${numbers}` : t('shareErrorQuota');
}

type Push = (toast: ToastInput) => unknown;

/** One press on a toast: asks, and says how it went. */
export function askFromToast(
  teamId: string,
  gb: number,
  t: Words['t'],
  push: Push,
  client: TeamPoolClient = teamPoolApi
): void {
  void client.ask(teamId, 'storage', gb).then(
    () => push({ tone: 'success', text: t('shareAsked', { count: gb }) }),
    cause => push({ tone: 'error', text: teamErrorMessageFor(cause, t) })
  );
}

/** What the pool has to say of a refusal, for a toast; null text keeps the screen's own words. */
export interface RoomToast {
  text: string | null;
  action?: ToastInput['action'];
}

/**
 * A refusal with no window to stand in (a drop on the explorer, a run that failed): the words of
 * the pool and the one action that helps. Null where there is no pool. What was needed may be
 * known without what was left: that is read from the share.
 */
export async function roomToast(
  teamId: string,
  refusal: QuotaRefusal,
  words: Words,
  push: Push,
  client: TeamPoolClient = teamPoolApi
): Promise<RoomToast | null> {
  const view = await client.read(teamId).catch(() => null);
  const { t } = words;
  if (!view?.pool) return refusal.share ? { text: quotaRefusalText(refusal, null, words) } : null;
  if (view.scope === 'pool')
    return {
      text: quotaRefusalText(refusal, view, words),
      action: {
        label: t('teamSpaceSettings'),
        run: () => navigateTo(spaceRouteFor(teamId, { kind: 'settings', tab: 'general' }))
      }
    };
  const freeBytes = refusal.freeBytes ?? (view.freeBytes > 0n ? view.freeBytes : 0n);
  const short = shortageGb(refusal.needBytes, freeBytes);
  // The share has the room, and nobody said it was the share: the space itself is full.
  if (refusal.needBytes !== null && !short && !refusal.share) return null;
  const text = short
    ? quotaRefusalText({ ...refusal, freeBytes }, view, words)
    : t('shareErrorQuota');
  const gb = short ?? ASK_LEAST;
  if (view.wantsGb >= gb) return { text };
  return {
    text,
    action: {
      label: t('shareAskGb', { count: gb }),
      run: () => askFromToast(teamId, gb, t, push, client)
    }
  };
}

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
  client: TeamPoolClient = teamPoolApi
): void {
  const refusal = quotaRefusalOf(cause);
  if (!refusal) {
    push({ tone: 'error', text });
    return;
  }
  void roomToast(teamId, refusal, words, push, client).then(room =>
    push(withRoom({ tone: 'error', text: room?.text ?? text }, room))
  );
}
