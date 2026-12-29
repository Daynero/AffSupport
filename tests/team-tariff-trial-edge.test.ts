import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { restoreClock, startClockAt } from './support/clock';
import { createTeamTestDb, type TeamTestDb } from './support/team-db';
import { trialWorld } from './support/team-trial';
import {
  SANDBOX_SIGNATURE_HEADER,
  signWebhook
} from '../supabase/functions/_shared/billing-provider';
import { billingProviders } from '../supabase/functions/_shared/billing-providers';
import { handleBillingWebhook } from '../supabase/functions/billing-webhook/handler';
import { BillingInputError, startPayment } from '../supabase/functions/billing/handler';
import { playTrialEvent } from '../supabase/functions/billing/trial';

/** 101 — the stand-in payment of a trial, from the press to the plan, over the real migrations. */

const NOBODY = '00000000-0000-4000-8000-000000000000';

let db: TeamTestDb;
const { person, space, own, create, tariff, count, value, put, turn, head } = trialWorld(() => db);
const log = vi.fn();
/** As the functions ask: named arguments, an error as a value. */
const rpc = async (name: string, args: Record<string, unknown>) => {
  const list = Object.keys(args)
    .map((key, index) => key + ' => $' + (index + 1))
    .join(', ');
  try {
    const [row] = await db.root<{ r: unknown }>(
      'select public.' + name + '(' + list + ') as r',
      Object.values(args)
    );
    return { data: row!.r, error: null };
  } catch (error) {
    const { code, message } = error as { code?: string; message?: string };
    return { data: null, error: { code, message } };
  }
};
const press = (user: string, invoiceId: string, action: string) =>
  playTrialEvent({ invoiceId, action }, user, { rpc, log });
const status = (invoice: string) =>
  value<string>('(select status from private.billing_invoices where id = $1)', [invoice]);

beforeAll(async () => {
  startClockAt('2026-12-26T10:00:00Z');
  db = await createTeamTestDb();
  await turn(true);
}, 180_000);
afterAll(async () => {
  await db?.close();
  restoreClock();
});

describe('what the head presses', () => {
  const order = async () => {
    const { user, team } = await head();
    const made = await create(user, { team, buyers: 6, helpers: 2 });
    return { user, team, id: made.invoice!.id };
  };

  it('pays: the plan runs, and a second press is the same money', async () => {
    const { user, team, id } = await order();
    expect(await press(user, id, 'pay')).toEqual({ ok: true, outcome: 'paid' });
    expect(await status(id)).toBe('paid');
    const running = await tariff(team);
    expect(running).toMatchObject({ plan_code: 'lead', helper_seats: 2 });
    await press(user, id, 'pay');
    expect(await tariff(team)).toEqual(running);
    expect(await count('private.billing_payments where invoice_id = $1', [id])).toBe(1);
    expect(await count('public.tariff_payments')).toBe(0);
  });

  it('two presses at once are one payment', async () => {
    const { user, id } = await order();
    await Promise.all([press(user, id, 'pay'), press(user, id, 'pay')]);
    expect(await status(id)).toBe('paid');
    expect(await count('private.billing_payments where invoice_id = $1', [id])).toBe(1);
  });

  it('money on its way, then half of it, then all of it, then back', async () => {
    const { user, team, id } = await order();
    await press(user, id, 'pending');
    expect(await status(id)).toBe('processing');
    expect(await tariff(team)).toBeUndefined();
    await press(user, id, 'half');
    expect(await status(id)).toBe('review');
    expect(await tariff(team)).toBeUndefined();
    await press(user, id, 'pay');
    expect(await status(id)).toBe('paid');
    await press(user, id, 'refund');
    expect(await status(id)).toBe('refunded');
  });

  it('a refusal, and the same invoice paid after it', async () => {
    const { user, id } = await order();
    await press(user, id, 'fail');
    expect(await status(id)).toBe('failed');
    await press(user, id, 'pay');
    expect(await status(id)).toBe('paid');
  });
});

