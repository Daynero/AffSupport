/*
 * 083 sandbox — analytics A1–A8 (US7). Pure ES module: no DOM, no storage, no clock unless asked.
 *
 * Two layers, on purpose:
 *   1. factsFromState(state, opts) — the ONLY function that knows the sandbox store shape.
 *      It turns the store into "insight facts", the same shape the product RPC
 *      get_team_account_insight_facts returns (contracts/rpc.md).
 *   2. answer(question, facts, opts) — formulas over facts. This layer moves to
 *      packages/shared/src/team/account-insights.ts without logic changes (research.md R13).
 *
 * Rules (research.md R10, R12, R13; spec FR-026, FR-027):
 *   - Nothing is guessed. Missing data is excluded and counted: noPurchase, noFinance, otherCurrency.
 *   - Money is integer cents. Finance (spend, balance) is USD only, as in 038.
 *   - Prices in other currencies are never converted. A2, A4, A8 count USD prices only;
 *     A3 and A5 sum per currency.
 *   - Price, purchase date and warranty belong to the item's OWN purchase. Shop and account type
 *     are inherited RK → BM → social ("the level where the purchase was written").
 *   - A batch is a purchase with ≥2 items; its price is split evenly, leftover cents go to the
 *     first items by (kind, id) — splitEvenly().
 *   - Life of an RK: from its own purchase date (or creation date, marked approximate) to the first
 *     "disabled · ban" mark, else archive, else today.
 *   - Warranty boundary is inclusive: a ban on day N of an N-day warranty is covered; a claim is
 *     open through the last warranty day.
 *
 * Period per question (opts.from/opts.to inclusive 'YYYY-MM-DD'; none = lifetime):
 *   A1 RKs born in period · A2 always whole life · A3, A4 bans in period · A5 as of today ·
 *   A6 batches bought in period · A7 marks set in period · A8 purchases and spend in period.
 */

export const QUESTIONS = ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', 'A8'];

export const QUESTION_META = {
  A1: { title: 'Який магазин живе довше?', measure: 'Днів життя', period: 'born' },
  A2: { title: 'Що окупилось?', measure: 'Витрати ÷ ціна', period: 'lifetime' },
  A3: { title: 'Де можна вимагати заміну?', measure: 'Днів гарантії лишилось', period: 'ban' },
  A4: { title: 'Скільки згоріло?', measure: 'Баланс на бан + неокуплена ціна', period: 'ban' },
  A5: { title: 'Що лежить без діла?', measure: 'Ціна простою', period: 'today' },
  A6: { title: 'Яка партія погана?', measure: 'Частка живих', period: 'bought' },
  A7: { title: 'Чому банять?', measure: 'Позначок «вимкнений»', period: 'marked' },
  A8: { title: 'Скільки коштують акаунти відносно спенду?', measure: 'Покупки ÷ витрати', period: 'month' }
};

export const MARK_REASONS = ['ban', 'restricted', 'stopped', 'other'];
/** What a person reads for a reason code — on a bubble, in a column head. `none` = disabled without a reason. */
export const MARK_REASON_LABELS = { ban: 'бан', restricted: 'обмеження', stopped: 'зупинено вручну', other: 'інше', none: '—' };
export const FINANCE_CURRENCY = 'USD';

/* ------------------------------------------------------------------ dates */

const DAY_MS = 86_400_000;
const isDate = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);

/** 'YYYY-MM-DD' of an ISO timestamp or date, in UTC; null for anything else. */
export function dayOf(value) {
  if (value == null || value === '') return null;
  if (isDate(value)) return value;
  const t = Date.parse(value);
  return Number.isNaN(t) ? null : new Date(t).toISOString().slice(0, 10);
}
/** Whole days from a to b (b − a). */
export function daysBetween(a, b) {
  return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / DAY_MS);
}
export function addDays(day, n) {
  return new Date(Date.parse(day + 'T00:00:00Z') + n * DAY_MS).toISOString().slice(0, 10);
}
const monthOf = day => day.slice(0, 7);
const inScope = (day, scope) => day != null && (!scope.from || day >= scope.from) && (!scope.to || day <= scope.to);

