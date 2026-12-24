import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { User } from 'lucide-react';
import type { BillingCatalog, BillingSubscription } from '@video-compressor/shared';
import { Button, Card, Collapse } from '../../components/ui/index';
import { OpenSlider } from '../../components/ui/OpenSlider';
import { useI18n } from '../../i18n';
import { pluralRules } from '../../lib/plural-rules';
import { counted, money, numberText, storageText, termsText } from '../format';
import { Tween } from '../Tween';
import { Flow } from './Flow';
import { Kept } from './Kept';
import { growthAt, TOP_CENTS } from './growth';
import type { ExpansionRenewal, SeatCount, TeamExpansion } from './replies';
import { longDay, sizeText, useExpansionWords } from './words';

/** Days before the end when the renewal is the thing to press. */
const ENDING_DAYS = 5;
/** More people than this are a bar and not dots. */
const DOTS = 30;
const FACES = 9;
const TYPED_LENGTH = 6;

/** Everybody's place: taken, empty, and wanted. */
function Seats({ taken, total, wanted }: { taken: number; total: number; wanted: number }) {
  // A dot that went away shrinks where it stood, after the others.
  const most = useRef(0);
  const all = total + wanted;
  const dots = all <= DOTS;
  if (dots) most.current = Math.max(most.current, all);
  if (!dots) return <Meter part={total > 0 ? taken / total : 0} />;
  return (
    <span className="expansion-dots" aria-hidden="true">
      {Array.from({ length: most.current }, (_, index) => (
        <i
          key={index}
          className={
            index < taken
              ? undefined
              : index < total
                ? 'is-free'
                : index < all
                  ? 'is-wanted'
                  : 'is-gone'
          }
        />
      ))}
    </span>
  );
}

const Meter = ({ part }: { part: number }) => (
  <span className="expansion-meter" aria-hidden="true">
    <i style={{ transform: `translateX(${(Math.min(1, Math.max(0, part)) - 1) * 100}%)` }} />
  </span>
);

