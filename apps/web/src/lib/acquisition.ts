/**
 * Where a person came from (093, W5).
 *
 * A link may carry one label the person brought themselves: `?code=ABCD`, `?ref=name` or
 * `?src=chat-arbitrage-ua`. This module reads the address ONCE, when it is first imported, and
 * keeps what it found in the browser until the first sign-in has told the server. Nothing else
 * is collected: no address on the network, no device, no page the person came from.
 *
 * - The first label wins, both inside one link and across visits (a stored label is not
 *   replaced until it has been sent).
 * - A code in `?ref=` — a friend's or a partner's — is kept apart too, to fill the field of the
 *   order (it counts only with the first payment).
 * - A promo code in the link is also kept apart, so the field on the showcase can be filled in
 *   after sign-in.
 * - Nothing from `team/**` is imported: a public page may use this file.
 */

import { referralUiEnabled } from './referral-flag';

export type AcquisitionKind = 'code' | 'ref' | 'src';

export interface AcquisitionMark {
  kind: AcquisitionKind;
  value: string;
}

const MARK_KEY = 'soty.acquisition.mark';
const CODE_KEY = 'soty.acquisition.code';
const REF_KEY = 'soty.acquisition.ref';
const SENT_KEY = 'soty.acquisition.sent';

const LABEL = /^[A-Za-z0-9_-]{1,64}$/u;
const PROMO_CODE = /^[A-Z0-9]{4,24}$/u;

/** A label the server will accept, or null. */
export function cleanLabel(raw: string | null | undefined): string | null {
  const value = (raw ?? '').trim();
  return LABEL.test(value) ? value : null;
}

/** Every code somebody brings people by: a friend's own one, or a partner's word, also in Ukrainian. */
const REFERRAL_CODE = /^[A-Z0-9АБВГҐДЕЄЖЗИІЇЙКЛМНОПРСТУФХЦЧШЩЬЮЯ]{4,24}$/u;
const PERSONAL_CODE = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/u;

/** A code of the referral program as the server keeps it (upper case, no spaces), or null. */
export function cleanReferralCode(raw: string | null | undefined): string | null {
  const value = (raw ?? '').replace(/\s+/gu, '').toUpperCase();
  return REFERRAL_CODE.test(value) ? value : null;
}

/** The shape the server issues a person's own code in: only such a code doubles the cells. */
export function isPersonalCode(code: string): boolean {
  return PERSONAL_CODE.test(code);
}

/**
 * The label of a `?ref=`. The server takes Latin labels only, and a Ukrainian code can only be a
 * partner's: it is told as `partner`, so the person is not written down as one who came by
 * themselves. The code itself stays here, for the field of the order.
 */
function refLabel(raw: string): string | null {
  const code = cleanReferralCode(raw);
  return cleanLabel(raw) ?? (code && (cleanLabel(code) ?? 'partner'));
}

/** A promo code in the form the server stores it (upper case), or null. */
export function cleanPromoCode(raw: string | null | undefined): string | null {
  const value = (raw ?? '').trim().toUpperCase();
  return PROMO_CODE.test(value) ? value : null;
}

/** The labels of an address: the first valid one wins, and a code is reported on its own. */
export function parseAcquisitionMarks(search: string): {
  mark: AcquisitionMark | null;
  code: string | null;
  ref: string | null;
} {
  let mark: AcquisitionMark | null = null;
  let code: string | null = null;
  let ref: string | null = null;
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(search);
  } catch {
    return { mark, code, ref };
  }
  for (const [name, raw] of params) {
    if (name !== 'code' && name !== 'ref' && name !== 'src') continue;
    const value =
      name === 'code' ? cleanPromoCode(raw) : name === 'ref' ? refLabel(raw) : cleanLabel(raw);
    if (!value) continue;
    if (name === 'code' && code === null) code = value;
    if (name === 'ref' && ref === null) ref = cleanReferralCode(raw);
    if (mark === null) mark = { kind: name, value };
  }
  return { mark, code, ref };
}

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* a browser without storage simply remembers nothing */
  }
}

function storedMark(): AcquisitionMark | null {
  const raw = read(MARK_KEY);
  if (!raw) return null;
  const [kind, ...rest] = raw.split(':');
  const value = rest.join(':');
  if ((kind === 'code' || kind === 'ref' || kind === 'src') && cleanLabel(value)) {
    return { kind, value };
  }
  return null;
}

