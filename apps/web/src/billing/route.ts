import type { BillingPeriod, BillingTerms } from '@video-compressor/shared';

/**
 * Where a person stands in paying, as an address (099): a refresh, «Назад» and a second tab all
 * come back to the same place. An address nobody could have pressed is the first screen.
 */

export type BillingOrder =
  | ({ kind: 'plan'; period: BillingPeriod } & BillingTerms)
  /** What a plan that runs will have, not what is added: bought twice, it adds nothing twice. */
  | { kind: 'adjust'; buyers: number; helpers: number; storageGb: number }
  | { kind: 'cells'; cells: number };

/** What was chosen on the plans, so a way back finds it: the plan itself is named beside it. */
export type BillingDraft = Omit<BillingTerms, 'planCode'> & { period: BillingPeriod };

export type BillingRoute =
  | { screen: 'home'; space: string | null }
  /** `space: null` is the space that is not there yet: a plan for it, or an addition to that plan. */
  | { screen: 'plans'; space: string | null; plan?: string; terms?: BillingDraft }
  /**
   * `pick`: the order was made before a space was named (the pricing page), so it is chosen on the
   * order itself. `space` is undefined until then.
   */
  | { screen: 'order'; space: string | null | undefined; order: BillingOrder; pick?: true }
  | { screen: 'invoice'; invoice: string; transaction: string | null };

export const BILLING_PATH = '/billing';
const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/iu;
const TRANSACTION = /^txn_[a-z\d]{26}$/u;

const id = (value: string | null) => (value && UUID.test(value) ? value.toLowerCase() : null);
const PLAN = /^[a-z\d_-]{1,40}$/u;
const count = (value: string | null) =>
  value !== null && /^\d{1,6}$/u.test(value) ? Number(value) : 0;

function readOrder(query: URLSearchParams): BillingOrder | null {
  const kind = query.get('order');
  if (kind === 'cells') {
    const cells = count(query.get('cells'));
    return cells > 0 ? { kind, cells } : null;
  }
  const people = {
    buyers: count(query.get('buyers')),
    helpers: count(query.get('helpers')),
    storageGb: count(query.get('gb'))
  };
  if (kind === 'adjust')
    return people.buyers + people.helpers + people.storageGb > 0 ? { kind, ...people } : null;
  const planCode = query.get('plan') ?? '';
  if (kind !== 'plan' || !PLAN.test(planCode)) return null;
  return { kind, planCode, ...people, period: query.get('period') === 'year' ? 'year' : 'month' };
}

export function parseBillingRoute(route: string): BillingRoute {
  const [address = ''] = route.split('#');
  const query = new URLSearchParams(address.slice(address.indexOf('?') + 1));
  const invoice = id(query.get('invoice'));
  if (invoice) {
    const transaction = query.get('_ptxn') ?? '';
    return {
      screen: 'invoice',
      invoice,
      transaction: TRANSACTION.test(transaction) ? transaction : null
    };
  }
  const space = id(query.get('space'));
  const isNew = query.get('new') === '1';
  const order = readOrder(query);
  if (order?.kind === 'plan' && query.get('pick') === '1')
    return { screen: 'order', space: space ?? (isNew ? null : undefined), order, pick: true };
  if (!space && !isNew) return { screen: 'home', space: null };
  if (order) return { screen: 'order', space, order };
  if (!isNew && query.get('view') !== 'plans') return { screen: 'home', space };
  const plan = query.get('plan') ?? '';
  if (!PLAN.test(plan)) return { screen: 'plans', space };
  const buyers = count(query.get('buyers'));
  return buyers > 0
    ? {
        screen: 'plans',
        space,
        plan,
        terms: {
          buyers,
          helpers: count(query.get('helpers')),
          storageGb: count(query.get('gb')),
          period: query.get('period') === 'year' ? 'year' : 'month'
        }
      }
    : { screen: 'plans', space, plan };
}

export function billingRoute(route: BillingRoute): string {
  const query = new URLSearchParams();
  if (route.screen === 'invoice') query.set('invoice', route.invoice);
  else if (route.space) query.set('space', route.space);
  else if (route.screen !== 'home' && route.space === null) query.set('new', '1');
  if (route.screen === 'order' && route.pick) query.set('pick', '1');
  if (route.screen === 'plans' && route.space) query.set('view', 'plans');
  if (route.screen === 'plans' && route.plan) query.set('plan', route.plan);
  if (route.screen === 'plans' && route.plan && route.terms) {
    const { buyers, helpers, storageGb, period } = route.terms;
    query.set('buyers', String(buyers));
    if (helpers) query.set('helpers', String(helpers));
    if (storageGb) query.set('gb', String(storageGb));
    query.set('period', period);
  }
  if (route.screen === 'order') {
    const { order } = route;
    query.set('order', order.kind);
    if (order.kind === 'cells') query.set('cells', String(order.cells));
    else {
      if (order.kind === 'plan') query.set('plan', order.planCode);
      if (order.buyers) query.set('buyers', String(order.buyers));
      if (order.helpers) query.set('helpers', String(order.helpers));
      if (order.storageGb) query.set('gb', String(order.storageGb));
      if (order.kind === 'plan') query.set('period', order.period);
    }
  }
  const text = query.toString();
  return text ? `${BILLING_PATH}?${text}` : BILLING_PATH;
}
