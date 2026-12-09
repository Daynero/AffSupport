// Analytics panel: renders the answers of ../analytics.js (bm-plan) for
// A1–A8. This module computes nothing itself — the numbers come from
// analyze(); here they become a headline, a «не враховано» note, a table of
// rows sorted by the answer, and the map highlight on row click.

import { html, raw, count } from './dom.js';
import { icon } from './icons.js';

let A = null;
export async function loadAnalytics() {
  try {
    A = await import('../analytics.js');
  } catch (e) {
    console.warn('[083] analytics.js не знайдено', e);
    A = null;
  }
  return A;
}
export const ready = () => !!A;

const PERIOD_NOTE = {
  born: 'РК, створені чи куплені в періоді',
  lifetime: 'завжди за все життя — період не діє',
  ban: 'бани в періоді',
  today: 'стан на сьогодні — період не діє',
  bought: 'партії, куплені в періоді',
  marked: 'позначки, поставлені в періоді',
  month: 'покупки й витрати в періоді, по місяцях',
};
const WHAT = {
  A1: 'Медіана днів від покупки до першої позначки «вимкнений · бан»; частка банів за перші 3 / 7 / 14 днів.',
  A2: 'Витрати РК за все життя ÷ ціна покупки; ціна одного дня роботи.',
  A3: 'Бан у межах гарантії магазину; скільки днів гарантії лишилось.',
  A4: 'Баланс на момент бану + неокуплена частина ціни.',
  A5: 'Куплено, але ще не запущено; порожні куплені БМ.',
  A6: 'Частка живих у партії проти середнього по її магазину.',
  A7: 'Розподіл причин вимкнення за магазином і типом акаунта.',
  A8: 'Сума покупок ÷ витрати, по місяцях. Лише USD — валюти не змішуються.',
};
const SHORT = { A1: 'Хто довше живе', A2: 'Що окупилось', A3: 'Де вимагати заміну', A4: 'Скільки згоріло', A5: 'Що лежить без діла', A6: 'Яка партія погана', A7: 'Чому банять', A8: 'Податок на акаунти' };
export const questions = () => (A ? A.QUESTIONS : Object.keys(SHORT)).map((k) => ({ k, n: k, t: SHORT[k], title: A?.QUESTION_META[k]?.title ?? SHORT[k], what: WHAT[k] }));

const $m = (c, cur) => A.formatMoney(c, cur);
const pct = (x) => A.formatShare(x);
const MIN_SAMPLE = 3;
const few = (r) => (r.cells.count < MIN_SAMPLE ? html` <span class="badge badge-neutral" title="Менше ${MIN_SAMPLE} РК — висновок ненадійний">мало даних</span>` : '');
const share = (o) => (o && o.of ? `${o.banned}/${o.of} · ${pct(o.share)}` : '—');
const days = (d) => (d == null ? '—' : `${d} д`);

