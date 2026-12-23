/**
 * What a payment provider is to Soty (099).
 *
 * The core (20270211200000_billing_functions.sql) knows no provider. An adapter does two things:
 * opens the provider's payment page for an invoice, and turns a signed webhook into one of the
 * core's words. It never decides what an invoice costs or what a payment gives.
 */

/** The core's words; `service_billing_apply_event` accepts no other. */
export const BILLING_EVENT_KINDS = [
  'pending',
  'paid',
  'failed',
  'refunded',
  'disputed',
  'restored'
] as const;
export type BillingEventKind = (typeof BILLING_EVENT_KINDS)[number];

export interface BillingEvent {
  /** The provider's own id of this event: the same id is processed once. */
  eventId: string;
  kind: BillingEventKind;
  invoiceId: string;
  /** The provider's id of the payment; null only while there is no payment yet. */
  paymentId: string | null;
  /** 'paid': the payment so far. 'refunded', 'disputed': returned so far, null = all of it. */
  amountCents: number | null;
  currency: string | null;
  occurredAt: string | null;
}

export interface BillingCheckout {
  ref: string;
  url: string;
}

export interface BillingCheckoutInput {
  /** Also the idempotency key: the same invoice asked for twice is one page. */
  invoiceId: string;
  dueCents: number;
  expiresAt: string;
}

export interface BillingProvider {
  code: string;
  openCheckout: (input: BillingCheckoutInput) => Promise<BillingCheckout>;
  /**
   * Verifies the signature over the raw bytes first, then reads them. Null: a genuine event the
   * core has no use for. Throws `BillingWebhookError` for everything else.
   */
  readEvent: (
    raw: Uint8Array<ArrayBuffer>,
    headers: Headers,
    nowMs: number
  ) => Promise<BillingEvent | null>;
}

export class BillingWebhookError extends Error {
  constructor(readonly reason: 'SIGNATURE' | 'BODY') {
    super(reason);
    this.name = 'BillingWebhookError';
  }
}

/** A signature older (or newer) than this is refused, so a captured request cannot be kept. */
export const SIGNATURE_TOLERANCE_MS = 5 * 60_000;
const MIN_SECRET_LENGTH = 32;
/** More than a rotation needs; a header with a thousand candidates is not one of ours. */
const MAX_SIGNATURES = 5;

const encoder = new TextEncoder();

function hmacKey(secret: string, usage: 'sign' | 'verify') {
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    [usage]
  );
}

function signedBytes(seconds: string, raw: Uint8Array): Uint8Array<ArrayBuffer> {
  const prefix = encoder.encode(`${seconds}:`);
  const bytes = new Uint8Array(prefix.byteLength + raw.byteLength);
  bytes.set(prefix);
  bytes.set(raw, prefix.byteLength);
  return bytes;
}

const toHex = (bytes: ArrayBuffer) =>
  [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, '0')).join('');

function fromHex(value: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[0-9a-f]{64}$/i.test(value)) return null;
  return Uint8Array.from({ length: 32 }, (_, index) =>
    Number.parseInt(value.slice(index * 2, index * 2 + 2), 16)
  );
}

export async function sha256Hex(raw: Uint8Array<ArrayBuffer>): Promise<string> {
  return toHex(await crypto.subtle.digest('SHA-256', raw));
}

/** `ts=<unix seconds>;h1=<hex>`: HMAC-SHA256 of `<ts>:<raw body>`. */
export async function signWebhook(secret: string, raw: Uint8Array, nowMs: number): Promise<string> {
  const seconds = String(Math.floor(nowMs / 1000));
  const mac = await crypto.subtle.sign(
    'HMAC',
    await hmacKey(secret, 'sign'),
    signedBytes(seconds, raw)
  );
  return `ts=${seconds};h1=${toHex(mac)}`;
}

/**
 * True only for a fresh header with at least one matching signature. Several `h1` stand in it
 * while the provider changes the secret. `crypto.subtle.verify` compares in constant time.
 */
