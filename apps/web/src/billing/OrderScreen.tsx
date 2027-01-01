import { useEffect, useRef, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import {
  billingPlan,
  billingStorageTotal,
  type BillingInvoice,
  type BillingMethod,
  type BillingOverview,
  type BillingQuote,
  type BillingRefusal
} from '@video-compressor/shared';
import type { BillingClient } from '../api/billing';
import { ICON_SIZE, ICON_STROKE } from '../components/icons';
import {
  Alert,
  Button,
  Card,
  Checkbox,
  RadioGroup,
  Select,
  Skeleton
} from '../components/ui/index';
import { useI18n } from '../i18n';
import { formatTariffDay } from '../team/tariffs/format';
import {
  addedText,
  counted,
  money,
  numberText,
  planTitle,
  refusalKey,
  storageText,
  termsText
} from './format';
import { isCodeRefusal, OrderCode, type OrderCodeHandle, type OrderGift } from './OrderCode';
import type { BillingOrder } from './route';
import { Tween } from './Tween';

type Open = Extract<BillingOverview, { enabled: true }>;
type Sold = Extract<BillingQuote, { ok: true }>;

/** «A new space» in the list of spaces. */
const NEW = 'new';
/** The least the bonus account takes part with. */
const BONUS_MIN_CENTS = 100;

/**
 * How much of the bonus account goes into this sum. The rest has to be one the provider takes, so
 * a little of the account may stay where it is. The same rule as `service_billing_create`.
 */
export function bonusPart(amount: number, account: number, minCents: number): number {
  const all = Math.min(amount, account);
  const part = all < amount ? Math.min(all, amount - minCents) : all;
  return part < BONUS_MIN_CENTS ? 0 : part;
}

/** What is bought, for how much, and how it is paid. */
export function OrderScreen({
  overview,
  space,
  order,
  onSpace,
  code = 0,
  client,
  onBack,
  onInvoice,
  onChanged
}: {
  overview: Open;
  space: string | null;
  order: BillingOrder;
  /** Given while the space is chosen here; null is a new one. */
  onSpace?: ((space: string | null) => void) | undefined;
  /** Grows when the code brought through the sign-in has been answered: the price is asked again. */
  code?: number;
  client: BillingClient;
  onBack: () => void;
  onInvoice: (invoice: BillingInvoice) => void;
  /** Something about the account changed: a code turned a plan on, a price moved. */
  onChanged: () => void;
}) {
  const { t, language } = useI18n();
  const [answer, setAnswer] = useState<{ turn: string; quote: BillingQuote } | null>(null);
  const [asking, setAsking] = useState(0);
  const [unreachable, setUnreachable] = useState(false);
  const [refused, setRefused] = useState<BillingRefusal | null>(null);
  const [method, setMethod] = useState<BillingMethod>(
    () => overview.methods.find(item => item.kind === 'card')?.kind ?? overview.methods[0]!.kind
  );
  const [bonus, setBonus] = useState(false);
  const [busy, setBusy] = useState(false);
  const pressing = useRef(false);
  const [gift, setGift] = useState<OrderGift | null>(null);
  const codeField = useRef<OrderCodeHandle>(null);
  /** One id for one order: a press repeated after a lost answer is the same press. */
  const request = useRef<{ key: string; id: string } | null>(null);
  const orderKey = JSON.stringify([space, order]);
  const turn = JSON.stringify([space, order, asking, code]);
  const quote = answer?.quote ?? null;
  /** The numbers on the screen are for this very order: only these are paid. */
  const fresh = answer?.turn === turn;

  useEffect(() => {
    let active = true;
    const [team, terms] = JSON.parse(turn) as [string | null, BillingOrder];
    setUnreachable(false);
    client
      .quote(team, terms)
      .then(reply => active && setAnswer({ turn, quote: reply }))
      .catch(() => active && setUnreachable(true));
    return () => {
      active = false;
    };
  }, [client, turn]);

  const spaceName = space
    ? (overview.spaces.find(item => item.id === space)?.name ?? '')
    : t('billingNewSpace');
  const spaces = [
    ...overview.spaces.map(item => ({ value: item.id, label: item.name })),
    ...(overview.waiting || overview.spaces.length < overview.maxSpaces
      ? [{ value: NEW, label: t('billingNewSpace') }]
      : [])
  ];
  const choice = onSpace && spaces.length > 1 && (
    <Select
      size="sm"
      className="billing-space"
      aria-label={t('billingSpace')}
      options={spaces}
      value={space ?? NEW}
      disabled={busy}
      onChange={value => {
        setRefused(null);
        onSpace(value === NEW ? null : value);
      }}
    />
  );

  const back = (
    <Button
      variant="ghost"
      color="neutral"
      className="billing-back"
      leading={<ArrowLeft size={ICON_SIZE} strokeWidth={ICON_STROKE} />}
      onClick={onBack}
    >
      {t('billingBack')}
    </Button>
  );
  if (unreachable && !fresh)
    return (
      <>
        {back}
        <Alert
          color="error"
          live="alert"
          action={
            <Button size="sm" variant="outline" onClick={() => setAsking(n => n + 1)}>
              {t('billingRetry')}
            </Button>
          }
        >
          {t('billingUnreachable')}
        </Alert>
      </>
    );
  if (!quote || (!quote.ok && !fresh))
    return (
      <>
        {back}
        <Skeleton shape="block" count={2} label={t('loading')} />
      </>
    );
  if (!quote.ok)
    return (
      <>
        {back}
        {choice && (
          <Card as="section">
            <dl className="billing-rows">
              <Row name={t('billingSpace')}>{choice}</Row>
            </dl>
          </Card>
        )}
        <Alert color="warning" live="alert">
          {t(refusalKey(quote.code))}
        </Alert>
      </>
    );

  const sold: Sold = quote;
  const least = (kind: BillingMethod) =>
    overview.methods.find(item => item.kind === kind)?.minCents ?? 0;
  const takes = (kind: BillingMethod) => sold.amountCents === 0 || sold.amountCents >= least(kind);
  const chosen = takes(method)
    ? method
    : (overview.methods.find(item => takes(item.kind))?.kind ?? method);
  // The quote counts what an open invoice holds: it is free again when this one is made.
  const account = sold.bonusCents;
  const canUse = bonusPart(sold.amountCents, account, least(chosen));
  const taken = bonus ? canUse : 0;
  const due = sold.amountCents - taken;
  const current = space
    ? (overview.spaces.find(item => item.id === space)?.subscription ?? null)
    : overview.waiting;
  // A code counts with the first payment: nobody who has paid is asked for one.
  const paid = [overview.waiting, ...overview.spaces.map(item => item.subscription)].some(
    item => item?.source === 'paid'
  );
  const plan = order.kind === 'plan' ? billingPlan(overview.catalog, order.planCode) : null;
  const cells =
    order.kind === 'plan'
      ? (plan?.cells ?? 0) * order.buyers + overview.catalog.helper.cells * order.helpers
      : 0;
  // A friend's code brings the payer one more person's cells: twice as many when they are alone.
  const boost = gift?.source === 'personal' && gift.bonusDays > 0 ? (plan?.cells ?? 0) : 0;
  const giftDays = counted(language, 'day', gift?.bonusDays ?? 0);
  const gives =
    gift?.source === 'partner'
      ? gift.cells > 0
        ? `+${counted(language, 'cell', gift.cells)}`
        : ''
      : boost === 0
        ? ''
        : boost === cells
          ? t('billingCodeDouble', { days: giftDays })
          : t('billingCodeMore', { cells: counted(language, 'cell', boost), days: giftDays });
  const stored = space ? overview.spaces.find(item => item.id === space)?.storage : true;
  const usd = (cents: number) => money(language, cents);
  const day = (value: string) => formatTariffDay(value, language);

  /** What this order is and costs has changed. */
  const askAgain = () => {
    setAsking(n => n + 1);
    onChanged();
  };
  const pay = async () => {
    if (pressing.current || !fresh) return;
    pressing.current = true;
    setBusy(true);
    setRefused(null);
    // The code goes with the payment, so a wrong one is read first; read, it stops nothing.
    const referral = (await codeField.current?.take()) ?? null;
    const leaving = referral !== false && (await send(referral));
    pressing.current = false;
    if (!leaving) setBusy(false);
  };
  /** Whether the person is on their way to the invoice. */
  const send = async (referral: string | null): Promise<boolean> => {
    const key = JSON.stringify([orderKey, chosen, sold.seen, due, referral]);
    if (request.current?.key !== key) request.current = { key, id: crypto.randomUUID() };
    try {
      const reply = await client.create({
        requestId: request.current.id,
        space,
        order,
        expectedCents: sold.amountCents,
        seen: sold.seen,
        dueCents: due,
        method: chosen,
        useBonus: taken > 0,
        referral
      });
      if (reply.ok) {
        request.current = null;
        onInvoice(reply.invoice);
        return true;
      }
      // Said again under the same id, a refusal would be asked again under it too: only a page
      // that did not open goes on from the invoice that is already there.
      if (reply.code !== 'PROVIDER_UNAVAILABLE') request.current = null;
      if (referral && codeField.current && isCodeRefusal(reply.code))
        return (await codeField.current.refuse(reply.code)) && (await send(null));
      setRefused(reply.code);
      if (reply.code === 'PRICE_CHANGED') askAgain();
    } catch {
      setRefused('UNKNOWN');
    }
    return false;
  };

  const what =
    order.kind === 'cells'
      ? counted(language, 'cell', order.cells)
      : order.kind === 'adjust'
        ? addedText(language, {
            buyers: order.buyers - (current?.buyers ?? 0),
            helpers: order.helpers - (current?.helpers ?? 0),
            storageGb: order.storageGb - (current?.storageGb ?? 0)
          })
        : termsText(language, order);

  return (
    <>
      {back}
      <div className="billing-order">
        <Card as="section" className="billing-order-main">
          <h1 className="billing-title">{t('billingOrderTitle')}</h1>
          <dl className="billing-rows">
            <Row name={what} strong>
              {usd(sold.priceCents)}
            </Row>
            {sold.creditCents > 0 && (
              <Row
                name={t('billingCreditRow', {
                  plan: planTitle(language, current?.planCode ?? null),
                  days: counted(language, 'day', sold.creditDays)
                })}
              >
                <span className="billing-gain">−{usd(sold.creditCents)}</span>
              </Row>
            )}
            {sold.lostDays > 0 && (
              <Row
                name={t('billingLostRow', { plan: planTitle(language, current?.planCode ?? null) })}
              >
                <span className="billing-warning">{counted(language, 'day', sold.lostDays)}</span>
              </Row>
            )}
            <Row name={t('billingSpace')}>{choice || spaceName}</Row>
            {order.kind === 'cells' ? (
              <Row name={t('billingTerm')}>{t('billingCellsStay')}</Row>
            ) : sold.starts === 'later' ? (
              <Row name={t('billingRuns')}>
                {day(sold.startsOn)} — {day(sold.endsOn)}
              </Row>
            ) : (
              <Row name={t('billingRunsUntil')}>{day(sold.endsOn)}</Row>
            )}
          </dl>
          {order.kind === 'plan' && (
            <dl className="billing-spec">
              {stored && (
                <div>
                  <dt>{t('billingMemory')}</dt>
                  <dd>{storageText(language, billingStorageTotal(overview.catalog, order))}</dd>
                </div>
              )}
              <div className={boost > 0 ? 'is-gift' : undefined}>
                <dt>
                  {t('billingCellsPerDay')}
                  {order.buyers + order.helpers > 1 &&
                    (order.helpers === 0 || order.buyers === 1) && (
                      <small className="block">
                        {t(order.helpers > 0 ? 'billingCellsEachNext' : 'billingCellsEach', {
                          n: numberText(
                            language,
                            billingPlan(overview.catalog, order.planCode)?.cells ?? 0
                          ),
                          next: numberText(language, overview.catalog.helper.cells)
                        })}
                      </small>
                    )}
                </dt>
                <dd>
                  <Tween value={cells + boost} format={value => numberText(language, value)} />
                </dd>
              </div>
            </dl>
          )}
          {order.kind === 'plan' && !paid && !overview.trial && (
            <OrderCode
              key={code}
              ref={codeField}
              client={client}
              gift={gift}
              gives={gives}
              disabled={busy}
              onGift={setGift}
              onPlan={askAgain}
            />
          )}
          {due > 0 && overview.methods.length > 0 && (
            <RadioGroup<BillingMethod>
              variant="cards"
              label={t('billingMethod')}
              value={chosen}
              onChange={setMethod}
              className="billing-methods"
              options={overview.methods.map(item => ({
                value: item.kind,
                label: t(item.kind === 'card' ? 'billingCard' : 'billingCrypto'),
                description: takes(item.kind)
                  ? t(item.kind === 'card' ? 'billingCardHint' : 'billingCryptoHint')
                  : t('billingFrom', { sum: usd(item.minCents) }),
                disabled: !takes(item.kind)
              }))}
            />
          )}
          {canUse > 0 && (
            <Checkbox
              checked={bonus}
              onChange={setBonus}
              label={t('billingBonusUse', { sum: usd(account) })}
            />
          )}
        </Card>
        <Card as="section" className="billing-order-side">
          {taken > 0 && (
            <dl className="billing-rows">
              <Row name={t('billingFromBonus')}>−{usd(taken)}</Row>
            </dl>
          )}
          <div className="billing-total">
            <span>{t('billingDue')}</span>
            <strong>
              <Tween value={due} format={usd} />
            </strong>
          </div>
          <Button
            color="primary"
            size="lg"
            block
            loading={busy || !fresh}
            disabled={due > 0 && !takes(chosen)}
            onClick={() => void pay()}
          >
            {due > 0
              ? t('billingPay', { sum: usd(due) })
              : t(taken > 0 ? 'billingPayBonus' : 'billingSwitch')}
          </Button>
          {refused && (
            <p className="billing-warning" role="alert">
              {t(refusalKey(refused))}
            </p>
          )}
        </Card>
      </div>
    </>
  );
}

export function Row({
  name,
  strong = false,
  children
}: {
  name: React.ReactNode;
  strong?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="billing-row">
      <dt className={strong ? undefined : 'billing-quiet'}>{name}</dt>
      <dd>{children}</dd>
    </div>
  );
}
