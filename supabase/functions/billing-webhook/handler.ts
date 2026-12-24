import {
  BillingWebhookError,
  sha256Hex,
  type BillingProvider
} from '../_shared/billing-provider.ts';
import { BodyLimitError, readBoundedBody } from '../_shared/http-body.ts';

/**
 * Where a provider tells of money (099): `POST /billing-webhook/<provider>`.
 *
 * Nothing touches the database before the signature over the raw bytes is right. A 2xx means
 * "recorded, do not repeat"; anything the database could not record answers 5xx, so the provider
 * delivers it again. Repeats are safe: the database processes one event id once.
 */

export interface WebhookRpcError {
  code?: string;
  message?: string;
}
export interface WebhookDeps {
  rpc: (
    name: string,
    args: Record<string, unknown>
  ) => Promise<{ data: unknown; error: WebhookRpcError | null }>;
  providers: ReadonlyMap<string, BillingProvider>;
  now: () => number;
  log: (message: string, detail: Record<string, unknown>) => void;
}

const MAX_BODY = 128 * 1024;
/** 503: the event may be genuine and cannot be read now, so the provider has to repeat it. */
const REFUSED = { SIGNATURE: 401, BODY: 400, UNAVAILABLE: 503, NOT_CONFIGURED: 503 } as const;
const answer = (status: number, body: Record<string, unknown>) =>
  Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

export async function handleBillingWebhook(request: Request, deps: WebhookDeps): Promise<Response> {
  if (request.method !== 'POST') return answer(405, { ok: false });
  const name = new URL(request.url).pathname.split('/').filter(Boolean).at(-1) ?? '';
  const provider = deps.providers.get(name);
  if (!provider) return answer(404, { ok: false });

  let raw;
  try {
    raw = await readBoundedBody(request.body, MAX_BODY);
  } catch (error) {
    return answer(error instanceof BodyLimitError ? 413 : 400, { ok: false });
  }
  let event;
  try {
    event = await provider.readEvent(raw, request.headers, deps.now());
  } catch (error) {
    const reason = error instanceof BillingWebhookError ? error.reason : 'BODY';
    // No address, header or body: only that it happened.
    deps.log('BILLING_WEBHOOK_REFUSED', { provider: provider.code, reason });
    return answer(REFUSED[reason], { ok: false });
  }
  if (!event) return answer(200, { ok: true, outcome: 'ignored' });

  const { data, error } = await deps.rpc('service_billing_apply_event', {
    p_provider: provider.code,
    p_event_id: event.eventId,
    p_kind: event.kind,
    p_invoice: event.invoiceId,
    p_external_id: event.paymentId,
    p_amount_cents: event.amountCents,
    p_currency: event.currency,
    p_occurred_at: event.occurredAt,
    p_payload_sha256: await sha256Hex(raw)
  });
  if (error) {
    deps.log('BILLING_EVENT_NOT_RECORDED', {
      provider: provider.code,
      event: event.eventId,
      kind: event.kind,
      code: error.code ?? null
    });
    // Refused for good (the stand-in is switched off, a sum out of range) or worth a repeat.
    return answer(error.code === '42501' ? 403 : error.code === '22023' ? 422 : 503, { ok: false });
  }
  const outcome = (data as { outcome?: unknown } | null)?.outcome;
  return answer(200, { ok: true, outcome: typeof outcome === 'string' ? outcome : 'noted' });
}
