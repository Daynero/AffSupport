import { money } from '../billing/format';
import type { Language } from '../i18n';
import type { MyReferrals } from '../api/referrals';

/** The server sends dollars; the screen counts in cents, so a number that runs stays whole. */
export const toCents = (dollars: number) => Math.round(dollars * 100);

const signed = (cents: number, text: string) => (cents < 0 ? `−${text}` : text);

/** «$43,40», «$61»: cents only where there are any. */
export const usd = (language: Language, cents: number) =>
  signed(cents, money(language, Math.abs(cents)));

/** «$61,00», «$0»: sums that stand in a column. */
export function usdExact(language: Language, cents: number): string {
  if (cents === 0) return money(language, 0);
  const text = new Intl.NumberFormat(language === 'uk' ? 'uk-UA' : 'en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  }).format(Math.abs(cents) / 100);
  return signed(cents, `$${text}`);
}

/** Past this the day alone would be read as one of this year. */
const NEAR_MS = 330 * 24 * 60 * 60 * 1000;

/** «23.01», from a day or a moment. */
export function dayText(language: Language, value: string): string {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const date = day ? new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3])) : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const far = Math.abs(Date.now() - date.getTime()) > NEAR_MS;
  return new Intl.DateTimeFormat(language === 'uk' ? 'uk-UA' : 'en-US', {
    day: language === 'uk' ? '2-digit' : 'numeric',
    month: language === 'uk' ? '2-digit' : 'short',
    ...(far ? { year: language === 'uk' ? ('2-digit' as const) : ('numeric' as const) } : {})
  }).format(date);
}

/** «TVq7xK…a6Qn». */
export const shortWallet = (wallet: string) => `${wallet.slice(0, 6)}…${wallet.slice(-4)}`;
export const shortHash = (hash: string) => `${hash.slice(0, 4)}…${hash.slice(-4)}`;

export const inviteLink = (origin: string, code: string) =>
  `${origin}/?ref=${encodeURIComponent(code)}`;

/** The code a partner shows to everybody, else the person's own. */
export const mainCode = (data: MyReferrals) => data.partner?.publicCode ?? data.code;
