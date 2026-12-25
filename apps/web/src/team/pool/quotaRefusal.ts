import type { TeamPool, TeamPoolView } from '@video-compressor/shared';
import { teamPoolApi, type TeamPoolClient } from '../../api/team-pool';
import { navigateTo } from '../../lib/navigation';
import { teamErrorMessageFor } from '../errors';
import { spaceRouteFor } from '../SpaceSettingsLink';
import { shortageGb, type Push, type QuotaRefusal, type RoomToast, type Words } from './refusal';

export * from './refusal';

const GB = 1_000_000_000n;
/** What is asked for when the shortage is not known, GB. */
const ASK_LEAST = 10;

/**
 * What is left of the share of whoever runs the pool: they are a buyer too, and their storage scale
 * is of the whole space. Null when the pool does not say it.
 */
export function ownLeft(view: TeamPoolView): bigint | null {
  const me = view.pays ? view.ownerId : view.managerId;
  const row = view.people.find(({ id, helpers }) => id === me || helpers.some(h => h.id === me));
  if (!row) return null;
  const left = BigInt(row.gb) * GB - row.takenBytes;
  return left > 0n ? left : 0n;
}

/** Whose room ran out, where the refusal is a bare code: a share with no room for it is the one. */
function ownRanOut(refusal: QuotaRefusal, view: TeamPoolView): boolean {
  if (refusal.freeBytes !== null) return refusal.share;
  const left = ownLeft(view);
  return refusal.share || (left !== null && left < (refusal.needBytes ?? GB / 10n));
}

/**
 * The refusal in the words of the pool. Null where there is no pool: the caller's own words stay.
 * Who runs the pool reads the same of their own share; of the space itself, the numbers alone, and
 * null when they are not known.
 */
export function quotaRefusalText(
  refusal: QuotaRefusal,
  view: TeamPool | null,
  { t, bytes }: Words
): string | null {
  const runs = view?.pool && view.scope === 'pool' ? view : null;
  const mine = runs ? ownRanOut(refusal, runs) : view?.pool ? true : refusal.share;
  if (!mine && !view?.pool) return null;
  const left = refusal.freeBytes ?? (mine && runs ? ownLeft(runs) : null);
  const numbers =
    refusal.needBytes === null || left === null
      ? null
      : t('shareNeeds', { need: bytes(refusal.needBytes), left: bytes(left) });
  if (!mine) return numbers;
  return numbers ? `${t('shareWontFit')}. ${numbers}` : t('shareErrorQuota');
}

/** One press on a toast: asks, and says how it went. What is already asked for never gets less. */
export function askFromToast(
  teamId: string,
  gb: number,
  t: Words['t'],
  push: Push,
  client: TeamPoolClient = teamPoolApi
): void {
  const ask = async () => {
    const view = await client.read(teamId);
    const stands = view.pool && view.scope === 'share' ? view.wantsGb : 0;
    if (stands < gb) await client.ask(teamId, 'storage', gb);
    push({ tone: 'success', text: t('shareAsked', { count: Math.max(stands, gb) }) });
  };
  void ask().catch(cause => push({ tone: 'error', text: teamErrorMessageFor(cause, t) }));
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