describe('what cannot be pressed', () => {
  const denied = { ok: false, code: 'PERMISSION_DENIED' };

  it('somebody else’s invoice, also by another head, and one’s own after the trial', async () => {
    const h = await head();
    const other = await head();
    const made = await create(h.user, { team: h.team, buyers: 6 });
    const id = made.invoice!.id;
    expect(await press(other.user, id, 'pay')).toEqual(denied);
    expect(await press(await person(), id, 'pay')).toEqual(denied);
    expect(await press(h.user, NOBODY, 'pay')).toEqual(denied);
    await put(h.user, false);
    expect(await press(h.user, id, 'pay')).toEqual(denied);
    expect(await status(id)).not.toBe('paid');
  });

  it('a real invoice, even of the person on the trial', async () => {
    const h = await head();
    const [real] = await db.root<{ id: string }>(
      `insert into private.billing_invoices
         (user_id, request_id, kind, cells, price_cents, amount_cents, provider, expires_at)
       values ($1, gen_random_uuid(), 'cells', 100, 150, 150, 'sandbox', now() + interval '1 hour')
       returning id`,
      [h.user]
    );
    expect(await press(h.user, real!.id, 'pay')).toEqual(denied);
    expect(await status(real!.id)).toBe('open');
  });

  it.each([
    null,
    {},
    { action: 'pay' },
    { action: 'paid', invoiceId: NOBODY },
    { action: 'pay', invoiceId: 'x' },
    { action: 'constructor', invoiceId: NOBODY }
  ])('%j, and the database is not asked', async input => {
    const asked = vi.fn();
    await expect(playTrialEvent(input, 'user', { rpc: asked, log })).rejects.toBeInstanceOf(
      BillingInputError
    );
    expect(asked).not.toHaveBeenCalled();
  });

  it('the public webhook of production, which knows no stand-in, with any key', async () => {
    const key = 'x'.repeat(40);
    const env: Record<string, string> = {
      SOTY_ENVIRONMENT: 'production',
      BILLING_SANDBOX_SECRET: key,
      SUPABASE_URL: 'https://api.test'
    };
    const providers = billingProviders(name => env[name]);
    const h = await head();
    const made = await create(h.user, { team: h.team, buyers: 6 });
    const raw = new TextEncoder().encode(
      JSON.stringify({ id: 'e', type: 'paid', invoiceId: made.invoice!.id, amountCents: 1 })
    );
    for (const code of ['sandbox', 'sandbox_crypto']) {
      const reply = await handleBillingWebhook(
        new Request('https://api.test/functions/v1/billing-webhook/' + code, {
          method: 'POST',
          headers: { [SANDBOX_SIGNATURE_HEADER]: await signWebhook(key, raw, Date.now()) },
          body: raw
        }),
        { rpc, log, providers, now: () => Date.now() }
      );
      expect(reply.status).toBe(404);
    }
    expect(await status(made.invoice!.id)).toBe('open');
  });
});

it('says so when the database is away, and never «paid»', async () => {
  const away = { data: null, error: { code: '57P01', message: 'x' } };
  const known = {
    data: { provider: 'sandbox', dueCents: 100, status: 'open', paymentId: null },
    error: null
  };
  const input = { action: 'pay', invoiceId: NOBODY };
  await expect(playTrialEvent(input, 'u', { rpc: async () => away, log })).rejects.toThrow(
    'TRIAL_INVOICE'
  );
  const half = async (name: string) => (name === 'service_billing_trial_invoice' ? known : away);
  await expect(playTrialEvent(input, 'u', { rpc: half, log })).rejects.toThrow('TRIAL_EVENT');
});

it('opens no page of a provider for an order of the trial, not even where there is one', async () => {
  const user = await person();
  const team = await space(user);
  await own(team, user, 'solo', 10);
  await put(user);
  const made = await create(user, { team, buyers: 6 });
  const openCheckout = vi.fn();
  const asked = vi.fn(async () => made);
  const reply = await startPayment(
    {
      requestId: NOBODY,
      teamId: team,
      kind: 'plan',
      plan: 'lead',
      buyers: 6,
      period: 'month',
      expectedCents: 1,
      dueCents: 1,
      seen: 'a'.repeat(32),
      method: 'card'
    },
    user,
    {
      rpc: asked,
      log,
      providers: new Map([['sandbox', { code: 'sandbox', openCheckout, readEvent: vi.fn() }]])
    }
  );
  expect(reply).toMatchObject({ ok: true, invoice: { trial: true, status: 'open' } });
  expect(openCheckout).not.toHaveBeenCalled();
  expect(asked).toHaveBeenCalledTimes(1);
});
