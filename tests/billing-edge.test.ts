import { describe, expect, it, vi } from 'vitest';
import {
  billingProviders,
  sandboxProvider,
  SANDBOX_SIGNATURE_HEADER,
  signWebhook,
  verifyWebhook,
  type BillingProvider
} from '../supabase/functions/_shared/billing-provider';
import { BillingInputError, startPayment } from '../supabase/functions/billing/handler';
import { handleBillingWebhook } from '../supabase/functions/billing-webhook/handler';

const secret = 'sandbox-secret-for-tests-0123456789abcdef';
const now = Date.UTC(2026, 11, 23, 12);
const invoiceId = '97000000-0000-4000-8000-000000000001';
const user = '97000000-0000-4000-8000-000000000002';
const bytes = (value: unknown) =>
  new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value));
const providers = new Map<string, BillingProvider>([
  ['sandbox', sandboxProvider({ secret, siteUrl: 'http://127.0.0.1:5175' })]
]);
const paid = {
  id: 'evt-1',
  type: 'paid',
  invoiceId,
  paymentId: 'pay-1',
  amountCents: 2000,
  currency: 'USD',
  occurredAt: '2026-12-23T12:00:00Z'
};

describe('the signature', () => {
  it('accepts its own and refuses a changed body, stamp, secret or age', async () => {
    const raw = bytes(paid);
    const header = await signWebhook(secret, raw, now);
    expect(await verifyWebhook(secret, header, raw, now)).toBe(true);
    expect(await verifyWebhook(secret, header, bytes({ ...paid, amountCents: 1 }), now)).toBe(
      false
    );
    expect(await verifyWebhook(`${secret}x`, header, raw, now)).toBe(false);
    expect(await verifyWebhook(secret, header, raw, now + 301_000)).toBe(false);
    expect(await verifyWebhook(secret, header, raw, now - 301_000)).toBe(false);
    const later = header.replace(/ts=\d+/, `ts=${now / 1000 + 60}`);
    expect(await verifyWebhook(secret, later, raw, now)).toBe(false);
  });

  it('finds the right one of several while the secret is changed', async () => {
    const raw = bytes(paid);
    const good = await signWebhook(secret, raw, now);
    const old = (await signWebhook('another-secret-0123456789abcdef-0123', raw, now)).split(
      ';'
    )[1]!;
    const [stamp, signature] = good.split(';');
    expect(await verifyWebhook(secret, `${stamp};${old};${signature}`, raw, now)).toBe(true);
    expect(await verifyWebhook(secret, `${stamp};${old}`, raw, now)).toBe(false);
    expect(await verifyWebhook(secret, `${stamp};${good}`, raw, now)).toBe(false);
  });

  it.each([null, '', 'ts=;h1=', 'h1=00', `ts=${now / 1000}`, 'ts=1e9;h1=00', 'garbage'])(
    'refuses the header %s',
    async header => {
      expect(await verifyWebhook(secret, header, bytes(paid), now)).toBe(false);
    }
  );

  it('refuses everything when the secret is absent or short', async () => {
    const raw = bytes(paid);
    expect(await verifyWebhook(undefined, await signWebhook('x', raw, now), raw, now)).toBe(false);
    expect(await verifyWebhook('short', await signWebhook('short', raw, now), raw, now)).toBe(
      false
    );
  });
});

describe('the stand-in', () => {
  it('exists in beta with its own secret only', () => {
    const having = (values: Record<string, string>) =>
      ['sandbox', 'sandbox_crypto'].every(code => billingProviders(name => values[name]).has(code));
    expect(having({ SOTY_ENVIRONMENT: 'beta', BILLING_SANDBOX_SECRET: secret })).toBe(true);
    expect(having({ SOTY_ENVIRONMENT: 'production', BILLING_SANDBOX_SECRET: secret })).toBe(false);
    expect(having({ BILLING_SANDBOX_SECRET: secret })).toBe(false);
    expect(having({ SOTY_ENVIRONMENT: 'beta' })).toBe(false);
    expect(having({ SOTY_ENVIRONMENT: 'beta', BILLING_SANDBOX_SECRET: 'short' })).toBe(false);
  });
});

