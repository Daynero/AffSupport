import '../styles/billing.lazy.css';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { BillingInvoice, BillingOverview } from '@video-compressor/shared';
import { analytics } from '../analytics/service';
import { billingApi, type BillingClient } from '../api/billing';
import { billingTrialApi, type BillingTrialClient } from '../api/billing-trial';
import { ToastProvider } from '../components/toast';
import { Alert, Button, Skeleton } from '../components/ui/index';
import { useI18n } from '../i18n';
import { clearPendingReferralCode, PROMO_SETTLED } from '../lib/acquisition';
import { navigateTo } from '../lib/navigation';
import { PromoFlashNotice } from '../team/tariffs/PromoFlashNotice';
import { useOptionalTeam } from '../team/TeamContext';
import { InvoiceScreen, leaveToPay } from './InvoiceScreen';
import { OrderScreen } from './OrderScreen';
import { PlanChooser } from './PlanChooser';
import { lastOrder } from './last-order';
import { billingRoute, parseBillingRoute, type BillingOrder, type BillingRoute } from './route';
import { SpaceScreen, SpacesScreen, Unsettled } from './SpaceScreen';

/** The lobby with the name already asked: the plan is paid, nothing is left to choose there. */
const NEW_SPACE = '/team?new=1';

/**
 * The space an order made on the pricing page is for, until the person says another: the plan that
 * waits for its space, a space without a plan, else the one they have — its plan changes, with the
 * days that are paid for taken into account.
 */
function spaceFor(overview: Extract<BillingOverview, { enabled: true }>): string | null {
  if (overview.waiting) return null;
  return (overview.spaces.find(item => !item.subscription) ?? overview.spaces[0])?.id ?? null;
}

/** The plans as they were left for this order. */
const plansOf = (space: string | null, order: BillingOrder): BillingRoute => {
  if (order.kind !== 'plan') return { screen: 'home', space };
  const { planCode: plan, buyers, helpers, storageGb, period } = order;
  return { screen: 'plans', space, plan, terms: { buyers, helpers, storageGb, period } };
};

/**
 * Paying for Soty (099): plans, the order, the invoice and what a space has. A chunk of its own;
 * while paying is closed on the server the page says so and sells nothing.
 */