export async function verifyWebhook(
  secret: string | undefined,
  header: string | null,
  raw: Uint8Array,
  nowMs: number
): Promise<boolean> {
  if (!secret || secret.length < MIN_SECRET_LENGTH || !header || header.length > 1000) return false;
  const stamps: string[] = [];
  const signatures: string[] = [];
  for (const part of header.split(';')) {
    const at = part.indexOf('=');
    const name = part.slice(0, at).trim();
    const value = part.slice(at + 1).trim();
    if (name === 'ts') stamps.push(value);
    else if (name === 'h1') signatures.push(value);
  }
  const seconds = stamps[0];
  if (stamps.length !== 1 || !seconds || !/^\d{1,12}$/.test(seconds)) return false;
  if (signatures.length === 0 || signatures.length > MAX_SIGNATURES) return false;
  if (Math.abs(nowMs - Number(seconds) * 1000) > SIGNATURE_TOLERANCE_MS) return false;
  const key = await hmacKey(secret, 'verify');
  const bytes = signedBytes(seconds, raw);
  for (const signature of signatures) {
    const mac = fromHex(signature);
    if (mac && (await crypto.subtle.verify('HMAC', key, mac, bytes))) return true;
  }
  return false;
}

// -------------------------------------------------------------------------------------------------
// The stand-in. It moves no money; it exists so the whole path can be walked before a provider is
// chosen, through the same signature check a real one goes through.

/** The stand-ins: one for each way to pay. */
export const SANDBOX_CODES = ['sandbox', 'sandbox_crypto'] as const;
export const SANDBOX_SIGNATURE_HEADER = 'x-soty-sandbox-signature';

export interface SandboxOptions {
  code?: (typeof SANDBOX_CODES)[number];
  secret: string;
  siteUrl: string;
}

const isText = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max;

function readSandboxBody(raw: Uint8Array): BillingEvent {
  let body: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
    body = parsed as Record<string, unknown>;
  } catch {
    throw new BillingWebhookError('BODY');
  }
  const { id, type, invoiceId, paymentId, amountCents, currency, occurredAt } = body;
  const kind = BILLING_EVENT_KINDS.find(value => value === type);
  if (
    !kind ||
    !isText(id, 200) ||
    !isText(invoiceId, 36) ||
    !UUID.test(invoiceId) ||
    !(paymentId == null || isText(paymentId, 200)) ||
    !(amountCents == null || (Number.isSafeInteger(amountCents) && Number(amountCents) >= 0)) ||
    !(currency == null || isText(currency, 8)) ||
    !(occurredAt == null || (isText(occurredAt, 40) && Number.isFinite(Date.parse(occurredAt))))
  ) {
    throw new BillingWebhookError('BODY');
  }
  return {
    eventId: id,
    kind,
    invoiceId,
    paymentId: paymentId ?? null,
    amountCents: (amountCents as number | null | undefined) ?? null,
    currency: currency ?? null,
    occurredAt: occurredAt ? new Date(occurredAt).toISOString() : null
  };
}

export function sandboxProvider({
  code = 'sandbox',
  secret,
  siteUrl
}: SandboxOptions): BillingProvider {
  return {
    code,
    openCheckout: input => {
      const url = new URL(siteUrl);
      url.searchParams.set('billing-sandbox', input.invoiceId);
      return Promise.resolve({ ref: `${code}-${input.invoiceId}`, url: url.toString() });
    },
    readEvent: async (raw, headers, nowMs) => {
      if (!(await verifyWebhook(secret, headers.get(SANDBOX_SIGNATURE_HEADER), raw, nowMs)))
        throw new BillingWebhookError('SIGNATURE');
      return readSandboxBody(raw);
    }
  };
}

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The adapters this environment may use. The stand-in stands behind two locks: this one (beta and
 * a secret of its own) and its switch in the database. Real providers are added here.
 */
export function billingProviders(
  env: (name: string) => string | undefined
): ReadonlyMap<string, BillingProvider> {
  const providers = new Map<string, BillingProvider>();
  const secret = env('BILLING_SANDBOX_SECRET');
  if (env('SOTY_ENVIRONMENT') === 'beta' && secret && secret.length >= MIN_SECRET_LENGTH) {
    for (const code of SANDBOX_CODES)
      providers.set(
        code,
        sandboxProvider({
          code,
          secret,
          siteUrl: env('WISHLY_SITE_URL') ?? 'http://127.0.0.1:5175'
        })
      );
  }
  return providers;
}
