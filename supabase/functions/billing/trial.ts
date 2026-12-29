import {
  fields as record,
  SANDBOX_CODES,
  SANDBOX_SIGNATURE_HEADER,
  sandboxProvider,
  signWebhook,
  UUID
} from '../_shared/billing-provider.ts';
import { handleBillingWebhook, type WebhookDeps } from '../billing-webhook/handler.ts';
import { BillingInputError } from './handler.ts';

/**
 * Paying without money (101). The head of a team on the trial presses what a provider would have
 * told of, and it comes in the way a provider's word comes: signed, through the same webhook, into
 * the same function of the database.
 *
 * The key lives for one call and leaves this function nowhere, so there is no address and no secret
 * with which anybody else could say «paid». Whose invoice it is, that it is one of the trial and that
 * the trial goes on, the database answers first, and checks again when it takes the event.
 */
export const TRIAL_ACTIONS = ['pay', 'fail', 'pending', 'half', 'refund'] as const;
export type TrialAction = (typeof TRIAL_ACTIONS)[number];

export type TrialDeps = Pick<WebhookDeps, 'rpc' | 'log'> & { now?: () => number };

export async function playTrialEvent(
  input: unknown,
  userId: string,
  { rpc, log, now = () => Date.now() }: TrialDeps
): Promise<Record<string, unknown>> {
  const body = record(input);
  const action = TRIAL_ACTIONS.find(known => known === body?.action);
  if (!action || typeof body?.invoiceId !== 'string' || !UUID.test(body.invoiceId))
    throw new BillingInputError();
  const invoiceId = body.invoiceId.toLowerCase();

  const asked = await rpc('service_billing_trial_invoice', {
    p_user: userId,
    p_invoice: invoiceId
  });
  if (asked.error?.code === '42501') return { ok: false, code: 'PERMISSION_DENIED' };
  const invoice = record(asked.data);
  const code = SANDBOX_CODES.find(known => known === invoice?.provider);
  const due = invoice?.dueCents;
  if (asked.error || !code || !Number.isSafeInteger(due)) throw new Error('TRIAL_INVOICE');

  const [type, amountCents] = {
    pay: ['paid', due],
    half: ['paid', Math.ceil(Number(due) / 2)],
    pending: ['pending', null],
    fail: ['failed', null],
    refund: ['refunded', null]
  }[action];
  const secret = crypto.randomUUID() + crypto.randomUUID();
  const raw = new TextEncoder().encode(
    JSON.stringify({
      id: `trial_${crypto.randomUUID()}`,
      type,
      invoiceId,
      // One payment for an invoice, as a card has it: a second press is the same money.
      paymentId: typeof invoice?.paymentId === 'string' ? invoice.paymentId : `trial_${invoiceId}`,
      amountCents,
      currency: 'USD',
      occurredAt: new Date(now()).toISOString()
    })
  );
  const reply = await handleBillingWebhook(
    new Request(`https://soty.invalid/billing-webhook/${code}`, {
      method: 'POST',
      headers: { [SANDBOX_SIGNATURE_HEADER]: await signWebhook(secret, raw, now()) },
      body: raw
    }),
    {
      rpc,
      log,
      now,
      providers: new Map([
        [
          code,
          sandboxProvider({ code, secret, pageUrl: 'https://soty.invalid/', returnUrl: id => id })
        ]
      ])
    }
  );
  if (reply.status === 403) return { ok: false, code: 'PERMISSION_DENIED' };
  if (!reply.ok) throw new Error('TRIAL_EVENT');
  return { ok: true, outcome: record(await reply.json())?.outcome ?? null };
}