/** Reads the address and remembers what it finds. Runs once, at module load. */
function capture(): void {
  if (typeof window === 'undefined') return;
  const { mark, code, ref } = parseAcquisitionMarks(window.location.search);
  if (mark && !read(SENT_KEY) && !storedMark()) write(MARK_KEY, `${mark.kind}:${mark.value}`);
  if (code) write(CODE_KEY, code);
  if (ref) write(REF_KEY, ref);
}
capture();

/** The code a link carried, to fill the field on the showcase. */
export function pendingPromoCode(): string | null {
  return cleanPromoCode(read(CODE_KEY));
}

export function clearPendingPromoCode(): void {
  try {
    window.localStorage.removeItem(CODE_KEY);
  } catch {
    /* nothing to clear */
  }
}

/** The code a link carried in `?ref=`: it fills the field, but is never applied by itself. */
export function pendingReferralCode(): string | null {
  return cleanReferralCode(read(REF_KEY));
}

/** Keeps a code of the referral program for the order: it is entered there and nowhere else. */
export function rememberReferralCode(raw: string): void {
  const value = cleanReferralCode(raw);
  if (value) write(REF_KEY, value);
}

export function clearPendingReferralCode(): void {
  try {
    window.localStorage.removeItem(REF_KEY);
  } catch {
    /* nothing to clear */
  }
}

/** Whatever the field should start with: a promo code first, else a friend's code. */
export function pendingFieldCode(): string | null {
  return pendingPromoCode() ?? (referralUiEnabled() ? pendingReferralCode() : null);
}

/** What to tell the server after the first sign-in: the stored label, else `direct`. */
export function acquisitionToSend(): { kind: AcquisitionKind | 'direct'; value: string } | null {
  if (read(SENT_KEY)) return null;
  const mark = storedMark();
  return mark ?? { kind: 'direct', value: '' };
}

export function markAcquisitionSent(): void {
  write(SENT_KEY, '1');
}

/**
 * A code typed on the sign-in screen, kept the way a code from a link is. A Ukrainian one can only
 * be a partner's, so it waits for the order. A value that is not a code's shape is forgotten, so an
 * emptied field cannot leave an old code behind.
 */
export function rememberPromoCode(raw: string): void {
  const value = cleanPromoCode(raw);
  if (value) return write(CODE_KEY, value);
  clearPendingPromoCode();
  if (cleanReferralCode(raw)) rememberReferralCode(raw);
  else clearPendingReferralCode();
}

const TRIED_KEY = 'soty.promo.tried';
const FLASH_KEY = 'soty.promo.flash';

/** True once for each stored code: the automatic activation after sign-in runs once per code. */
export function claimAutoRedeem(code: string): boolean {
  if (read(TRIED_KEY) === code) return false;
  write(TRIED_KEY, code);
  return true;
}

/** Said on `/billing` when the automatic activation has ended: the person stays with their order. */
export const PROMO_SETTLED = 'soty:promo-settled';

/** What the automatic activation found, for the page it sends the person to. */
export type PromoFlash = 'ok' | 'bound' | { failed: string };

export function leavePromoFlash(flash: PromoFlash): void {
  write(FLASH_KEY, typeof flash === 'string' ? flash : `failed:${flash.failed}`);
}

/**
 * Reads the flash and removes it: the page that shows it shows it once. A success is for the toast
 * (`done`), a refusal for the field on the showcase (`failed`); each takes only its own.
 */
export function takePromoFlash(want: 'done'): 'ok' | 'bound' | null;
export function takePromoFlash(want: 'failed'): { failed: string } | null;
export function takePromoFlash(want: 'done' | 'failed'): PromoFlash | null {
  const raw = read(FLASH_KEY);
  if (!raw) return null;
  const flash: PromoFlash | null =
    raw === 'ok' || raw === 'bound'
      ? raw
      : raw.startsWith('failed:')
        ? { failed: raw.slice(7) }
        : null;
  if (!flash || (typeof flash === 'string') !== (want === 'done')) return null;
  try {
    window.localStorage.removeItem(FLASH_KEY);
  } catch {
    /* nothing to remove */
  }
  return flash;
}