describe('the webhook', () => {
  const call = async (
    body: unknown,
    options: { path?: string; header?: string | null; method?: string; error?: string } = {}
  ) => {
    const raw = bytes(body);
    const rpc = vi.fn(async () => ({
      data: options.error ? null : { ok: true, outcome: 'paid' },
      error: options.error ? { code: options.error, message: 'secret detail' } : null
    }));
    const log = vi.fn();
    const signature =
      options.header === undefined ? await signWebhook(secret, raw, now) : options.header;
    const response = await handleBillingWebhook(
      new Request(`https://x.test/functions/v1/billing-webhook/${options.path ?? 'sandbox'}`, {
        method: options.method ?? 'POST',
        ...(options.method === 'GET' ? {} : { body: raw }),
        headers: signature ? { [SANDBOX_SIGNATURE_HEADER]: signature } : {}
      }),
      { rpc, providers, now: () => now, log }
    );
    return { response, rpc, log, text: await response.text() };
  };

  it('passes a genuine event on in the core’s words', async () => {
    const { response, rpc } = await call(paid);
    expect(response.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith('service_billing_apply_event', {
      p_provider: 'sandbox',
      p_event_id: 'evt-1',
      p_kind: 'paid',
      p_invoice: invoiceId,
      p_external_id: 'pay-1',
      p_amount_cents: 2000,
      p_currency: 'USD',
      p_occurred_at: '2026-12-23T12:00:00.000Z',
      p_payload_sha256: expect.stringMatching(/^[0-9a-f]{64}$/)
    });
  });

  it('never reaches the database without a right signature', async () => {
    for (const header of [null, 'ts=1;h1=00', await signWebhook(secret, bytes('{}'), now)]) {
      const { response, rpc } = await call(paid, { header });
      expect(response.status).toBe(401);
      expect(rpc).not.toHaveBeenCalled();
    }
  });

  it('refuses an unknown provider, another method, a broken and an oversized body', async () => {
    expect((await call(paid, { path: 'paddle' })).response.status).toBe(404);
    expect((await call(paid, { method: 'GET' })).response.status).toBe(405);
    for (const body of [
      'not json',
      '[]',
      { ...paid, type: 'granted' },
      { ...paid, invoiceId: 'x' },
      { ...paid, amountCents: 1.5 },
      { ...paid, amountCents: -1 }
    ]) {
      const { response, rpc } = await call(body);
      expect(response.status).toBe(400);
      expect(rpc).not.toHaveBeenCalled();
    }
    expect((await call('x'.repeat(200_000))).response.status).toBe(413);
  });

  it('asks for a repeat only when a repeat can help, and says nothing of why', async () => {
    expect((await call(paid, { error: '40P01' })).response.status).toBe(503);
    expect((await call(paid, { error: '42501' })).response.status).toBe(403);
    const refused = await call(paid, { error: '22023' });
    expect(refused.response.status).toBe(422);
    expect(refused.text).not.toContain('secret detail');
  });
});

describe('starting a payment', () => {
  const input = {
    requestId: '97000000-0000-4000-8000-000000000003',
    expectedCents: 2000,
    teamId: null,
    kind: 'plan',
    plan: 'solo',
    period: 'month',
    method: 'card'
  };
  const open = {
    id: invoiceId,
    status: 'open',
    dueCents: 2000,
    checkoutUrl: null,
    expiresAt: '2026-12-23T13:00:00Z'
  };
  const run = async (answer: unknown, patch: Record<string, unknown> = {}, map = providers) => {
    const rpc = vi.fn(async (name: string, args: Record<string, unknown>) =>
      name === 'service_billing_create' ? answer : { ...open, checkoutUrl: args.p_url }
    );
    const result = await startPayment({ ...input, ...patch }, user, {
      rpc,
      providers: map,
      log: vi.fn()
    });
    return { result, rpc };
  };

  it('buys for the caller, whatever user the body names', async () => {
    const { result, rpc } = await run(
      { ok: true, provider: 'sandbox', invoice: open },
      { userId: invoiceId, p_user: invoiceId }
    );
    expect(rpc.mock.calls[0]![1].p_user).toBe(user);
    expect(rpc.mock.calls[1]![1].p_user).toBe(user);
    expect(result).toMatchObject({ ok: true, invoice: { id: invoiceId } });
    expect((result.invoice as { checkoutUrl: string }).checkoutUrl).toContain(invoiceId);
  });

  it('opens no second page for a repeated press or an invoice the bonus account paid', async () => {
    for (const invoice of [
      { ...open, checkoutUrl: 'https://pay.test/1' },
      { ...open, status: 'paid' },
      { ...open, status: 'canceled' }
    ]) {
      const { result, rpc } = await run({ ok: true, provider: 'sandbox', invoice });
      expect(result).toEqual({ ok: true, invoice });
      expect(rpc).toHaveBeenCalledTimes(1);
    }
  });

  it('passes the database’s refusal on with the new price', async () => {
    const { result } = await run({ ok: false, code: 'PRICE_CHANGED', amountCents: 2500 });
    expect(result).toEqual({ ok: false, code: 'PRICE_CHANGED', amountCents: 2500 });
  });

  it('says the provider is away when it is not here or does not answer', async () => {
    const created = { ok: true, provider: 'sandbox', invoice: open };
    const unavailable = { ok: false, code: 'PROVIDER_UNAVAILABLE' };
    expect((await run(created, {}, new Map())).result).toEqual(unavailable);
    const broken: BillingProvider = {
      ...providers.get('sandbox')!,
      openCheckout: () => Promise.reject(new Error('down'))
    };
    expect((await run(created, {}, new Map([['sandbox', broken]]))).result).toEqual(unavailable);
  });

  it.each([
    { requestId: 'x' },
    { expectedCents: '2000' },
    { expectedCents: null },
    { teamId: 'x' },
    { kind: 'gift' },
    { plan: 'solo; drop' },
    { period: 'week' },
    { people: 1.5 },
    { cells: 1e12 }
  ])('refuses %o before the database', async patch => {
    await expect(run({ ok: false }, patch)).rejects.toBeInstanceOf(BillingInputError);
  });
});
