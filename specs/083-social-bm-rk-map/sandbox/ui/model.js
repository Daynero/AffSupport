// Read-only selectors over a store snapshot. Pure functions: the table, the
// panels and the analytics all read through these, so the three views cannot
// disagree about what a state or a count means.

import { today, daysBetween } from './dom.js';

export const STATE_LABEL = {
  on: 'Запущений',
  free: 'Вільний',
  off: 'Вимкнений',
  idle: 'Неактивний',
  archived: 'В архіві',
};
export const REASONS = [
  ['ban', 'Бан'],
  ['limit', 'Обмеження'],
  ['stopped', 'Зупинено вручну'],
  ['other', 'Інше'],
];
export const reasonLabel = (code) => REASONS.find(([k]) => k === code)?.[1] ?? '';
export const CURRENCIES = ['USD', 'EUR', 'UAH'];

export const byId = (list, id) => list.find((x) => x.id === id);
export const socialOf = (s, id) => byId(s.socials, id);
export const bmOf = (s, id) => byId(s.bms, id);
export const rkOf = (s, id) => byId(s.rks, id);
export const shopOf = (s, id) => byId(s.shops, id);
export const typeOf = (s, id) => byId(s.accountTypes, id);

export const liveSocials = (s, withArchive = false) =>
  s.socials.filter((x) => withArchive || !x.archived).sort((a, b) => a.order - b.order);
export const activeRuns = (s, rkId) => s.runs.filter((r) => r.rkId === rkId && r.active);

// FR-012: archive > off > idle > on > free.
export function stateOf(s, rk) {
  if (rk.archived) return 'archived';
  if (rk.mark === 'off') return 'off';
  if (rk.mark === 'idle') return 'idle';
  return activeRuns(s, rk.id).length ? 'on' : 'free';
}
export const hasConflict = (s, rk) => !rk.archived && rk.mark === 'off' && activeRuns(s, rk.id).length > 0;

export const accessOf = (s, bmId) => s.access.filter((a) => a.bmId === bmId).map((a) => a.socialId);
export const reserveOf = (s, bm) => accessOf(s, bm.id).filter((id) => id !== bm.homeSocialId);
export const isDown = (s, socialId) => socialOf(s, socialId)?.state === 'selfie';

export const rksIn = (s, socialId, bmId, withArchive = false) =>
  s.rks
    .filter((r) => r.socialId === socialId && (r.bmId ?? null) === (bmId ?? null) && (withArchive || !r.archived))
    .sort((a, b) => a.order - b.order);
export const bmsShownIn = (s, socialId) =>
  s.bms.filter((b) => b.homeSocialId === socialId && !b.archived).sort((a, b) => a.order - b.order);
export const bmsSharedInto = (s, socialId) =>
  s.bms.filter((b) => !b.archived && b.homeSocialId !== socialId && accessOf(s, b.id).includes(socialId));
export const allRksOfSocial = (s, socialId, withArchive = false) =>
  s.rks.filter((r) => r.socialId === socialId && (withArchive || !r.archived));
export const allRksOfBm = (s, bmId, withArchive = false) =>
  s.rks.filter((r) => r.bmId === bmId && (withArchive || !r.archived));

export function counts(s, rks) {
  const c = { total: rks.length, on: 0, free: 0, off: 0, idle: 0, archived: 0, conflict: 0 };
  for (const r of rks) {
    c[stateOf(s, r)]++;
    if (hasConflict(s, r)) c.conflict++;
  }
  return c;
}

// Who can reach a BM right now: a social with access that is not on selfie.
export function workingAccess(s, bm) {
  return accessOf(s, bm.id).filter((id) => !isDown(s, id) && !socialOf(s, id)?.archived);
}

// What archiving a social takes with it (US4-8, FR-022).
export function archivePlan(s, socialId) {
  const bms = bmsShownIn(s, socialId);
  const moving = [];
  const lost = [];
  for (const b of bms) {
    const other = reserveOf(s, b).filter((id) => !socialOf(s, id)?.archived);
    if (other.length) moving.push({ bm: b, to: other.find((id) => !isDown(s, id)) ?? other[0] });
    else lost.push(b);
  }
  const rks = [...rksIn(s, socialId, null), ...lost.flatMap((b) => rksIn(s, socialId, b.id))];
  const running = rks.filter((r) => stateOf(s, r) === 'on');
  const losesAccessTo = bmsSharedInto(s, socialId);
  return { bms, moving, lost, rks, running, losesAccessTo };
}

// Purchase of one element: own record (single or batch share), never inherited.
export function purchaseOf(s, kind, id) {
  const p = s.purchases.find((x) => x.targets.some((t) => t.kind === kind && t.id === id));
  if (!p) return null;
  const n = p.targets.length || 1;
  return { ...p, share: p.price != null ? p.price / n : null, batchSize: n };
}

export function placeLabel(s, rk) {
  const soc = socialOf(s, rk.socialId);
  const bm = rk.bmId ? bmOf(s, rk.bmId) : null;
  return bm ? `${soc?.name ?? '—'} › ${bm.name}` : `${soc?.name ?? '—'} · без БМ`;
}

export const spendOf = (s, rkId, from, to) =>
  s.spends
    .filter((x) => x.rkId === rkId && (!from || x.date >= from) && (!to || x.date <= to))
    .reduce((a, x) => a + (x.amount || 0), 0);

// Life of an RK (FR-026): from purchase date (or creation, «приблизно») to the
// first «off · ban» mark, else to archive, else to today.
export function lifeOf(s, rk) {
  const p = purchaseOf(s, 'rk', rk.id);
  const start = p?.date || rk.createdAt?.slice(0, 10);
  const approx = !p?.date;
  const ban = (rk.marks || []).find((m) => m.to === 'off' && m.reasonCode === 'ban');
  const end = ban ? ban.at.slice(0, 10) : rk.archived && rk.archivedAt ? rk.archivedAt.slice(0, 10) : today();
  return { start, end, days: Math.max(0, daysBetween(start, end)), banned: !!ban, banAt: ban?.at, approx };
}

// Warranty status for a banned RK: can the owner demand a replacement?
export function warrantyOf(s, rk) {
  const p = purchaseOf(s, 'rk', rk.id);
  if (!p || !p.warrantyDays || !p.date) return null;
  const life = lifeOf(s, rk);
  const left = p.warrantyDays - daysBetween(p.date, today());
  return {
    days: p.warrantyDays,
    left,
    claim: life.banned && daysBetween(p.date, life.end) <= p.warrantyDays,
    banDay: life.banned ? daysBetween(p.date, life.end) : null,
    purchase: p,
  };
}

export function matchesQuery(s, rk, q) {
  if (!q) return true;
  const bm = rk.bmId ? bmOf(s, rk.bmId) : null;
  const soc = socialOf(s, rk.socialId);
  const hay = [rk.name, rk.extId, bm?.name, bm?.extId, soc?.name, ...(rk.tags || []), rk.note]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return hay.includes(q.toLowerCase());
}
