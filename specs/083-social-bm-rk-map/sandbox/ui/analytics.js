// Analytics A1–A8 (spec US7). Pure computation over a store snapshot plus the
// summary renderer. The map reads only `metricFor(q)`: a function RK → {v,
// label} | null. Nothing is guessed: an element without the data a question
// needs is left out and counted in «не враховано» (FR-027).

import { html, raw, money, count, daysBetween, today } from './dom.js';
import { icon } from './icons.js';
import * as M from './model.js';

export const QUESTIONS = [
  { k: 'life', n: 'A1', t: 'Хто довше живе', what: 'Медіана днів від покупки до першої позначки «вимкнений · бан» і частка банів за перші 3 / 7 / 14 днів. Когорта — куплені в періоді.', by: true },
  { k: 'pay', n: 'A2', t: 'Що окупилось', what: 'Витрати за період ÷ ціна покупки; ціна одного дня життя. Лише РК з ціною й записаними витратами.', by: true },
  { k: 'war', n: 'A3', t: 'Де вимагати заміну', what: 'Бан у межах гарантії магазину. Бани в періоді.', by: false },
  { k: 'burn', n: 'A4', t: 'Скільки згоріло', what: 'Баланс на момент бану + ціна покупки. Бани в періоді.', by: true },
  { k: 'idle', n: 'A5', t: 'Що лежить без діла', what: 'Куплено, але ще жодного разу не запущено й без витрат; порожні куплені БМ. Стан на сьогодні.', by: true },
  { k: 'batch', n: 'A6', t: 'Яка партія погана', what: 'Частка живих у кожній партії проти середнього по її магазину.', by: false },
  { k: 'why', n: 'A7', t: 'Чому банять', what: 'Розподіл причин вимкнення за магазином чи типом акаунта. Вимкнення в періоді.', by: true },
  { k: 'tax', n: 'A8', t: 'Податок на акаунти', what: 'Сума покупок у періоді ÷ витрати в періоді, окремо для кожної валюти.', by: false },
];
export const GROUPS = [
  ['shop', 'Магазин'],
  ['type', 'Тип'],
  ['batch', 'Партія'],
];

const median = (a) => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const inPer = (d, per) => d && (!per.from || d.slice(0, 10) >= per.from) && (!per.to || d.slice(0, 10) <= per.to);
const pct = (a, b) => (b ? Math.round((a / b) * 100) : null);

// One row of facts per live or archived RK.
export function facts(s, per) {
  return s.rks.map((rk) => {
    const p = M.purchaseOf(s, 'rk', rk.id);
    const life = M.lifeOf(s, rk);
    const ran = s.runs.some((u) => u.rkId === rk.id);
    const spendAll = M.spendOf(s, rk.id);
    const hasSpend = s.spends.some((x) => x.rkId === rk.id);
    const offMark = (rk.marks || []).find((m) => m.to === 'off');
    const w = M.warrantyOf(s, rk);
    return {
      rk,
      p,
      shopId: p?.shopId ?? null,
      typeId: p?.typeId ?? null,
      batchId: p && p.batchSize > 1 ? p.id : null,
      cur: p?.currency ?? 'USD',
      price: p?.share ?? null,
      bought: p?.date ?? null,
      life,
      ran,
      hasSpend,
      spendAll,
      spendPer: M.spendOf(s, rk.id, per.from, per.to),
      offAt: offMark?.at ?? null,
      offReason: rk.mark === 'off' ? rk.reasonCode : offMark?.reasonCode ?? null,
      banInPer: life.banned && inPer(life.banAt, per),
      claim: !!w?.claim,
      war: w,
      cohort: inPer(p?.date || rk.createdAt, per),
    };
  });
}

function groupKey(s, f, by) {
  if (by === 'type') return f.typeId ? [f.typeId, M.typeOf(s, f.typeId)?.name ?? '—'] : null;
  if (by === 'batch') return f.batchId ? [f.batchId, batchName(s, f.p)] : null;
  return f.shopId ? [f.shopId, M.shopOf(s, f.shopId)?.name ?? '—'] : null;
}
export function batchName(s, p) {
  const shop = p.shopId ? M.shopOf(s, p.shopId)?.name : 'Без магазину';
  return `${shop} · ${p.date ? p.date.slice(5).split('-').reverse().join('.') : 'без дати'}${p.orderNo ? ` · №${p.orderNo}` : ''}`;
}
function groups(s, list, by, withCur = false) {
  const m = new Map();
  let skipped = 0;
  for (const f of list) {
    const g = groupKey(s, f, by);
    if (!g) {
      skipped++;
      continue;
    }
    const key = withCur ? `${g[0]}|${f.cur}` : g[0];
    if (!m.has(key)) m.set(key, { key, name: withCur ? `${g[1]}` : g[1], cur: f.cur, items: [] });
    m.get(key).items.push(f);
  }
  return { rows: [...m.values()], skipped };
}

