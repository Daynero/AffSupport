import { useEffect, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import {
  billingPlan,
  billingStorageTotal,
  type BillingInvoice,
  type BillingOverview,
  type BillingSpace,
  type BillingSubscription
} from '@video-compressor/shared';
import type { BillingClient } from '../api/billing';
import type { BillingTrialClient } from '../api/billing-trial';
import { crewPeopleApi, type CrewAmount, type CrewPeopleClient } from '../api/crew-people';
import { ICON_SIZE, ICON_STROKE } from '../components/icons';
import { Alert, Badge, Button, Card, Skeleton, type UiColor } from '../components/ui/index';
import { useI18n, type TranslationKey } from '../i18n';
import { teamErrorMessageFor } from '../team/errors';
import { formatTariffDay } from '../team/tariffs/format';
import {
  addedText,
  counted,
  invoiceText,
  money,
  planTitle,
  storageText,
  termsText
} from './format';
import { Row } from './OrderScreen';
import type { BillingOrder, BillingRoute } from './route';
import { TrialBadge, TrialRewind } from './Trial';

type Open = Extract<BillingOverview, { enabled: true }>;
type Go = (route: BillingRoute) => void;

/** Days before the end when «Продовжити» moves to the top. */
const ENDING_DAYS = 5;
/** The days a space stays open after its plan. */
const GRACE_DAYS = 3;
const STORAGE_PACKS = [10, 50, 200];
/** Room is added to a plan that stays by this much. */
const GB_STEP = 10;
const DAY_MS = 86_400_000;

/** The day a moment falls on where plans are counted: a payment at 01:50 is of that night. */
const kyivDay = (moment: Date) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv' }).format(moment);

/**
 * Days a space stays open after its plan, today included. Counted from the end itself: the
 * server's `daysLeft` stops at zero.
 */
export function graceDays(endsOn: string, now = new Date()): number {
  const today = kyivDay(now);
  const past = Math.round((Date.parse(today) - Date.parse(endsOn)) / DAY_MS);
  return Math.min(GRACE_DAYS, Math.max(0, GRACE_DAYS + 1 - past));
}

export const renewal = (plan: BillingSubscription): BillingOrder => ({
  kind: 'plan',
  planCode: plan.planCode,
  buyers: plan.buyers,
  helpers: plan.helpers,
  storageGb: plan.storageGb,
  period: 'month'
});

/** This plan was «paid» for on the trial (101): it is the one the trial has, and it sells no cells. */
const onTrial = (overview: Open, plan: BillingSubscription | null) =>
  overview.trial === true && plan?.source === 'paid';
const trialTaken = (overview: Open) =>
  [overview.waiting, ...overview.spaces.map(space => space.subscription)].some(plan =>
    onTrial(overview, plan)
  );

/** «Мої простори»: every space has a plan of its own. */
export function SpacesScreen({
  overview,
  onGo,
  onNewSpace
}: {
  overview: Open;
  onGo: Go;
  onNewSpace: () => void;
}) {
  const { t, language } = useI18n();
  return (
    <>
      <div className="billing-head">
        <h1 className="billing-title">{t('billingSpaces')}</h1>
        {overview.waiting ? (
          <Button color="primary" onClick={onNewSpace}>
            {t('billingCreateSpace')}
          </Button>
        ) : (
          overview.spaces.length < overview.maxSpaces &&
          !trialTaken(overview) && (
            <Button color="primary" onClick={() => onGo({ screen: 'plans', space: null })}>
              {t('billingAddSpace')}
            </Button>
          )
        )}
      </div>
      <Card>
        <dl className="billing-rows">
          {overview.spaces.map(space => (
            <Row
              key={space.id}
              strong
              name={
                <>
                  <strong>{space.name}</strong>{' '}
                  {onTrial(overview, space.subscription) && <TrialBadge />}
                  <span className="billing-quiet billing-under">
                    {!space.subscription
                      ? t('billingNoPlan')
                      : space.subscription.stays
                        ? planTitle(language, space.subscription.planCode)
                        : t('billingPlanUntil', {
                            plan: planTitle(language, space.subscription.planCode),
                            date: formatTariffDay(space.subscription.endsOn, language)
                          })}
                  </span>
                </>
              }
            >
              <Button
                variant="outline"
                color="neutral"
                onClick={() =>
                  onGo({ screen: space.subscription ? 'home' : 'plans', space: space.id })
                }
              >
                {t('billingPlan')}
              </Button>
            </Row>
          ))}
        </dl>
      </Card>
      <Payments invoices={overview.invoices} onGo={onGo} />
    </>
  );
}

/** One space's plan: until when, how much of what, what can be added, what was paid. */
export function SpaceScreen({
  overview,
  space,
  plan,
  client,
  trial,
  crew = crewPeopleApi,
  onOverview,
  onChanged,
  onGo,
  onNewSpace
}: {
  overview: Open;
  /** Null for a plan that waits for its space. */
  space: BillingSpace | null;
  plan: BillingSubscription;
  client: BillingClient;
  trial: BillingTrialClient;
  crew?: Pick<CrewPeopleClient, 'buy'>;
  /** The plan has more in it than the page knows. */
  onChanged: () => void;
  /** The page as the server has it after the days were moved. */
  onOverview: (overview: BillingOverview) => void;
  onGo: Go;
  /** Where a space is made: a plan bought ahead of it is taken there. */
  onNewSpace: () => void;
}) {
  const { t, language } = useI18n();
  const id = space?.id ?? null;
  const known = billingPlan(overview.catalog, plan.planCode);
  const tried = onTrial(overview, plan);
  const ending = !plan.stays && plan.daysLeft <= ENDING_DAYS && !plan.next;
  const cells = (known?.cells ?? 0) * plan.buyers + overview.catalog.helper.cells * plan.helpers;
  const extend = known && !plan.next && (
    <Button
      color="primary"
      onClick={() => onGo({ screen: 'order', space: id, order: renewal(plan) })}
    >
      {ending && plan.monthCents !== null
        ? t('billingExtendFor', { sum: money(language, plan.monthCents) })
        : t('billingExtend')}
    </Button>
  );
  return (
    <>
      {overview.spaces.length > 1 && (
        <Button
          variant="ghost"
          color="neutral"
          className="billing-back"
          leading={<ArrowLeft size={ICON_SIZE} strokeWidth={ICON_STROKE} />}
          onClick={() => onGo({ screen: 'home', space: null })}
        >
          {t('billingSpaces')}
        </Button>
      )}
      <div className="billing-head">
        <h1 className="billing-title">{space?.name ?? t('billingNewSpace')}</h1>
        {!space ? (
          <Button color="primary" onClick={onNewSpace}>
            {t('billingCreateSpace')}
          </Button>
        ) : (
          overview.spaces.length === 1 &&
          overview.maxSpaces > 1 &&
          !tried && (
            <Button
              variant="ghost"
              color="neutral"
              onClick={() => onGo({ screen: 'plans', space: null })}
            >
              {t('billingAddSpace')}
            </Button>
          )
        )}
      </div>
      {ending && (
        <Alert color={plan.active ? 'warning' : 'error'} action={extend || undefined}>
          {plan.active
            ? t('billingEndsOn', { date: formatTariffDay(plan.endsOn, language) })
            : t('billingGrace', {
                days: counted(language, 'day', graceDays(plan.endsOn))
              })}
        </Alert>
      )}
      <Card as="section">
        <div className="billing-head">
          <div>
            <h2 className="billing-subtitle">
              {termsText(language, plan)} {tried && <TrialBadge />}
            </h2>
            {!plan.stays && (
              <p className="billing-quiet">
                {t('billingUntil', { date: formatTariffDay(plan.endsOn, language) })}
                {plan.active && plan.daysLeft > 0
                  ? ` · ${t('billingLeft', { days: counted(language, 'day', plan.daysLeft) })}`
                  : ''}
                {plan.next
                  ? ` · ${t('billingThen', {
                      plan: termsText(language, plan.next),
                      date: formatTariffDay(plan.next.startsOn, language)
                    })}`
                  : ''}
              </p>
            )}
          </div>
          {!plan.stays && (
            <div className="billing-actions">
              <Button
                variant="outline"
                color="neutral"
                onClick={() => onGo({ screen: 'plans', space: id })}
              >
                {t('billingChangePlan')}
              </Button>
              {!ending && extend}
            </div>
          )}
        </div>
        <dl className="billing-rows">
          {(space?.storage ?? true) && (
            <Row name={t('billingMemory')}>
              {storageText(language, billingStorageTotal(overview.catalog, plan))}
            </Row>
          )}
          <Row name={t('billingCellsDaily')}>{cells}</Row>
          {overview.bonusCents > 0 && !tried && (
            <Row name={t('billingBonus')}>{money(language, overview.bonusCents)}</Row>
          )}
          {tried && (
            <Row name={t('billingTrialRewind')}>
              <TrialRewind trial={trial} onOverview={onOverview} />
            </Row>
          )}
        </dl>
      </Card>
      {plan.active && known?.addons && (
        <div className="billing-add">
          {plan.stays && id ? (
            <TakeMore
              home={id}
              has={{
                people: plan.buyers + plan.helpers,
                gb: billingStorageTotal(overview.catalog, plan)
              }}
              personGb={known.storageGb}
              crew={crew}
              onTaken={onChanged}
            />
          ) : (
            <AddToPlan
              key={JSON.stringify(plan)}
              client={client}
              space={id}
              plan={plan}
              storage={space?.storage ?? true}
              team={known.buyersMax > known.buyersMin}
              onGo={onGo}
            />
          )}
          {!tried && (
            <Card as="section">
              <h2 className="billing-subtitle">{t('billingAddCells')}</h2>
              <dl className="billing-rows">
                {overview.catalog.cellPacks.map(([amount, cents]) => (
                  <Row key={amount} name={counted(language, 'cell', amount)} strong>
                    <Button
                      variant="outline"
                      color="neutral"
                      onClick={() =>
                        onGo({
                          screen: 'order',
                          space: id,
                          order: { kind: 'cells', cells: amount }
                        })
                      }
                    >
                      {money(language, cents)}
                    </Button>
                  </Row>
                ))}
              </dl>
            </Card>
          )}
        </div>
      )}
      <Payments invoices={overview.invoices.filter(invoice => invoice.teamId === id)} onGo={onGo} />
    </>
  );
}

/** What can be added, each as the whole the plan will have: that is what the server is asked for. */
export function additions(
  plan: Pick<BillingSubscription, 'buyers' | 'helpers' | 'storageGb'>,
  { storage, team }: { storage: boolean; team: boolean }
) {
  const none = { buyers: 0, helpers: 0, storageGb: 0 };
  return [
    { ...none, [team ? 'buyers' : 'helpers']: 1 },
    ...(storage ? STORAGE_PACKS : []).map(storageGb => ({ ...none, storageGb }))
  ].map(name => ({
    name,
    order: {
      kind: 'adjust' as const,
      buyers: plan.buyers + name.buyers,
      helpers: plan.helpers + name.helpers,
      storageGb: plan.storageGb + name.storageGb
    }
  }));
}

/** What can be added to a plan that runs, at the server's price for the days left. */
function AddToPlan({
  client,
  space,
  plan,
  storage,
  team,
  onGo
}: {
  client: BillingClient;
  space: string | null;
  plan: BillingSubscription;
  storage: boolean;
  /** One more person is a whole place of a team. */
  team: boolean;
  onGo: Go;
}) {
  const { t, language } = useI18n();
  const [prices, setPrices] = useState<(number | null)[] | null>(null);
  const [offers] = useState(() => additions(plan, { storage, team }));
  useEffect(() => {
    let active = true;
    void Promise.all(
      offers.map(({ order }) =>
        client.quote(space, order).then(
          reply => (reply.ok ? reply.amountCents : null),
          () => null
        )
      )
    ).then(reply => active && setPrices(reply));
    return () => {
      active = false;
    };
  }, [client, offers, space]);
  // What this plan does not sell more of is not a row.
  const sold = offers.flatMap((offer, index) => {
    const cents = prices?.[index] ?? null;
    return cents === null ? [] : [{ ...offer, cents }];
  });
  if (prices && sold.length === 0) return null;
  return (
    <Card as="section">
      <h2 className="billing-subtitle">{t('billingAddMore')}</h2>
      {prices ? (
        <dl className="billing-rows content-appear">
          {sold.map(({ order, name, cents }) => (
            <Row key={JSON.stringify(order)} strong name={addedText(language, name)}>
              <Button
                variant="outline"
                color="neutral"
                onClick={() => onGo({ screen: 'order', space, order })}
              >
                {t('billingSumUntil', {
                  sum: money(language, cents),
                  date: formatTariffDay(plan.endsOn, language)
                })}
              </Button>
            </Row>
          ))}
        </dl>
      ) : (
        <Skeleton shape="row" count={3} label={t('loading')} />
      )}
    </Card>
  );
}

/** More of a plan that has no last day: a place and room are taken at once, and nothing is paid. */
function TakeMore({
  home,
  has,
  personGb,
  crew,
  onTaken
}: {
  home: string;
  has: CrewAmount;
  /** What one more person brings with them. */
  personGb: number;
  crew: Pick<CrewPeopleClient, 'buy'>;
  onTaken: () => void;
}) {
  const { t, language } = useI18n();
  const [taking, setTaking] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // What the server answered is newer than the page, until the page is read again.
  const [now, setNow] = useState(has);
  useEffect(() => setNow({ people: has.people, gb: has.gb }), [has.people, has.gb]);
  const more = [
    { people: 1, gb: personGb, name: { buyers: 1, helpers: 0, storageGb: personGb } },
    { people: 0, gb: GB_STEP, name: { buyers: 0, helpers: 0, storageGb: GB_STEP } }
  ];
  const take = async (name: string, add: CrewAmount) => {
    setTaking(name);
    setProblem(null);
    try {
      const plan = { people: now.people + add.people, gb: now.gb + add.gb };
      await crew.buy(home, plan);
      setNow(plan);
    } catch (error) {
      setProblem(teamErrorMessageFor(error, t));
    }
    setTaking(null);
    onTaken();
  };
  return (
    <Card as="section">
      <h2 className="billing-subtitle">{t('billingAddMore')}</h2>
      <dl className="billing-rows">
        {more.map(({ name, ...add }) => {
          const text = addedText(language, name);
          return (
            <Row key={text} strong name={text}>
              <Button
                variant="outline"
                color="neutral"
                aria-label={`${t('billingTake')}: ${text}`}
                loading={taking === text}
                disabled={taking !== null}
                onClick={() => void take(text, add)}
              >
                {t('billingTake')}
              </Button>
            </Row>
          );
        })}
      </dl>
      {problem && (
        <Alert color="error" live="alert">
          {problem}
        </Alert>
      )}
    </Card>
  );
}

const STATUS: Partial<Record<BillingInvoice['status'], [TranslationKey, UiColor]>> = {
  open: ['billingStatusOpen', 'warning'],
  processing: ['billingStatusProcessing', 'warning'],
  review: ['billingStatusReview', 'warning'],
  refunded: ['billingStatusRefunded', 'neutral']
};

const unsettled = (invoice: BillingInvoice) =>
  invoice.status === 'processing' || invoice.status === 'review';

/**
 * Money that is on its way or is being looked at, above every screen of paying: the way back to its
 * invoice, and the reason not to pay for the same thing again.
 */
export function Unsettled({ invoices, onGo }: { invoices: BillingInvoice[]; onGo: Go }) {
  const { t, language } = useI18n();
  const held = invoices.filter(unsettled);
  if (held.length === 0) return null;
  return (
    <Card as="section">
      <dl className="billing-rows">
        {held.map(invoice => {
          const sum = money(language, invoice.dueCents);
          const short = invoice.underpaid && invoice.receivedCents < invoice.dueCents;
          return (
            <Row
              key={invoice.id}
              strong
              name={
                <>
                  {invoiceText(language, invoice)}
                  <span className="billing-quiet billing-under">
                    {short
                      ? t('billingUnderText', { got: money(language, invoice.receivedCents), sum })
                      : sum}
                  </span>
                </>
              }
            >
              <Badge color="warning" variant="soft">
                {t(short ? 'billingUnder' : STATUS[invoice.status]![0])}
              </Badge>
              <Button
                size="sm"
                variant="outline"
                color="neutral"
                onClick={() => onGo({ screen: 'invoice', invoice: invoice.id, transaction: null })}
              >
                {t('billingInvoice')}
              </Button>
            </Row>
          );
        })}
      </dl>
    </Card>
  );
}

/** Money that came or went back. What is not settled is above; what nobody paid is not here. */
function Payments({ invoices, onGo }: { invoices: BillingInvoice[]; onGo: Go }) {
  const { t, language } = useI18n();
  const shown = invoices.filter(
    invoice => (invoice.status === 'paid' || STATUS[invoice.status]) && !unsettled(invoice)
  );
  if (shown.length === 0) return null;
  return (
    <Card as="section">
      <h2 className="billing-subtitle">{t('billingPayments')}</h2>
      <dl className="billing-rows">
        {shown.map(invoice => {
          const status = STATUS[invoice.status];
          const waits = status && invoice.status !== 'refunded';
          return (
            <Row
              key={invoice.id}
              strong
              name={
                <>
                  {invoiceText(language, invoice)}
                  <span className="billing-quiet billing-under">
                    {formatTariffDay(
                      kyivDay(new Date(invoice.paidAt ?? invoice.createdAt)),
                      language
                    )}
                  </span>
                </>
              }
            >
              {status && (
                <Badge color={status[1]} variant="soft">
                  {t(status[0])}
                </Badge>
              )}
              {waits ? (
                <Button
                  size="sm"
                  variant="outline"
                  color="neutral"
                  onClick={() =>
                    onGo({ screen: 'invoice', invoice: invoice.id, transaction: null })
                  }
                >
                  {money(language, invoice.dueCents)}
                </Button>
              ) : (
                <span>{money(language, invoice.amountCents)}</span>
              )}
            </Row>
          );
        })}
      </dl>
    </Card>
  );
}
