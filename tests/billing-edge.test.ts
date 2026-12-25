import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  sandboxProvider,
  SANDBOX_SIGNATURE_HEADER,
  signWebhook,
  verifyWebhook,
  type BillingProvider
} from '../supabase/functions/_shared/billing-provider';
import { canonicalJson, receivedCents } from '../supabase/functions/_shared/billing-nowpayments';
import { billingProviders } from '../supabase/functions/_shared/billing-providers';
import { BillingInputError, startPayment } from '../supabase/functions/billing/handler';
import { handleBillingWebhook } from '../supabase/functions/billing-webhook/handler';

const secret = 'sandbox-secret-for-tests-0123456789abcdef';
const now = Date.UTC(2026, 11, 23, 12);
const invoiceId = '97000000-0000-4000-8000-000000000001';
const user = '97000000-0000-4000-8000-000000000002';
const bytes = (value: unknown) =>
  new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value));
const providers = new Map<string, BillingProvider>([
  [
    'sandbox',
    sandboxProvider({
      secret,
      pageUrl: 'http://127.0.0.1:5199/',
      returnUrl: id => `http://127.0.0.1:5175/billing?invoice=${id}`
    })
  ]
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
    dueCents: 1500,
    seen: 'a'.repeat(32),
    teamId: null,
    kind: 'plan',
    plan: 'solo',
    period: 'month',
    method: 'card'
  };
  const open = {
    id: invoiceId,
    kind: 'plan',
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

  it('passes buyers and helpers on by name, as the database counts them', async () => {
    const { rpc } = await run(
      { ok: false },
      { plan: 'lead', buyers: 3, helpers: 2, storageGb: 10 }
    );
    expect(rpc).toHaveBeenCalledWith('service_billing_create', {
      p_user: user,
      p_request: input.requestId,
      p_expected_cents: 2000,
      p_team: null,
      p_kind: 'plan',
      p_plan: 'lead',
      p_buyers: 3,
      p_helpers: 2,
      p_storage_gb: 10,
      p_period: 'month',
      p_cells: null,
      p_use_bonus: false,
      p_method: 'card',
      p_seen: 'a'.repeat(32),
      p_expected_due: 1500,
      p_referral: null
    });
  });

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

  it('hands a friend’s code to the database as it was typed', async () => {
    for (const referral of ['k7mnp4qr', 'Арбітраж 100']) {
      const { rpc } = await run({ ok: false }, { referral });
      expect(rpc).toHaveBeenCalledWith(
        'service_billing_create',
        expect.objectContaining({ p_referral: referral })
      );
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
    { dueCents: null },
    { referral: 'код-з-рискою' },
    { referral: 'К'.repeat(41) },
    { referral: 'три' },
    { referral: 7 },
    { seen: null },
    { seen: 'x' },
    { teamId: 'x' },
    { kind: 'gift' },
    { plan: 'solo; drop' },
    { period: 'week' },
    { buyers: 1.5 },
    { helpers: -1 },
    { storageGb: '10' },
    { cells: 1e12 }
  ])('refuses %o before the database', async patch => {
    await expect(run({ ok: false }, patch)).rejects.toBeInstanceOf(BillingInputError);
  });
});

// ---------------------------------------------------------------------------------------------
// Real providers, without a call to either: the answers are written from their documentation.

const paddleSecret = 'pdl_ntfset_01hv00000000000000000000_test0123456789';
const paddleEnv = {
  SOTY_ENVIRONMENT: 'beta',
  WISHLY_SITE_URL: 'https://beta.test',
  SUPABASE_URL: 'https://api.test',
  PADDLE_ENVIRONMENT: 'sandbox',
  PADDLE_API_KEY: 'pdl_sdbx_key',
  PADDLE_WEBHOOK_SECRET: paddleSecret,
  NOWPAYMENTS_ENVIRONMENT: 'sandbox',
  NOWPAYMENTS_API_KEY: 'np-key',
  NOWPAYMENTS_IPN_SECRET: 'ipn-secret-0123456789'
} as Record<string, string>;
const transactionId = 'txn_01hv8wptq8987qeep44cyrewp9';
const reply =
  (body: unknown, status = 200) =>
  () =>
    Promise.resolve(Response.json(body as Record<string, unknown>, { status }));
const provider = (code: string, fetcher: unknown = vi.fn(), env = paddleEnv) =>
  billingProviders(name => env[name], fetcher as typeof fetch).get(code)!;
const checkout = { invoiceId, kind: 'plan', dueCents: 6950 };

describe('which providers this environment has', () => {
  it('keeps play money in beta and real money out of it', async () => {
    const opens = async (patch: Record<string, string>, code: string) => {
      const fetcher = vi.fn(reply({}));
      await expect(
        provider(code, fetcher, { ...paddleEnv, ...patch }).openCheckout(checkout)
      ).rejects.toBeInstanceOf(Error);
      return fetcher.mock.calls.length === 1;
    };
    for (const [code, name] of [
      ['paddle', 'PADDLE_ENVIRONMENT'],
      ['nowpayments', 'NOWPAYMENTS_ENVIRONMENT']
    ] as const) {
      expect(await opens({}, code)).toBe(true);
      expect(await opens({ [name]: 'live' }, code)).toBe(false);
      expect(await opens({ SOTY_ENVIRONMENT: 'production' }, code)).toBe(false);
      expect(await opens({ SOTY_ENVIRONMENT: '', [name]: 'live' }, code)).toBe(true);
    }
  });

  it('asks a provider without its keys to repeat the event, and opens nothing', async () => {
    for (const code of ['paddle', 'nowpayments']) {
      const away = provider(code, vi.fn(), { SOTY_ENVIRONMENT: 'beta' });
      await expect(away.openCheckout(checkout)).rejects.toMatchObject({
        reason: 'NOT_CONFIGURED'
      });
      const response = await handleBillingWebhook(
        new Request(`https://x.test/functions/v1/billing-webhook/${code}`, {
          method: 'POST',
          body: '{}'
        }),
        { rpc: vi.fn(), providers: new Map([[code, away]]), now: () => now, log: vi.fn() }
      );
      expect(response.status).toBe(503);
    }
  });
});

describe('Paddle', () => {
  const read = async (body: unknown, fetcher: unknown = vi.fn()) => {
    const raw = bytes(body);
    const headers = new Headers({ 'paddle-signature': await signWebhook(paddleSecret, raw, now) });
    return await provider('paddle', fetcher).readEvent(raw, headers, now);
  };
  const transaction = (type: string, data: Record<string, unknown> = {}) => ({
    event_id: 'evt_1',
    event_type: type,
    occurred_at: '2026-12-23T11:59:00.123456Z',
    data: {
      id: transactionId,
      custom_data: { invoice_id: invoiceId },
      currency_code: 'USD',
      details: { totals: { grand_total: '6950', earnings: '6500' } },
      ...data
    }
  });
  const adjustment = (patch: Record<string, unknown> = {}, type = 'adjustment.created') => ({
    event_id: 'evt_2',
    event_type: type,
    occurred_at: '2026-12-24T10:00:00Z',
    data: {
      id: 'adj_1',
      action: 'refund',
      status: 'approved',
      transaction_id: transactionId,
      currency_code: 'USD',
      totals: { total: '1000' },
      ...patch
    }
  });
  const listed = (adjustments: unknown[]) =>
    vi.fn(
      reply({
        data: { id: transactionId, custom_data: { invoice_id: invoiceId }, adjustments }
      })
    );

  it('opens our page with its transaction and nothing else', async () => {
    const url = `https://beta.test/billing?invoice=${invoiceId}&_ptxn=${transactionId}`;
    const fetcher = vi.fn(reply({ data: { id: transactionId, checkout: { url } } }, 201));
    expect(await provider('paddle', fetcher).openCheckout(checkout)).toEqual({
      ref: transactionId,
      url
    });
    const [address, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(address).toBe('https://sandbox-api.paddle.com/transactions');
    expect(init.redirect).toBe('error');
    expect(JSON.parse(init.body as string)).toMatchObject({
      items: [{ quantity: 1, price: { unit_price: { amount: '6950', currency_code: 'USD' } } }],
      custom_data: { invoice_id: invoiceId }
    });
    for (const wrong of [
      `https://evil.test/billing?_ptxn=${transactionId}`,
      `https://beta.test/other?_ptxn=${transactionId}`,
      'https://beta.test/billing?_ptxn=txn_00000000000000000000000000',
      'https://beta.test/billing'
    ])
      await expect(
        provider(
          'paddle',
          reply({ data: { id: transactionId, checkout: { url: wrong } } })
        ).openCheckout(checkout)
      ).rejects.toMatchObject({ reason: 'RESPONSE' });
  });

  it('reads what the person paid, before its own fee', async () => {
    for (const type of ['transaction.paid', 'transaction.completed'])
      expect(await read(transaction(type))).toEqual({
        eventId: 'evt_1',
        kind: 'paid',
        invoiceId,
        paymentId: transactionId,
        amountCents: 6950,
        currency: 'USD',
        occurredAt: '2026-12-23T11:59:00.123Z'
      });
    // Paid by a link somebody made by hand: recorded, and a person looks at it.
    expect(await read(transaction('transaction.paid', { custom_data: null }))).toMatchObject({
      kind: 'paid',
      invoiceId: null
    });
    expect(await read(transaction('transaction.canceled'))).toMatchObject({ kind: 'failed' });
    for (const type of ['transaction.payment_failed', 'transaction.updated', 'customer.created'])
      expect(await read(transaction(type))).toBeNull();
    await expect(
      read(transaction('transaction.paid', { details: { totals: { grand_total: 6950 } } }))
    ).rejects.toMatchObject({ reason: 'BODY' });
  });

  it('adds up every return, this one too when the list has not caught up', async () => {
    const other = { id: 'adj_0', action: 'refund', status: 'approved', totals: { total: '500' } };
    const waits = {
      id: 'adj_9',
      action: 'refund',
      status: 'pending_approval',
      totals: { total: '9' }
    };
    const credit = { id: 'adj_8', action: 'credit', status: 'approved', totals: { total: '7' } };
    expect(await read(adjustment(), listed([other, waits, credit]))).toMatchObject({
      kind: 'refunded',
      invoiceId,
      paymentId: transactionId,
      amountCents: 1500
    });
    expect(
      await read(
        adjustment(),
        listed([other, { ...other, id: 'adj_1', totals: { total: '1000' } }])
      )
    ).toMatchObject({ amountCents: 1500 });
  });

  it('tells a dispute from its end, and waits for a refund to be approved', async () => {
    const dispute = { action: 'chargeback', totals: { total: '6950' } };
    expect(await read(adjustment(dispute), listed([]))).toMatchObject({
      kind: 'disputed',
      amountCents: 6950
    });
    // Already reversed when it was read: the reversal speaks for itself.
    expect(
      await read(adjustment(dispute), listed([{ id: 'adj_1', status: 'reversed', ...dispute }]))
    ).toBeNull();
    expect(await read(adjustment({ action: 'chargeback_reverse' }), listed([]))).toMatchObject({
      kind: 'restored',
      amountCents: null
    });
    for (const status of ['pending_approval', 'rejected'])
      expect(await read(adjustment({ status }))).toBeNull();
    expect(await read(adjustment({ action: 'credit' }))).toBeNull();
  });

  it('asks for a repeat when it cannot be asked whose money it was', async () => {
    for (const fetcher of [
      vi.fn(() => Promise.reject(new Error('down'))),
      vi.fn(reply({ error: {} }, 500)),
      vi.fn(reply({ data: { id: 'txn_00000000000000000000000000' } }))
    ])
      await expect(read(adjustment(), fetcher)).rejects.toMatchObject({ reason: 'UNAVAILABLE' });
  });
});

describe('NOWPayments', () => {
  const sorted = (value: unknown): unknown => canonicalJson(value, false);
  const sign = (value: unknown) =>
    createHmac('sha512', paddleEnv.NOWPAYMENTS_IPN_SECRET!)
      .update(JSON.stringify(value))
      .digest('hex');
  const read = (body: unknown, signature = sign(sorted(body)), fetcher: unknown = vi.fn()) =>
    provider('nowpayments', fetcher).readEvent(
      bytes(body),
      new Headers({ 'x-nowpayments-sig': signature }),
      now
    );
  const payment = {
    payment_id: 5077125051,
    payment_status: 'finished',
    order_id: invoiceId,
    price_amount: 69.5,
    price_currency: 'usd',
    pay_amount: 70,
    actually_paid: 70,
    pay_currency: 'usdttrc20',
    fee: { currency: 'usdttrc20', depositFee: 0.5 }
  };

  it('opens a page of its own only', async () => {
    const url = 'https://nowpayments.io/payment/?iid=4522625843';
    const fetcher = vi.fn(reply({ id: '4522625843', invoice_url: url }));
    expect(await provider('nowpayments', fetcher).openCheckout(checkout)).toEqual({
      ref: '4522625843',
      url
    });
    const [address, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(address).toBe('https://api-sandbox.nowpayments.io/v1/invoice');
    expect(JSON.parse(init.body as string)).toMatchObject({
      price_amount: 69.5,
      order_id: invoiceId,
      ipn_callback_url: 'https://api.test/functions/v1/billing-webhook/nowpayments',
      success_url: `https://beta.test/billing?invoice=${invoiceId}`
    });
    for (const wrong of ['https://nowpayments.io.evil.test/', 'http://nowpayments.io/', 'x'])
      await expect(
        provider('nowpayments', reply({ id: 1, invoice_url: wrong })).openCheckout(checkout)
      ).rejects.toMatchObject({ reason: 'RESPONSE' });
  });

  it('checks the signature over the sorted body, with a list written either way', async () => {
    expect(await read(payment)).toMatchObject({
      kind: 'paid',
      invoiceId,
      paymentId: '5077125051',
      amountCents: 6950,
      currency: 'USD'
    });
    const withList = { ...payment, items: [{ b: 1, a: 2 }] };
    expect(await read(withList)).toMatchObject({ kind: 'paid' });
    expect(await read(withList, sign(canonicalJson(withList, true)))).toMatchObject({
      kind: 'paid'
    });
    for (const signature of ['', 'zz', sign(payment), sign({ ...payment, actually_paid: 1 })])
      await expect(read(payment, signature)).rejects.toMatchObject({ reason: 'SIGNATURE' });
    const deep = `{"deep":${'['.repeat(5000)}${']'.repeat(5000)}}`;
    await expect(read(deep, 'aa')).rejects.toMatchObject({ reason: 'SIGNATURE' });
  });

  it('counts the share of the asked coins that came', () => {
    const came = (actually_paid: unknown) => receivedCents({ ...payment, actually_paid });
    expect(came(35)).toBe(3475);
    // The network's fee is not «less than asked»; more than a percent is.
    expect(came(69.5)).toBe(6950);
    expect(came(69)).toBe(6851);
    expect(came(70.5)).toBe(6950);
    expect(came(140)).toBe(13900);
    for (const nothing of [0, null, -1, 'x']) expect(() => came(nothing)).toThrow();
  });

  it('puts its statuses into the core’s words', async () => {
    const kinds: Record<string, string | null> = {
      waiting: null,
      confirming: 'pending',
      confirmed: 'pending',
      sending: 'pending',
      partially_paid: 'paid',
      failed: 'failed',
      refunded: 'refunded',
      expired: null,
      something_new: null
    };
    for (const [payment_status, kind] of Object.entries(kinds))
      expect((await read({ ...payment, payment_status }))?.kind ?? null).toBe(kind);
  });

  it('is one event for the same body and another for a changed one', async () => {
    const first = await read(payment);
    expect((await read(payment))?.eventId).toBe(first?.eventId);
    expect((await read({ ...payment, actually_paid: 71 }))?.eventId).not.toBe(first?.eventId);
  });

  it('leaves a second transfer to a person, in its coin', async () => {
    const again = {
      ...payment,
      payment_id: 6,
      parent_payment_id: 5077125051,
      order_id: null,
      actually_paid: 1.5
    };
    const fetcher = vi.fn(reply({ order_id: invoiceId }));
    expect(await read(again, undefined, fetcher)).toMatchObject({
      kind: 'paid',
      invoiceId,
      paymentId: '6',
      amountCents: 150,
      currency: 'USDTTRC20'
    });
    await expect(read(again, undefined, vi.fn(reply({}, 500)))).rejects.toMatchObject({
      reason: 'UNAVAILABLE'
    });
  });
});
