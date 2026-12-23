/**
 * What a payment provider is to Soty (099).
 *
 * The core (20270225200000_billing_functions.sql) knows no provider. An adapter does two things:
 * opens the provider's payment page for an invoice, and turns a signed webhook into one of the
 * core's words. It never decides what an invoice costs or what a payment gives.
 */

import { readBoundedBody } from './http-body.ts';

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
  /** Null: real money that names no invoice of ours. It is recorded and waits for a person. */
  invoiceId: string | null;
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
  invoiceId: string;
  /** What is bought, for the words on the provider's page. */
  kind: string;
  dueCents: number;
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

/**
 * `SIGNATURE`, `BODY`: a repeat of the same request changes nothing. `UNAVAILABLE` (the provider did
 * not answer a question the event needs) and `NOT_CONFIGURED` (its keys are not here): it does.
 */
export class BillingWebhookError extends Error {
  constructor(readonly reason: 'SIGNATURE' | 'BODY' | 'UNAVAILABLE' | 'NOT_CONFIGURED') {
    super(reason);
    this.name = 'BillingWebhookError';
  }
}

/** The page to pay on could not be opened. The reason is for the log; a person sees «try again». */
export class BillingCheckoutError extends Error {
  constructor(readonly reason: 'NOT_CONFIGURED' | 'HTTP' | 'NETWORK' | 'RESPONSE') {
    super(reason);
    this.name = 'BillingCheckoutError';
  }
}

/** A signature older (or newer) than this is refused, so a captured request cannot be kept. */
export const SIGNATURE_TOLERANCE_MS = 5 * 60_000;
export const MIN_SECRET_LENGTH = 32;
/** More than a rotation needs; a header with a thousand candidates is not one of ours. */
const MAX_SIGNATURES = 5;

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const encoder = new TextEncoder();

type Digest = 'SHA-256' | 'SHA-512';

function hmacKey(secret: string, usage: 'sign' | 'verify', hash: Digest) {
  return crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash }, false, [
    usage
  ]);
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

function fromHex(value: string, length: number): Uint8Array<ArrayBuffer> | null {
  if (value.length !== length * 2 || !/^[0-9a-f]+$/i.test(value)) return null;
  return Uint8Array.from({ length }, (_, index) =>
    Number.parseInt(value.slice(index * 2, index * 2 + 2), 16)
  );
}

export async function hmacHex(secret: string, bytes: Uint8Array<ArrayBuffer>, hash: Digest) {
  return toHex(await crypto.subtle.sign('HMAC', await hmacKey(secret, 'sign', hash), bytes));
}

/** `crypto.subtle.verify` compares in constant time. */
export async function hmacMatches(
  secret: string,
  signature: string,
  bytes: Uint8Array<ArrayBuffer>,
  hash: Digest
): Promise<boolean> {
  const mac = fromHex(signature, hash === 'SHA-512' ? 64 : 32);
  return (
    mac !== null &&
    (await crypto.subtle.verify('HMAC', await hmacKey(secret, 'verify', hash), mac, bytes))
  );
}

export async function sha256Hex(raw: Uint8Array<ArrayBuffer>): Promise<string> {
  return toHex(await crypto.subtle.digest('SHA-256', raw));
}

/** `ts=<unix seconds>;h1=<hex>`: HMAC-SHA256 of `<ts>:<raw body>`. */
export async function signWebhook(secret: string, raw: Uint8Array, nowMs: number): Promise<string> {
  const seconds = String(Math.floor(nowMs / 1000));
  return `ts=${seconds};h1=${await hmacHex(secret, signedBytes(seconds, raw), 'SHA-256')}`;
}

/**
 * True only for a fresh header with at least one matching signature. Several `h1` stand in it
 * while the provider changes the secret. This is Paddle's scheme, and the stand-in's.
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
  const bytes = signedBytes(seconds, raw);
  for (const signature of signatures)
    if (await hmacMatches(secret, signature, bytes, 'SHA-256')) return true;
  return false;
}

// -------------------------------------------------------------------------------------------------
// What the adapters share.

export type Fields = Record<string, unknown>;
export const fields = (value: unknown): Fields | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Fields) : null;

export function readJson(raw: Uint8Array): Fields {
  try {
    const parsed = fields(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)));
    if (parsed) return parsed;
  } catch {
    // The same answer as for a body that is not an object.
  }
  throw new BillingWebhookError('BODY');
}

export const readInvoiceId = (value: unknown): string | null =>
  typeof value === 'string' && UUID.test(value) ? value.toLowerCase() : null;

const MAX_REPLY = 512 * 1024;

/** One question to a provider: bounded in time and size, never led to another address. */
export async function askProvider(
  fetcher: typeof fetch,
  url: string,
  init: { method: 'GET' | 'POST'; headers: Record<string, string>; body?: string },
  timeoutMs: number
): Promise<Fields> {
  let response: Response;
  let raw: Uint8Array;
  try {
    response = await fetcher(url, {
      ...init,
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs)
    });
    raw = await readBoundedBody(response.body, MAX_REPLY);
  } catch {
    throw new BillingCheckoutError('NETWORK');
  }
  if (!response.ok) throw new BillingCheckoutError('HTTP');
  try {
    return readJson(raw);
  } catch {
    throw new BillingCheckoutError('RESPONSE');
  }
}

/** What the person reads on the provider's page and in its receipt. */
export function checkoutTitle(kind: string): string {
  if (kind === 'cells') return 'Soty — AI usage pack';
  return kind === 'adjust' ? 'Soty — workspace add-on' : 'Soty — workspace plan';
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
  /** The stand-in's page: `scripts/billing-sandbox.mjs`, a program of its own like a real one. */
  pageUrl: string;
  /** Where the person comes back to. */
  returnUrl: (invoiceId: string) => string;
}

const isText = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max;

function readSandboxBody(raw: Uint8Array): BillingEvent {
  const { id, type, invoiceId, paymentId, amountCents, currency, occurredAt } = readJson(raw);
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
  pageUrl,
  returnUrl
}: SandboxOptions): BillingProvider {
  return {
    code,
    openCheckout: input => {
      const url = new URL(pageUrl);
      url.searchParams.set('provider', code);
      url.searchParams.set('invoice', input.invoiceId);
      url.searchParams.set('cents', String(input.dueCents));
      url.searchParams.set('back', returnUrl(input.invoiceId));
      return Promise.resolve({ ref: `${code}-${input.invoiceId}`, url: url.toString() });
    },
    readEvent: async (raw, headers, nowMs) => {
      if (!(await verifyWebhook(secret, headers.get(SANDBOX_SIGNATURE_HEADER), raw, nowMs)))
        throw new BillingWebhookError('SIGNATURE');
      return readSandboxBody(raw);
    }
  };
}
