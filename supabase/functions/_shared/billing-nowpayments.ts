import {
  askProvider,
  BillingCheckoutError,
  BillingWebhookError,
  checkoutTitle,
  hmacMatches,
  readInvoiceId,
  readJson,
  sha256Hex,
  type BillingProvider,
  type Fields
} from './billing-provider.ts';

/**
 * NOWPayments, for crypto (099). The person picks a coin on its page and sends it to an address.
 *
 * https://documenter.getpostman.com/view/7907941/2s93JusNJt
 */

export interface NowPaymentsOptions {
  sandbox: boolean;
  apiKey: string;
  ipnSecret: string;
  ipnUrl: string;
  returnUrl: (invoiceId: string) => string;
  fetcher: typeof fetch;
}

const CREATE_MS = 10_000;
const READ_MS = 3_000;
const MAX_CENTS = 100_000_000;
const MAX_DEPTH = 12;

const encoder = new TextEncoder();

/**
 * The signed text: the body with the keys of every object sorted. Its own examples disagree about a
 * list inside it — PHP and Python keep a list, Node turns it into an object of indexes — so the
 * signature may stand over either.
 */
export function canonicalJson(value: unknown, listsAsObjects: boolean, depth = 0): unknown {
  if (depth > MAX_DEPTH) throw new BillingWebhookError('SIGNATURE');
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value) && !listsAsObjects)
    return value.map(item => canonicalJson(item, listsAsObjects, depth + 1));
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map(key => [key, canonicalJson((value as Fields)[key], listsAsObjects, depth + 1)])
  );
}

const amount = (value: unknown): number | null => {
  const number = typeof value === 'string' && value !== '' ? Number(value) : value;
  return typeof number === 'number' && Number.isFinite(number) && number > 0 ? number : null;
};
const identifier = (value: unknown): string | null => {
  const id = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value;
  return typeof id === 'string' && /^[\w-]{1,100}$/.test(id) ? id : null;
};
const currencyCode = (value: unknown): string => {
  if (typeof value !== 'string' || !/^[a-z0-9_]{2,16}$/i.test(value))
    throw new BillingWebhookError('BODY');
  return value.toUpperCase();
};

/**
 * What arrived, in cents of the price: the share of the asked coins that came. A cent lost to
 * rounding or to the network's fee is not «less than asked»: within a percent, and a dollar at
 * most, it is the price itself.
 */
export function receivedCents(body: Fields): number {
  const price = amount(body.price_amount);
  const asked = amount(body.pay_amount);
  const came = amount(body.actually_paid);
  if (price === null || asked === null || came === null) throw new BillingWebhookError('BODY');
  const full = Math.round(price * 100);
  const cents = Math.round((price * 100 * came) / asked);
  const received = Math.abs(cents - full) <= Math.min(full / 100, 100) ? full : cents;
  if (received < 1 || received > MAX_CENTS) throw new BillingWebhookError('BODY');
  return received;
}

export function nowPaymentsProvider(options: NowPaymentsOptions): BillingProvider {
  const api = options.sandbox ? 'https://api-sandbox.nowpayments.io' : 'https://api.nowpayments.io';
  const headers = { 'x-api-key': options.apiKey, 'Content-Type': 'application/json' };

  /** A second transfer to the same address may name only the payment it follows. */
  async function invoiceOf(body: Fields, parent: string | null): Promise<string | null> {
    const own = readInvoiceId(body.order_id);
    if (own || !parent) return own;
    try {
      const reply = await askProvider(
        options.fetcher,
        `${api}/v1/payment/${parent}`,
        { method: 'GET', headers },
        READ_MS
      );
      return readInvoiceId(reply.order_id);
    } catch {
      throw new BillingWebhookError('UNAVAILABLE');
    }
  }

  return {
    code: 'nowpayments',
    openCheckout: async input => {
      const back = options.returnUrl(input.invoiceId);
      const reply = await askProvider(
        options.fetcher,
        `${api}/v1/invoice`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            price_amount: input.dueCents / 100,
            price_currency: 'usd',
            order_id: input.invoiceId,
            order_description: checkoutTitle(input.kind),
            ipn_callback_url: options.ipnUrl,
            success_url: back,
            cancel_url: back,
            partially_paid_url: back,
            is_fixed_rate: false,
            is_fee_paid_by_user: false
          })
        },
        CREATE_MS
      );
      const ref = identifier(reply.id);
      if (!ref || typeof reply.invoice_url !== 'string' || !isTheirPage(reply.invoice_url))
        throw new BillingCheckoutError('RESPONSE');
      return { ref, url: reply.invoice_url };
    },
    readEvent: async (raw, requestHeaders) => {
      const signature = requestHeaders.get('x-nowpayments-sig') ?? '';
      // The signature stands over sorted keys, so the body has to be parsed first. Until it is
      // right nothing in the body is read, only put in order.
      let body: Fields;
      let signed = '';
      try {
        body = readJson(raw);
        for (const listsAsObjects of [false, true]) {
          const text = JSON.stringify(canonicalJson(body, listsAsObjects));
          if (!signed && (await matches(options.ipnSecret, signature, text))) signed = text;
        }
      } catch {
        throw new BillingWebhookError('SIGNATURE');
      }
      if (!signed) throw new BillingWebhookError('SIGNATURE');

      const status = body.payment_status;
      const paymentId = identifier(body.payment_id);
      if (typeof status !== 'string' || !paymentId) return null;
      const kind = KINDS.get(status);
      if (!kind) return null;
      const parent = identifier(body.parent_payment_id);
      const invoiceId = await invoiceOf(body, parent);
      // It carries neither an id of its own nor a time: the same body is the same event.
      const digest = await sha256Hex(encoder.encode(signed));
      const event = {
        eventId: `${paymentId}:${status}:${digest.slice(0, 16)}`,
        kind,
        invoiceId,
        paymentId,
        amountCents: null,
        currency: null,
        occurredAt: null
      };
      // The sum of a return is not told: «refunded» is all of it.
      if (kind !== 'paid') return invoiceId ? event : null;
      if (parent) {
        // Sent again to the same address, or in another coin. What it is worth is for a person to
        // say, so it stays in its coin.
        const came = amount(body.actually_paid);
        if (came === null) throw new BillingWebhookError('BODY');
        const hundredths = Math.min(MAX_CENTS, Math.max(1, Math.round(came * 100)));
        return { ...event, amountCents: hundredths, currency: currencyCode(body.pay_currency) };
      }
      return {
        ...event,
        amountCents: receivedCents(body),
        currency: currencyCode(body.price_currency)
      };
    }
  };
}

/** Left out on purpose: `waiting` (no money yet) and `expired` (one address of many timed out). */
const KINDS = new Map<string, 'pending' | 'paid' | 'failed' | 'refunded'>([
  ['confirming', 'pending'],
  ['confirmed', 'pending'],
  ['sending', 'pending'],
  ['partially_paid', 'paid'],
  ['finished', 'paid'],
  ['failed', 'failed'],
  ['refunded', 'refunded']
]);

const matches = (secret: string, signature: string, text: string) =>
  hmacMatches(secret, signature, encoder.encode(text), 'SHA-512');

function isTheirPage(value: string): boolean {
  try {
    const { protocol, hostname } = new URL(value);
    return (
      protocol === 'https:' &&
      (hostname === 'nowpayments.io' || hostname.endsWith('.nowpayments.io'))
    );
  } catch {
    return false;
  }
}