// Column sets per question: [header, cell(row) → text|Raw, numeric?]
const COLS = {
  A1: [
    ['Магазин', (r) => html`${r.label}${few(r)}`],
    ['РК', (r) => r.cells.count, 1],
    ['Банів', (r) => r.cells.banned, 1],
    ['Медіана до бану', (r) => (r.cells.medianDaysToBan == null ? 'немає банів' : days(r.cells.medianDaysToBan)), 1],
    ['≤3 д', (r) => share(r.cells.ban3), 1],
    ['≤7 д', (r) => share(r.cells.ban7), 1],
    ['≤14 д', (r) => share(r.cells.ban14), 1],
  ],
  A2: [
    ['Магазин', (r) => r.label],
    ['РК', (r) => r.cells.count, 1],
    ['Витрати', (r) => $m(r.cells.spendCents), 1],
    ['Ціна', (r) => $m(r.cells.priceCents), 1],
    ['Окупність', (r) => (r.cells.payback == null ? '—' : `×${r.cells.payback.toFixed(1)}`), 1],
    ['День життя', (r) => $m(r.cells.medianPerDayCents), 1],
  ],
  A3: [
    ['РК', (r) => r.label],
    ['Магазин', (r) => r.cells.shop],
    ['Бан', (r) => (r.cells.banDay == null ? '—' : `${r.cells.banDay}-й день`), 1],
    ['Гарантія', (r) => (r.cells.status === 'open' ? html`<span class="badge badge-secondary">ще ${r.cells.daysLeft} д</span>` : html`<span class="muted">минула</span>`), 1],
    ['Ціна', (r) => $m(r.cells.priceCents, r.cells.currency), 1],
    ['Покупка', (r) => (r.cells.url ? html`<a class="link" href="${r.cells.url}" target="_blank" rel="noopener">${r.cells.orderRef ? `№${r.cells.orderRef}` : 'замовлення'}</a>` : r.cells.orderRef ? `№${r.cells.orderRef}` : '—')],
  ],
  A4: [
    ['Магазин', (r) => r.label],
    ['Банів', (r) => r.cells.count, 1],
    ['Баланс на бані', (r) => $m(r.cells.balanceCents), 1],
    ['Неокуплена ціна', (r) => $m(r.cells.priceLeftCents), 1],
    ['Згоріло', (r) => html`<b>${$m(r.cells.burnedCents)}</b>`, 1],
  ],
  A5: [
    ['Що', (r) => (r.group === 'bm' ? html`${icon('briefcase', 14)} ${r.label} <span class="muted">порожній</span>` : r.label)],
    ['Магазин', (r) => r.cells.shop ?? '—'],
    ['Лежить', (r) => days(r.cells.idleDays), 1],
    ['Ціна', (r) => $m(r.cells.priceCents, r.cells.currency), 1],
  ],
  A6: [
    ['Партія', (r) => r.label],
    ['Шт.', (r) => r.cells.size, 1],
    ['Живих', (r) => `${r.cells.alive} · ${pct(r.cells.aliveShare)}`, 1],
    ['Магазин', (r) => pct(r.cells.shopAliveShare), 1],
    ['Різниця', (r) => (r.cells.delta == null ? '—' : html`<span class="${r.cells.delta < 0 ? 'text-error' : 'text-success'}">${r.cells.delta > 0 ? '+' : ''}${Math.round(r.cells.delta * 100)} п.п.</span>`), 1],
  ],
  // Reason headers come from analytics.js, so the map bubbles and this table
  // use the same words (MARK_REASON_LABELS; «—» there means «без причини»).
  A7: [
    ['', (r) => r.label],
    ['Усього', (r) => r.cells.total, 1],
    ...['ban', 'restricted', 'stopped', 'other', 'none'].map((k) => [() => reasonHead(k), (r) => r.cells[k] || '—', 1]),
  ],
  A8: [
    ['Місяць', (r) => r.label],
    ['Покупки', (r) => $m(r.cells.purchasesCents), 1],
    ['Витрати', (r) => (r.cells.noSpend ? 'немає витрат' : $m(r.cells.spendCents)), 1],
    ['Податок', (r) => (r.cells.tax == null ? '—' : html`<b>${pct(r.cells.tax)}</b>`), 1],
  ],
};
const REASON_FALLBACK = { ban: 'бан', restricted: 'обмеження', stopped: 'зупинено вручну', other: 'інше', none: 'без причини' };
function reasonHead(k) {
  const v = A?.MARK_REASON_LABELS?.[k];
  const t = !v || v === '—' ? REASON_FALLBACK[k] : v;
  return t[0].toUpperCase() + t.slice(1);
}
const GROUP_LABEL = { shop: 'За магазином', type: 'За типом акаунта', batch: 'За партією', month: 'За місяцем', agent: 'РК', bm: 'Порожні БМ' };

