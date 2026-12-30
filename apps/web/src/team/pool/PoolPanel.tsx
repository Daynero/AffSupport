import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { HardDrive } from 'lucide-react';
import type { TeamPoolAskKind, TeamPoolPerson, TeamPoolView } from '@video-compressor/shared';
import type { BillingClient } from '../../api/billing';
import { useOptionalAuth } from '../../auth/AuthContext';
import { counted, money } from '../../billing/format';
import { useQuote } from '../../billing/PlanChooser';
import { Tween } from '../../billing/Tween';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { Button, Card, Collapse } from '../../components/ui/index';
import type { ShareLimit } from '../../components/ui/ShareSlider';
import { milliseconds, still, token } from '../../lib/layout-move';
import { openSpaceStorage } from '../storage/SpaceStorageWarning';
import { PoolBar } from './PoolBar';
import { poolManager, PoolManager } from './PoolManager';
import {
  asks,
  BUY_STEP,
  keptOrder,
  openingOrder,
  poolScale,
  toBuyGb,
  withChange
} from './poolMath';
import { PoolPerson } from './PoolPerson';
import { adjustOrder, type PoolPlanState } from './usePoolPlan';
import { usePoolChanges, type TeamPoolAct } from './usePoolChanges';
import { usePoolWords } from './usePoolWords';

const UNDO_MS = 6_000;
/** From four digits on the numbers need a wider column, from five a wider one still. */
const WIDE_GB = 1_000;
const HUGE_GB = 10_000;

type Sought = Element | null | undefined;

/** A thing that has moved to another part of the panel comes there from where it was. */
function fly(from: DOMRect | undefined, to: Sought) {
  if (!from || !to || still()) return;
  const now = to.getBoundingClientRect();
  const way = `${from.left - now.left}px ${from.top - now.top}px`;
  to.animate([{ translate: way }, { translate: '0px 0px' }], {
    duration: milliseconds(token('--motion-tab'), 380),
    easing: token('--ease-tab') || 'ease-out'
  });
}