/** The plan, its people and storage, and how far it may grow. */
export function TeamCard({
  view,
  plan,
  catalog,
  renewal,
  trimmed,
  busy,
  onTrim,
  onChange,
  onRenew,
  onSave
}: {
  view: TeamExpansion;
  plan: BillingSubscription;
  catalog: BillingCatalog;
  /** The plan without its empty places; null where there are none. */
  renewal: ExpansionRenewal | null;
  /** The owner chose to renew without them. */
  trimmed: boolean;
  busy: boolean;
  onTrim: (trimmed: boolean) => void;
  onChange: () => void;
  /** Null where there is nothing to renew: the next month is paid for. */
  onRenew: (() => void) | null;
  /** The budget to grow to, in cents; null turns growing off. */
  onSave: (budgetCents: number | null) => Promise<boolean>;
}) {
  const { t, language } = useI18n();
  const w = useExpansionWords();
  const fewer = trimmed ? renewal : null;
  const month = fewer ? fewer.monthCents : (view.monthCents ?? plan.monthCents);
  const renewCents = fewer ? fewer.monthCents : (renewal?.beforeCents ?? plan.monthCents);
  const ending = plan.daysLeft <= ENDING_DAYS && !plan.next;
  const order = view.asked ?? view.due;
  const perBuyer = catalog.plans.find(item => item.code === plan.planCode)?.storageGb ?? 0;
  const gbOf = (buyers: number, helpers: number, storageGb: number) =>
    buyers * perBuyer + helpers * catalog.helper.storageGb + storageGb;
  const buyers = view.buyers.total - (fewer?.fewerBuyers ?? 0);
  const helpers = view.helpers.total - (fewer?.fewerHelpers ?? 0);
  const fewerGb = renewal
    ? gbOf(renewal.fewerBuyers, renewal.fewerHelpers, renewal.fewerStorageGb)
    : 0;
  const capacity = Math.max(0, view.space.capacityBytes - (fewer ? fewerGb * 1e9 : 0));

  const seats = (name: string, count: SeatCount, total: number, wanted: number) => (
    <div className="expansion-tile">
      <div>
        <span>{name}</span>
        <b>
          <Flow text={w('ofAll', { used: count.used, total })} />
          <More text={wanted > 0 ? `+${wanted}` : ''} />
        </b>
      </div>
      <Seats taken={count.used} total={total} wanted={wanted} />
    </div>
  );
  /** «350 із 360 ГБ»: the unit is said once where it is the same. */
  const inGb = capacity < 1e12 && view.space.usedBytes < 1e12 && view.space.usedBytes >= 1e9;
  const wantedGb = order ? gbOf(order.addBuyers, order.addHelpers, order.addStorageGb) : 0;
  const emptySeats = renewal ? renewal.fewerBuyers + renewal.fewerHelpers : 0;
  const plural = pluralRules(language).select(emptySeats);
  const empty = [
    emptySeats > 0
      ? w(plural === 'one' ? 'seatOne' : plural === 'few' ? 'seatFew' : 'seatMany', {
          n: emptySeats
        })
      : '',
    fewerGb > 0 ? storageText(language, fewerGb) : ''
  ].filter(Boolean);

  return (
    <Card as="section" className="expansion-team">
      <div className="expansion-top">
        <div>
          <h2 className="billing-subtitle">{w('plan')}</h2>
          <p className="expansion-price">
            {month !== null && (
              <>
                <Tween value={month} format={cents => money(language, cents)} />{' '}
                <small>{w('aMonth')}</small>
              </>
            )}
          </p>
          <Collapse open={ending && renewal !== null}>
            {renewal && (
              <button
                type="button"
                className="expansion-trim"
                aria-pressed={trimmed}
                data-crossfade="off"
                onClick={() => onTrim(!trimmed)}
              >
                <span>
                  {empty.length > 1 ? w('and', { a: empty[0]!, b: empty[1]! }) : empty[0]}{' '}
                  <em>−{money(language, renewal.beforeCents - renewal.monthCents)}</em>
                </span>
                <i>{w(trimmed ? 'untrim' : 'trim')}</i>
              </button>
            )}
          </Collapse>
        </div>
        <div className="expansion-side">
          <span className={ending ? 'expansion-ending' : 'billing-quiet'}>
            <Flow
              text={
                plan.daysLeft <= 0
                  ? w('lastDay')
                  : w('until', {
                      date: longDay(language, plan.endsOn),
                      days: counted(language, 'day', plan.daysLeft)
                    })
              }
            />
            {plan.next &&
              ` · ${t('billingThen', {
                plan: termsText(language, plan.next),
                date: longDay(language, plan.next.startsOn)
              })}`}
          </span>
          <div className="billing-actions">
            <Button variant="outline" color="neutral" size="lg" onClick={onChange}>
              {t('billingChangePlan')}
            </Button>
            {onRenew && (
              <Button
                color={ending ? 'primary' : 'neutral'}
                variant={ending ? 'solid' : 'outline'}
                size="lg"
                onClick={onRenew}
              >
                {renewCents === null ? (
                  t('billingExtend')
                ) : (
                  <Flow text={t('billingExtendFor', { sum: money(language, renewCents) })} />
                )}
              </Button>
            )}
          </div>
        </div>
      </div>
      <div className="expansion-tiles">
        {seats(w('buyers'), view.buyers, buyers, order?.addBuyers ?? 0)}
        {seats(w('helpers'), view.helpers, helpers, order?.addHelpers ?? 0)}
        <div className="expansion-tile">
          <div>
            <span>{w('storage')}</span>
            <b>
              <Flow
                text={w('ofAll', {
                  used: inGb
                    ? numberText(language, Math.round(view.space.usedBytes / 1e9))
                    : sizeText(language, view.space.usedBytes),
                  total: sizeText(language, capacity)
                })}
              />
              <More
                text={
                  wantedGb > 0
                    ? `+${inGb && wantedGb < 1000 ? wantedGb : storageText(language, wantedGb)}`
                    : ''
                }
              />
            </b>
          </div>
          <Meter part={capacity > 0 ? view.space.usedBytes / capacity : 0} />
        </div>
      </div>
      {view.monthCents !== null && (
        <Grow
          view={view}
          plan={plan}
          catalog={catalog}
          now={view.monthCents}
          busy={busy}
          onSave={onSave}
        />
      )}
    </Card>
  );
}

const More = ({ text }: { text: string }) =>
  text ? (
    <em className="expansion-next">
      {' '}
      <Flow text={text} />
    </em>
  ) : null;

