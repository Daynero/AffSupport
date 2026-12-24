import { useCallback, useEffect, useRef, useState } from 'react';
import type { SeatKind, TeamSeats } from '@video-compressor/shared';
import { setTeamSeat, teamSeats } from '../../api/billing';
import { useToasts } from '../../components/toast';
import type { MenuItem } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { useBillingOpen } from '../../lib/billing-open';
import { teamErrorMessageFor } from '../errors';

export type SeatHolder = { user: string } | { invitation: string };

export interface SeatControls {
  seats: TeamSeats;
  move: (kind: SeatKind, whom: SeatHolder) => void;
}

export interface SeatsClient {
  read: (space: string) => Promise<TeamSeats | null>;
  move: (space: string, kind: SeatKind, whom: SeatHolder) => Promise<TeamSeats | null>;
}
const api: SeatsClient = { read: teamSeats, move: setTeamSeat };

/**
 * Who takes a buyer's seat and who a helper's (099). Null while the plan has no helpers' seats, or
 * while paying is closed: then nobody is told of two kinds of people.
 */
export function useSeats(
  teamId: string,
  revision: number,
  manages: boolean,
  client = api
): SeatControls | null {
  const { t } = useI18n();
  const { push } = useToasts();
  const shown = useBillingOpen() && manages;
  const [held, setHeld] = useState<{ teamId: string; seats: TeamSeats | null } | null>(null);
  const turn = useRef(0);

  useEffect(() => {
    turn.current += 1;
    const mine = turn.current;
    if (!shown) return;
    client.read(teamId).then(
      seats => mine === turn.current && setHeld({ teamId, seats }),
      // The list of people stands without it.
      () => undefined
    );
  }, [client, shown, revision, teamId]);

  const move = useCallback(
    (kind: SeatKind, whom: SeatHolder) => {
      turn.current += 1;
      const mine = turn.current;
      client.move(teamId, kind, whom).then(
        seats => mine === turn.current && setHeld({ teamId, seats }),
        (cause: unknown) => push({ tone: 'error', text: teamErrorMessageFor(cause, t) })
      );
    },
    [client, push, t, teamId]
  );
  const seats = shown && held?.teamId === teamId ? held.seats : null;
  return seats && { seats, move };
}

/** The row's own step: the other kind of seat, closed while no buyer's seat is free or to be had. */
export function seatItem(
  controls: SeatControls,
  held: SeatKind,
  whom: SeatHolder,
  t: ReturnType<typeof useI18n>['t']
): MenuItem {
  const { buyers, expands } = controls.seats;
  const next: SeatKind = held === 'helper' ? 'buyer' : 'helper';
  const full = next === 'buyer' && !expands && buyers.used >= buyers.total;
  return {
    id: 'seat',
    label: t(next === 'buyer' ? 'teamSeatMakeBuyer' : 'teamSeatMakeHelper'),
    disabled: full,
    note: full ? t('teamSeatBuyersTaken') : undefined,
    onSelect: () => controls.move(next, whom)
  };
}