/* ------------------------------------------------------------------ money */

/** Split total cents over n items: equal shares, leftover cents to the first items. Sum is exact. */
export function splitEvenly(totalCents, n) {
  if (!Number.isInteger(totalCents) || !Number.isInteger(n) || n < 1) return [];
  const base = Math.floor(totalCents / n);
  const rest = totalCents - base * n;
  return Array.from({ length: n }, (_, i) => base + (i < rest ? 1 : 0));
}

const KIND_ORDER = { social: 0, bm: 1, rk: 2 };
const itemOrder = (a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** Each item's share of a purchase price, keyed `${kind}:${id}`. Null price → no shares. */
export function purchaseShares(purchase) {
  const items = [...(purchase.items || [])].sort(itemOrder);
  const out = {};
  if (purchase.priceCents == null) return out;
  const shares = splitEvenly(purchase.priceCents, items.length);
  items.forEach((it, i) => { out[it.kind + ':' + it.id] = shares[i]; });
  return out;
}

const addCur = (bag, currency, cents) => { bag[currency] = (bag[currency] || 0) + cents; return bag; };

/* ------------------------------------------------------------------ layer 1: state → facts */

/**
 * Store → facts. Field names follow the sandbox store (CONTRACT.md); adjust HERE only.
 * opts: { today?: 'YYYY-MM-DD', from?, to? }
 */
export function factsFromState(state, opts = {}) {
  const today = opts.today || new Date().toISOString().slice(0, 10);
  const scope = { from: opts.from || null, to: opts.to || null };
  const socials = state.socials || [];
  const bms = state.bms || [];
  const rks = state.rks || [];
  const purchases = state.purchases || [];
  const finance = state.finance || [];
  const markEvents = state.markEvents || [];
  const ranRks = new Set((state.runs || []).map(r => r.rkId));

  const socialById = new Map(socials.map(s => [s.id, s]));
  const bmById = new Map(bms.map(b => [b.id, b]));
  const purchaseOf = new Map(); // `${kind}:${id}` → purchase
  const shareOf = {};
  for (const p of purchases) {
    for (const it of p.items || []) purchaseOf.set(it.kind + ':' + it.id, p);
    Object.assign(shareOf, purchaseShares(p));
  }

  const firstBan = new Map();
  for (const e of [...markEvents].sort((a, b) => String(a.at).localeCompare(String(b.at)))) {
    if (e.to === 'disabled' && e.reason === 'ban' && !firstBan.has(e.rkId)) firstBan.set(e.rkId, dayOf(e.at));
  }

  const byRk = new Map();
  const spendByMonthCents = {};
  for (const f of finance) {
    // A balance record without a sum (store.clearBalance, CONTRACT v1.11) means
    // "unknown from this day": keep it, so the balance on a later day reads unknown
    // instead of falling back to an older sum. Top-up and spend always carry a sum.
    const clearedBalance = f.metric === 'balance' && f.amountCents === null;
    if (!isDate(f.date) || (!Number.isInteger(f.amountCents) && !clearedBalance)) continue;
    let r = byRk.get(f.rkId);
    if (!r) byRk.set(f.rkId, (r = { spend: [], balance: [] }));
    if (f.metric === 'spend') {
      r.spend.push(f);
      if (inScope(f.date, scope)) spendByMonthCents[monthOf(f.date)] = (spendByMonthCents[monthOf(f.date)] || 0) + f.amountCents;
    } else if (f.metric === 'balance') r.balance.push(f);
  }
  const sum = list => (list.length ? list.reduce((s, f) => s + f.amountCents, 0) : null);

  const agents = rks.map(rk => {
    const own = purchaseOf.get('rk:' + rk.id) || null;
    const bm = rk.bmId ? bmById.get(rk.bmId) : null;
    const social = socialById.get(rk.socialId);
    const inherited = own || (bm && purchaseOf.get('bm:' + bm.id)) || purchaseOf.get('social:' + rk.socialId) || null;
    const level = own ? 'agent' : inherited ? (bm && purchaseOf.get('bm:' + bm.id) === inherited ? 'bm' : 'social') : null;
    const created = dayOf(rk.createdAt);
    const ownDay = own && isDate(own.purchasedOn) ? own.purchasedOn : null;
    const banOn = firstBan.get(rk.id) ?? (rk.mark === 'disabled' && rk.markReason === 'ban' ? dayOf(rk.markAt) : null);
    const fin = byRk.get(rk.id) || { spend: [], balance: [] };
    const balanceAtBan = banOn
      ? fin.balance.filter(f => f.date <= banOn).sort((a, b) => a.date.localeCompare(b.date)).pop()?.amountCents ?? null // cleared → null
      : null;
    const spendLifetime = sum(fin.spend);
    return {
      agentRowId: rk.id,
      accountId: rk.socialId,
      bmId: rk.bmId || null,
      purchaseId: own ? own.id : null,
      purchaseLevel: level,
      shopId: inherited ? inherited.shopId || null : null,
      accountTypeId: inherited ? inherited.accountTypeId || null : null,
      priceShareCents: own ? shareOf['rk:' + rk.id] ?? null : null,
      currency: own ? own.currency || null : null,
      purchasedOn: ownDay,
      warrantyDays: own && Number.isInteger(own.warrantyDays) ? own.warrantyDays : null,
      bornOn: ownDay || created,
      bornApprox: !ownDay,
      firstBanOn: banOn,
      markedOn: rk.mark ? dayOf(rk.markAt) : null,
      archivedOn: dayOf(rk.archivedAt) || dayOf(social && social.archivedAt),
      mark: rk.mark || null,
      markReason: rk.mark ? rk.markReason || null : null,
      // ever run: a run record (CONTRACT.md: runs stay after they end), manual "busy", or spend > 0
      everRunning: ranRks.has(rk.id) || Boolean(rk.busy) || (spendLifetime || 0) > 0,
      spendInRangeCents: scope.from || scope.to ? sum(fin.spend.filter(f => inScope(f.date, scope))) : spendLifetime,
      spendLifetimeCents: spendLifetime,
      balanceAtBanCents: balanceAtBan
    };
  });

  const liveCount = new Map();
  for (const a of agents) if (a.bmId && !a.archivedOn) liveCount.set(a.bmId, (liveCount.get(a.bmId) || 0) + 1);
  const bmFacts = bms.map(b => {
    const own = purchaseOf.get('bm:' + b.id) || null;
    return {
      bmId: b.id,
      accountId: b.displaySocialId,
      purchaseId: own ? own.id : null,
      priceShareCents: own ? shareOf['bm:' + b.id] ?? null : null,
      currency: own ? own.currency || null : null,
      purchasedOn: own && isDate(own.purchasedOn) ? own.purchasedOn : null,
      agentCount: liveCount.get(b.id) || 0,
      archivedOn: dayOf(socialById.get(b.displaySocialId)?.archivedAt)
    };
  });

  return {
    today,
    from: scope.from,
    to: scope.to,
    agents,
    bms: bmFacts,
    purchases: purchases.map(p => ({
      id: p.id,
      shopId: p.shopId || null,
      accountTypeId: p.accountTypeId || null,
      priceCents: Number.isInteger(p.priceCents) ? p.priceCents : null,
      currency: p.currency || null,
      purchasedOn: isDate(p.purchasedOn) ? p.purchasedOn : null,
      warrantyDays: Number.isInteger(p.warrantyDays) ? p.warrantyDays : null,
      url: p.url || null,
      orderRef: p.orderRef || null,
      items: (p.items || []).map(it => ({ kind: it.kind, id: it.id }))
    })),
    spendByMonthCents,
    shops: (state.shops || []).map(s => ({ id: s.id, name: s.name })),
    accountTypes: (state.accountTypes || []).map(t => ({ id: t.id, name: t.name })),
    names: {
      agents: Object.fromEntries(rks.map(r => [r.id, r.name ?? r.agentId ?? r.id])),
      bms: Object.fromEntries(bms.map(b => [b.id, bmLabel(b)])),
      socials: Object.fromEntries(socials.map(s => [s.id, s.name]))
    }
  };
}

/* ------------------------------------------------------------------ layer 2: formulas */

const median = xs => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const ratio = (a, b) => (b > 0 ? a / b : null);
// BM label: the name if present, else the short ID — the last 3 digits «…721» (FR-007б, as sel.bmShort).
export function bmLabel(b) {
  const name = String(b?.name ?? '').trim();
  if (name) return name;
  const ext = String(b?.externalId ?? '').trim();
  return ext ? (ext.length > 3 ? '…' + ext.slice(-3) : ext) : b?.id ?? '';
}

const nameOf = (list, id, fallback) => list.find(x => x.id === id)?.name ?? fallback;
const NO_SHOP = 'Без магазину';
const NO_TYPE = 'Без типу';

function base(question, facts) {
  return {
    question,
    scope: facts.from || facts.to ? { from: facts.from, to: facts.to } : 'lifetime',
    today: facts.today,
    rows: [],
    totals: {},
    bubbles: { agents: {}, bms: {} },
    counted: 0,
    excluded: { noPurchase: 0, noFinance: 0, otherCurrency: 0 },
    empty: false
  };
}
const scopeOf = facts => ({ from: facts.from, to: facts.to });
const lifeEnd = (a, today) => a.firstBanOn || a.archivedOn || today;
const lifeDays = (a, today) => Math.max(0, daysBetween(a.bornOn, lifeEnd(a, today)));

function groupBy(list, key) {
  const m = new Map();
  for (const x of list) { const k = key(x); if (!m.has(k)) m.set(k, []); m.get(k).push(x); }
  return m;
}

/** A1 — which shop lives longer. Per shop: median days to first ban; ban share in 3/7/14 days. */
function a1(facts) {
  const r = base('A1', facts), sc = scopeOf(facts);
  const pool = facts.agents.filter(a => inScope(a.bornOn, sc) || (!sc.from && !sc.to));
  const usable = [];
  for (const a of pool) {
    if (!a.shopId || !a.bornOn) { r.excluded.noPurchase++; continue; }
    usable.push(a);
    const d = lifeDays(a, facts.today);
    r.bubbles.agents[a.agentRowId] = { value: d, text: d + ' д' + (a.bornApprox ? ' ≈' : '') };
  }
  r.counted = usable.length;
  for (const [shopId, list] of groupBy(usable, a => a.shopId)) {
    const toBan = list.filter(a => a.firstBanOn).map(a => daysBetween(a.bornOn, a.firstBanOn));
    const share = k => {
      const eligible = list.filter(a => daysBetween(a.bornOn, facts.today) >= k);
      const hit = eligible.filter(a => a.firstBanOn && daysBetween(a.bornOn, a.firstBanOn) <= k).length;
      return { banned: hit, of: eligible.length, share: ratio(hit, eligible.length) };
    };
    r.rows.push({
      key: shopId, group: 'shop', label: nameOf(facts.shops, shopId, NO_SHOP),
      cells: { count: list.length, banned: toBan.length, medianDaysToBan: median(toBan), ban3: share(3), ban7: share(7), ban14: share(14), approx: list.filter(a => a.bornApprox).length },
      agentIds: list.map(a => a.agentRowId), bmIds: []
    });
  }
  // longer life first; a shop with no bans yet is best
  r.rows.sort((x, y) => (y.cells.medianDaysToBan ?? Infinity) - (x.cells.medianDaysToBan ?? Infinity) || x.label.localeCompare(y.label));
  r.empty = r.counted === 0;
  return r;
}

/** A2 — what paid off. Lifetime spend ÷ own USD price; price of one working day. */
function a2(facts) {
  const r = base('A2', facts);
  const usable = [];
  for (const a of facts.agents) {
    if (a.priceShareCents == null) { r.excluded.noPurchase++; continue; }
    if (a.currency !== FINANCE_CURRENCY) { r.excluded.otherCurrency++; continue; }
    if (a.spendLifetimeCents == null) { r.excluded.noFinance++; continue; }
    const gift = a.priceShareCents === 0;
    const x = gift ? null : a.spendLifetimeCents / a.priceShareCents;
    const days = Math.max(1, lifeDays(a, facts.today));
    usable.push({ a, x, gift, perDayCents: Math.round(a.priceShareCents / days) });
    r.bubbles.agents[a.agentRowId] = gift ? { value: 0, text: 'подарунок' } : { value: x, text: '×' + x.toFixed(1) };
  }
  r.counted = usable.length;
  for (const [shopId, list] of groupBy(usable, u => u.a.shopId)) {
    const paid = list.filter(u => !u.gift);
    const spend = paid.reduce((s, u) => s + u.a.spendLifetimeCents, 0);
    const price = paid.reduce((s, u) => s + u.a.priceShareCents, 0);
    r.rows.push({
      key: shopId || '-', group: 'shop', label: nameOf(facts.shops, shopId, NO_SHOP),
      cells: { count: list.length, gifts: list.length - paid.length, spendCents: spend, priceCents: price, payback: ratio(spend, price), medianPayback: median(paid.map(u => u.x)), medianPerDayCents: median(paid.map(u => u.perDayCents)) },
      agentIds: list.map(u => u.a.agentRowId), bmIds: []
    });
  }
  r.rows.sort((x, y) => (y.cells.payback ?? -1) - (x.cells.payback ?? -1));
  // BM bubbles: its RKs' lifetime spend ÷ the BM's own USD price
  for (const b of facts.bms) {
    if (b.priceShareCents == null || b.currency !== FINANCE_CURRENCY || b.priceShareCents === 0) continue;
    const spends = facts.agents.filter(a => a.bmId === b.bmId && a.spendLifetimeCents != null);
    if (!spends.length) continue;
    const x = spends.reduce((s, a) => s + a.spendLifetimeCents, 0) / b.priceShareCents;
    r.bubbles.bms[b.bmId] = { value: x, text: '×' + x.toFixed(1) };
  }
  const all = usable.filter(u => !u.gift);
  const s = all.reduce((t, u) => t + u.a.spendLifetimeCents, 0), p = all.reduce((t, u) => t + u.a.priceShareCents, 0);
  r.totals = { spendCents: s, priceCents: p, payback: ratio(s, p) };
  r.empty = r.counted === 0;
  return r;
}

/** A3 — where to claim a replacement. Ban within own warranty; days of the claim window left. */
function a3(facts) {
  const r = base('A3', facts), sc = scopeOf(facts);
  const purchase = new Map(facts.purchases.map(p => [p.id, p]));
  const open = {}, missed = {};
  let outside = 0;
  for (const a of facts.agents) {
    if (!a.firstBanOn || !inScope(a.firstBanOn, sc) && (sc.from || sc.to)) continue;
    if (!a.purchaseId || !a.purchasedOn || a.warrantyDays == null) { r.excluded.noPurchase++; continue; }
    r.counted++;
    const banDay = daysBetween(a.purchasedOn, a.firstBanOn);
    if (banDay > a.warrantyDays) { outside++; continue; }
    const deadline = addDays(a.purchasedOn, a.warrantyDays);
    const left = daysBetween(facts.today, deadline);
    const p = purchase.get(a.purchaseId);
    const status = left >= 0 ? 'open' : 'expired';
    if (a.priceShareCents != null && a.currency) addCur(status === 'open' ? open : missed, a.currency, a.priceShareCents);
    r.rows.push({
      key: a.agentRowId, group: 'agent', label: facts.names?.agents?.[a.agentRowId] ?? a.agentRowId,
      cells: { status, daysLeft: left, deadline, banDay, warrantyDays: a.warrantyDays, priceCents: a.priceShareCents, currency: a.currency, shop: nameOf(facts.shops, a.shopId, NO_SHOP), url: p?.url ?? null, orderRef: p?.orderRef ?? null },
      agentIds: [a.agentRowId], bmIds: []
    });
    r.bubbles.agents[a.agentRowId] = status === 'open' ? { value: 1, text: 'заміна · ' + left + ' д' } : { value: 0.15, text: 'минуло' };
  }
  r.rows.sort((x, y) => (x.cells.status === y.cells.status ? x.cells.daysLeft - y.cells.daysLeft : x.cells.status === 'open' ? -1 : 1));
  r.totals = {
    openCount: r.rows.filter(x => x.cells.status === 'open').length,
    expiredCount: r.rows.filter(x => x.cells.status === 'expired').length,
    outsideWarranty: outside,
    openValue: open,
    expiredValue: missed
  };
  r.empty = r.counted === 0;
  return r;
}

/** A4 — how much burned. Balance at ban + unrecovered part of own USD price, per shop and month. */
function a4(facts) {
  const r = base('A4', facts), sc = scopeOf(facts);
  let total = 0, partial = 0;
  const burned = [];
  for (const a of facts.agents) {
    if (!a.firstBanOn || ((sc.from || sc.to) && !inScope(a.firstBanOn, sc))) continue;
    let known = false, missing = false, cents = 0, balance = null, priceLeft = null;
    if (a.balanceAtBanCents != null) { balance = a.balanceAtBanCents; cents += balance; known = true; } else missing = true;
    if (a.priceShareCents == null) missing = true;
    else if (a.currency !== FINANCE_CURRENCY) { r.excluded.otherCurrency++; missing = true; }
    else if (a.spendLifetimeCents == null) missing = true;
    else { priceLeft = Math.max(0, a.priceShareCents - a.spendLifetimeCents); cents += priceLeft; known = true; }
    if (!known) { r.excluded.noFinance++; continue; }
    if (missing) partial++;
    r.counted++;
    total += cents;
    burned.push({ a, cents, balance, priceLeft });
    r.bubbles.agents[a.agentRowId] = { value: cents, text: '$' + Math.round(cents / 100) };
  }
  for (const [shopId, list] of groupBy(burned, b => b.a.shopId)) {
    r.rows.push({
      key: shopId || '-', group: 'shop', label: nameOf(facts.shops, shopId, NO_SHOP),
      cells: { count: list.length, burnedCents: list.reduce((s, b) => s + b.cents, 0), balanceCents: list.reduce((s, b) => s + (b.balance || 0), 0), priceLeftCents: list.reduce((s, b) => s + (b.priceLeft || 0), 0) },
      agentIds: list.map(b => b.a.agentRowId), bmIds: []
    });
  }
  r.rows.sort((x, y) => y.cells.burnedCents - x.cells.burnedCents);
  const byMonth = {};
  for (const b of burned) byMonth[monthOf(b.a.firstBanOn)] = (byMonth[monthOf(b.a.firstBanOn)] || 0) + b.cents;
  r.totals = { burnedCents: total, partial, byMonth };
  r.empty = r.counted === 0;
  return r;
}

/** A5 — what lies idle. Bought, never run, alive; empty BMs and their price. As of today. */
function a5(facts) {
  const r = base('A5', facts);
  const agentsValue = {}, bmsValue = {};
  for (const a of facts.agents) {
    if (a.everRunning || a.archivedOn || a.mark === 'disabled') continue;
    if (!a.purchaseId || !a.purchasedOn) { r.excluded.noPurchase++; continue; }
    r.counted++;
    const idle = daysBetween(a.purchasedOn, facts.today);
    if (a.priceShareCents != null && a.currency) addCur(agentsValue, a.currency, a.priceShareCents);
    r.rows.push({
      key: a.agentRowId, group: 'agent', label: facts.names?.agents?.[a.agentRowId] ?? a.agentRowId,
      cells: { idleDays: idle, since: a.purchasedOn, priceCents: a.priceShareCents, currency: a.currency, shop: nameOf(facts.shops, a.shopId, NO_SHOP) },
      agentIds: [a.agentRowId], bmIds: []
    });
    r.bubbles.agents[a.agentRowId] = { value: a.priceShareCents ?? 0, text: idle + ' д' };
  }
  for (const b of facts.bms) {
    if (b.agentCount > 0 || b.archivedOn || !b.purchaseId) continue;
    if (b.priceShareCents != null && b.currency) addCur(bmsValue, b.currency, b.priceShareCents);
    r.rows.push({
      key: b.bmId, group: 'bm', label: facts.names?.bms?.[b.bmId] ?? b.bmId,
      cells: { idleDays: b.purchasedOn ? daysBetween(b.purchasedOn, facts.today) : null, since: b.purchasedOn, priceCents: b.priceShareCents, currency: b.currency, empty: true },
      agentIds: [], bmIds: [b.bmId]
    });
    r.bubbles.bms[b.bmId] = { value: b.priceShareCents ?? 0, text: 'порожній' };
  }
  r.rows.sort((x, y) => (y.cells.idleDays ?? -1) - (x.cells.idleDays ?? -1));
  r.totals = { idleAgents: r.rows.filter(x => x.group === 'agent').length, emptyBms: r.rows.filter(x => x.group === 'bm').length, agentsValue, bmsValue };
  r.empty = r.rows.length === 0;
  return r;
}

/** A6 — which batch is bad. Alive share of each batch vs. the shop's alive share. */
function a6(facts) {
  const r = base('A6', facts), sc = scopeOf(facts);
  const byShop = groupBy(facts.agents.filter(a => a.shopId), a => a.shopId);
  const aliveShare = list => ratio(list.filter(a => !a.firstBanOn).length, list.length);
  for (const p of facts.purchases) {
    const ids = p.items.filter(it => it.kind === 'rk').map(it => it.id);
    if (ids.length < 2) continue;
    if ((sc.from || sc.to) && !inScope(p.purchasedOn, sc)) continue;
    const list = facts.agents.filter(a => ids.includes(a.agentRowId));
    const shopAll = byShop.get(p.shopId) || [];
    const batch = aliveShare(list), shop = aliveShare(shopAll);
    r.counted += list.length;
    const shopName = nameOf(facts.shops, p.shopId, NO_SHOP);
    r.rows.push({
      key: p.id, group: 'batch', label: shopName + (p.purchasedOn ? ' · ' + p.purchasedOn.slice(8, 10) + '.' + p.purchasedOn.slice(5, 7) : '') + (p.orderRef ? ' · ' + p.orderRef : ''),
      cells: { size: list.length, alive: list.filter(a => !a.firstBanOn).length, aliveShare: batch, shopAliveShare: shop, delta: batch != null && shop != null ? batch - shop : null },
      agentIds: list.map(a => a.agentRowId), bmIds: []
    });
    for (const a of list) r.bubbles.agents[a.agentRowId] = { value: batch ?? 0, text: Math.round((batch ?? 0) * 100) + '%' };
  }
  r.rows.sort((x, y) => (x.cells.delta ?? 0) - (y.cells.delta ?? 0));
  r.empty = r.rows.length === 0;
  return r;
}

/** A7 — why they get banned. Current "disabled" marks by reason, per shop and per account type. */
function a7(facts) {
  const r = base('A7', facts), sc = scopeOf(facts);
  const disabled = facts.agents.filter(a => a.mark === 'disabled' && (!(sc.from || sc.to) || inScope(a.markedOn, sc)));
  const counts = list => {
    const c = { ban: 0, restricted: 0, stopped: 0, other: 0, none: 0 };
    for (const a of list) c[MARK_REASONS.includes(a.markReason) ? a.markReason : 'none']++;
    return c;
  };
  for (const a of disabled) {
    if (!a.shopId) r.excluded.noPurchase++;
    r.bubbles.agents[a.agentRowId] = { value: 1, text: MARK_REASON_LABELS[MARK_REASONS.includes(a.markReason) ? a.markReason : 'none'] };
  }
  r.counted = disabled.length;
  const rows = (group, key, list, label) => ({ key: group + ':' + (key || '-'), group, label, cells: { total: list.length, ...counts(list) }, agentIds: list.map(a => a.agentRowId), bmIds: [] });
  const shopRows = [...groupBy(disabled.filter(a => a.shopId), a => a.shopId)].map(([id, l]) => rows('shop', id, l, nameOf(facts.shops, id, NO_SHOP)));
  const typeRows = [...groupBy(disabled, a => a.accountTypeId)].map(([id, l]) => rows('type', id, l, id ? nameOf(facts.accountTypes, id, NO_TYPE) : NO_TYPE));
  const order = (x, y) => y.cells.total - x.cells.total || x.label.localeCompare(y.label);
  r.rows = [...shopRows.sort(order), ...typeRows.sort(order)];
  r.totals = { total: disabled.length, ...counts(disabled) };
  r.empty = r.counted === 0;
  return r;
}

/** A8 — account tax. USD purchases of the month ÷ spend of the month. */
function a8(facts) {
  const r = base('A8', facts), sc = scopeOf(facts);
  const bought = {};
  for (const p of facts.purchases) {
    if (p.priceCents == null || !p.purchasedOn) { continue; }
    if ((sc.from || sc.to) && !inScope(p.purchasedOn, sc)) continue;
    if (p.currency !== FINANCE_CURRENCY) { r.excluded.otherCurrency++; continue; }
    r.counted++;
    bought[monthOf(p.purchasedOn)] = (bought[monthOf(p.purchasedOn)] || 0) + p.priceCents;
  }
  const months = [...new Set([...Object.keys(bought), ...Object.keys(facts.spendByMonthCents || {})])].sort();
  let pb = 0, ps = 0;
  for (const m of months) {
    const b = bought[m] || 0, s = facts.spendByMonthCents?.[m] || 0;
    pb += b; ps += s;
    r.rows.push({ key: m, group: 'month', label: m.slice(5, 7) + '.' + m.slice(0, 4), cells: { purchasesCents: b, spendCents: s, tax: ratio(b, s), noSpend: s === 0 }, agentIds: [], bmIds: [] });
  }
  r.rows.sort((x, y) => y.key.localeCompare(x.key));
  r.totals = { purchasesCents: pb, spendCents: ps, tax: ratio(pb, ps), noSpend: ps === 0 };
  r.empty = months.length === 0;
  return r;
}

const FORMULAS = { A1: a1, A2: a2, A3: a3, A4: a4, A5: a5, A6: a6, A7: a7, A8: a8 };

/** One answer over facts. Unknown question → throws (a bug in the caller, not data). */
export function answer(question, facts) {
  const f = FORMULAS[question];
  if (!f) throw new Error('Unknown question: ' + question);
  return f(facts);
}

/** Convenience for the sandbox UI: store state → answer. */
export function analyze(state, question, opts = {}) {
  return answer(question, factsFromState(state, opts));
}

/* ------------------------------------------------------------------ display helpers (UI may ignore) */

const TONE = { A1: 'secondary', A2: 'success', A3: 'primary', A4: 'error', A5: 'muted', A6: 'secondary', A7: 'error', A8: 'primary' };

/**
 * Adapter for map.js (CONTRACT.md §7): map.setMode('analytics', { metric: metricFor(res) }).
 * metric(rk) → { v ≥ 0, label, tone } | null; null = no data, the bubble dims (US7-3).
 */
export function metricFor(res) {
  const tone = TONE[res.question] || 'secondary';
  return rk => {
    const b = res.bubbles.agents[rk.id];
    return b ? { v: Math.max(0, b.value), label: b.text, tone } : null;
  };
}

/** '$12' / '$1.2k' for USD, '12 EUR' otherwise; whole units, rounded. */
export function formatMoney(cents, currency = FINANCE_CURRENCY) {
  if (cents == null) return '—';
  const v = cents / 100;
  if (currency === 'USD') return Math.abs(v) >= 1000 ? '$' + (v / 1000).toFixed(1) + 'k' : '$' + Math.round(v);
  return Math.round(v) + ' ' + currency;
}
/** { USD: 2500, EUR: 2000 } → '$25 · 20 EUR'. Never adds currencies together. */
export function formatMoneyBag(bag) {
  const keys = Object.keys(bag || {}).sort((a, b) => (a === 'USD' ? -1 : b === 'USD' ? 1 : a.localeCompare(b)));
  return keys.length ? keys.map(k => formatMoney(bag[k], k)).join(' · ') : '—';
}
export function formatShare(x) {
  return x == null ? '—' : Math.round(x * 100) + '%';
}
/** Lines for the "not counted" note (FR-027). */
export function excludedNote(res) {
  const e = res.excluded, out = [];
  if (e.noPurchase) out.push('без даних про покупку: ' + e.noPurchase);
  if (e.noFinance) out.push('без витрат чи балансу: ' + e.noFinance);
  if (e.otherCurrency) out.push('інша валюта: ' + e.otherCurrency);
  return out;
}