function headline(q, res) {
  const r0 = res.rows[0];
  const t = res.totals || {};
  switch (q) {
    case 'A1': {
      // Rows come sorted by the answer. A verdict needs a sample: a shop with
      // fewer than MIN_SAMPLE RKs is shown in the table but never «wins».
      if (!r0) return 'Даних про РК немає.';
      const top = res.rows.find((r) => r.cells.count >= MIN_SAMPLE);
      if (!top) return `Мало даних: у кожного магазину менше ${MIN_SAMPLE} РК. Висновок поки робити рано.`;
      if (top.cells.medianDaysToBan == null) return `У «${top.label}» банів ще не було — ${count(top.cells.count, 'РК', 'РК', 'РК')}.`;
      return `Найдовше живуть РК з «${top.label}»: медіана до бану ${days(top.cells.medianDaysToBan)}.`;
    }
    case 'A2':
      return r0?.cells.payback != null ? `Найкраще окупаються РК з «${r0.label}»: ×${r0.cells.payback.toFixed(1)} витрат на ціну.` : 'Немає РК з ціною й витратами.';
    case 'A3':
      return t.openCount ? `${count(t.openCount, 'РК', 'РК', 'РК')} можна повернути за гарантією на ${A.formatMoneyBag(t.openValue)}.` : t.expiredCount ? `Відкритих гарантій немає. Пропущено заміну: ${count(t.expiredCount, 'РК', 'РК', 'РК')}.` : 'Банів у межах гарантії немає.';
    case 'A4':
      return t.burnedCents ? `Згоріло ${$m(t.burnedCents)}${r0 ? `, найбільше — «${r0.label}»` : ''}.` : 'У періоді нічого не згоріло.';
    case 'A5':
      return t.idleAgents || t.emptyBms ? `Без діла: ${count(t.idleAgents || 0, 'РК', 'РК', 'РК')} на ${A.formatMoneyBag(t.agentsValue)}${t.emptyBms ? ` і ${count(t.emptyBms, 'порожній БМ', 'порожні БМ', 'порожніх БМ')}` : ''}.` : 'Без діла нічого не лежить.';
    case 'A6': {
      const worst = res.rows.find((r) => r.cells.delta != null && r.cells.delta < 0);
      return worst ? `Найгірша партія — «${worst.label}»: живих ${pct(worst.cells.aliveShare)} проти ${pct(worst.cells.shopAliveShare)} по магазину.` : res.rows.length ? 'Жодна партія не гірша за свій магазин.' : 'Партій ще немає.';
    }
    case 'A7': {
      const top = Object.entries({ бан: t.ban, обмеження: t.restricted, 'зупинено вручну': t.stopped, інше: t.other, 'без причини': t.none }).sort((a, b) => (b[1] || 0) - (a[1] || 0))[0];
      const n = t.total ?? res.counted;
      return n ? `${count(n, 'вимкнення', 'вимкнення', 'вимкнень')}, найчастіше — ${top[0]} (${top[1]}).` : 'Вимкнень у періоді немає.';
    }
    case 'A8':
      return t.tax != null ? `Акаунти коштують ${pct(t.tax)} від витрат.` : t.noSpend ? 'У періоді немає витрат — не з чим порівняти.' : 'Покупок у періоді немає.';
  }
  return '';
}

export function analyze(state, q, per) {
  if (!A) return null;
  return A.analyze(state, q, { today: per.today, from: per.from ?? undefined, to: per.to ?? undefined });
}
export const metricFor = (res) => (A && res ? A.metricFor(res) : null);

/**
 * Map chips on socials and BMs (CONTRACT §7, `group`): the question's value
 * for that group alone, counted by analytics.js over the group's own RKs and
 * BMs — the same formulas as the summary. null = nothing to say there.
 */
export function groupFor(state, q, per) {
  if (!A) return null;
  const facts = A.factsFromState(state, { today: per.today, from: per.from ?? undefined, to: per.to ?? undefined });
  const cache = new Map();
  return ({ kind, id }) => {
    const key = `${kind}:${id}`;
    if (!cache.has(key)) cache.set(key, groupLabel(q, scoped(facts, kind, id)));
    return cache.get(key);
  };
}
function scoped(facts, kind, id) {
  const mine = kind === 'bm' ? (x) => x.bmId === id : (x) => x.accountId === id;
  return { ...facts, agents: facts.agents.filter(mine), bms: facts.bms.filter(mine) };
}
const median = (xs) => {
  if (!xs.length) return null;
  const v = [...xs].sort((a, b) => a - b);
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
};
function groupLabel(q, f) {
  if (!f.agents.length && !f.bms.length) return null;
  if (q === 'A1') {
    // the summary's median, over every banned RK the answer counted for the
    // group (period included), not per shop
    const ids = new Set(A.answer('A1', f).rows.flatMap((r) => r.agentIds));
    const usable = f.agents.filter((a) => ids.has(a.agentRowId));
    if (!usable.length) return null;
    const m = median(usable.filter((a) => a.firstBanOn).map((a) => A.daysBetween(a.bornOn, a.firstBanOn)));
    return m == null ? 'без банів' : `медіана ${Math.round(m)} д`;
  }
  if (q === 'A8') {
    // A8 is space-wide by month; for a group: its own USD purchase shares in
    // the period ÷ its RKs' spend in the period
    const sc = (d) => d && (!f.from || d >= f.from) && (!f.to || d <= f.to);
    const bought = [...f.agents, ...f.bms].filter((x) => x.priceShareCents != null && x.currency === A.FINANCE_CURRENCY && sc(x.purchasedOn)).reduce((t, x) => t + x.priceShareCents, 0);
    const spend = f.agents.reduce((t, a) => t + (a.spendInRangeCents || 0), 0);
    return spend > 0 && bought > 0 ? A.formatShare(bought / spend) : null;
  }
  const res = A.answer(q, f);
  const t = res.totals;
  switch (q) {
    case 'A2':
      return t.payback != null ? `×${t.payback.toFixed(1)}` : null;
    case 'A3':
      return t.openCount ? `${t.openCount} на заміну` : null;
    case 'A4':
      return t.burnedCents > 0 ? A.formatMoney(t.burnedCents) : null;
    case 'A5': {
      const n = (t.idleAgents || 0) + (t.emptyBms || 0);
      return n ? `${n} без діла` : null;
    }
    case 'A6': {
      const size = res.rows.reduce((x, r) => x + r.cells.size, 0);
      const alive = res.rows.reduce((x, r) => x + r.cells.alive, 0);
      return size ? `живі ${A.formatShare(alive / size)}` : null;
    }
    case 'A7':
      return t.total ? `${t.total} вимкн.` : null;
  }
  return null;
}

