import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import {
  billingMonthCents,
  billingPlan,
  billingPriceCents,
  billingSeatCents,
  billingStorageCents,
  billingStorageSaving,
  billingStorageTotal,
  type BillingCatalog,
  type BillingPeriod,
  type BillingPlanPrice,
  type BillingQuote,
  type BillingSubscription,
  type BillingTerms
} from '@video-compressor/shared';
import type { BillingClient } from '../api/billing';
import { ICON_SIZE, ICON_STROKE } from '../components/icons';
import {
  Badge,
  Button,
  Card,
  Collapse,
  IconButton,
  HelpTip,
  SegmentedControl,
  Slider
} from '../components/ui/index';
import { useI18n } from '../i18n';
import { moveFromPlaces, rememberPlaces } from '../lib/layout-move';
import { formatTariffDay } from '../team/tariffs/format';
import { counted, money, planTitle, refusalKey, storageText } from './format';
import type { BillingDraft, BillingOrder } from './route';
import { Tween } from './Tween';

type Draft = Omit<BillingTerms, 'planCode'>;

/** How long the counters rest before the server is asked what the change costs. */
const QUOTE_REST_MS = 220;
const RECOMMENDED = 'solo';

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** What a plan opens with: the person's own terms, else the least it is sold for. */
function startingDraft(
  plan: BillingPlanPrice,
  current: (Draft & { planCode: string }) | null,
  storage: boolean
): Draft {
  const own = current?.planCode === plan.code ? current : null;
  return {
    buyers: clamp(own?.buyers ?? plan.buyersMin, plan.buyersMin, plan.buyersMax),
    helpers: clamp(own?.helpers ?? 0, 0, plan.helpersMax),
    storageGb: plan.addons && storage ? (own?.storageGb ?? 0) : 0
  };
}

/**
 * The plans with their counters. A card opens when it is chosen, and every number on it is worked
 * out from the server's price list, so moving a counter answers at once. What the person's running
 * plan is worth is asked of the server.
 */