/**
 * Answer one question. Returns {headline, cols, rows:[{name, cells, ids, sort}],
 * uncounted:{n, why}, list?}.
 */
export function answer(s, q, per, by = 'shop') {
  const F = facts(s, per);
  const ids = (it) => it.map((f) => f.rk.id);
  switch (q) {
    case 'life': {
      const pool = F.filter((f) => f.cohort && f.p?.date);
      const g = groups(s, pool, by);
      const rows = g.rows.map((r) => {
        const ban = r.items.filter((f) => f.life.banned);
        const within = (d) => pct(ban.filter((f) => f.life.days <= d).length, r.items.length);
        const med = median(ban.map((f) => f.life.days));
        return { name: r.name, ids: ids(r.items), sort: med ?? Infinity, cells: [r.items.length, ban.length, med != null ? `${med} д` : 'немає банів', fmtPct(within(3)), fmtPct(within(7)), fmtPct(within(14))] };
      });
      rows.sort((a, b) => b.sort - a.sort);
      const top = rows.find((r) => r.sort !== Infinity);
      const alive = rows.find((r) => r.sort === Infinity);
      return {
        headline: alive ? `У «${alive.name}» за період жодного бану.` : top ? `Найдовше живуть РК з «${top.name}»: медіана до бану ${top.cells[2]}.` : 'Банів у когорті немає.',
        cols: [GL(by), 'РК', 'Банів', 'Медіана до бану', 'Бан ≤3 д', 'Бан ≤7 д', 'Бан ≤14 д'],
        rows,
        uncounted: { n: F.filter((f) => f.cohort).length - pool.length + g.skipped, why: 'без дати покупки або без ' + GL(by).toLowerCase() + 'у' },
      };
    }
    case 'pay': {
      const pool = F.filter((f) => f.price && f.hasSpend);
      const g = groups(s, pool, by, true);
      const sp = (f) => (per.from ? f.spendPer : f.spendAll);
      const rows = g.rows.map((r) => {
        const spend = r.items.reduce((a, f) => a + sp(f), 0);
        const price = r.items.reduce((a, f) => a + f.price, 0);
        const day = median(r.items.map((f) => f.price / Math.max(1, f.life.days)));
        return { name: r.name, ids: ids(r.items), sort: spend / price, cells: [r.items.length, money(spend), money(price, r.cur), `×${(spend / price).toFixed(1)}`, money(day, r.cur)] };
      });
      rows.sort((a, b) => b.sort - a.sort);
      return {
        headline: rows[0] ? `Найкраще окупаються РК з «${rows[0].name}»: ${rows[0].cells[3]} витрат на ціну покупки.` : 'Немає РК з ціною й витратами.',
        cols: [GL(by), 'РК', 'Витрати', 'Ціна', 'Окупність', 'Ціна дня життя'],
        rows,
        uncounted: { n: F.length - pool.length + g.skipped, why: 'без ціни покупки чи без записаних витрат' },
      };
    }
    case 'war': {
      const banned = F.filter((f) => f.banInPer);
      const pool = banned.filter((f) => f.war);
      const claims = pool.filter((f) => f.claim);
      const rows = claims
        .map((f) => ({
          name: f.rk.name,
          ids: [f.rk.id],
          sort: f.war.days - f.war.banDay,
          cells: [f.shopId ? M.shopOf(s, f.shopId)?.name : '—', `${f.war.banDay}-й день`, `${f.war.days} д`, money(f.price, f.cur), f.p.url ? raw(`<a class="link" href="${encodeURI(f.p.url)}" target="_blank" rel="noopener">замовлення</a>`) : f.p.orderNo ? `№${f.p.orderNo}` : '—'],
        }))
        .sort((a, b) => b.sort - a.sort);
      const sum = claims.reduce((a, f) => a + (f.price || 0), 0);
      return {
        headline: claims.length ? `${count(claims.length, 'РК', 'РК', 'РК')} забанили в межах гарантії — вимагайте заміну на ${money(sum)}.` : 'Банів у межах гарантії немає.',
        cols: ['РК', 'Магазин', 'Бан', 'Гарантія', 'Ціна', 'Покупка'],
        rows,
        uncounted: { n: banned.length - pool.length, why: 'бан без даних про гарантію чи дату покупки' },
      };
    }
    case 'burn': {
      const banned = F.filter((f) => f.banInPer);
      const pool = banned.filter((f) => f.price != null);
      const g = groups(s, pool, by, true);
      const rows = g.rows.map((r) => {
        const bal = r.items.reduce((a, f) => a + (f.rk.balance || 0), 0);
        const price = r.items.reduce((a, f) => a + f.price, 0);
        return { name: r.name, ids: ids(r.items), sort: bal + price, cells: [r.items.length, money(bal), money(price, r.cur), r.cur === 'USD' ? money(bal + price) : `${money(bal)} + ${money(price, r.cur)}`] };
      });
      rows.sort((a, b) => b.sort - a.sort);
      return {
        headline: rows[0] ? `Найбільше згоріло на «${rows[0].name}»: ${rows[0].cells[3]}.` : 'У періоді банів з відомою ціною немає.',
        cols: [GL(by), 'Банів', 'Баланс на бані', 'Ціна', 'Згоріло'],
        rows,
        uncounted: { n: banned.length - pool.length + g.skipped, why: 'бан без ціни покупки' },
      };
    }
    case 'idle': {
      const pool = F.filter((f) => f.price != null && !f.rk.archived && !f.ran && !f.hasSpend && f.rk.mark !== 'off');
      const g = groups(s, pool, by, true);
      const rows = g.rows.map((r) => {
        const price = r.items.reduce((a, f) => a + f.price, 0);
        const oldest = Math.max(...r.items.map((f) => (f.bought ? daysBetween(f.bought, today()) : 0)));
        return { name: r.name, ids: ids(r.items), sort: price, cells: [r.items.length, money(price, r.cur), `${oldest} д`] };
      });
      const emptyBms = s.bms.filter((b) => !b.archived && !M.allRksOfBm(s, b.id).length).map((b) => ({ b, p: M.purchaseOf(s, 'bm', b.id) })).filter((x) => x.p?.price != null);
      for (const x of emptyBms) rows.push({ name: `${x.b.name} (порожній БМ)`, ids: [], bm: x.b.id, sort: x.p.share, cells: [0, money(x.p.share, x.p.currency), x.p.date ? `${daysBetween(x.p.date, today())} д` : '—'] });
      rows.sort((a, b) => b.sort - a.sort);
      const usd = rows.reduce((a, r) => a + (r.cells[1].startsWith('$') ? r.sort : 0), 0);
      return {
        headline: rows.length ? `Куплено й не запущено на ${money(usd)}${rows.some((r) => !r.cells[1].startsWith('$')) ? ' і в інших валютах' : ''}.` : 'Без діла нічого не лежить.',
        cols: [GL(by), 'РК', 'Ціна', 'Найдовше лежить'],
        rows,
        uncounted: { n: F.filter((f) => !f.rk.archived && !f.ran && !f.hasSpend && f.rk.mark !== 'off').length - pool.length + g.skipped, why: 'не запущені, але без ціни покупки' },
      };
    }
    case 'batch': {
      const shopAlive = {};
      for (const f of F.filter((x) => x.shopId)) {
        const a = (shopAlive[f.shopId] ||= { n: 0, alive: 0 });
        a.n++;
        if (!f.life.banned) a.alive++;
      }
      const g = groups(s, F.filter((f) => f.batchId), 'batch');
      const rows = g.rows.map((r) => {
        const alive = r.items.filter((f) => !f.life.banned).length;
        const share = pct(alive, r.items.length);
        const sh = shopAlive[r.items[0].shopId];
        const avg = sh ? pct(sh.alive, sh.n) : null;
        return { name: r.name, ids: ids(r.items), sort: share - (avg ?? share), cells: [r.items.length, `${alive} · ${share}%`, avg != null ? `${avg}%` : '—', avg != null ? `${share - avg > 0 ? '+' : ''}${share - avg} п.п.` : '—'] };
      });
      rows.sort((a, b) => a.sort - b.sort);
      return {
        headline: rows.length ? (rows[0].sort < 0 ? `Найгірша партія — «${rows[0].name}»: живих ${rows[0].cells[1].split(' · ')[1]} проти ${rows[0].cells[2]} по магазину.` : 'Жодна партія не гірша за свій магазин.') : 'Партій ще немає. Запишіть покупку партією з меню «+ Додати».',
        cols: ['Партія', 'Елементів', 'Живих', 'Середнє магазину', 'Різниця'],
        rows,
        uncounted: { n: 0, why: '' },
      };
    }
    case 'why': {
      const off = F.filter((f) => f.offAt && inPer(f.offAt, per));
      const pool = off.filter((f) => f.offReason);
      const g = groups(s, pool, by);
      const rows = g.rows.map((r) => {
        const c = Object.fromEntries(M.REASONS.map(([k]) => [k, 0]));
        for (const f of r.items) c[f.offReason]++;
        const top = M.REASONS.reduce((a, [k]) => (c[k] > c[a] ? k : a), 'ban');
        return { name: r.name, ids: ids(r.items), sort: r.items.length, cells: [r.items.length, ...M.REASONS.map(([k]) => (c[k] ? `${c[k]} · ${pct(c[k], r.items.length)}%` : '—')), M.reasonLabel(top)] };
      });
      rows.sort((a, b) => b.sort - a.sort);
      return {
        headline: rows[0] ? `Найбільше вимкнень у «${rows[0].name}», здебільшого — ${rows[0].cells.at(-1).toLowerCase()}.` : 'Вимкнень із причиною в періоді немає.',
        cols: [GL(by), 'Вимкнено', ...M.REASONS.map(([, l]) => l), 'Головна причина'],
        rows,
        uncounted: { n: off.length - pool.length + g.skipped, why: 'вимкнені без причини або без ' + GL(by).toLowerCase() + 'у' },
      };
    }
    case 'tax': {
      const buys = s.purchases.filter((p) => p.price != null && inPer(p.date, per));
      const spend = s.spends.filter((x) => inPer(x.date, per)).reduce((a, x) => a + x.amount, 0);
      const byCur = {};
      for (const p of buys) (byCur[p.currency || 'USD'] ||= []).push(p);
      const rows = Object.entries(byCur).map(([cur, ps]) => {
        const sum = ps.reduce((a, p) => a + p.price, 0);
        const ratio = cur === 'USD' && spend ? sum / spend : null;
        return { name: cur, ids: ps.flatMap((p) => p.targets.filter((t) => t.kind === 'rk').map((t) => t.id)), sort: ratio ?? -1, cells: [ps.length, money(sum, cur), cur === 'USD' ? money(spend) : '—', ratio != null ? `${Math.round(ratio * 100)}%` : 'інша валюта'] };
      });
      rows.sort((a, b) => b.sort - a.sort);
      const usd = rows.find((r) => r.name === 'USD');
      return {
        headline: usd && usd.sort >= 0 ? `Акаунти коштують ${usd.cells[3]} від витрат за період.` : spend ? 'У періоді покупок у USD немає.' : 'У періоді немає витрат — не з чим порівняти.',
        cols: ['Валюта', 'Покупок', 'Сума покупок', 'Витрати', 'Податок'],
        rows,
        uncounted: { n: s.purchases.filter((p) => p.price != null && !p.date).length, why: 'покупки без дати' },
      };
    }
  }
  return null;
}
const GL = (by) => GROUPS.find(([k]) => k === by)?.[1] ?? 'Магазин';
const fmtPct = (v) => (v == null ? '—' : `${v}%`);