export function renderSummary(el, app, st) {
  const s = app.state();
  if (!A) {
    el.innerHTML = String(html`<div class="empty empty-sm">${icon('chart', 28)}<h3>Модуль аналітики ще не підключено</h3><p class="muted">Коли в пісочниці з'явиться <code>analytics.js</code>, відповіді будуть тут.</p></div>`);
    el._rows = [];
    return null;
  }
  const q = questions().find((x) => x.k === st.q) ?? questions()[0];
  const res = analyze(s, q.k, app.period());
  if (!s.purchases.length || res.empty) {
    el.innerHTML = String(html`<div class="an-head"><p class="an-q"><span class="badge badge-secondary">${q.n}</span> ${q.title}</p></div>
      <div class="empty empty-sm">${icon('chart', 28)}<h3>${s.purchases.length ? 'Для цього питання даних немає' : 'Немає даних покупки'}</h3>
      <p class="muted">${s.purchases.length ? `Період: ${PERIOD_NOTE[A.QUESTION_META[q.k].period]}. Спробуйте «Весь час».` : 'Аналітика рахує з покупок і витрат. Запишіть покупку на РК, БМ чи соц — і відповіді з’являться тут.'}</p>
      <div class="row row-center">${s.purchases.length ? html`<button type="button" class="btn btn-secondary" data-an="all">Весь час</button>` : html`<button type="button" class="btn btn-primary" data-an="batch">${icon('cart', 18)} Записати покупку</button><button type="button" class="btn btn-secondary" data-an="demo">Демо-дані</button>`}</div></div>`);
    el._rows = [];
    return res;
  }
  const cols = COLS[q.k];
  const note = A.excludedNote(res);
  const groups = [];
  for (const [i, r] of res.rows.entries()) {
    if (!groups.length || groups.at(-1).g !== r.group) groups.push({ g: r.group, rows: [] });
    groups.at(-1).rows.push([i, r]);
  }
  el.innerHTML = String(html`<div class="an-head">
      <p class="an-q"><span class="badge badge-secondary">${q.n}</span> ${q.title}</p>
      <h3 class="an-find">${headline(q.k, res)}</h3>
      <p class="muted small an-desc">${q.what} <span class="an-per">${icon('clock', 14)} ${PERIOD_NOTE[A.QUESTION_META[q.k].period]}</span></p>
      ${note.length ? html`<p class="small text-warning an-note">${icon('info', 14)} Не враховано — ${note.join(' · ')}.</p>` : ''}
    </div>
    ${
      res.rows.length
        ? html`<div class="table-wrap"><table class="tbl tbl-an"><thead><tr>${cols.map(([h, , n], i) => html`<th scope="col" class="${n ? 'n' : ''}">${i === 0 && !h ? GROUP_LABEL[groups[0].g] : typeof h === 'function' ? h() : h}</th>`)}</tr></thead>
        ${groups.map(
          (g, gi) => html`<tbody>${groups.length > 1 && gi > 0 ? html`<tr class="an-group"><th colspan="${cols.length}" scope="rowgroup">${GROUP_LABEL[g.g] ?? g.g}</th></tr>` : ''}${g.rows.map(
            ([i, r]) => html`<tr class="an-row" tabindex="0" aria-pressed="${st.hl === i}" data-row="${i}" title="${r.agentIds.length || r.bmIds.length ? 'Підсвітити на карті й у таблиці' : ''}">${cols.map(([, f, n], ci) => (ci === 0 ? html`<th scope="row">${f(r)}</th>` : html`<td class="${n ? 'n' : ''}">${f(r)}</td>`))}</tr>`,
          )}</tbody>`,
        )}</table></div>`
        : html`<p class="muted">Немає рядків для цього питання й періоду.</p>`
    }`);
  el._rows = res.rows.map((r) => ({ ids: [...r.agentIds, ...r.bmIds] }));
  return res;
}

export { raw };
