import { UUID, type BillingProvider } from '../_shared/billing-provider.ts';

/**
 * A person starts a payment (099). The caller is already authenticated; the database names the
 * price, checks whose space it is and answers a repeated press with the first invoice.
 */

export type BillingRpc = (name: string, args: Record<string, unknown>) => Promise<unknown>;

export interface BillingDeps {
  rpc: BillingRpc;
  providers: ReadonlyMap<string, BillingProvider>;
  log: (message: string, detail: Record<string, unknown>) => void;
}

export class BillingInputError extends Error {}

const KINDS = ['plan', 'adjust', 'cells'];
const PERIODS = ['month', 'year'];
const METHODS = ['card', 'crypto'];

type Fields = Record<string, unknown>;
const record = (value: unknown): Fields | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Fields) : null;

function uuid(value: unknown): string {
  if (typeof value !== 'string' || !UUID.test(value)) throw new BillingInputError();
  return value.toLowerCase();
}
function optionalInteger(value: unknown): number | null {
  if (value == null) return null;
  if (!Number.isInteger(value) || Math.abs(Number(value)) > 1_000_000)
    throw new BillingInputError();
  return Number(value);
}
function choice(value: unknown, allowed: readonly string[]): string {
  const found = allowed.find(entry => entry === value);
  if (!found) throw new BillingInputError();
  return found;
}

/** `{ok: true, invoice}` with a page to pay on, or `{ok: false, code}` in the database's words. */
export async function startPayment(
  input: unknown,
  userId: string,
  deps: BillingDeps
): Promise<Record<string, unknown>> {
  const body = record(input);
  if (!body) throw new BillingInputError();
  const plan = body.plan ?? null;
  if (plan !== null && (typeof plan !== 'string' || !/^[a-z0-9_-]{1,40}$/.test(plan)))
    throw new BillingInputError();
  const expected = optionalInteger(body.expectedCents);
  if (expected === null) throw new BillingInputError();

  const created = record(
    await deps.rpc('service_billing_create', {
      p_user: userId,
      p_request: uuid(body.requestId),
      p_expected_cents: expected,
      p_team: body.teamId == null ? null : uuid(body.teamId),
      p_kind: choice(body.kind, KINDS),
      p_plan: plan,
      p_people: optionalInteger(body.people),
      p_storage_gb: optionalInteger(body.storageGb),
      p_period: body.period == null ? null : choice(body.period, PERIODS),
      p_cells: optionalInteger(body.cells),
      p_use_bonus: body.useBonus === true,
      p_method: choice(body.method, METHODS)
    })
  );
  if (created?.ok !== true) {
    return {
      ok: false,
      code: typeof created?.code === 'string' ? created.code : 'UNAVAILABLE',
      ...(typeof created?.amountCents === 'number' ? { amountCents: created.amountCents } : {})
    };
  }
  const invoice = record(created.invoice);
  if (!invoice || typeof invoice.id !== 'string') throw new Error('INVALID_RESPONSE');
  // Paid from the bonus account, closed since, or the page is there from the first press.
  if (invoice.status !== 'open' || typeof invoice.checkoutUrl === 'string')
    return { ok: true, invoice };

  const provider = deps.providers.get(String(created.provider));
  if (!provider) {
    deps.log('BILLING_PROVIDER_MISSING', { provider: created.provider, invoice: invoice.id });
    return { ok: false, code: 'PROVIDER_UNAVAILABLE' };
  }
  let checkout;
  try {
    checkout = await provider.openCheckout({
      invoiceId: invoice.id,
      dueCents: Number(invoice.dueCents),
      expiresAt: String(invoice.expiresAt)
    });
  } catch (error) {
    // The invoice stays open: the same press again goes on from here.
    deps.log('BILLING_CHECKOUT_FAILED', {
      provider: provider.code,
      invoice: invoice.id,
      error: error instanceof Error ? error.name : 'unknown'
    });
    return { ok: false, code: 'PROVIDER_UNAVAILABLE' };
  }
  // Two presses at once: the first page stands, and this answers with it.
  const attached = await deps.rpc('service_billing_attach', {
    p_invoice: invoice.id,
    p_user: userId,
    p_provider_ref: checkout.ref,
    p_url: checkout.url
  });
  return { ok: true, invoice: record(attached) ?? invoice };
}