export function PlanChooser({
  asked,
  terms,
  ended = null,
  heading = true,
  catalog,
  current,
  space,
  storage = true,
  client,
  onNext
}: {
  /** The plan the person came for, from an entry that named one. */
  asked?: string;
  /** What was chosen on that plan before, when the person comes back to it. */
  terms?: BillingDraft;
  /** What the space had before its plan ended: the same is offered again. */
  ended?: BillingTerms | null;
  /** Off where the page has said what this is. */
  heading?: boolean;
  catalog: BillingCatalog;
  current: BillingSubscription | null;
  space: string | null;
  /** Off for a space whose files are in Google Drive: Soty has no storage to give it. */
  storage?: boolean;
  client: BillingClient;
  onNext: (order: BillingOrder) => void;
}) {
  const { t, language } = useI18n();
  const [period, setPeriod] = useState<BillingPeriod>(terms?.period ?? 'month');
  const [chosen, setChosen] = useState(() =>
    [asked, current?.planCode, ended?.planCode, RECOMMENDED, catalog.plans[0]?.code].find(
      code => code !== undefined && billingPlan(catalog, code)
    )
  );
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const back = asked && terms ? { planCode: asked, ...terms } : null;
  const draftOf = (plan: BillingPlanPrice) =>
    drafts[plan.code] ??
    startingDraft(plan, back?.planCode === plan.code ? back : (current ?? ended), storage);
  const plan = catalog.plans.find(item => item.code === chosen) ?? null;
  const draft = plan ? draftOf(plan) : null;
  const order = useMemo<BillingOrder | null>(
    () =>
      plan && draft
        ? {
            kind: 'plan',
            planCode: plan.code,
            buyers: draft.buyers,
            helpers: draft.helpers,
            storageGb: draft.storageGb,
            period
          }
        : null,
    // The draft is a new object on every render; its numbers are what matters.
    [plan, draft?.buyers, draft?.helpers, draft?.storageGb, period]
  );

  const plans = useRef<HTMLDivElement>(null);
  const choose = (code: string) => {
    if (code === chosen) return;
    rememberPlaces(plans.current, '.billing-plan');
    setChosen(code);
  };
  useLayoutEffect(() => {
    moveFromPlaces(plans.current);
  }, [chosen]);

  const quote = useQuote(client, space, current ? order : null);
  const gross = order && order.kind === 'plan' ? billingPriceCents(catalog, order, period) : null;
  const sum = quote?.ok ? quote.amountCents : gross;
  const refused = quote && !quote.ok ? quote.code : null;
  const verb = !current?.active
    ? plan && plan.code === (current ?? ended)?.planCode
      ? 'billingExtend'
      : 'billingNext'
    : quote?.ok && quote.starts === 'extend'
      ? 'billingExtend'
      : 'billingSwitch';

  return (
    <div className="billing-chooser">
      <div className="billing-head">
        {heading && <h1 className="billing-title">{t('billingPlan')}</h1>}
        <SegmentedControl<BillingPeriod>
          label={t('billingPeriod')}
          value={period}
          onChange={setPeriod}
          options={[
            { value: 'month', label: t('billingMonth') },
            {
              value: 'year',
              label: (
                <span className="billing-year">
                  {t('billingYear')}{' '}
                  <span className="billing-gain">
                    {t('billingYearFree', {
                      months: counted(language, 'month', 12 - catalog.yearMonths)
                    })}
                  </span>
                </span>
              )
            }
          ]}
        />
      </div>
      {/* The cards travel to their new places; a copy dissolving over them would hide that. */}
      <div ref={plans} className="billing-plans" data-crossfade="off">
        {catalog.plans.map(item => (
          <PlanCard
            key={item.code}
            catalog={catalog}
            plan={item}
            draft={draftOf(item)}
            period={period}
            selected={item.code === chosen}
            storage={storage}
            current={current?.planCode === item.code ? current : null}
            ended={!current && ended?.planCode === item.code}
            recommended={!current && !ended && item.code === RECOMMENDED}
            onSelect={() => choose(item.code)}
            onDraft={next => setDrafts(all => ({ ...all, [item.code]: next }))}
          />
        ))}
      </div>
      <div className="billing-foot">
        <p className="billing-foot-note" aria-live="polite">
          {refused ? (
            <span className="billing-warning">{t(refusalKey(refused))}</span>
          ) : quote?.ok && quote.creditCents + quote.lostDays > 0 ? (
            <>
              {quote.creditCents > 0 && (
                <>
                  <s>{money(language, quote.priceCents)}</s>{' '}
                  {t('billingCreditFor', {
                    sum: money(language, quote.creditCents),
                    days: counted(language, 'day', quote.creditDays)
                  })}
                </>
              )}
              {quote.creditCents > 0 && quote.lostDays > 0 && ' · '}
              {quote.lostDays > 0 && (
                <span className="billing-warning">
                  {t('billingLostFor', { days: counted(language, 'day', quote.lostDays) })}
                </span>
              )}
            </>
          ) : quote?.ok && quote.starts === 'later' ? (
            t('billingStartsFrom', { date: formatTariffDay(quote.startsOn, language) })
          ) : null}
        </p>
        <Button
          color="primary"
          size="lg"
          disabled={!order || sum === null || refused !== null}
          onClick={() => order && onNext(order)}
        >
          {t(verb)} · <Tween value={sum ?? 0} format={cents => money(language, cents)} />
        </Button>
      </div>
    </div>
  );
}

/** The server's price for an order; the last answer stays until the next one is here. */
export function useQuote(
  client: BillingClient,
  space: string | null,
  order: BillingOrder | null,
  restMs = QUOTE_REST_MS
): BillingQuote | null {
  return useOrderQuote(client, space, order, restMs).quote;
}

/** The same, saying whether the price on screen is of this very order or of the one before it. */
export function useOrderQuote(
  client: BillingClient,
  space: string | null,
  order: BillingOrder | null,
  restMs = QUOTE_REST_MS
): { quote: BillingQuote | null; current: boolean } {
  const [quote, setQuote] = useState<BillingQuote | null>(null);
  const [of, setOf] = useState<string | null>(null);
  const asked = useRef(0);
  const key = order ? JSON.stringify([space, order]) : null;
  useEffect(() => {
    asked.current += 1;
    const turn = asked.current;
    if (key === null) {
      setQuote(null);
      setOf(null);
      return;
    }
    const answered = (reply: BillingQuote | null) => {
      if (asked.current !== turn) return;
      setQuote(reply);
      setOf(key);
    };
    const [team, terms] = JSON.parse(key) as [string | null, BillingOrder];
    const timer = window.setTimeout(() => {
      client
        .quote(team, terms)
        // The price list's own sum stands; the next step asks again and says what is wrong.
        .then(answered, () => answered(null));
    }, restMs);
    return () => window.clearTimeout(timer);
  }, [client, key, restMs]);
  return { quote, current: of === key };
}

