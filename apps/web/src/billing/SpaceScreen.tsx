import { lazy, Suspense, useEffect, useState } from 'react';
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
import { ICON_SIZE, ICON_STROKE } from '../components/icons';
import { Alert, Badge, Button, Card, Skeleton, type UiColor } from '../components/ui/index';
import { useI18n, type TranslationKey } from '../i18n';
import { quietImport } from '../lib/quiet-import';
import { formatTariffDay } from '../team/tariffs/format';
import type { ExpansionRenewal } from './expansion/replies';
import {
  addedText,
  counted,
  dayText,
  invoiceText,
  money,
  planTitle,
  storageText,
  termsText
} from './format';
import { Row } from './OrderScreen';
import type { BillingOrder, BillingRoute } from './route';

type ExpansionCards = typeof import('./expansion/Expansion').default;
const nothing: ExpansionCards = () => null;
/** Growing by itself: a chunk of its own; where it does not load, the plan is shown without it. */
const Expansion = lazy(() =>
  quietImport(() => import('./expansion/Expansion')).catch(() => ({ default: nothing }))
);

type Open = Extract<BillingOverview, { enabled: true }>;
type Go = (route: BillingRoute) => void;

/** Days before the end when «Продовжити» moves to the top. */
const ENDING_DAYS = 5;
/** The days a space stays open after its plan. */
const GRACE_DAYS = 3;
const STORAGE_PACKS = [10, 50, 200];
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

export const renewal = (plan: BillingSubscription): Extract<BillingOrder, { kind: 'plan' }> => ({
  kind: 'plan',
  planCode: plan.planCode,
  buyers: plan.buyers,
  helpers: plan.helpers,
  storageGb: plan.storageGb,
  period: 'month'
});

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
          overview.spaces.length < overview.maxSpaces && (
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
                  <strong>{space.name}</strong>
                  <span className="billing-quiet billing-under">
                    {space.subscription
                      ? t('billingPlanUntil', {
                          plan: planTitle(language, space.subscription.planCode),
                          date: formatTariffDay(space.subscription.endsOn, language)
                        })
                      : t('billingNoPlan')}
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
  onGo,
  onNewSpace
}: {
  overview: Open;
  /** Null for a plan that waits for its space. */
  space: BillingSpace | null;
  plan: BillingSubscription;
  client: BillingClient;
  onGo: Go;
  /** Where a space is made: a plan bought ahead of it is taken there. */
  onNewSpace: () => void;
}) {
  const { t, language } = useI18n();
  const id = space?.id ?? null;
  const known = billingPlan(overview.catalog, plan.planCode);
  const ending = plan.daysLeft <= ENDING_DAYS && !plan.next;
  const cells = (known?.cells ?? 0) * plan.buyers + overview.catalog.helper.cells * plan.helpers;
  // What was added by itself and stands unused is left out of the next month, where the owner said so.
  const [fewer, setFewer] = useState<ExpansionRenewal | null>(null);
  const monthCents = fewer ? fewer.monthCents : plan.monthCents;
  const extend = known && !plan.next && (
    <Button
      color="primary"
      onClick={() =>
        onGo({
          screen: 'order',
          space: id,
          order: fewer
            ? {
                ...renewal(plan),
                buyers: fewer.buyers,
                helpers: fewer.helpers,
                storageGb: fewer.storageGb
              }
            : renewal(plan)
        })
      }
    >
      {(ending || fewer) && monthCents !== null
        ? t('billingExtendFor', { sum: money(language, monthCents) })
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
          overview.maxSpaces > 1 && (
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
            <h2 className="billing-subtitle">{termsText(language, plan)}</h2>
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
          </div>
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
        </div>
        <dl className="billing-rows">
          {(space?.storage ?? true) && (
            <Row name={t('billingStorage')}>
              {storageText(language, billingStorageTotal(overview.catalog, plan))}
            </Row>
          )}
          <Row name={t('billingCellsDaily')}>{cells}</Row>
          {overview.bonusCents > 0 && (
            <Row name={t('billingBonus')}>{money(language, overview.bonusCents)}</Row>
          )}
        </dl>
      </Card>
      {space && plan.active && plan.planCode === 'lead' && (
        <Suspense fallback={null}>
          <Expansion key={space.id} space={space.id} plan={plan} onGo={onGo} onRenewal={setFewer} />
        </Suspense>
      )}
      {plan.active && known?.addons && (
        <div className="billing-add">
          <AddToPlan
            key={JSON.stringify(plan)}
            client={client}
            space={id}
            plan={plan}
            storage={space?.storage ?? true}
            onGo={onGo}
          />
          <Card as="section">
            <h2 className="billing-subtitle">{t('billingAddCells')}</h2>
            <dl className="billing-rows">
              {overview.catalog.cellPacks.map(([amount, cents]) => (
                <Row key={amount} name={counted(language, 'cell', amount)} strong>
                  <Button
                    variant="outline"
                    color="neutral"
                    onClick={() =>
                      onGo({ screen: 'order', space: id, order: { kind: 'cells', cells: amount } })
                    }
                  >
                    {money(language, cents)}
                  </Button>
                </Row>
              ))}
            </dl>
          </Card>
        </div>
      )}
      <Payments invoices={overview.invoices.filter(invoice => invoice.teamId === id)} onGo={onGo} />
    </>
  );
}

/** What can be added, each as the whole the plan will have: that is what the server is asked for. */
export function additions(
  plan: Pick<BillingSubscription, 'buyers' | 'helpers' | 'storageGb'>,
  storage = true
) {
  const none = { buyers: 0, helpers: 0, storageGb: 0 };
  return [
    { ...none, buyers: 1 },
    { ...none, helpers: 1 },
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
  onGo
}: {
  client: BillingClient;
  space: string | null;
  plan: BillingSubscription;
  storage: boolean;
  onGo: Go;
}) {
  const { t, language } = useI18n();
  const [prices, setPrices] = useState<(number | null)[] | null>(null);
  const [offers] = useState(() => additions(plan, storage));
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
                  date: dayText(language, plan.endsOn)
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
