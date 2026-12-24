import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  billingStorageTotal,
  type BillingCatalog,
  type BillingRefusal
} from '@video-compressor/shared';
import { Button } from '../../components/ui/index';
import { useI18n, type Language } from '../../i18n';
import { counted, money, refusalKey, storageText } from '../format';
import { Flow } from './Flow';
import { Kept } from './Kept';
import type { ExpansionLift, ExpansionNeed, ExpansionOrder, TeamExpansion } from './replies';
import { longDay, sizeText, useExpansionWords, type Words } from './words';

/** How many are named; the rest are a number. */
const NAMED = 3;

export interface Came {
  seats: string[];
  uploads: { who: string; bytes: number }[];
}

interface Line {
  who: string;
  what: string;
}

/** «Олена чекає місця в команді», «Жека просить ще 58 ГБ»: one line a person and a thing. */
function linesOf(needs: ExpansionNeed[], w: Words, language: Language): Line[] {
  const files = new Map<string, number>();
  const lines: Line[] = [];
  for (const need of needs) {
    const who = need.who ?? w('noName');
    if (need.resource === 'storage') files.set(who, (files.get(who) ?? 0) + need.bytes);
    else lines.push({ who, what: w(need.seatKind === 'helper' ? 'waitsHelper' : 'waitsBuyer') });
  }
  for (const [who, bytes] of files)
    lines.push({ who, what: w('asksStorage', { size: sizeText(language, bytes) }) });
  return lines;
}

const Face = ({ name }: { name: string }) => (
  <span className="expansion-face" aria-hidden="true">
    {name.trim().charAt(0).toLocaleUpperCase()}
  </span>
);

function Say({ lines, w, after }: { lines: Line[]; w: Words; after?: string }) {
  const rest = lines.length - NAMED;
  return (
    <>
      {lines.slice(0, NAMED).map(({ who, what }, index) => (
        <span key={`${who}-${what}`}>
          {index > 0 && ', '}
          <b>{who}</b> {what}
        </span>
      ))}
      {rest > 0 && `, ${w('others', { n: rest })}`}
      {after}
    </>
  );
}

function Ask({
  tone = 'gold',
  names,
  say,
  under,
  children
}: {
  tone?: 'gold' | 'calm' | 'done';
  names: string[];
  say: ReactNode;
  under?: string;
  children?: ReactNode;
}) {
  return (
    <section className={`expansion-ask is-${tone}`}>
      <span className="expansion-faces">
        {[...new Set(names)].slice(0, NAMED).map(name => (
          <Face key={name} name={name} />
        ))}
      </span>
      <div className="expansion-say">
        <span>{say}</span>
        {under && (
          <small>
            <Flow text={under} />
          </small>
        )}
      </div>
      {children}
    </section>
  );
}

