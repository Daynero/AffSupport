// UI-side helpers over the store's selectors (CONTRACT.md §5). The store owns
// every derived fact; this file only adds labels, money formatting and the
// few display facts the panels need (life, warranty), and binds `sel` once at
// boot so other modules can `import * as M`.

import { daysBetween, today } from './dom.js';

export let sel = null;
export let REASON_LABEL = {};
export let STATE_LABEL = {};
// Text limits as the store checks them (CONTRACT); the store's own when it
// exports them, so a field's maxlength and the error say one number.
export let LIMITS = { name: 120, socialName: 40, rkName: 64, bmId: 64, note: 1000, runText: 300, markText: 300, order: 300, sellerNote: 20000 };
export function bind(mod) {
  sel = mod.sel;
  if (mod.LIMITS) LIMITS = { ...LIMITS, ...mod.LIMITS };
  const R = mod.MARK_REASONS ?? { ban: 'бан', restricted: 'обмеження', stopped: 'зупинено вручну', other: 'інше' };
  REASON_LABEL = Object.fromEntries(Object.entries(R).map(([k, v]) => [k, v[0].toUpperCase() + v.slice(1)]));
  STATE_LABEL = mod.RK_STATES ?? { running: 'Запущений', free: 'Вільний', disabled: 'Вимкнений', inactive: 'Неактивний', archived: 'В архіві' };
}
export const REASONS = () => Object.entries(REASON_LABEL);
export const reasonLabel = (code) => REASON_LABEL[code] ?? '';
export const CURRENCIES = ['USD', 'EUR', 'UAH'];
export const MARKERS = [
  ['green', 'Зелений'],
  ['blue', 'Синій'],
  ['purple', 'Фіолетовий'],
  ['yellow', 'Жовтий'],
  ['orange', 'Помаранчевий'],
  ['red', 'Червоний'],
  ['grey', 'Сірий'],
];

// ---- money: the store keeps integer cents; people type units
export function toCents(text) {
  const t = String(text ?? '').trim().replace(/\s/g, '').replace(',', '.');
  if (t === '') return null;
  const v = Number(t);
  if (!Number.isFinite(v) || v < 0) return NaN;
  return Math.round(v * 100);
}
// money in a field always shows two decimals: «120,50», «120,00»
export const fromCents = (c) => (c == null ? '' : (Math.round(c) / 100).toFixed(2).replace('.', ','));
// what is wrong with a typed amount, or null; one wording for every field
export function moneyIssue(text, what) {
  const raw = String(text ?? '').trim().replace(/\s/g, '').replace(',', '.');
  if (Number.isNaN(toCents(raw))) return `${what} — число, не менше нуля.`;
  if (/\.\d{3,}$/.test(raw)) return `${what} — до двох знаків після коми.`;
  return null;
}
const SYM = { USD: '$', EUR: '€', UAH: '₴' };
export function money(cents, cur = 'USD', compact = false) {
  if (cents == null || Number.isNaN(cents)) return '—';
  const v = cents / 100;
  const s = SYM[cur];
  if (compact && Math.abs(v) >= 1000) return `${s ?? ''}${(v / 1000).toFixed(1).replace('.0', '')}k${s ? '' : ` ${cur}`}`;
  const body = v.toLocaleString('uk-UA', { maximumFractionDigits: Number.isInteger(v) ? 0 : 2, minimumFractionDigits: Number.isInteger(v) ? 0 : 2 });
  return s ? `${s}${body}` : `${body} ${cur}`;
}

// ---- small lookups
export const kindName = { social: 'Соц', bm: 'БМ', rk: 'РК' };
export const objOf = (s, kind, id) => (kind === 'social' ? sel.social(s, id) : kind === 'bm' ? sel.bm(s, id) : sel.rk(s, id));
// A BM is known by its ID; the name is optional (owner, 09.12). Store
// selectors when present (CONTRACT v1.4), the same rule otherwise.
const tail = (id) => (id && id.length > 4 ? `…${id.slice(-3)}` : id || '');
/** Name, else the full ID — panel, table, forms. */
export const bmLabel = (bm) => (!bm ? '' : sel.bmLabel ? sel.bmLabel(bm) : bm.name || bm.externalId || '');
/** Name, else the short ID «…310721» — toasts, map, crumbs. */
export const bmShort = (bm) => (!bm ? '' : sel.bmShort ? sel.bmShort(bm) : bm.name || tail(bm.externalId));
/** «БМ …310721» / «БМ Альфа»: a name that already says «БМ» is kept as is. */
export const bmSay = (bm) => {
  if (sel.bmTitle && bm) return sel.bmTitle(bm);
  const t = bmShort(bm);
  return bm?.name && /^(БМ|BM)(\s|$)/i.test(bm.name) ? t : `БМ ${t}`;
};
export const isSelfie = (s, socialId) => sel.social(s, socialId)?.accessState === 'selfie';
export const bmArchived = (s, bm) => !!sel.social(s, bm.displaySocialId)?.archivedAt;

export function matchesQuery(s, rk, q) {
  if (!q) return true;
  const bm = rk.bmId ? sel.bm(s, rk.bmId) : null;
  const soc = sel.social(s, rk.socialId);
  const hay = [rk.name, rk.externalId, bm?.name, bm?.externalId, soc?.name, ...(rk.tags || []), rk.note].filter(Boolean).join(' ').toLowerCase();
  return hay.includes(q.toLowerCase());
}

const dayOf = (iso) => (iso ? String(iso).slice(0, 10) : null);
function firstBan(s, rkId) {
  let best = null;
  for (const e of s.markEvents) if (e.rkId === rkId && e.to === 'disabled' && e.reason === 'ban' && (!best || e.at < best)) best = e.at;
  return dayOf(best);
}

// Life (FR-026): own purchase date, else creation («приблизно»); ends at the
// first «disabled · ban», else archive, else today.
export function lifeOf(s, rk) {
  // the store's own (CONTRACT v1.9), so the map and the panel say the same
  if (sel.lifeOf) return sel.lifeOf(s, rk.id);
  const p = sel.purchaseShare(s, 'rk', rk.id)?.purchase;
  const start = p?.purchasedOn || dayOf(rk.createdAt);
  const ban = firstBan(s, rk.id);
  const end = ban || dayOf(rk.archivedAt) || today();
  return { start, end, days: Math.max(0, daysBetween(start, end)), banned: !!ban, approx: !p?.purchasedOn };
}

// Warranty of an RK's own purchase (inclusive boundary, as analytics.js).
export function warrantyOf(s, rk) {
  if (sel.warrantyOf) return sel.warrantyOf(s, rk.id);
  const sh = sel.purchaseShare(s, 'rk', rk.id);
  const p = sh?.purchase;
  if (!p || p.warrantyDays == null || !p.purchasedOn) return null;
  const ban = firstBan(s, rk.id);
  const banDay = ban ? daysBetween(p.purchasedOn, ban) : null;
  return { days: p.warrantyDays, left: p.warrantyDays - daysBetween(p.purchasedOn, today()), banDay, claim: banDay != null && banDay <= p.warrantyDays, purchase: p, shareCents: sh.shareCents };
}
