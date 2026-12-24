import { emailLetterHtml, safePlainText, type EmailMessage } from '../_shared/email.ts';
import { formatNoticeDate, safeEmail, teamLink } from '../tariff-notices/templates.ts';

/**
 * The referral messages (099): a payout request to support and to the person who asked, and bonus
 * cells when they are given, 14 days and 3 days before their last day.
 */

export const REFERRAL_NOTICE_KINDS = [
  'request_support',
  'request_letter',
  'cells_given',
  'cells_14',
  'cells_3'
] as const;
export type ReferralNoticeKind = (typeof REFERRAL_NOTICE_KINDS)[number];

interface Recipient {
  recipientEmail: string;
  recipientName: string | null;
  locale: 'uk' | 'en';
}
interface Payout {
  number: number;
  amountUsd: number;
  feeUsd: number;
}

/** One row of `service_claim_referral_notices`, after parsing. */
export type ReferralNotice = { id: string } & (
  | ({ kind: 'request_support'; wallet: string } & Payout)
  | ({ kind: 'request_letter' } & Payout & Recipient)
  | ({ kind: 'cells_given' | 'cells_14' | 'cells_3'; cells: number; expiresOn: string } & Recipient)
);
export type ReferralLetter = Exclude<ReferralNotice, { kind: 'request_support' }>;

