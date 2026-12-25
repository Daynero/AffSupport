import { useState } from 'react';
import type { TeamBaseRole } from '@video-compressor/shared';
import type { TeamMemberSummary } from '../../api/team';
import { useI18n } from '../../i18n';
import type { SeatControls } from '../members/seats';
import type { TeamPoolAct } from './ShareAsk';
import { useTeamPool } from './useTeamPool';

/** The option of a buyer's own seat: nobody's helper. */
const BUYER = 'buyer';

export interface HelperChoice {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
  /** Whose helper is invited; null for a buyer's seat. */
  helperOf: string | null;
  /** The words of `HELPER_SEATS_FULL`. */
  full: string;
  /** A buyer's own helper is invited: a place for them is theirs to ask for. */
  place: { wants: number; act: TeamPoolAct } | null;
}

/**
 * Whose helper is being invited, in a team with a pool and more than one buyer. While a buyer's seat
 * is free the invited one takes it unless a helper's place is chosen. Null where there is nothing to
 * choose: no pool, one buyer, an administrator's role.
 */
export function useHelperChoice({
  teamId,
  me,
  role,
  seats,
  members
}: {
  teamId: string;
  me: string | null;
  role: TeamBaseRole;
  seats: SeatControls | null;
  /** Names for whoever does not run the pool: their own view has nobody else's. */
  members: readonly TeamMemberSummary[];
}): { choice: HelperChoice | null; reload: () => void } {
  const { t } = useI18n();
  const { view, reload, act } = useTeamPool(teamId, { enabled: seats !== null });
  const [chosen, setChosen] = useState<string | null>(null);
  if (!view?.pool || !seats || role === 'admin') return { choice: null, reload };

  const buyers =
    view.scope === 'pool'
      ? view.people.map(({ id, name }) => ({ id, name }))
      : members
          .filter(member => seats.seats.members[member.userId] === 'buyer')
          .map(member => ({ id: member.userId, name: member.displayName }));
  if (buyers.length < 2) return { choice: null, reload };

  // A place of another share is not theirs to take: that is for whoever runs the pool.
  const offered = view.scope === 'pool' ? buyers : buyers.filter(({ id }) => id === view.buyerId);
  if (!offered.length) return { choice: null, reload };

  const mine =
    view.scope === 'share'
      ? view.buyerId
      : view.people.find(({ id, helpers }) => id === me || helpers.some(row => row.id === me))?.id;
  const first = offered.find(({ id }) => id === mine)?.id ?? offered[0]!.id;
  const seatFree = seats.seats.buyers.used < seats.seats.buyers.total;
  const known = chosen === BUYER ? seatFree : offered.some(({ id }) => id === chosen);
  const value = known ? chosen! : seatFree ? BUYER : first;
  const called = (name: string | null | undefined) => name || t('teamMemberUnnamed');

  return {
    reload,
    choice: {
      label: t(seatFree ? 'shareSeat' : 'shareHelperOf'),
      value,
      options: [
        ...(seatFree ? [{ value: BUYER, label: t('shareSeatBuyer') }] : []),
        ...offered.map(({ id, name }) => ({
          value: id,
          label: seatFree ? t('shareSeatHelper', { name: called(name) }) : called(name)
        }))
      ],
      onChange: setChosen,
      helperOf: value === BUYER ? null : value,
      // Who runs the pool is refused only when the pool has no place left either.
      full:
        view.scope === 'pool'
          ? t('shareSeatNone', { name: called(buyers.find(({ id }) => id === value)?.name) })
          : t('teamPoolSeatsFull'),
      place:
        view.scope === 'share' && view.buyerId === me && value === me
          ? { wants: view.wantsSeats, act }
          : null
    }
  };
}
