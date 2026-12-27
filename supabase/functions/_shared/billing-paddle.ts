import {
  askProvider,
  BillingCheckoutError,
  BillingWebhookError,
  checkoutTitle,
  fields,
  readInvoiceId,
  readJson,
  verifyWebhook,
  type BillingEvent,
  type BillingProvider,
  type Fields
} from './billing-provider.ts';

/**
 * Paddle, for cards (099). It sells in its own name and settles the taxes, so a price here already
 * holds them. Paddle has no page of its own: the person pays on a page of ours that loads Paddle.js
 * and reads `_ptxn` from its address.
 *
 * https://developer.paddle.com/api-reference/transactions/create-transaction
 * https://developer.paddle.com/webhooks/about/signature-verification
 */

export interface PaddleOptions {
  sandbox: boolean;
  apiKey: string;
  webhookSecret: string;
  /** Our page for an invoice; Paddle adds `_ptxn` to it. */
  checkoutPage: (invoiceId: string) => string;
  fetcher: typeof fetch;
}

const TRANSACTION = /^txn_[a-z\d]{26}$/;
const CREATE_MS = 10_000;
/** Paddle waits five seconds for the answer to a webhook. */
const READ_MS = 3_000;

const word = (value: unknown, max = 200): string | null =>
  typeof value === 'string' && value.length > 0 && value.length <= max ? value : null;
/** Paddle writes sums as strings of the smallest unit. */
const cents = (value: unknown): number | null =>
  typeof value === 'string' && /^\d{1,9}$/.test(value) ? Number(value) : null;
const instant = (value: unknown): string | null => {
  const at = word(value, 40);
  return at && Number.isFinite(Date.parse(at)) ? new Date(at).toISOString() : null;
};
const need = <T>(value: T | null): T => {
  if (value === null) throw new BillingWebhookError('BODY');
  return value;
};

/** Money returned, and money a dispute holds. A reversed adjustment holds nothing any more. */
const RETURNS = { refunded: ['refund'], disputed: ['chargeback', 'chargeback_warning'] } as const;
const RESTORES = ['chargeback_reverse', 'chargeback_warning_reverse'];

