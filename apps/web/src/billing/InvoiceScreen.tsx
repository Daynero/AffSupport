import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, CircleAlert, Clock, RotateCcw } from 'lucide-react';
import type { BillingInvoice } from '@video-compressor/shared';
import type { BillingClient } from '../api/billing';
import { Alert, Button, Link, Spinner } from '../components/ui/index';
import { useI18n } from '../i18n';
import { supportEmail } from '../lib/support';
import { formatTariffDay } from '../team/tariffs/format';
import { addedText, counted, invoiceText, money, planTitle } from './format';
import { openPaddle, ownTransaction } from './paddle';
import type { BillingOrder, BillingRoute } from './route';

/** The person has been sent to the provider's page for this invoice (this tab). */
const SENT_KEY = 'soty.billing.sent.v1';
/** After coming back, how long «Перевіряємо оплату» stands before the invoice just waits. */
const CHECKING_MS = 15_000;
const ICON = 32;

export function leaveToPay(invoice: BillingInvoice, go = (url: string) => location.assign(url)) {
  if (!invoice.checkoutUrl) return;
  try {
    sessionStorage.setItem(SENT_KEY, invoice.id);
  } catch {
    // Without it the invoice says «чекає» at once, and turns into «оплачено» all the same.
  }
  go(invoice.checkoutUrl);
}
function cameBack(id: string): boolean {
  try {
    const sent = sessionStorage.getItem(SENT_KEY) === id;
    if (sent) sessionStorage.removeItem(SENT_KEY);
    return sent;
  } catch {
    return false;
  }
}

/** Often while the money is on its way, seldom after: a crypto transfer may take half an hour. */
export const pollDelay = (waitedMs: number) =>
  waitedMs < 60_000 ? 2_000 : waitedMs < 600_000 ? 6_000 : 20_000;

const settled = (invoice: BillingInvoice) =>
  ['paid', 'refunded', 'canceled'].includes(invoice.status);

/**
 * What to order to buy the same again. An addition's invoice says what was added, and an order what
 * the plan will have, so that one is chosen again at the space's plan.
 */
export const sameOrder = (invoice: BillingInvoice): BillingOrder | null => {
  if (invoice.kind === 'cells')
    return invoice.cells ? { kind: 'cells', cells: invoice.cells } : null;
  const people = {
    buyers: invoice.buyers,
    helpers: invoice.helpers,
    storageGb: invoice.storageGb
  };
  if (invoice.kind === 'adjust') return null;
  return invoice.planCode
    ? {
        kind: 'plan',
        planCode: invoice.planCode,
        ...people,
        period: (invoice.months ?? 1) >= 12 ? 'year' : 'month'
      }
    : null;
};