export interface ReferralNoticeContext {
  /** `WISHLY_SITE_URL`. */
  siteUrl: string;
  /** Epoch milliseconds; decides whether a date needs its year. */
  now: number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A page of the site, on the same terms as the tariff letters' links. */
export function siteLink(siteUrl: string, path: '/admin' | '/account'): string {
  return new URL(path, teamLink(siteUrl)).href;
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function line(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  return safePlainText(value).slice(0, max).trim() || null;
}

function amount(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null;
}

/** The notice id alone, so a row that fails to parse can still be finished. */
export function noticeId(row: unknown): string | null {
  const id = record(row)?.id;
  return typeof id === 'string' && UUID.test(id) ? id : null;
}

/** A claimed row, or null when it cannot make a correct message. */
export function parseReferralNotice(row: unknown): ReferralNotice | null {
  const value = record(row);
  const id = noticeId(row);
  if (!value || !id) return null;
  const kind = REFERRAL_NOTICE_KINDS.find(known => known === value.kind);
  if (!kind) return null;

  const number = count(value.number);
  const amountUsd = amount(value.amountUsd);
  const feeUsd = amount(value.feeUsd);
  const payout =
    number !== null && amountUsd !== null && feeUsd !== null && feeUsd <= amountUsd
      ? { number, amountUsd, feeUsd }
      : null;

  if (kind === 'request_support') {
    const wallet = line(value.wallet, 100);
    return payout && wallet ? { id, kind, ...payout, wallet } : null;
  }

  const recipientEmail = safeEmail(value.recipientEmail);
  if (!recipientEmail) return null;
  const recipient: Recipient = {
    recipientEmail,
    recipientName: line(value.recipientName, 120),
    locale: value.locale === 'en' ? 'en' : 'uk'
  };
  if (kind === 'request_letter') return payout ? { id, kind, ...payout, ...recipient } : null;

  const cells = count(value.cells);
  const expiresOn =
    typeof value.expiresOn === 'string' && DAY.test(value.expiresOn) ? value.expiresOn : null;
  // The formatter answers nothing for a day that is not in the calendar.
  if (cells === null || !expiresOn || !formatNoticeDate(expiresOn, 'uk', 0)) return null;
  return { id, kind, cells, expiresOn, ...recipient };
}

function money(value: number): string {
  const cents = Math.round(value * 100);
  return `$${cents % 100 === 0 ? String(cents / 100) : (cents / 100).toFixed(2)}`;
}

/** The Telegram message to support. It carries the wallet: never log it. */
export function buildSupportMessage(
  notice: Extract<ReferralNotice, { kind: 'request_support' }>,
  siteUrl: string
): string {
  return [
    `Заявка на виплату № ${notice.number}`,
    `Сума: ${money(notice.amountUsd)}`,
    `Комісія: ${money(notice.feeUsd)}`,
    `До переказу: ${money(notice.amountUsd - notice.feeUsd)}`,
    `Гаманець USDT TRC-20: ${notice.wallet}`,
    // The money may have been refunded since: only the panel knows what the account covers now.
    `Перед переказом звірте заявку в адмінці: ${siteLink(siteUrl, '/admin')}`
  ].join('\n');
}

/** «21 бонусна чарунка», «3 бонусні чарунки», «5 бонусних чарунок». */
function bonusCellsUk(cells: number): { phrase: string; one: boolean; given: string } {
  const category = new Intl.PluralRules('uk').select(cells);
  if (category === 'one') {
    return { phrase: `${cells} бонусна чарунка`, one: true, given: `${cells} бонусну чарунку` };
  }
  const phrase = `${cells} ${category === 'few' ? 'бонусні чарунки' : 'бонусних чарунок'}`;
  return { phrase, one: false, given: phrase };
}

/** A Ukrainian date with its year already ends in a full stop. */
function endSentence(value: string): string {
  return value.endsWith('.') ? value : `${value}.`;
}

function copyFor(notice: ReferralLetter, now: number): { subject: string; paragraphs: string[] } {
  const uk = notice.locale === 'uk';

  if (notice.kind === 'request_letter') {
    const sum = money(notice.amountUsd);
    const fee = money(notice.feeUsd);
    const net = money(notice.amountUsd - notice.feeUsd);
    return uk
      ? {
          subject: `Заявку № ${notice.number} прийнято`,
          paragraphs: [
            `Заявку № ${notice.number} прийнято.`,
            `Сума: ${sum}. Орієнтовна комісія: ${fee}. Отримаєте ≈ ${net}.`,
            'Хеш переказу з’явиться в кабінеті.'
          ]
        }
      : {
          subject: `Request No. ${notice.number} received`,
          paragraphs: [
            `We received your payout request No. ${notice.number}.`,
            `Amount: ${sum}. Estimated fee: ${fee}. You will get ≈ ${net}.`,
            'The transfer hash will appear in your account.'
          ]
        };
  }

  const date = formatNoticeDate(notice.expiresOn, notice.locale, now);
  const given = notice.kind === 'cells_given';
  if (uk) {
    const cells = bonusCellsUk(notice.cells);
    const text = given
      ? `Вам нараховано ${cells.given}, ${cells.one ? 'діє' : 'діють'} до ${date}`
      : `${cells.phrase} ${cells.one ? 'згорить' : 'згорять'} після ${date}`;
    return { subject: text.replace(/\.$/u, ''), paragraphs: [endSentence(text)] };
  }
  const cells = `${notice.cells} bonus ${notice.cells === 1 ? 'cell' : 'cells'}`;
  const text = given
    ? `You got ${cells}, valid through ${date}`
    : `${cells} will expire after ${date}`;
  return { subject: text, paragraphs: [`${text}.`] };
}

/** The letter to the person. Throws only when `siteUrl` cannot be linked to. */
export function buildReferralEmail(
  notice: ReferralLetter,
  context: ReferralNoticeContext
): EmailMessage {
  const uk = notice.locale === 'uk';
  const link = siteLink(context.siteUrl, '/account');
  const { subject, paragraphs } = copyFor(notice, context.now);
  const greeting = notice.recipientName
    ? uk
      ? `Вітаємо, ${notice.recipientName}!`
      : `Hi ${notice.recipientName},`
    : uk
      ? 'Вітаємо!'
      : 'Hi,';
  const action = uk ? 'Відкрити кабінет' : 'Open your account';
  return {
    subject,
    text: [greeting, '', ...paragraphs, '', `${action}: ${link}`].join('\n'),
    html: emailLetterHtml({ lang: notice.locale, greeting, paragraphs, link, action })
  };
}