// Bubble measure for the map. Size = the number on the bubble; null = dimmed.
export function metricFor(s, q, per) {
  const F = new Map(facts(s, per).map((f) => [f.rk.id, f]));
  const shopAlive = {};
  for (const f of F.values()) {
    if (!f.shopId) continue;
    const a = (shopAlive[f.shopId] ||= { n: 0, alive: 0 });
    a.n++;
    if (!f.life.banned) a.alive++;
  }
  const batchAlive = {};
  for (const f of F.values()) {
    if (!f.batchId) continue;
    const a = (batchAlive[f.batchId] ||= { n: 0, alive: 0 });
    a.n++;
    if (!f.life.banned) a.alive++;
  }
  return (rkId) => {
    const f = F.get(rkId);
    if (!f) return null;
    switch (q) {
      case 'life':
        return f.cohort && f.p?.date ? { v: f.life.days, label: `${f.life.days} д` } : null;
      case 'pay': {
        if (!f.price || !f.hasSpend) return null;
        const v = (per.from ? f.spendPer : f.spendAll) / f.price;
        return { v, label: `×${v.toFixed(1)}` };
      }
      case 'war':
        return f.war ? (f.claim && f.banInPer ? { v: 1, label: 'заміна', tone: 'primary' } : { v: 0.15, label: '' }) : null;
      case 'burn':
        return f.banInPer && f.price != null ? { v: (f.rk.balance || 0) + f.price, label: money((f.rk.balance || 0) + f.price, 'USD', true), tone: 'error' } : null;
      case 'idle':
        return f.price != null && !f.rk.archived && !f.ran && !f.hasSpend && f.rk.mark !== 'off' ? { v: f.price, label: money(f.price, f.cur, true) } : null;
      case 'batch': {
        if (!f.batchId) return null;
        const a = batchAlive[f.batchId];
        const v = pct(a.alive, a.n);
        return { v: Math.max(5, v), label: `${v}%` };
      }
      case 'why':
        return f.offReason && f.offAt && inPer(f.offAt, per) ? { v: 1, label: M.reasonLabel(f.offReason).slice(0, 6), tone: 'error' } : null;
      case 'tax':
        return f.price != null && f.spendAll ? { v: f.price / f.spendAll, label: `${Math.round((f.price / f.spendAll) * 100)}%` } : null;
    }
    return null;
  };
}

