import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { billingProviders } from '../supabase/functions/_shared/billing-providers';
// @ts-expect-error a script of the beta, without types
import { createSandboxServer } from '../scripts/billing-sandbox.mjs';

const secret = 'sandbox-secret-for-tests-0123456789abcdef';
const invoiceId = '97000000-0000-4000-8000-000000000001';
const env: Record<string, string> = {
  SOTY_ENVIRONMENT: 'beta',
  BILLING_SANDBOX_SECRET: secret,
  WISHLY_SITE_URL: 'http://127.0.0.1:5175'
};
const provider = (code: string) => billingProviders(name => env[name]).get(code)!;

let stop = () => {};
afterEach(() => stop());

/** The stand-in's page as the functions open it, and the events it sends as they read them. */
async function open(code = 'sandbox') {
  const events: unknown[] = [];
  const late: (() => void)[] = [];
  const fetcher = vi.fn(async (url: string, init: RequestInit) => {
    const raw = new TextEncoder().encode(String(init.body));
    expect(url).toBe(`http://hooks.test/${code}`);
    events.push(await provider(code).readEvent(raw, new Headers(init.headers), Date.now()));
    return Response.json({ ok: true, outcome: 'paid' });
  });
  const server = createSandboxServer({
    secret,
    webhook: 'http://hooks.test',
    fetcher,
    later: (run: () => void) => late.push(run)
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  stop = () => server.close();
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const checkout = await provider(code).openCheckout({ invoiceId, kind: 'plan', dueCents: 6901 });
  const url = checkout.url.replace('http://127.0.0.1:5199', origin);
  const press = (action: string, from = origin) =>
    fetch(url, {
      method: 'POST',
      redirect: 'manual',
      headers: { origin: from, 'content-type': 'application/x-www-form-urlencoded' },
      body: `action=${action}`
    });
  return { events, late, press, url };
}

describe('the stand-in payment page', () => {
  it.each(['sandbox', 'sandbox_crypto'])('%s: pays and takes the person back', async code => {
    const { events, press, url } = await open(code);
    expect(await (await fetch(url)).text()).toContain('$69.01');
    const reply = await press('pay');
    expect(reply.status).toBe(303);
    expect(reply.headers.get('location')).toBe(
      `http://127.0.0.1:5175/billing?invoice=${invoiceId}`
    );
    expect(events).toMatchObject([{ kind: 'paid', invoiceId, amountCents: 6901, currency: 'USD' }]);
  });

  it('half, then the rest: one payment that grew', async () => {
    const { events, press } = await open();
    await press('less');
    await press('pay');
    const [half, whole] = events as { paymentId: string; eventId: string; amountCents: number }[];
    expect([half!.amountCents, whole!.amountCents]).toEqual([3451, 6901]);
    expect(whole!.paymentId).toBe(half!.paymentId);
    expect(whole!.eventId).not.toBe(half!.eventId);
  });

  it('repeats the same event and returns the same payment', async () => {
    const { events, press } = await open();
    await press('pay');
    await press('repeat');
    await press('refund');
    const [paid, again, back] = events as { paymentId: string; eventId: string; kind: string }[];
    expect(again).toEqual(paid);
    expect(back).toMatchObject({ kind: 'refunded', paymentId: paid!.paymentId, amountCents: null });
  });

  it('a late signal comes after the person is back', async () => {
    const { events, late, press } = await open();
    expect((await press('late')).status).toBe(303);
    expect(events).toEqual([]);
    late[0]!();
    await vi.waitFor(() => expect(events).toMatchObject([{ kind: 'paid', amountCents: 6901 }]));
  });

  it('answers only itself, and only for an invoice of this computer', async () => {
    const { events, press, url } = await open();
    expect((await press('pay', 'https://evil.test')).status).toBe(403);
    expect((await press('toString')).status).toBe(400);
    expect((await fetch(url.replace(/back=[^&]*/, 'back=https://evil.test'))).status).toBe(404);
    expect((await fetch(url.replace('cents=6901', 'cents=-1'))).status).toBe(404);
    expect(events).toEqual([]);
  });
});
