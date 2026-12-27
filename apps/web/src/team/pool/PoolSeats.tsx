import { useLayoutEffect, useRef, type CSSProperties } from 'react';
import { Minus, Plus } from 'lucide-react';
import type { TeamPoolPerson } from '@video-compressor/shared';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { IconButton } from '../../components/ui/index';
import { BeforeChange } from '../../lib/before-change';
import { moveFromPlaces, rememberPlaces } from '../../lib/layout-move';
import { usePoolWords } from './usePoolWords';

/** Circles that a row holds on a phone, one over the edge of another. */
const MOST = 6;

/**
 * A buyer's places for helpers: who sits there, who is invited, the empty ones with «−», and «+»
 * while the pool has a place to give. One place is one circle wherever it stands.
 */
export function PoolSeats({
  person,
  canAdd,
  onSeats,
  ref
}: {
  person: TeamPoolPerson;
  canAdd: boolean;
  onSeats: (seats: number) => void;
  ref: (node: HTMLDivElement | null) => void;
}) {
  const { t, called } = usePoolWords();
  const line = useRef<HTMLDivElement | null>(null);
  const pressed = useRef(false);
  const name = called(person.name);
  const { helpers, invited, seats } = person;
  const empty = Math.max(0, seats - helpers.length - invited.length);
  const key = `${helpers.length}:${invited.length}:${empty}:${canAdd}`;

  useLayoutEffect(() => {
    moveFromPlaces(line.current);
    // The pressed circle may be the one that left: the keyboard goes on from its neighbour.
    if (pressed.current && !line.current?.contains(document.activeElement))
      line.current?.querySelector<HTMLElement>('button')?.focus({ preventScroll: true });
    pressed.current = false;
  }, [key]);

  const taken = [
    ...helpers.map(helper => ({
      id: helper.id,
      hint: called(helper.name),
      letter: called(helper.name).slice(0, 1),
      invited: false
    })),
    ...invited.map(({ id, email }) => ({
      id,
      hint: t('poolSeatInvited', { email }),
      letter: email.slice(0, 1),
      invited: true
    }))
  ];
  const last = canAdd ? 1 : 0;
  // More empty places than there is room for are one circle and their number.
  const many = empty > Math.max(1, MOST - last - taken.length);
  const vacant = many ? 1 : empty;
  const room = MOST - last - vacant - (many ? 1 : 0);
  const shown = taken.length > room ? taken.slice(0, Math.max(1, room - 1)) : taken;
  const rest = taken.slice(shown.length).map(seat => seat.hint);
  const press = (next: number) => {
    pressed.current = true;
    onSeats(next);
  };

  return (
    <div
      className="pool-seats"
      style={
        {
          '--circles': shown.length + (rest.length > 0 ? 1 : 0) + vacant + (many ? 1 : 0) + last
        } as CSSProperties
      }
      ref={node => {
        line.current = node;
        ref(node);
      }}
    >
      <BeforeChange of={key} run={() => rememberPlaces(line.current, '.pool-seat')} />
      {shown.map(seat => (
        <span
          key={seat.id}
          className={`pool-seat is-taken${seat.invited ? ' is-invited' : ''}`}
          role="img"
          aria-label={seat.hint}
          title={seat.hint}
        >
          {seat.letter.toUpperCase()}
        </span>
      ))}
      {rest.length > 0 && (
        <span
          className="pool-seat is-taken"
          role="img"
          aria-label={rest.join(', ')}
          title={rest.join(', ')}
        >
          +{rest.length}
        </span>
      )}
      {Array.from({ length: vacant }, (_, index) => (
        <IconButton
          key={`empty-${index}`}
          size="xs"
          className="pool-seat is-empty"
          label={t('poolSeatLess', { name })}
          onClick={() => press(seats - 1)}
        >
          <Minus size={ICON_SIZE - 6} strokeWidth={ICON_STROKE} aria-hidden="true" />
        </IconButton>
      ))}
      {many && <span className="pool-seat is-count">×{empty}</span>}
      {canAdd && (
        <IconButton
          key="more"
          size="xs"
          className="pool-seat is-more"
          label={t('poolSeatMore', { name })}
          onClick={() => press(seats + 1)}
        >
          <Plus size={ICON_SIZE - 6} strokeWidth={ICON_STROKE} aria-hidden="true" />
        </IconButton>
      )}
    </div>
  );
}