// ---------------------------------------------------------------- render
export function renderSummary(el, app, st) {
  const s = app.state();
  const q = QUESTIONS.find((x) => x.k === st.q) ?? QUESTIONS[0];
  const hasBuys = s.purchases.length > 0;
  if (!s.rks.length || !hasBuys) {
    el.innerHTML = String(html`<div class="empty empty-sm">${icon('chart', 28)}<h3>${s.rks.length ? 'Немає даних покупки' : 'Ще немає РК'}</h3>
      <p class="muted">${s.rks.length ? 'Аналітика рахує з покупок і витрат. Запишіть покупку на РК, БМ чи соц — і відповіді з’являться тут.' : 'Додайте соц, БМ і РК або завантажте демо-дані.'}</p>
      <div class="row">${s.rks.length ? html`<button type="button" class="btn btn-primary" data-an="batch">${icon('cart', 18)} Записати покупку партією</button>` : ''}<button type="button" class="btn btn-secondary" data-an="demo">Демо-дані</button></div></div>`);
    return;
  }
  const a = answer(s, q.k, app.period(), st.by);
  el.innerHTML = String(html`<div class="an-head">
      <p class="an-q"><span class="badge badge-secondary">${q.n}</span> ${q.t}</p>
      <h3 class="an-find">${a.headline}</h3>
      <p class="muted small">${q.what}</p>
      ${a.uncounted.n > 0 ? html`<p class="small text-warning">${icon('info', 14)} Не враховано: ${count(a.uncounted.n, 'елемент', 'елементи', 'елементів')} — ${a.uncounted.why}.</p>` : ''}
    </div>
    ${q.by ? html`<div class="seg" role="radiogroup" aria-label="Розріз">${GROUPS.map(([k, l]) => html`<button type="button" role="radio" aria-checked="${st.by === k}" data-by="${k}">${l}</button>`)}</div>` : ''}
    ${
      a.rows.length
        ? html`<div class="table-wrap"><table class="tbl tbl-an"><thead><tr>${a.cols.map((c, i) => html`<th class="${i ? 'n' : ''}" scope="col">${c}</th>`)}</tr></thead>
      <tbody>${a.rows.map(
        (r, i) => html`<tr class="an-row" tabindex="0" aria-pressed="${st.hl === i}" data-row="${i}" title="Підсвітити на карті"><th scope="row">${r.name}</th>${r.cells.map((c) => html`<td class="n">${c}</td>`)}</tr>`,
      )}</tbody></table></div>`
        : html`<p class="muted">Немає рядків для цього питання й періоду.</p>`
    }`);
  el._rows = a.rows;
}