function PlanCard({
  catalog,
  plan,
  draft,
  period,
  selected,
  storage: sellsStorage,
  current,
  ended,
  recommended,
  onSelect,
  onDraft
}: {
  catalog: BillingCatalog;
  plan: BillingPlanPrice;
  draft: Draft;
  period: BillingPeriod;
  selected: boolean;
  storage: boolean;
  current: BillingSubscription | null;
  /** The plan the space had until it ended. */
  ended: boolean;
  recommended: boolean;
  onSelect: () => void;
  onDraft: (draft: Draft) => void;
}) {
  const { t, language } = useI18n();
  const terms = { planCode: plan.code, ...draft };
  const times = period === 'year' ? catalog.yearMonths : 1;
  const usd = (cents: number) => money(language, cents);
  const cells = plan.cells * draft.buyers + catalog.helper.cells * draft.helpers;
  const storage = billingStorageTotal(catalog, terms);
  const points = [0, ...catalog.storage.map(([gb]) => gb)];
  // A plan bought by hand may hold a size between two points of the list.
  const point = points.reduce(
    (best, gb, index) =>
      Math.abs(gb - draft.storageGb) < Math.abs((points[best] ?? 0) - draft.storageGb)
        ? index
        : best,
    0
  );
  const setPoint = (index: number) =>
    onDraft({ ...draft, storageGb: points[clamp(index, 0, points.length - 1)] ?? 0 });
  const saving = billingStorageSaving(catalog, draft.storageGb);
  const storageCents = billingStorageCents(catalog, draft.storageGb) ?? 0;
  // A team grows by whole people; a plan for one takes more of them with less to each.
  const team = plan.buyersMax > plan.buyersMin;
  const people = draft.buyers + draft.helpers;
  const setPeople = (count: number) => {
    const buyers = clamp(count - draft.helpers, plan.buyersMin, plan.buyersMax);
    onDraft({
      ...draft,
      ...(team ? { buyers, helpers: count - buyers } : { helpers: count - draft.buyers })
    });
  };
  const opens = plan.addons || plan.helpersMax > 0 || team;
  const nextSeat = (step: BillingCatalog['buyer'], have: number) => {
    const cents = billingSeatCents(step, have + 1);
    const less = Math.round(100 - (100 * cents) / step.first);
    return { cents: cents * times, less };
  };

  return (
    <Card
      as="section"
      className={`billing-plan${selected ? ' is-chosen' : ''}`}
      selected={selected}
      onClick={selected ? undefined : onSelect}
    >
      <Button
        variant="ghost"
        color="neutral"
        block
        className="billing-pick"
        aria-pressed={selected}
        onClick={onSelect}
      >
        <span className="billing-pick-body">
          <span className="billing-plan-name">{planTitle(language, plan.code)}</span>
          <span className="billing-price">
            <Tween value={(billingMonthCents(catalog, terms) ?? 0) * times} format={usd} />{' '}
            <small>{t(period === 'year' ? 'billingPerYear' : 'billingPerMonth')}</small>
          </span>
        </span>
      </Button>
      {current ? (
        <Badge
          className="billing-plan-tag"
          color={!current.active ? 'error' : current.daysLeft <= 5 ? 'warning' : 'success'}
          variant="soft"
        >
          {!current.active
            ? t('billingEnded')
            : current.daysLeft === 0
              ? t('billingLastDay')
              : t('billingYours', { days: counted(language, 'day', current.daysLeft) })}
        </Badge>
      ) : ended ? (
        <Badge className="billing-plan-tag" color="error" variant="soft">
          {t('billingEnded')}
        </Badge>
      ) : recommended ? (
        <Badge className="billing-plan-tag" color="primary" variant="soft">
          {t('billingRecommended')}
        </Badge>
      ) : null}
      <ul className="billing-facts">
        <li>{counted(language, 'person', people)}</li>
        {sellsStorage && (
          <li>
            <Tween value={storage} format={gb => storageText(language, gb)} />
          </li>
        )}
        <li>
          <Tween
            value={cells}
            format={n => t('billingCellsADay', { cells: counted(language, 'cell', n) })}
          />
        </li>
      </ul>
      {opens && (
        <Collapse open={selected} className="billing-calc">
          <div className="billing-calc-body">
            {(team || plan.helpersMax > 0) && (
              <Counter
                name={t('billingPeople')}
                hint={
                  team
                    ? t('billingPeopleHint', {
                        step: usd(catalog.buyer.step),
                        floor: usd(catalog.buyer.floor)
                      })
                    : t('billingPeopleNextHint', {
                        size: storageText(language, catalog.helper.storageGb),
                        cells: counted(language, 'cell', catalog.helper.cells)
                      })
                }
                less={t('billingPeopleLess')}
                more={t('billingPeopleMore')}
                value={people}
                min={plan.buyersMin}
                max={team ? plan.buyersMax + draft.helpers : draft.buyers + plan.helpersMax}
                next={
                  team
                    ? nextSeat(catalog.buyer, draft.buyers)
                    : nextSeat(catalog.helper, draft.helpers)
                }
                onChange={setPeople}
              />
            )}
            {plan.addons && sellsStorage && (
              <>
                <div className="billing-line">
                  <span className="billing-line-name">
                    {t('billingMemory')}
                    <small>
                      {draft.storageGb > 0 ? (
                        <>
                          +<Tween value={storageCents * times} format={usd} />
                        </>
                      ) : (
                        t('billingStorageIncluded', { size: storageText(language, storage) })
                      )}
                    </small>
                  </span>
                  <span className="billing-stepper">
                    <IconButton
                      label={t('billingMemoryLess')}
                      variant="outline"
                      disabled={point === 0}
                      onClick={() => setPoint(point - 1)}
                    >
                      <Minus size={ICON_SIZE} strokeWidth={ICON_STROKE} />
                    </IconButton>
                    <output className="billing-stepper-value">
                      +<Tween value={draft.storageGb} format={gb => storageText(language, gb)} />
                    </output>
                    <IconButton
                      label={t('billingMemoryMore')}
                      variant="outline"
                      disabled={point === points.length - 1}
                      onClick={() => setPoint(point + 1)}
                    >
                      <Plus size={ICON_SIZE} strokeWidth={ICON_STROKE} />
                    </IconButton>
                  </span>
                </div>
                <Slider
                  aria-label={t('billingMemoryExtra')}
                  min={0}
                  max={points.length - 1}
                  step={1}
                  value={point}
                  valueText={storageText(language, draft.storageGb)}
                  onChange={setPoint}
                />
                <p className={`billing-saving${saving > 0 ? ' is-on' : ''}`}>
                  <Tween
                    value={saving}
                    format={percent => t('billingSaving', { n: Math.max(1, percent) })}
                  />
                </p>
              </>
            )}
          </div>
        </Collapse>
      )}
    </Card>
  );
}