export function paddleProvider(options: PaddleOptions): BillingProvider {
  const api = options.sandbox ? 'https://sandbox-api.paddle.com' : 'https://api.paddle.com';
  const headers = {
    Authorization: `Bearer ${options.apiKey}`,
    'Paddle-Version': '1',
    'Content-Type': 'application/json'
  };

  /** An adjustment names neither our invoice nor the sum so far: both come from its transaction. */
  async function readAdjustment(body: Fields, eventId: string): Promise<BillingEvent | null> {
    const own = need(fields(body.data));
    const action = word(own.action);
    const kind = (['refunded', 'disputed'] as const).find(name =>
      (RETURNS[name] as readonly unknown[]).includes(action)
    );
    const restored = RESTORES.includes(action ?? '');
    if ((!kind && !restored) || own.status !== 'approved') return null;
    const transactionId = need(word(own.transaction_id));
    if (!TRANSACTION.test(transactionId)) throw new BillingWebhookError('BODY');
    const ownId = need(word(own.id));
    const ownCents = need(cents(fields(own.totals)?.total));

    let transaction: Fields | null;
    try {
      const reply = await askProvider(
        options.fetcher,
        `${api}/transactions/${transactionId}?include=adjustments`,
        { method: 'GET', headers },
        READ_MS
      );
      transaction = fields(reply.data);
    } catch {
      transaction = null;
    }
    // Without it nobody can say whose money it was: Paddle tells of it again.
    if (!transaction || transaction.id !== transactionId)
      throw new BillingWebhookError('UNAVAILABLE');

    const event = {
      eventId,
      invoiceId: readInvoiceId(fields(transaction.custom_data)?.invoice_id),
      paymentId: transactionId,
      occurredAt: instant(body.occurred_at)
    };
    if (!kind) return { ...event, kind: 'restored', amountCents: null, currency: null };
    const listed = Array.isArray(transaction.adjustments) ? transaction.adjustments : [];
    // This one may not be in the list yet, or be reversed there already.
    const sums = new Map([[ownId, ownCents]]);
    for (const item of listed.map(fields)) {
      const id = word(item?.id);
      if (!item || !id || !(RETURNS[kind] as readonly unknown[]).includes(item.action)) continue;
      const sum = item.status === 'approved' ? cents(fields(item.totals)?.total) : 0;
      if (sum === null) throw new BillingWebhookError('BODY');
      sums.set(id, sum);
    }
    const total = [...sums.values()].reduce((all, sum) => all + sum, 0);
    // Reversed before this was read: the reversal has an event of its own.
    if (total === 0) return null;
    return {
      ...event,
      kind,
      amountCents: total,
      currency: need(word(own.currency_code, 16))
    };
  }

  return {
    code: 'paddle',
    openCheckout: async input => {
      const name = checkoutTitle(input.kind);
      const page = options.checkoutPage(input.invoiceId);
      const reply = await askProvider(
        options.fetcher,
        `${api}/transactions`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            items: [
              {
                quantity: 1,
                price: {
                  name,
                  description: name,
                  tax_mode: 'internal',
                  unit_price: { amount: String(input.dueCents), currency_code: 'USD' },
                  quantity: { minimum: 1, maximum: 1 },
                  product: { name, tax_category: 'saas' }
                }
              }
            ],
            currency_code: 'USD',
            collection_mode: 'automatic',
            custom_data: { invoice_id: input.invoiceId },
            checkout: { url: page }
          })
        },
        CREATE_MS
      );
      const data = fields(reply.data);
      const ref = word(data?.id);
      const url = word(fields(data?.checkout)?.url, 2000);
      if (!ref || !TRANSACTION.test(ref) || !url || !isOurPage(url, page, ref))
        throw new BillingCheckoutError('RESPONSE');
      return { ref, url };
    },
    readEvent: async (raw, requestHeaders, nowMs) => {
      const signature = requestHeaders.get('paddle-signature');
      if (!(await verifyWebhook(options.webhookSecret, signature, raw, nowMs)))
        throw new BillingWebhookError('SIGNATURE');
      const body = readJson(raw);
      const eventId = need(word(body.event_id));
      const type = need(word(body.event_type));
      if (type === 'adjustment.created' || type === 'adjustment.updated')
        return await readAdjustment(body, eventId);
      const paid = type === 'transaction.paid' || type === 'transaction.completed';
      // A failed attempt is not a failed payment: the same page takes another card.
      if (!paid && type !== 'transaction.canceled') return null;
      const data = need(fields(body.data));
      const paymentId = need(word(data.id));
      if (!TRANSACTION.test(paymentId)) throw new BillingWebhookError('BODY');
      const invoiceId = readInvoiceId(fields(data.custom_data)?.invoice_id);
      const occurredAt = instant(body.occurred_at);
      if (!paid)
        return invoiceId
          ? {
              eventId,
              kind: 'failed',
              invoiceId,
              paymentId,
              amountCents: null,
              currency: null,
              occurredAt
            }
          : null;
      return {
        eventId,
        kind: 'paid',
        invoiceId,
        paymentId,
        // What the person paid, before Paddle's own fee.
        amountCents: need(cents(fields(fields(data.details)?.totals)?.grand_total)),
        currency: need(word(data.currency_code, 16)),
        occurredAt
      };
    }
  };
}

/** The answer has to lead to our page and to this transaction, nowhere else. */
function isOurPage(value: string, page: string, transactionId: string): boolean {
  try {
    const url = new URL(value);
    const ours = new URL(page);
    return (
      url.origin === ours.origin &&
      url.pathname === ours.pathname &&
      url.searchParams.get('_ptxn') === transactionId
    );
  } catch {
    return false;
  }
}