function Grow({
  view,
  plan,
  catalog,
  now,
  busy,
  onSave
}: {
  view: TeamExpansion;
  plan: BillingSubscription;
  catalog: BillingCatalog;
  now: number;
  busy: boolean;
  onSave: (budgetCents: number | null) => Promise<boolean>;
}) {
  const { language } = useI18n();
  const w = useExpansionWords();
  const saved = view.enabled ? Math.max(view.budgetCents, now) : now;
  /** Moved and not yet accepted. */
  const [draft, setDraft] = useState<number | null>(null);
  const [live, setLive] = useState(false);
  // The plan grew past what was being picked: there is nothing left to pick there.
  useEffect(() => setDraft(null), [now, view.budgetCents, view.enabled]);
  const sum = draft ?? saved;
  const off = sum <= now;
  const same = sum === saved;
  const usd = (cents: number) => money(language, cents);
  const growth = growthAt(catalog, plan, view.yearly, sum);
  const needs = view.needs.filter(
    need =>
      (need.state === 'waiting' && need.due) ||
      (need.state === 'refused' && need.reason !== 'group_limit')
  );
  const names = [...new Set(needs.map(need => need.who ?? w('noName')))];
  const who = names.slice(0, 2).join(', ') + (names.length > 2 ? ` +${names.length - 2}` : '');
  const wanted = view.asked?.budgetCents ?? view.due?.monthCents ?? null;
  const short = names.length > 0 && view.asked?.over === 'over_budget' && wanted! > sum;
  const bill = (
    <>
      {w('bill')} <span className="billing-quiet">{w('noCharge')}</span>
    </>
  );
  const pick = (dollars: number) => {
    const cents = Math.max(now, Math.min(TOP_CENTS, Math.round(dollars * 100)));
    setDraft(cents === saved ? null : cents);
  };

  return (
    <div className={`expansion-grow${off ? ' is-off' : ''}`}>
      <div className="expansion-grow-head">
        <div>
          <Flow text={w(off ? 'still' : 'grows')} />
          <p className="expansion-sum">
            <Sum cents={sum} live={live} disabled={busy} onPick={pick} />{' '}
            <small>{w('aMonth')}</small>
          </p>
        </div>
        <div className="expansion-fits-place">
          <p className="expansion-hint" aria-hidden={!off}>
            {w('hint')}
          </p>
          {growth && (
            <div className="expansion-fits" aria-hidden={off}>
              <div>
                <span className="expansion-men" aria-hidden="true">
                  {Array.from({ length: Math.min(growth.buyers, FACES) }, (_, index) => (
                    <User key={index} fill="currentColor" />
                  ))}
                </span>
                <b>
                  <Flow
                    live={live}
                    text={w('more', { what: counted(language, 'buyer', growth.buyers) })}
                  />
                </b>
                <small>
                  {Number.isFinite(growth.nextBuyerCents) &&
                    w('nth', { n: plan.buyers + 1, sum: usd(growth.nextBuyerCents) })}
                  {growth.buyers > 1 && growth.lastBuyerCents < growth.nextBuyerCents && (
                    <>
                      {', '}
                      <em>
                        {w('nth', {
                          n: numberText(language, plan.buyers + growth.buyers),
                          sum: usd(growth.lastBuyerCents)
                        })}
                      </em>
                    </>
                  )}
                </small>
              </div>
              {view.storageSold && (
                <>
                  <span className="billing-quiet">{w('or')}</span>
                  <div>
                    <span className="expansion-gigabytes" aria-hidden="true">
                      <i
                        style={{
                          transform: `translateX(${(gigabytesPart(growth.storageGb) - 1) * 100}%)`
                        }}
                      />
                    </span>
                    <b>
                      <Flow
                        live={live}
                        text={w('more', { what: storageText(language, growth.storageGb) })}
                      />
                    </b>
                    <small>
                      {Number.isFinite(growth.nextStorageCents) &&
                        w('tenGb', {
                          size: storageText(language, 10),
                          sum: usd(growth.nextStorageCents)
                        })}
                      {growth.storageGb > 10 &&
                        growth.lastStorageCents < growth.nextStorageCents && (
                          <>
                            {', '}
                            <em>{w('lastGb', { sum: usd(growth.lastStorageCents) })}</em>
                          </>
                        )}
                    </small>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      </div>
      <OpenSlider
        aria-label={w('grows')}
        min={now / 100}
        top={TOP_CENTS / 100}
        value={sum / 100}
        disabled={busy}
        onChange={pick}
        onMoving={setLive}
        flag={
          names.length > 0 && wanted !== null
            ? { at: wanted / 100, label: `${who} · ${usd(wanted)}` }
            : null
        }
        minLabel={w(plan.daysLeft <= 0 ? 'perMonth' : 'now', { sum: usd(now) })}
        markLabel={value => usd(value * 100)}
        valueText={off ? w('still') : w('perMonth', { sum: usd(sum) })}
      />
      <Collapse open={!(off && same)}>
        <div className="expansion-foot">
          <div className="expansion-foot-says">
            <Collapse open={off}>
              <span className="billing-quiet">{w('onlyPlan')}</span>
            </Collapse>
            <Kept value={!off && short ? wanted! - sum : null}>
              {cents => (
                <>
                  <b>
                    <Flow live={live} text={w('short', { sum: usd(cents) })} />
                  </b>{' '}
                  <span className="billing-quiet">
                    {w(names.length > 1 ? 'waitsMany' : 'waitsOne', { who })}
                  </span>
                </>
              )}
            </Kept>
            <Collapse open={!off && !short && same}>
              <span className="expansion-ok">✓</span> {bill}
            </Collapse>
            <Collapse open={!off && !short && !same}>
              <b>{w('today')}</b> {bill}
            </Collapse>
          </div>
          <Collapse open={!same}>
            <span className="expansion-foot-actions">
              <Button
                variant="ghost"
                color="neutral"
                size="lg"
                disabled={busy}
                onClick={() => setDraft(null)}
              >
                {view.enabled ? w('back', { sum: usd(saved) }) : w('cancel')}
              </Button>
              <Button
                color="primary"
                size="lg"
                disabled={busy}
                loading={busy}
                onClick={() => {
                  void onSave(off ? null : sum).then(done => done && setDraft(null));
                }}
              >
                {off ? w('off') : <Flow live={live} text={w('accept', { sum: usd(sum) })} />}
              </Button>
            </span>
          </Collapse>
        </div>
      </Collapse>
    </div>
  );
}

/** 200 GB are seen to grow, and so are 200 TB. */
const gigabytesPart = (gb: number) =>
  gb <= 0 ? 0 : Math.min(1, Math.max(0.08, Math.log1p(gb / 200) / Math.log1p(10_000)));

/** The sum, which is also where it is typed. */
function Sum({
  cents,
  live,
  disabled,
  onPick
}: {
  cents: number;
  live: boolean;
  disabled: boolean;
  onPick: (dollars: number) => void;
}) {
  const { language } = useI18n();
  const w = useExpansionWords();
  const [typed, setTyped] = useState<string | null>(null);
  /** A key has ended it: the blur that follows is not another answer. */
  const ended = useRef(false);
  const shown = String(Math.round(cents / 100));
  const end = (accepted: boolean) => {
    if (ended.current) return;
    ended.current = true;
    if (accepted && typed && typed !== shown) onPick(Number(typed));
    setTyped(null);
  };
  if (typed === null)
    return (
      <button
        type="button"
        className="expansion-amount"
        disabled={disabled}
        title={w('typeSum')}
        onClick={() => {
          ended.current = false;
          setTyped(shown);
        }}
      >
        <Flow live={live} text={money(language, cents)} />
      </button>
    );
  return (
    <span className="expansion-amount is-typing">
      $
      <input
        autoFocus
        inputMode="numeric"
        maxLength={TYPED_LENGTH}
        aria-label={w('sumLabel')}
        value={typed}
        style={{ width: `${Math.max(2, typed.length)}ch` }}
        onFocus={event => event.target.select()}
        onChange={event => setTyped(event.target.value.replace(/\D/gu, ''))}
        onBlur={() => end(true)}
        onKeyDown={(event: KeyboardEvent) => {
          if (event.key === 'Enter') end(true);
          if (event.key === 'Escape') end(false);
        }}
      />
    </span>
  );
}