function PoolAction({
  main = false,
  quiet = false,
  title,
  onClick,
  children
}: {
  /** The one yellow button of the screen. */
  main?: boolean;
  quiet?: boolean;
  title?: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Button
      size="sm"
      variant={main ? 'solid' : quiet ? 'ghost' : 'outline'}
      color={main ? 'primary' : 'neutral'}
      className={`pool-button${quiet ? ' is-quiet' : ''}`}
      title={title}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

/** «Докупити 20 ГБ · $1,40»: the server's price for the days left, while nothing else is unpaid. */
function BuyButton({
  teamId,
  plan,
  gb,
  main,
  billing
}: {
  teamId: string;
  plan: PoolPlanState;
  gb: number;
  main: boolean;
  billing: BillingClient;
}) {
  const { t, language, gb: words } = usePoolWords();
  const sells = plan.sells!;
  const next = { ...sells.chosen, storageGb: sells.chosen.storageGb + gb };
  const quote = useQuote(billing, teamId, sells.order ? null : adjustOrder(next));
  // Holds the place of the price, so that nothing beside it moves when it comes.
  const about = Math.max(100, (sells.monthCentsOf(next) ?? 0) - (plan.monthCents ?? 0));
  return (
    <PoolAction main={main} onClick={() => sells.choose(next)}>
      <span>
        {t('poolBuy', { gb: words(gb) })}
        {!sells.order && quote?.ok !== false && (
          // A guess holds the place and is told to nobody.
          <span
            className="pool-buy-price"
            data-known={quote ? true : undefined}
            aria-hidden={quote ? undefined : true}
          >
            {` · ${money(language, quote ? quote.amountCents : about)}`}
          </span>
        )}
      </span>
    </PoolAction>
  );
}

/** The pool for whoever runs it: how it is shared now, what is left, and everybody's share. */
export function PoolPanel({
  teamId,
  view: server,
  failed,
  act,
  plan,
  billing
}: {
  teamId: string;
  view: TeamPoolView;
  failed: boolean;
  act: TeamPoolAct;
  /** Null for a manager who does not pay, and until it is read. */
  plan: PoolPlanState | null;
  billing: BillingClient;
}) {
  const { t, language, gb, count, called } = usePoolWords();
  const id = useId();
  const me = useOptionalAuth()?.user?.id ?? null;
  const { view, run } = usePoolChanges(server, failed, act);
  const [held, setDrag] = useState<{ id: string; value: number } | null>(null);
  // Whoever was being dragged may have left the team meanwhile.
  const drag = held && view.people.some(person => person.id === held.id) ? held : null;
  const [pushed, setPushed] = useState<ShareLimit | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [undo, setUndo] = useState<{ id: string; from: number; to: number; wants: number } | null>(
    null
  );

  const [opening] = useState(() => openingOrder(server.people));
  const placed = useRef(opening);
  placed.current = keptOrder(placed.current, view.people);
  const people = placed.current.map(key => view.people.find(person => person.id === key)!);
  const first = people.find(asks);

  // The bar and «Вільно» follow the hand; the rows and their buttons wait for it to let go.
  const live = drag ? withChange(view, { kind: 'gb', id: drag.id, value: drag.value }) : view;
  const unpaidGb = plan?.unpaidGb ?? 0;
  const unpaidHelpers = plan?.unpaidHelpers ?? 0;
  const scale = poolScale(view, unpaidGb);

  // ---- Shares ----
  useEffect(() => {
    if (!undo) return;
    let timer = 0;
    const wait = () => {
      timer = window.setTimeout(() => {
        // Under the keyboard it does not go away.
        if (document.activeElement?.closest('.pool-undo')) wait();
        else setUndo(null);
      }, UNDO_MS);
    };
    wait();
    return () => window.clearTimeout(timer);
  }, [undo]);
  const move = (person: TeamPoolPerson, value: number, from: number) =>
    run({ kind: 'gb', id: person.id, value }, client =>
      client.move(teamId, person.id, 'storage', value, from)
    );
  const share = async (person: TeamPoolPerson, value: number, from: number) => {
    const mine = { id: person.id, from, to: value, wants: person.wantsGb };
    setDrag(null);
    setUndo(mine);
    if (!(await move(person, value, from))) setUndo(now => (now === mine ? null : now));
  };
  const takeBack = () => {
    if (!undo) return;
    setUndo(null);
    void run({ kind: 'gb', id: undo.id, value: undo.from, wants: undo.wants }, client =>
      client.move(teamId, undo.id, 'storage', undo.from, undo.to, true)
    );
  };

  // ---- Places for helpers, and whoever runs the pool ----
  const flight = useRef<{ from: DOMRect | undefined; to: () => Sought } | null>(null);
  useLayoutEffect(() => {
    const now = flight.current;
    flight.current = null;
    if (now) fly(now.from, now.to());
  });
  const seats = useRef(new Map<string, HTMLDivElement>());
  const vacancy = useRef<HTMLSpanElement>(null);
  const setSeats = (person: TeamPoolPerson, value: number) => {
    const given = value > person.seats;
    const inRow = (): Sought =>
      [...(seats.current.get(person.id)?.querySelectorAll('.is-empty') ?? [])].at(-1);
    const inPool = (): Sought => vacancy.current;
    flight.current = {
      from: (given ? inPool : inRow)()?.getBoundingClientRect(),
      to: given ? inRow : inPool
    };
    void run({ kind: 'seats', id: person.id, value }, client =>
      client.move(teamId, person.id, 'seats', value, person.seats)
    );
  };

  const manager = poolManager(view);
  const badge = useRef<HTMLButtonElement>(null);
  const setManager = (next: string) => {
    if (next === manager.id) return;
    // Across the panel where it is wide; on a phone it goes out here and comes in there.
    if (window.matchMedia?.('(min-width: 769px)').matches)
      flight.current = {
        from: badge.current?.getBoundingClientRect(),
        to: () => badge.current
      };
    const managerId = next === view.ownerId ? null : next;
    void run({ kind: 'manager', id: managerId }, client => client.setManager(teamId, managerId));
  };

  // ---- Requests ----
  const owner = view.people.find(person => person.id === view.ownerId);
  const chosen = Boolean(plan?.sells?.order);
  /** What the manager has asked the owner to buy, less what is chosen and waits to be paid. */
  const requested =
    view.pays && view.buy
      ? Math.ceil(Math.max(0, view.buy.gb - unpaidGb) / BUY_STEP) * BUY_STEP
      : 0;
  const decline = (personId: string, kind: TeamPoolAskKind) =>
    run(kind === 'buy' ? { kind: 'buy', buy: null } : { kind: 'decline', id: personId }, client =>
      client.decline(teamId, personId, kind)
    );
  /** The one who pays buys more storage, the one who does not asks them to. */
  const canEnlarge = (amount: number) => {
    if (amount <= 0) return false;
    if (!view.pays) return true;
    const sells = plan?.sells;
    return Boolean(
      sells?.storage &&
      sells.allows({ ...sells.chosen, storageGb: sells.chosen.storageGb + amount })
    );
  };
  const enlarge = (amount: number, main: boolean): ReactNode => {
    if (!canEnlarge(amount)) return null;
    if (view.pays)
      return (
        <BuyButton
          key={amount}
          teamId={teamId}
          plan={plan!}
          gb={amount}
          main={main}
          billing={billing}
        />
      );
    // More is needed than was asked for: the larger number can still be asked.
    if (view.buy && view.buy.gb >= amount)
      return (
        <>
          <span className="pool-told" role="status">
            {t('poolOwnerAsked', { name: called(owner?.name) })}
          </span>
          <PoolAction
            quiet
            onClick={() =>
              void run({ kind: 'buy', buy: null }, client => client.ask(teamId, 'buy', 0))
            }
          >
            {t('cancel')}
          </PoolAction>
        </>
      );
    return (
      <PoolAction
        main={main}
        title={t('poolAskOwnerWho', { name: called(owner?.name) })}
        onClick={() =>
          void run({ kind: 'buy', buy: { gb: amount, by: me ?? manager.id } }, client =>
            client.ask(teamId, 'buy', amount)
          )
        }
      >
        {t('poolAskOwner', { gb: gb(amount) })}
      </PoolAction>
    );
  };

  const shortOf = (person: TeamPoolPerson) => {
    const short = person.wantsGb > 0 ? toBuyGb(view, person.wantsGb, unpaidGb) : 0;
    return short > 0 && person === first ? Math.max(short, requested) : short;
  };
  const actionsOf = (person: TeamPoolPerson): ReactNode => {
    const short = shortOf(person);
    const give = Math.min(person.wantsGb, view.freeGb);
    // One yellow button on the whole screen, and what is chosen and unpaid has it first.
    const main = !chosen && person === first;
    const buys = canEnlarge(short);
    return (
      <>
        {enlarge(short, main)}
        {short > 0 && !buys && plan?.sells && <span className="pool-told">{t('poolNoMore')}</span>}
        {give > 0 && (
          <PoolAction
            main={main && !buys}
            onClick={() => void move(person, person.gb + give, person.gb)}
          >
            {t('poolGive', { gb: gb(give) })}
          </PoolAction>
        )}
        {person.wantsSeats > 0 && view.freeSeats > 0 && (
          <PoolAction
            main={main && !buys && give === 0}
            onClick={() => setSeats(person, person.seats + 1)}
          >
            {t('poolGiveSeat')}
          </PoolAction>
        )}
        <PoolAction
          quiet
          onClick={() => {
            if (person.wantsGb > 0) void decline(person.id, 'storage');
            if (person.wantsSeats > 0) void decline(person.id, 'seats');
          }}
        >
          {t('poolDecline')}
        </PoolAction>
      </>
    );
  };

  // ---- The head ----
  const inRow = first ? shortOf(first) > 0 : false;
  const asked = requested > 0 && !inRow ? view.buy : null;
  const spare = people.some(person => person.wantsGb > 0) ? 0 : toBuyGb(view, 0, unpaidGb);
  const amount = asked ? requested : inRow ? 0 : spare;
  const headed = Boolean(asked) || canEnlarge(amount);
  const head = useRef<ReactNode>(null);
  // The words and the buttons stay while their line closes.
  if (headed)
    head.current = (
      <div className="pool-actions">
        {asked && (
          <span className="pool-told is-loud">
            {t('poolBuyWanted', {
              name: called(
                view.people
                  .flatMap(person => [person, ...person.helpers])
                  .find(person => person.id === asked.by)?.name
              )
            })}
          </span>
        )}
        {enlarge(amount, Boolean(asked) && !chosen && !first)}
        {asked && (
          <PoolAction quiet onClick={() => void decline(asked.by, 'buy')}>
            {t('poolDecline')}
          </PoolAction>
        )}
      </div>
    );
  const freeSeats = useRef(view.freeSeats);
  if (view.freeSeats > 0) freeSeats.current = view.freeSeats;

  const vacant = Math.max(0, (plan?.sells?.paid.buyers ?? 0) - people.length);
  const widest = Math.max(0, ...people.map(person => person.gb));
  // At rest only: under the hand the number runs down to its nought and turns red there.
  const allGiven = !drag && !pushed && live.freeGb === 0 && live.overGb === 0 && unpaidGb === 0;

  return (
    <Card
      as="section"
      role="section"
      className="settings-section pool-card"
      aria-labelledby={`${id}-title`}
    >
      <div className="pool-body">
        <div className="pool-head">
          <h2 className="pool-title" id={`${id}-title`}>
            <HardDrive size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            {t('poolTitle')}
          </h2>
          <div className="pool-left">
            {allGiven ? (
              <span className="pool-left-word">{t('poolAllGiven')}</span>
            ) : (
              <>
                <span className="pool-left-word">{t('poolLeft')}</span>
                <b
                  className="pool-left-gb"
                  data-out={(pushed === 'max' && live.freeGb === 0) || undefined}
                >
                  {drag ? gb(live.freeGb) : <Tween value={live.freeGb} format={gb} />}
                </b>
              </>
            )}
            {live.overGb > 0 && (
              <span className="pool-over">{t('poolOver', { gb: gb(live.overGb) })}</span>
            )}
            {unpaidGb > 0 && (
              <span className="pool-unpaid" title={t('poolUnpaid')}>
                +<Tween value={unpaidGb} format={gb} />
              </span>
            )}
            <span className="pool-left-seats">
              <span
                className="pool-left-places"
                data-on={view.freeSeats > 0 || undefined}
                data-gone={(view.freeSeats === 0 && unpaidHelpers > 0) || undefined}
              >
                <span className="pool-seat is-empty" ref={vacancy} aria-hidden="true" />
                <b>{counted(language, 'helper', freeSeats.current)}</b>
              </span>
              {unpaidHelpers > 0 && (
                <span className="pool-unpaid" title={t('poolUnpaid')}>
                  +
                  {view.freeSeats > 0
                    ? count(unpaidHelpers)
                    : counted(language, 'helper', unpaidHelpers)}
                </span>
              )}
            </span>
          </div>
          <Collapse open={headed} className="pool-head-actions">
            {head.current}
          </Collapse>
        </div>
        <PoolBar view={live} unpaidGb={unpaidGb} hot={drag?.id ?? over} dragging={drag !== null} />
        <div className="pool-above">
          {view.pays && (
            <Button
              variant="link"
              color="neutral"
              size="xs"
              className="pool-files"
              onClick={() => openSpaceStorage(teamId)}
            >
              {t('poolLargest')}
            </Button>
          )}
          <span className="pool-above-seats">{t('billingHelpers')}</span>
        </div>
        <ul
          className="pool-people"
          data-wide={widest >= HUGE_GB ? 'huge' : widest >= WIDE_GB ? 'true' : undefined}
        >
          {people.map(person => (
            <PoolPerson
              key={person.id}
              person={person}
              dragged={drag?.id === person.id ? drag.value : null}
              freeGb={view.freeGb}
              freeSeats={view.freeSeats}
              scale={scale}
              you={person.id === me}
              owner={person.id === view.ownerId && person !== manager.row}
              badge={
                person === manager.row && (
                  <PoolManager
                    id={manager.id}
                    helper={manager.helper}
                    people={view.people}
                    choice={view.pays}
                    anchor={badge}
                    onChoose={setManager}
                  />
                )
              }
              actions={asks(person) && actionsOf(person)}
              undo={undo?.id === person.id && undo.to === person.gb && !drag}
              onDrag={value => {
                // A press that moves nothing leaves «Повернути» where it is.
                if (value !== null && value !== person.gb) setUndo(null);
                setDrag(value === null ? null : { id: person.id, value });
              }}
              onLimit={setPushed}
              onShare={(value, from) => share(person, value, from)}
              onUndo={takeBack}
              onSeats={value => setSeats(person, value)}
              onHover={on => setOver(now => (on ? person.id : now === person.id ? null : now))}
              seatsRef={node => {
                if (node) seats.current.set(person.id, node);
                else seats.current.delete(person.id);
              }}
            />
          ))}
          {Array.from({ length: vacant }, (_, index) => (
            <li key={`vacant-${index}`} className="pool-person is-vacant">
              {t('poolVacant')}
            </li>
          ))}
        </ul>
      </div>
    </Card>
  );
}