/** Who waits for the owner, what it costs, and the one button that lets them in. */
export function Asks({
  view,
  catalog,
  busy,
  came,
  hidden,
  onPay,
  onLift
}: {
  view: TeamExpansion;
  catalog: BillingCatalog;
  busy: boolean;
  /** What the last payment let in. */
  came: Came | null;
  /** Whose limit the owner has just set: they know what it stopped. */
  hidden: ReadonlySet<string>;
  onPay: (order: ExpansionOrder, waited: ExpansionNeed[]) => void;
  onLift: (lift: ExpansionLift) => void;
}) {
  const { t, language } = useI18n();
  const w = useExpansionWords();
  const pressed = useRef<string | null>(null);
  const waiting = view.needs.filter(need => need.state === 'waiting' && need.due);
  const refused = view.needs.filter(
    need => need.state === 'refused' && need.reason !== 'group_limit'
  );
  const date = longDay(language, view.endsOn);
  const month = (order: ExpansionOrder) =>
    order.monthCents === null ? null : money(language, order.monthCents);

  const under = (order: ExpansionOrder) => {
    const size = storageText(
      language,
      Math.round(view.space.capacityBytes / 1e9) +
        billingStorageTotal(catalog, {
          planCode: 'lead',
          buyers: order.addBuyers,
          helpers: order.addHelpers,
          storageGb: order.addStorageGb
        })
    );
    return order.amountCents && month(order)
      ? w('terms', {
          sum: money(language, order.amountCents),
          date,
          month: month(order)!,
          buyers:
            language === 'uk' && order.buyers % 10 === 1 && order.buyers % 100 !== 11
              ? w('buyerOf', { n: order.buyers })
              : counted(language, 'buyer', order.buyers),
          size
        })
      : undefined;
  };
  /** Why it cannot be paid for from here; null where it can. */
  const obstacle = (order: ExpansionOrder | null): string | null => {
    if (!order) return '';
    if (order.reason !== null) return t(refusalKey(order.reason as BillingRefusal));
    if (order.over === 'plan_limit') return w('planLimit');
    // The money on its way changes the terms: a second payment would give nothing.
    if (view.paying && order.amountCents) return t('billingStatusProcessing');
    if (order.amountCents === null) return '';
    return null;
  };
  const press = (key: string, work: () => void) => () => {
    pressed.current = key;
    work();
  };

  const card = (key: string, order: ExpansionOrder | null, needs: ExpansionNeed[]) => {
    const lines = linesOf(needs, w, language);
    const stop = obstacle(order);
    const over = order?.over === 'over_budget' && order.budgetCents !== null;
    const sum = money(language, order?.amountCents ?? 0);
    const budget = money(language, order?.budgetCents ?? 0);
    return (
      <Ask
        names={lines.map(line => line.who)}
        say={
          <Say
            lines={lines}
            w={w}
            after={
              over
                ? `. ${w('beyond', { sum: budget, mine: money(language, view.budgetCents) })}`
                : undefined
            }
          />
        }
        under={order && !stop ? under(order) : undefined}
      >
        {stop !== null
          ? stop && <p className="expansion-stop">{stop}</p>
          : order &&
            (over || order.amountCents! > 0) && (
              <Button
                color="primary"
                size="xl"
                disabled={busy}
                loading={busy && pressed.current === key}
                onClick={press(key, () => onPay(order, needs))}
              >
                {over
                  ? w(order.amountCents! > 0 ? 'raisePay' : 'raise', { budget, sum })
                  : w('pay', { sum })}
              </Button>
            )}
      </Ask>
    );
  };

  const lifts = view.lifts.filter(lift => lift.limitGb > 0 && !hidden.has(lift.id));
  /** Every buyer whose card has stood here: it folds away when it is over, and a new one folds open. */
  const [stood, setStood] = useState(() => lifts.map(lift => lift.id));
  const fresh = lifts.map(lift => lift.id).filter(id => !stood.includes(id));
  const arrived = fresh.join();
  useEffect(() => {
    if (arrived) setStood(was => [...new Set([...was, ...arrived.split(',')])]);
  }, [arrived]);
  return (
    <div className="expansion-asks">
      <Kept value={came}>
        {({ seats, uploads }) => (
          <Ask
            tone="done"
            names={[...seats, ...uploads.map(file => file.who)]}
            say={
              <Say
                w={w}
                lines={[
                  ...seats.map(who => ({ who, what: w('inTeam') })),
                  ...uploads.map(({ who, bytes }) => ({
                    who,
                    what: w('uploads', { size: sizeText(language, bytes) })
                  }))
                ]}
              />
            }
          />
        )}
      </Kept>
      <Kept value={waiting.length > 0 && view.due ? { order: view.due, needs: waiting } : null}>
        {({ order, needs }) => card('due', order, needs)}
      </Kept>
      <Kept value={refused.length > 0 ? { order: view.asked, needs: refused } : null}>
        {({ order, needs }) => card('asked', order, needs)}
      </Kept>
      {[...stood, ...fresh].map(id => (
        <Kept key={id} value={(stood.includes(id) && lifts.find(lift => lift.id === id)) || null}>
          {lift => {
            const { name, limitGb, bytes, toGb, room, order } = lift;
            const who = name ?? w('noName');
            const limit = storageText(language, toGb);
            const stop = order ? obstacle(order) : null;
            const cents = order?.amountCents ?? 0;
            const sum = money(language, cents);
            const others = waiting.length + refused.length > 0;
            const paid = new Set([...waiting, ...refused].map(need => need.who)).add(name).size;
            const more =
              order?.over === 'over_budget'
                ? `, ${w('overMine', { mine: money(language, view.budgetCents) })}`
                : '';
            return (
              <Ask
                tone="calm"
                names={[who]}
                say={
                  <>
                    <b>{who}</b>{' '}
                    {w('capped', {
                      limit: storageText(language, limitGb),
                      size: sizeText(language, bytes)
                    })}
                  </>
                }
                under={
                  order && cents > 0 && month(order)
                    ? (others
                        ? w('becomes', { limit, month: month(order)! })
                        : w('sumThen', { sum, date, month: month(order)! })) + more
                    : room
                      ? w('hasRoom')
                      : undefined
                }
              >
                {stop ? (
                  <p className="expansion-stop">{stop}</p>
                ) : (
                  <Button
                    color="neutral"
                    variant="outline"
                    size="xl"
                    disabled={busy}
                    loading={busy && pressed.current === id}
                    onClick={press(id, () => onLift(lift))}
                  >
                    {cents === 0
                      ? w('liftTo', { size: limit })
                      : others
                        ? w(paid > 2 ? 'liftAll' : 'liftBoth', { sum })
                        : w('liftPay', { limit, sum })}
                  </Button>
                )}
              </Ask>
            );
          }}
        </Kept>
      ))}
    </div>
  );
}
