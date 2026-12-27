import { billingPriceCents, type BillingCatalog } from '../../packages/shared/src/team/billing';
import type {
  BillingInvoice,
  BillingOverview,
  BillingSubscription
} from '../../packages/shared/src/team/billing-replies';
import type { BillingClient } from '../../apps/web/src/api/billing';

/**
 * Paying as the screens see it: the approved price list and a server that lives in memory. The
 * arithmetic of credit and dates belongs to the real one (`tests/billing-sql.test.ts`).
 */
export const BILLING_CATALOG: BillingCatalog = {
  plans: [
    plan('start', 500, { storageGb: 5, cells: 30 }),
    plan('solo', 2000, { storageGb: 30, cells: 60, helpersMax: 20, addons: true }),
    plan('lead', 3000, {
      storageGb: 30,
      cells: 60,
      helpersMax: 500,
      addons: true,
      perBuyer: true,
      buyersMin: 2,
      buyersMax: 500
    })
  ],
  buyer: { first: 2000, step: 25, floor: 1200 },
  helper: { first: 500, step: 25, floor: 250, storageGb: 2, cells: 15 },
  storage: [
    [10, 150],
    [20, 280],
    [30, 400],
    [50, 600],
    [100, 1100],
    [150, 1550],
    [200, 2000],
    [300, 2800],
    [400, 3600],
    [500, 4300],
    [1000, 8000],
    [1500, 11200],
    [2000, 14000],
    [3000, 19500],
    [4000, 24600],
    [5000, 29500],
    [6000, 34000]
  ],
  storageFullCentsPerGb: 15,
  cellPacks: [
    [100, 150],
    [500, 500],
    [2000, 1500]
  ],
  roundCents: 100,
  yearMonths: 10
};

function plan(
  code: string,
  cents: number,
  rest: Partial<BillingCatalog['plans'][number]>
): BillingCatalog['plans'][number] {
  return {
    code,
    cents,
    perBuyer: false,
    buyersMin: 1,
    buyersMax: 1,
    helpersMax: 0,
    storageGb: 0,
    cells: 0,
    addons: false,
    ...rest
  };
}

export const BILLING_SPACE = '11111111-1111-4111-8111-111111111111';

export const billingSubscription = (
  rest: Partial<BillingSubscription> = {}
): BillingSubscription => ({
  planCode: 'solo',
  buyers: 1,
  helpers: 0,
  storageGb: 0,
  source: 'billing',
  monthCents: 2000,
  endsOn: '2027-01-20',
  daysLeft: 12,
  active: true,
  next: null,
  ...rest
});

export type OpenOverview = Extract<BillingOverview, { enabled: true }>;
export const billingOverview = (rest: Partial<OpenOverview> = {}): OpenOverview => ({
  enabled: true,
  catalog: BILLING_CATALOG,
  methods: [
    { kind: 'card', minCents: 100 },
    { kind: 'crypto', minCents: 1000 }
  ],
  bonusCents: 0,
  maxSpaces: 1,
  spaces: [{ id: BILLING_SPACE, name: 'Goor', storage: true, subscription: null }],
  waiting: null,
  invoices: [],
  ...rest
});

export const billingInvoice = (rest: Partial<BillingInvoice> = {}): BillingInvoice => ({
  id: '22222222-2222-4222-8222-222222222222',
  teamId: BILLING_SPACE,
  kind: 'plan',
  planCode: 'solo',
  buyers: 1,
  helpers: 0,
  storageGb: 0,
  months: 1,
  cells: null,
  priceCents: 2000,
  creditCents: 0,
  amountCents: 2000,
  bonusCents: 0,
  dueCents: 2000,
  receivedCents: 0,
  method: 'card',
  status: 'open',
  underpaid: false,
  checkoutUrl: null,
  startsOn: '2026-12-23',
  endsOn: '2027-01-22',
  createdAt: new Date().toISOString(),
  expiresAt: new Date(Date.now() + 45 * 60_000).toISOString(),
  paidAt: null,
  refundedAt: null,
  ...rest
});

/** The two codes the server knows: a person's own one and a partner's. */
export const FRIEND_CODE = 'K7MNP4QR';
export const PARTNER_CODE = 'ШКОЛА';

type Request = Parameters<BillingClient['create']>[0];
export interface FakeBilling extends BillingClient {
  overviewNow: BillingOverview;
  invoices: Map<string, BillingInvoice>;
  /** Every `create` that reached the server. */
  requests: Request[];
  set: (id: string, change: Partial<BillingInvoice>) => void;
}

export function fakeBilling(overview: BillingOverview = billingOverview()): FakeBilling {
  const known = new Map<string, string>();
  const fake: FakeBilling = {
    overviewNow: overview,
    invoices: new Map(),
    requests: [],
    set: (id, change) => {
      const invoice = fake.invoices.get(id);
      if (!invoice) throw new Error(`no invoice ${id}`);
      fake.invoices.set(id, { ...invoice, ...change });
    },
    overview: async () => fake.overviewNow,
    quote: async (space, order) => {
      const priceCents =
        order.kind === 'plan'
          ? (billingPriceCents(BILLING_CATALOG, order, order.period) ?? 0)
          : order.kind === 'cells'
            ? (BILLING_CATALOG.cellPacks.find(([cells]) => cells === order.cells)?.[1] ?? 0)
            : 500;
      return {
        ok: true,
        priceCents,
        creditCents: 0,
        creditDays: 0,
        amountCents: priceCents,
        starts: order.kind === 'plan' ? 'new' : null,
        startsOn: '2026-12-23',
        endsOn: '2027-01-22',
        lostDays: 0,
        bonusCents: overview.enabled ? overview.bonusCents : 0,
        seen: JSON.stringify([space, order, priceCents])
      };
    },
    checkCode: async code => {
      const gift = { ok: true, code, bonusDays: 0, cells: 0 } as const;
      if (code === FRIEND_CODE) return { ...gift, source: 'personal', bonusDays: 60 };
      if (code === PARTNER_CODE) return { ...gift, source: 'partner', cells: 1000 };
      return { ok: false, code: 'PROMO_NOT_FOUND' };
    },
    invoice: async id => {
      const invoice = fake.invoices.get(id);
      if (!invoice) throw new Error('INVOICE_NOT_FOUND');
      return invoice;
    },
    cancel: async id => {
      if (fake.invoices.get(id)?.status === 'open') fake.set(id, { status: 'canceled' });
      return fake.invoice(id);
    },
    create: async request => {
      fake.requests.push(request);
      const seen = known.get(request.requestId);
      if (seen) return { ok: true, replay: true, invoice: await fake.invoice(seen) };
      const { order } = request;
      const id = crypto.randomUUID();
      const invoice = billingInvoice({
        id,
        teamId: request.space,
        kind: order.kind,
        planCode: order.kind === 'plan' ? order.planCode : null,
        buyers: order.kind === 'cells' ? 0 : order.buyers,
        helpers: order.kind === 'cells' ? 0 : order.helpers,
        storageGb: order.kind === 'cells' ? 0 : order.storageGb,
        cells: order.kind === 'cells' ? order.cells : null,
        priceCents: request.expectedCents,
        amountCents: request.expectedCents,
        dueCents: request.dueCents,
        method: request.method
      });
      fake.invoices.set(id, invoice);
      known.set(request.requestId, id);
      return { ok: true, replay: false, invoice };
    }
  };
  return fake;
}