export default function BillingPage({
  route,
  client = billingApi,
  trial = billingTrialApi
}: {
  route: string;
  client?: BillingClient;
  trial?: BillingTrialClient;
}) {
  const { t } = useI18n();
  const place = parseBillingRoute(route);
  const [overview, setOverview] = useState<BillingOverview | null>(null);
  const [failed, setFailed] = useState(false);
  const refreshTeams = useOptionalTeam()?.refreshTeams;
  const turn = useRef(0);

  const load = useCallback(() => {
    turn.current += 1;
    const mine = turn.current;
    client
      .overview()
      .then(reply => {
        if (mine !== turn.current) return;
        setOverview(reply);
        setFailed(false);
      })
      .catch(() => mine === turn.current && setFailed(true));
  }, [client]);
  useEffect(() => {
    load();
    // Another tab may have paid meanwhile.
    const look = () => document.visibilityState !== 'hidden' && load();
    document.addEventListener('visibilitychange', look);
    return () => {
      turn.current += 1;
      document.removeEventListener('visibilitychange', look);
    };
  }, [load]);
  // The sign-in activates the code a person brought while they are here already.
  const [code, setCode] = useState(0);
  useEffect(() => {
    const answered = () => {
      setCode(n => n + 1);
      load();
    };
    window.addEventListener(PROMO_SETTLED, answered);
    return () => window.removeEventListener(PROMO_SETTLED, answered);
  }, [load]);
  useEffect(() => {
    document.title = `${t('billingPlan')} — Soty`;
  }, [t]);
  useEffect(() => {
    analytics.track('billing_screen_viewed', { screen_identifier: place.screen });
  }, [place.screen]);

  const go = useCallback((next: BillingRoute, replace = false) => {
    navigateTo(billingRoute(next), { replace, motion: 'page' });
  }, []);
  const settled = useCallback(
    (invoice: BillingInvoice) => {
      // A code counts with the first payment for a plan: this was it.
      if (invoice.kind === 'plan' && invoice.status === 'paid') clearPendingReferralCode();
      load();
      void refreshTeams?.();
    },
    [load, refreshTeams]
  );
  // The days of the trial were moved: the answer is newer than any that is still on its way.
  const moved = useCallback(
    (reply: BillingOverview) => {
      turn.current += 1;
      setOverview(reply);
      void refreshTeams?.();
    },
    [refreshTeams]
  );
  // The space goes into the address, so another tab's purchase does not change whose order this is.
  const picked = place.screen === 'order' && place.space === undefined ? place : null;
  const home =
    picked && overview?.enabled ? billingRoute({ ...picked, space: spaceFor(overview) }) : null;
  useEffect(() => {
    if (home) navigateTo(home, { replace: true, motion: 'none' });
  }, [home]);
  const newSpace = () => navigateTo(NEW_SPACE);
  const started = (invoice: BillingInvoice) => {
    // The order's place in history becomes the invoice: «Назад» from the provider lands on it.
    go({ screen: 'invoice', invoice: invoice.id, transaction: null }, true);
    if (invoice.status === 'open') leaveToPay(invoice);
  };

  return (
    <ToastProvider>
      <PromoFlashNotice key={code} />
      <main className="page-container billing-page">
        {place.screen !== 'invoice' && overview?.enabled && (
          <Unsettled invoices={overview.invoices} onGo={go} />
        )}
        {content()}
      </main>
    </ToastProvider>
  );

  function content() {
    // An invoice is shown even while paying is closed: money may be on its way to it.
    if (place.screen === 'invoice')
      return (
        <InvoiceScreen
          key={place.invoice}
          id={place.invoice}
          transaction={place.transaction}
          closed={overview?.enabled === false}
          client={client}
          trial={trial}
          onGo={go}
          onSettled={settled}
          onSpace={space => navigateTo(space ? `/team/${space}` : NEW_SPACE)}
        />
      );
    if (!overview)
      return failed ? (
        <Alert
          color="error"
          live="alert"
          action={
            <Button size="sm" variant="outline" onClick={load}>
              {t('billingRetry')}
            </Button>
          }
        >
          {t('billingUnreachable')}
        </Alert>
      ) : (
        <Skeleton shape="block" count={3} label={t('loading')} />
      );
    if (!overview.enabled) return <Alert color="neutral">{t('billingRefusedOff')}</Alert>;

    if (picked) return <Skeleton shape="block" count={2} label={t('loading')} />;

    const named = place.space
      ? (overview.spaces.find(item => item.id === place.space) ?? null)
      : null;
    // A space that is not the person's own, or is gone.
    if (place.space && !named) return <Alert color="warning">{t('billingRefusedSpace')}</Alert>;
    // A person with one space has nothing to choose between. A plan chosen before a space was
    // named — on the pricing page — is for the one that has none.
    const bare = overview.waiting ? [] : overview.spaces.filter(item => !item.subscription);
    const offered = place.screen === 'home' && !overview.waiting ? overview.spaces : bare;
    const space = named ?? (offered.length === 1 ? offered[0]! : null);
    const plan = space ? space.subscription : overview.waiting;

    if (place.screen === 'order') {
      const { order, pick } = place;
      return (
        <OrderScreen
          // Another space for the same order is the same screen.
          key={JSON.stringify(order)}
          overview={overview}
          space={named?.id ?? null}
          order={
            order.kind === 'plan' && named && !named.storage ? { ...order, storageGb: 0 } : order
          }
          onSpace={
            pick
              ? id =>
                  navigateTo(billingRoute({ screen: 'order', space: id, order, pick }), {
                    replace: true,
                    motion: 'none'
                  })
              : undefined
          }
          code={code}
          client={client}
          onBack={() => go(plansOf(named?.id ?? null, order))}
          onInvoice={started}
          onChanged={load}
        />
      );
    }

    if (place.screen === 'plans' && !space && bare.length > 1)
      return <SpacesScreen overview={overview} onGo={go} onNewSpace={newSpace} />;

    // A plan that stays is not changed for another one: every way here leads to what it has.
    if (place.screen === 'home' || plan?.stays) {
      if (space && plan)
        return (
          <SpaceScreen
            overview={overview}
            space={space}
            plan={plan}
            client={client}
            trial={trial}
            onOverview={moved}
            onChanged={load}
            onGo={go}
            onNewSpace={newSpace}
          />
        );
      if (!space) {
        if (overview.spaces.length > 0)
          return <SpacesScreen overview={overview} onGo={go} onNewSpace={newSpace} />;
        if (overview.waiting)
          return (
            <SpaceScreen
              overview={overview}
              space={null}
              plan={overview.waiting}
              client={client}
              trial={trial}
              onOverview={moved}
              onChanged={load}
              onGo={go}
              onNewSpace={newSpace}
            />
          );
      }
    }
    return (
      <PlanChooser
        key={space?.id ?? 'new'}
        asked={place.screen === 'plans' ? place.plan : undefined}
        terms={place.screen === 'plans' ? place.terms : undefined}
        ended={space && !plan ? lastOrder(overview.invoices, space.id) : null}
        catalog={overview.catalog}
        current={plan}
        space={space?.id ?? null}
        storage={space?.storage ?? true}
        client={client}
        onNext={order => {
          // What was chosen stays in the address: «Назад» of the browser comes back to it.
          navigateTo(billingRoute(plansOf(space?.id ?? null, order)), {
            replace: true,
            motion: 'none'
          });
          go({ screen: 'order', space: space?.id ?? null, order });
        }}
      />
    );
  }
}
