import { useRef, type ReactNode } from 'react';
import { CircleAlert } from 'lucide-react';
import type { TeamPoolPerson } from '@video-compressor/shared';
import { Tween } from '../../billing/Tween';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { Badge, Button, Collapse } from '../../components/ui/index';
import { ShareSlider, shareTone, type ShareLimit } from '../../components/ui/ShareSlider';
import { asks, nearlyFull, takenGb, takenWhole } from './poolMath';
import { PoolSeats } from './PoolSeats';
import { usePoolWords } from './usePoolWords';

/** One buyer: the share under the hand, the number, the helpers, and what they ask for. */
export function PoolPerson({
  person,
  dragged,
  freeGb,
  freeSeats,
  scale,
  you,
  owner,
  badge,
  actions,
  undo,
  onDrag,
  onLimit,
  onShare,
  onUndo,
  onSeats,
  onHover,
  seatsRef
}: {
  person: TeamPoolPerson;
  /** The share under the hand right now. */
  dragged: number | null;
  freeGb: number;
  freeSeats: number;
  scale: number;
  you: boolean;
  /** «Власник» stands by the owner's name while somebody else runs the pool. */
  owner: boolean;
  badge: ReactNode;
  /** What can be done about the request; null when nothing is asked. */
  actions: ReactNode;
  undo: boolean;
  onDrag: (value: number | null) => void;
  onLimit: (edge: ShareLimit | null) => void;
  onShare: (value: number, from: number) => Promise<unknown>;
  onUndo: () => void;
  onSeats: (seats: number) => void;
  onHover: (on: boolean) => void;
  seatsRef: (node: HTMLDivElement | null) => void;
}) {
  const { t, count, gb, called } = usePoolWords();
  const row = useRef<HTMLLIElement>(null);
  const name = called(person.name);
  const share = dragged ?? person.gb;
  const near = nearlyFull({ takenBytes: person.takenBytes, gb: share });
  const asking = asks(person);
  const wants =
    person.wantsGb > 0
      ? t('poolWantsGb', { gb: gb(person.wantsGb) })
      : asking
        ? t('poolWantsSeat')
        : null;
  // Beside a badge there is no room for the request: it goes to the line of its buttons.
  const crowded = Boolean(badge) || owner;
  // The words and the buttons stay while their line closes.
  const kept = useRef<{ wants: string | null; actions: ReactNode }>({ wants: null, actions: null });
  if (asking) kept.current = { wants, actions };

  return (
    <li
      ref={row}
      className="pool-person"
      data-pool-tone={shareTone(person.place)}
      data-ask={asking || undefined}
      data-drag={dragged !== null || undefined}
      onPointerEnter={() => onHover(true)}
      onPointerLeave={() => onHover(false)}
    >
      <span className="pool-person-lit" aria-hidden="true" />
      <div className="pool-who">
        <i className="pool-dot" aria-hidden="true" />
        <span className="pool-who-name" title={name}>
          {name}
        </span>
        {you && <small className="pool-who-you">· {t('poolYou')}</small>}
        {badge}
        {owner && (
          <Badge color="neutral" variant="soft" className="pool-owner">
            {t('teamRoleOwner')}
          </Badge>
        )}
        {!crowded && (
          <span className="pool-wants" data-on={asking || undefined}>
            {kept.current.wants}
          </span>
        )}
      </div>
      <div className="pool-track">
        <ShareSlider
          value={person.gb}
          min={Math.min(person.gb, takenWhole(person.takenBytes))}
          max={person.gb + freeGb}
          scale={scale}
          taken={takenGb(person.takenBytes)}
          wants={person.wantsGb}
          place={person.place}
          label={t('poolShare', { name })}
          valueText={gb}
          onDrag={onDrag}
          onLimit={onLimit}
          onCommit={onShare}
        />
      </div>
      <div className="pool-number" data-near={near || undefined} data-undo={undo || undefined}>
        <span className="pool-number-value">
          <CircleAlert
            className="pool-near"
            size={ICON_SIZE - 4}
            strokeWidth={ICON_STROKE}
            role={near ? 'img' : undefined}
            aria-label={near ? t('poolNearlyFull') : undefined}
            aria-hidden={near ? undefined : true}
          />
          <b className="is-taken">
            <Tween value={takenWhole(person.takenBytes)} format={count} />
          </b>{' '}
          {t('poolOf')}{' '}
          <b>{dragged === null ? <Tween value={person.gb} format={count} /> : count(dragged)}</b>{' '}
          {t('poolUnit')}
        </span>
        <span className="pool-undo" inert={!undo}>
          <Button
            variant="link"
            color="secondary"
            size="xs"
            onClick={() => {
              onUndo();
              row.current
                ?.querySelector<HTMLElement>('[role="slider"]')
                ?.focus({ preventScroll: true });
            }}
          >
            {t('poolUndo')}
          </Button>
        </span>
      </div>
      <PoolSeats person={person} canAdd={freeSeats > 0} onSeats={onSeats} ref={seatsRef} />
      <Collapse open={asking} className="pool-asked">
        <div className="pool-asked-line">
          {crowded && <span className="pool-asked-words">{kept.current.wants}</span>}
          <div className="pool-actions">{kept.current.actions}</div>
        </div>
      </Collapse>
    </li>
  );
}
