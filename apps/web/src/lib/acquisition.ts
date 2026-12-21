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
 * - A promo code in the link is also kept apart, so the field on the showcase can be filled in
 *   after sign-in.
 * - Nothing from `team/**` is imported: a public page may use this file.
 */

export type AcquisitionKind = 'code' | 'ref' | 'src';

export interface AcquisitionMark {
  kind: AcquisitionKind;
  value: string;
}

const MARK_KEY = 'soty.acquisition.mark';
const CODE_KEY = 'soty.acquisition.code';
const SENT_KEY = 'soty.acquisition.sent';

const LABEL = /^[A-Za-z0-9_-]{1,64}$/u;
const PROMO_CODE = /^[A-Z0-9]{4,24}$/u;

/** A label the server will accept, or null. */
export function cleanLabel(raw: string | null | undefined): string | null {
  const value = (raw ?? '').trim();
  return LABEL.test(value) ? value : null;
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
} {
  let mark: AcquisitionMark | null = null;
  let code: string | null = null;
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(search);
  } catch {
    return { mark, code };
  }
  for (const [name, raw] of params) {
    if (name !== 'code' && name !== 'ref' && name !== 'src') continue;
    const value = name === 'code' ? cleanPromoCode(raw) : cleanLabel(raw);
    if (!value) continue;
    if (name === 'code' && code === null) code = value;
    if (mark === null) mark = { kind: name, value };
  }
  return { mark, code };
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
  const { mark, code } = parseAcquisitionMarks(window.location.search);
  if (mark && !read(SENT_KEY) && !storedMark()) write(MARK_KEY, `${mark.kind}:${mark.value}`);
  if (code) write(CODE_KEY, code);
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

/** What to tell the server after the first sign-in: the stored label, else `direct`. */
export function acquisitionToSend(): { kind: AcquisitionKind | 'direct'; value: string } | null {
  if (read(SENT_KEY)) return null;
  const mark = storedMark();
  return mark ?? { kind: 'direct', value: '' };
}

export function markAcquisitionSent(): void {
  write(SENT_KEY, '1');
}