function Counter({
  name,
  hint,
  less,
  more,
  value,
  min,
  max,
  next,
  onChange
}: {
  name: string;
  hint: string;
  less: string;
  more: string;
  value: number;
  min: number;
  max: number;
  /** What one more costs, and how much less that is than the first one. */
  next: { cents: number; less: number };
  onChange: (value: number) => void;
}) {
  const { t, language } = useI18n();
  return (
    <div className="billing-line">
      <span className="billing-line-name">
        <span className="flex items-center gap-1">
          {name}
          <HelpTip label={name}>{hint}</HelpTip>
        </span>
        {value < max && (
          <small>
            {t('billingOneMore')} +
            <Tween value={next.cents} format={cents => money(language, cents)} />
            {next.less > 0 && <em className="billing-gain">{` −${next.less}\u00a0%`}</em>}
          </small>
        )}
      </span>
      <span className="billing-stepper">
        <IconButton
          label={less}
          variant="outline"
          disabled={value <= min}
          onClick={() => onChange(value - 1)}
        >
          <Minus size={ICON_SIZE} strokeWidth={ICON_STROKE} />
        </IconButton>
        <output className="billing-stepper-value" aria-label={name}>
          {value}
        </output>
        <IconButton
          label={more}
          variant="outline"
          disabled={value >= max}
          onClick={() => onChange(value + 1)}
        >
          <Plus size={ICON_SIZE} strokeWidth={ICON_STROKE} />
        </IconButton>
      </span>
    </div>
  );
}
