import {
  BillingCheckoutError,
  fields as record,
  UUID,
  type BillingProvider
} from '../_shared/billing-provider.ts';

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

function uuid(value: unknown): string {
  if (typeof value !== 'string' || !UUID.test(value)) throw new BillingInputError();
  return value.toLowerCase();
}
/** A count or a sum: whole, and never below zero. */
function optionalCount(value: unknown): number | null {
  if (value == null) return null;
  if (!Number.isInteger(value) || Number(value) < 0 || Number(value) > 100_000_000)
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
  const expected = optionalCount(body.expectedCents);
  const due = optionalCount(body.dueCents);
  if (expected === null || due === null) throw new BillingInputError();
  if (typeof body.seen !== 'string' || !/^[a-f0-9]{32}$/.test(body.seen))
    throw new BillingInputError();

  const referral = body.referral ?? null;
  if (referral !== null && (typeof referral !== 'string' || !/^[\p{L}\d ]{4,40}$/u.test(referral)))
    throw new BillingInputError();

  const created = record(
    await deps.rpc('service_billing_create', {
      p_user: userId,
      p_request: uuid(body.requestId),
      p_expected_cents: expected,
      p_team: body.teamId == null ? null : uuid(body.teamId),
      p_kind: choice(body.kind, KINDS),
      p_plan: plan,
      p_buyers: optionalCount(body.buyers),
      p_helpers: optionalCount(body.helpers),
      p_storage_gb: optionalCount(body.storageGb),
      p_period: body.period == null ? null : choice(body.period, PERIODS),
      p_cells: optionalCount(body.cells),
      p_use_bonus: body.useBonus === true,
      p_method: choice(body.method, METHODS),
      p_seen: body.seen,
      p_expected_due: due,
      p_referral: referral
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
  // Paid from the bonus account, closed since, or the page is there from the first press. An
  // invoice of the trial (101) has no page of a provider: Soty itself shows the stand-in.
  if (
    invoice.status !== 'open' ||
    typeof invoice.checkoutUrl === 'string' ||
    invoice.trial === true
  )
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
      kind: String(invoice.kind),
      dueCents: Number(invoice.dueCents)
    });
  } catch (error) {
    // The invoice stays open: the same press again goes on from here.
    deps.log('BILLING_CHECKOUT_FAILED', {
      provider: provider.code,
      invoice: invoice.id,
      // The adapter's own word, never the provider's text.
      error: error instanceof BillingCheckoutError ? error.reason : 'UNKNOWN'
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