/** One invoice, from «чекає» to «оплачено». It changes by itself, in every tab it is open in. */
export function InvoiceScreen({
  id,
  transaction = null,
  client,
  onGo,
  onSettled,
  onSpace
}: {
  id: string;
  /** The provider's window to open over this page, from its address. */
  transaction?: string | null;
  client: BillingClient;
  onGo: (route: BillingRoute, replace?: boolean) => void;
  /** The invoice reached its end while it was watched. */
  onSettled: (invoice: BillingInvoice) => void;
  onSpace: (space: string | null) => void;
}) {
  const { t, language } = useI18n();
  const [invoice, setInvoice] = useState<BillingInvoice | null>(null);
  const [failed, setFailed] = useState(false);
  const [checking, setChecking] = useState(() => cameBack(id) && !transaction);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const told = useRef<string | null>(null);
  const tell = useRef(onSettled);
  useEffect(() => {
    tell.current = onSettled;
  }, [onSettled]);

  const take = useCallback((next: BillingInvoice) => {
    setInvoice(next);
    setFailed(false);
    setNow(Date.now());
    if (next.status !== 'open') setChecking(false);
    if (settled(next) && told.current !== next.id) {
      told.current = next.id;
      tell.current(next);
    }
  }, []);

  useEffect(() => {
    const started = Date.now();
    let active = true;
    let timer = 0;
    let asking = false;
    const ask = async () => {
      window.clearTimeout(timer);
      if (asking || !active) return;
      asking = true;
      let done = false;
      try {
        const next = await client.invoice(id);
        if (!active) return;
        take(next);
        done = settled(next);
      } catch {
        if (active) setFailed(true);
      } finally {
        asking = false;
      }
      // A hidden tab asks nothing; it asks at once when it is looked at again.
      if (active && !done && document.visibilityState !== 'hidden')
        timer = window.setTimeout(() => void ask(), pollDelay(Date.now() - started));
    };
    const look = () => {
      if (document.visibilityState !== 'hidden') void ask();
    };
    void ask();
    document.addEventListener('visibilitychange', look);
    window.addEventListener('focus', look);
    return () => {
      active = false;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', look);
      window.removeEventListener('focus', look);
    };
  }, [client, id, take]);

  useEffect(() => {
    if (!checking) return;
    const timer = window.setTimeout(() => setChecking(false), CHECKING_MS);
    return () => window.clearTimeout(timer);
  }, [checking]);

  const paying =
    invoice?.status === 'open' ? ownTransaction(invoice.checkoutUrl, transaction) : null;
  useEffect(() => {
    if (!paying) return;
    // Out of the address first: a refresh shows the invoice and not the window again.
    onGo({ screen: 'invoice', invoice: id, transaction: null }, true);
    openPaddle(paying, () => setChecking(true)).catch(() => setFailed(true));
  }, [id, onGo, paying]);

  if (!invoice)
    return failed ? (
      <Alert color="error" live="alert">
        {t('billingUnreachable')}
      </Alert>
    ) : (
      <State key="wait" mark={<Spinner size="md" label={t('billingChecking')} />} />
    );

  const usd = (cents: number) => money(language, cents);
  const write = (
    <Link
      variant="standalone"
      href={`mailto:${supportEmail}?subject=${encodeURIComponent(`${t('billingInvoice')} ${invoice.id}`)}`}
    >
      {t('billingWrite')}
    </Link>
  );
  const again = sameOrder(invoice);
  const orderAgain = () =>
    onGo(
      again
        ? { screen: 'order', space: invoice.teamId, order: again }
        : { screen: 'home', space: invoice.teamId }
    );
  const cancel = async () => {
    setBusy(true);
    try {
      const next = await client.cancel(invoice.id);
      take(next);
      // It may have been paid meanwhile: then the screen says so instead.
      if (next.status === 'canceled') onGo({ screen: 'home', space: invoice.teamId });
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  switch (invoice.status) {
    case 'open': {
      if (checking)
        return (
          <State
            key="wait"
            mark={<Spinner size="md" label={t('billingChecking')} />}
            title={t('billingChecking')}
          />
        );
      const minutes = Math.max(0, Math.ceil((Date.parse(invoice.expiresAt) - now) / 60_000));
      return (
        <State
          key="open"
          mark={<Clock size={ICON} aria-hidden="true" />}
          title={t('billingWaits')}
          text={
            minutes > 0
              ? t('billingWaitsFor', { time: counted(language, 'minute', minutes) })
              : undefined
          }
        >
          <p className="billing-sum">{usd(invoice.dueCents)}</p>
          {invoice.checkoutUrl ? (
            <Button color="primary" size="lg" block onClick={() => leaveToPay(invoice)}>
              {t('billingPay', { sum: usd(invoice.dueCents) })}
            </Button>
          ) : (
            <Button color="primary" size="lg" block onClick={orderAgain}>
              {t('billingRetry')}
            </Button>
          )}
          <Button variant="ghost" color="neutral" loading={busy} onClick={() => void cancel()}>
            {t('billingCancel')}
          </Button>
          {failed && (
            <p className="billing-warning" role="alert">
              {t('billingUnreachable')}
            </p>
          )}
        </State>
      );
    }
    case 'processing':
      return (
        <State
          key="processing"
          mark={<Spinner size="md" label={t('billingProcessing')} />}
          title={t('billingProcessing')}
          text={t('billingProcessingText')}
        />
      );
    case 'review': {
      const rest = invoice.dueCents - invoice.receivedCents;
      return invoice.underpaid && rest > 0 ? (
        <State
          key="under"
          tone="warning"
          mark={<CircleAlert size={ICON} aria-hidden="true" />}
          title={t('billingUnder')}
          text={t('billingUnderText', {
            got: usd(invoice.receivedCents),
            sum: usd(invoice.dueCents)
          })}
        >
          {invoice.checkoutUrl && (
            <Button color="primary" size="lg" block onClick={() => leaveToPay(invoice)}>
              {t('billingPayRest', { sum: usd(rest) })}
            </Button>
          )}
          {write}
        </State>
      ) : (
        <State
          key="review"
          tone="warning"
          mark={<Clock size={ICON} aria-hidden="true" />}
          title={t('billingReview')}
          text={t('billingReviewText')}
        >
          {write}
        </State>
      );
    }
    case 'paid':
      return (
        <State
          key="paid"
          tone="success"
          mark={<Check size={ICON} aria-hidden="true" />}
          title={paidTitle()}
          text={t('billingPaidSum', { sum: usd(invoice.amountCents) })}
        >
          <Button color="primary" size="lg" onClick={() => onSpace(invoice.teamId)}>
            {t(invoice.teamId ? 'billingToSpace' : 'billingCreateSpace')}
          </Button>
        </State>
      );
    case 'refunded':
      return (
        <State
          key="refunded"
          mark={<RotateCcw size={ICON} aria-hidden="true" />}
          title={t('billingRefunded')}
          text={invoiceText(language, invoice)}
        >
          <Button
            variant="outline"
            color="neutral"
            onClick={() => onGo({ screen: 'home', space: invoice.teamId })}
          >
            {t('billingToPlan')}
          </Button>
        </State>
      );
    case 'failed':
      return (
        <State
          key="failed"
          tone="error"
          mark={<CircleAlert size={ICON} aria-hidden="true" />}
          title={t('billingFailed')}
          text={t('billingFailedText')}
        >
          <Button color="primary" size="lg" block onClick={orderAgain}>
            {t('billingRetry')}
          </Button>
          {write}
        </State>
      );
    default:
      return (
        <State
          key="closed"
          mark={<Clock size={ICON} aria-hidden="true" />}
          title={t(invoice.status === 'expired' ? 'billingExpired' : 'billingCanceled')}
        >
          <Button color="primary" size="lg" onClick={orderAgain}>
            {t('billingOrderAgain')}
          </Button>
        </State>
      );
  }

  function paidTitle(): string {
    const paid = invoice!;
    if (paid.kind === 'cells')
      return t('billingAdded', { what: counted(language, 'cell', paid.cells ?? 0) });
    if (paid.kind === 'adjust') return t('billingAdded', { what: addedText(language, paid) });
    const plan = planTitle(language, paid.planCode);
    if (paid.startsOn)
      return t('billingPaidLater', { plan, date: formatTariffDay(paid.startsOn, language) });
    return paid.endsOn
      ? t('billingPaidUntil', { plan, date: formatTariffDay(paid.endsOn, language) })
      : plan;
  }
}

function State({
  mark,
  tone = 'plain',
  title,
  text,
  children
}: {
  mark: React.ReactNode;
  tone?: 'plain' | 'success' | 'warning' | 'error';
  title?: string;
  text?: string;
  children?: React.ReactNode;
}) {
  return (
    <section className="billing-state" aria-live="polite">
      <span className={`billing-mark is-${tone}`}>{mark}</span>
      {title && <h1 className="billing-title">{title}</h1>}
      {text && <p className="billing-quiet">{text}</p>}
      {children}
    </section>
  );
}
