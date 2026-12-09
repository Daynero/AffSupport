// The side panel: one for a social, a BM or an RK. On a wide screen it floats
// over the right edge of the map or table; on a phone it is a bottom sheet.
// It re-renders from the store on every change, keeping scroll and focus.

import { $, html, raw, esc, money, fmtDate, fmtWhen, count, daysBetween, today } from './dom.js';
import { icon } from './icons.js';
import { menu } from './overlay.js';
import * as M from './model.js';
import * as F from './forms.js';
import * as A from './actions.js';

const rkCount = (n) => count(n, 'РК', 'РК', 'РК');
const KIND = { social: 'Соц', bm: 'БМ', rk: 'РК' };

export function createPanel(app) {
  const el = $('#panel');
  let sel = null;
  let returnTo = null;

  function open(kind, id) {
    const first = !sel;
    if (first) returnTo = document.activeElement;
    sel = { kind, id };
    render();
    el.hidden = false;
    requestAnimationFrame(() => el.classList.add('is-open'));
    document.body.classList.add('has-panel');
    if (first || !el.contains(document.activeElement)) $('.panel-title', el)?.focus({ preventScroll: true });
  }
  function close() {
    if (!sel) return;
    sel = null;
    el.classList.remove('is-open');
    document.body.classList.remove('has-panel');
    setTimeout(() => {
      if (!sel) el.hidden = true;
    }, 320);
    app.onPanelClose?.();
    if (returnTo && document.contains(returnTo)) returnTo.focus({ preventScroll: true });
    returnTo = null;
  }

  function render() {
    if (!sel) return;
    const s = app.state();
    const obj = sel.kind === 'social' ? M.socialOf(s, sel.id) : sel.kind === 'bm' ? M.bmOf(s, sel.id) : M.rkOf(s, sel.id);
    if (!obj) return close();
    const scroll = $('.panel-scroll', el)?.scrollTop ?? 0;
    const focusKey = document.activeElement?.dataset?.key;
    const body = sel.kind === 'social' ? socialBody(s, obj) : sel.kind === 'bm' ? bmBody(s, obj) : rkBody(s, obj);
    el.setAttribute('aria-label', `${KIND[sel.kind]} ${obj.name}`);
    el.innerHTML = String(html`<div class="panel-grip" aria-hidden="true"></div>
      <header class="panel-head">
        <div class="panel-head-text">
          <span class="kind-chip" data-kind="${sel.kind}">${KIND[sel.kind]}</span>
          <h2 class="panel-title" id="panel-title" tabindex="-1" title="${obj.name}">${obj.name}</h2>
          <div class="panel-sub">${sub(s, sel.kind, obj)}</div>
        </div>
        <div class="panel-head-acts">
          <button type="button" class="icon-btn" data-act="edit" aria-label="Змінити ${obj.name}" title="Змінити">${icon('pencil', 18)}</button>
          <button type="button" class="icon-btn" data-act="more" aria-label="Ще дії" aria-haspopup="menu" title="">${icon('more')}</button>
          <button type="button" class="icon-btn" data-act="close" aria-label="Закрити панель" title="">${icon('x')}</button>
        </div>
      </header>
      <div class="panel-scroll">${body}</div>`);
    $('.panel-scroll', el).scrollTop = scroll;
    if (focusKey) el.querySelector(`[data-key="${CSS.escape(focusKey)}"]`)?.focus({ preventScroll: true });
  }

  function sub(s, kind, o) {
    if (kind === 'social') return html`${o.archived ? html`<span class="badge badge-neutral">в архіві</span> ` : ''}${o.state === 'selfie' ? html`<span class="badge badge-error">${icon('selfie', 14)} на селфі</span>` : 'профіль'}`;
    if (kind === 'bm') {
      const home = M.socialOf(s, o.homeSocialId);
      return html`показано в <button type="button" class="link" data-open="social:${home.id}">${home.name}</button>${o.extId ? html` · <span class="mono">${o.extId}</span>` : ''}`;
    }
    const soc = M.socialOf(s, o.socialId);
    const bm = o.bmId ? M.bmOf(s, o.bmId) : null;
    return html`<nav class="crumbs" aria-label="Де лежить"><button type="button" class="link" data-open="social:${soc.id}">${soc.name}</button>${bm ? html` › <button type="button" class="link" data-open="bm:${bm.id}">${bm.name}</button>` : html` <span class="muted">· без БМ</span>`}</nav>`;
  }

  // ---------------------------------------------------------------- RK
  function rkBody(s, r) {
    const st = M.stateOf(s, r);
    const runs = s.runs.filter((x) => x.rkId === r.id);
    const live = runs.filter((x) => x.active);
    const per = app.period();
    const spendP = M.spendOf(s, r.id, per.from, per.to);
    const spendAll = M.spendOf(s, r.id);
    const spends = s.spends.filter((x) => x.rkId === r.id).sort((a, b) => (a.date < b.date ? 1 : -1));
    const w = M.warrantyOf(s, r);
    const life = M.lifeOf(s, r);
    return html`
      ${r.archived ? html`<div class="note note-neutral">${icon('archive', 16)}<span>РК в архіві. <button type="button" class="link" data-act="restoreRk">Відновити</button></span></div>` : ''}
      ${M.hasConflict(s, r) ? html`<div class="note note-warning" role="alert">${icon('alert', 16)}<span><b>Вимкнений, але має запуск.</b> Soty запуск не знімає — перевірте вручну й завершіть запуск нижче.</span></div>` : ''}
      ${w?.claim ? html`<div class="note note-primary">${icon('shield', 16)}<span><b>Можна вимагати заміну.</b> Бан на ${w.banDay}-й день, гарантія ${w.days} д${w.left > 0 ? ` · лишилось ${w.left} д` : ''}.${w.purchase.url ? html` <a class="link" href="${w.purchase.url}" target="_blank" rel="noopener">Замовлення</a>` : ''}</span></div>` : ''}

      <section class="psec" aria-labelledby="ps-state"><h3 class="sec" id="ps-state">Стан</h3>
        <div class="state-line"><span class="state-dot" data-st="${st}" aria-hidden="true"></span><b>${M.STATE_LABEL[st]}</b>${life.days != null ? html`<span class="muted"> · живе ${life.days} д${life.approx ? ' (приблизно)' : ''}</span>` : ''}</div>
        <div class="seg seg-wide" role="radiogroup" aria-label="Позначка РК">
          ${[
            ['', 'Без позначки'],
            ['off', 'Вимкнений'],
            ['idle', 'Неактивний'],
          ].map(([k, t]) => html`<button type="button" role="radio" aria-checked="${(r.mark || '') === k}" data-mark="${k}" data-key="mark-${k}" ${raw(r.archived ? 'disabled' : '')}>${t}</button>`)}
        </div>
        ${
          r.mark === 'off'
            ? html`<div class="reason">
            <div class="chip-radio" role="radiogroup" aria-label="Причина">${M.REASONS.map(([k, l]) => html`<button type="button" role="radio" class="chip-btn" aria-checked="${r.reasonCode === k}" data-reason="${k}" data-key="reason-${k}">${l}</button>`)}</div>
            <input class="input" data-reason-text data-key="reason-text" maxlength="120" value="${r.reasonText ?? ''}" placeholder="Коротко про причину (необов'язково)" aria-label="Причина текстом">
          </div>`
            : ''
        }
      </section>

      <section class="psec" aria-labelledby="ps-run"><h3 class="sec" id="ps-run">Де запущений</h3>
        ${live.length ? html`<ul class="run-list">${live.map((u) => html`<li class="run"><i class="marker" data-m="${u.marker ?? 'slate'}" aria-hidden="true"></i><span class="run-text">${u.text}</span><span class="muted run-when">з ${fmtDate(u.startedAt)}</span><button type="button" class="btn btn-xs btn-ghost" data-endrun="${u.id}" data-key="end-${u.id}">Завершити</button></li>`)}</ul>` : html`<p class="muted">Зараз ніде.</p>`}
        ${r.archived ? '' : html`<button type="button" class="btn btn-sm btn-secondary" data-act="addRun">${icon('plus', 16)} Додати запуск</button>`}
      </section>

      <section class="psec" aria-labelledby="ps-money"><h3 class="sec" id="ps-money">Гроші</h3>
        <div class="kv">
          <label class="kv-cell"><span class="kv-k">Баланс</span><span class="input-suffix"><input class="input input-num input-sm" data-balance data-key="balance" inputmode="decimal" value="${r.balance ?? ''}" aria-label="Баланс"><span>USD</span></span></label>
          <div class="kv-cell"><span class="kv-k">Витрати · ${per.label}</span><b>${spendP ? money(spendP) : '—'}</b></div>
          <div class="kv-cell"><span class="kv-k">Витрати за весь час</span><b>${spendAll ? money(spendAll) : '—'}</b></div>
          ${(() => {
            const p = M.purchaseOf(s, 'rk', r.id);
            return p?.share && spendAll ? html`<div class="kv-cell"><span class="kv-k">Окупність</span><b>×${(spendAll / p.share).toFixed(1)}</b></div>` : '';
          })()}
        </div>
        ${
          spends.length
            ? html`<details class="spends"><summary>${count(spends.length, 'запис', 'записи', 'записів')} витрат</summary><ul class="spend-list">${spends.slice(0, 40).map(
                (x) => html`<li><span>${fmtDate(x.date)}</span><b>${money(x.amount)}</b><button type="button" class="icon-btn icon-btn-sm" data-editspend="${x.id}" aria-label="Змінити витрати за ${fmtDate(x.date)}" title="Змінити">${icon('pencil', 16)}</button><button type="button" class="icon-btn icon-btn-sm" data-delspend="${x.id}" aria-label="Прибрати витрати за ${fmtDate(x.date)}" title="Прибрати">${icon('x', 16)}</button></li>`,
              )}</ul></details>`
            : ''
        }
        <button type="button" class="btn btn-sm btn-secondary" data-act="addSpend">${icon('plus', 16)} Витрати за день</button>
      </section>

      ${purchaseSec(s, 'rk', r)}

      ${
        r.archived
          ? ''
          : html`<section class="psec" aria-labelledby="ps-move"><h3 class="sec" id="ps-move">Перемістити</h3>
        <div class="list">${moveTargets(s, r).map((t) => html`<button type="button" class="list-btn" data-moveto="${t.socialId}|${t.bmId ?? ''}"><span>${t.label}</span><span class="muted">${t.hint}</span></button>`)}</div></section>`
      }

      ${history(rkHistory(s, r))}`;
  }

  function moveTargets(s, r) {
    const out = [];
    const soc = M.socialOf(s, r.socialId);
    if (r.bmId) out.push({ socialId: soc.id, bmId: null, label: `${soc.name} · прямо в соц`, hint: 'без БМ' });
    for (const b of M.bmsShownIn(s, soc.id)) if (b.id !== r.bmId) out.push({ socialId: soc.id, bmId: b.id, label: b.name, hint: rkCount(M.rksIn(s, soc.id, b.id).length) });
    for (const o of M.liveSocials(s)) {
      if (o.id === soc.id) continue;
      for (const b of M.bmsShownIn(s, o.id)) out.push({ socialId: o.id, bmId: b.id, label: `${o.name} › ${b.name}`, hint: 'інший соц' });
    }
    return out.slice(0, 14);
  }

  function rkHistory(s, r) {
    const name = (p) => (p.bmId ? M.bmOf(s, p.bmId)?.name ?? 'БМ' : `${M.socialOf(s, p.socialId)?.name ?? 'соц'} (без БМ)`);
    const lab = (m) => (m ? M.STATE_LABEL[m] : 'без позначки');
    const items = [
      ...(r.marks || []).map((m) => ({ at: m.at, by: m.by, text: `${lab(m.from)} → ${lab(m.to)}${m.reasonCode ? ` · ${M.reasonLabel(m.reasonCode)}` : ''}${m.reasonText ? ` «${m.reasonText}»` : ''}` })),
      ...(r.placement || []).map((p) => ({ at: p.at, by: p.by, text: `${name(p.from)} → ${name(p.to)}${p.note ? ` · ${p.note}` : ''}` })),
      ...s.runs.filter((u) => u.rkId === r.id).flatMap((u) => [{ at: u.startedAt, text: `запуск: ${u.text}` }, ...(u.endedAt ? [{ at: u.endedAt, text: `запуск завершено: ${u.text}` }] : [])]),
      { at: r.createdAt, text: 'створено' },
    ];
    return items;
  }

  // ---------------------------------------------------------------- BM
  function bmBody(s, b) {
    const home = M.socialOf(s, b.homeSocialId);
    const rks = M.allRksOfBm(s, b.id);
    const c = M.counts(s, rks);
    const acc = M.accessOf(s, b.id);
    const others = M.liveSocials(s).filter((x) => !acc.includes(x.id));
    const via = M.workingAccess(s, b).filter((id) => id !== home.id);
    return html`
      ${
        home.state === 'selfie'
          ? via.length
            ? html`<div class="note note-primary">${icon('key', 16)}<span><b>${home.name} на селфі.</b> До БМ є доступ через ${via.map((id) => M.socialOf(s, id).name).join(', ')}.<br><button type="button" class="btn btn-sm btn-primary" data-home="${via[0]}">Показувати в ${M.socialOf(s, via[0]).name}</button></span></div>`
            : html`<div class="note note-error" role="alert">${icon('alert', 16)}<span><b>${home.name} на селфі, а іншого доступу немає.</b> Поки соц не пройде селфі, у БМ не зайти.</span></div>`
          : ''
      }
      <div class="pills">${pill(rkCount(c.total))}${c.on ? pill(`${c.on} запущено`, 'success') : ''}${c.off ? pill(`${c.off} вимкнено`, 'error') : ''}${c.idle ? pill(`${c.idle} неактивні`) : ''}${c.conflict ? pill(`${c.conflict} з розбіжністю`, 'warning') : ''}</div>
      ${b.note ? html`<p class="note-text">${b.note}</p>` : ''}

      <section class="psec" aria-labelledby="ps-acc"><h3 class="sec" id="ps-acc">Доступ до БМ · ${count(acc.length, 'соц', 'соци', 'соців')}</h3>
        <p class="muted small">Права в усіх соців рівні. Якщо один вилетить на селфі, у БМ зайдуть через інший.</p>
        <ul class="acc-list">${acc.map((id) => {
          const x = M.socialOf(s, id);
          const isHome = id === home.id;
          return html`<li class="acc-row"><span class="acc-name">${isHome ? '' : icon('key', 16, 'text-primary')}<button type="button" class="link" data-open="social:${id}">${x.name}</button>${x.state === 'selfie' ? html` <span class="badge badge-error">на селфі</span>` : ''}${x.archived ? html` <span class="badge badge-neutral">в архіві</span>` : ''}</span>
            ${isHome ? html`<span class="muted small">показано тут</span>` : html`<span class="acc-acts"><button type="button" class="btn btn-xs btn-ghost" data-home="${id}">Показувати тут</button><button type="button" class="icon-btn icon-btn-sm" data-unshare="${id}" aria-label="Прибрати доступ ${x.name}" title="Прибрати доступ">${icon('x', 16)}</button></span>`}</li>`;
        })}</ul>
        ${acc.length < 2 ? html`<div class="note note-warning">${icon('alert', 16)}<span>Без резервного соца. Якщо ${home.name} вилетить на селфі, доступ до БМ пропаде.</span></div>` : ''}
        ${others.length ? html`<h4 class="sec-sub">Додати резервний доступ</h4><div class="list">${others.map((x) => html`<button type="button" class="list-btn" data-share="${x.id}"><span>${icon('key', 16)} ${x.name}</span><span class="text-primary small">+ пошарити</span></button>`)}</div>` : ''}
      </section>

      <section class="psec" aria-labelledby="ps-rks"><h3 class="sec" id="ps-rks">РК у БМ</h3>
        ${rks.length ? html`<ul class="mini-list">${rks.map((r) => miniRk(s, r))}</ul>` : html`<p class="muted">Порожній. Додайте РК або перетягніть сюди на карті.</p>`}
        <button type="button" class="btn btn-sm btn-secondary" data-act="addRkHere">${icon('plus', 16)} Додати РК</button>
      </section>

      ${purchaseSec(s, 'bm', b)}

      ${
        others.length
          ? html`<section class="psec" aria-labelledby="ps-full"><h3 class="sec" id="ps-full">Перенести повністю</h3><p class="muted small">${home.name} втратить доступ. РК переходять разом із БМ.</p>
        <div class="list">${M.liveSocials(s)
          .filter((x) => x.id !== home.id)
          .map((x) => html`<button type="button" class="list-btn" data-full="${x.id}"><span>${x.name}</span><span class="muted">з ${rkCount(rks.length)}</span></button>`)}</div></section>`
          : ''
      }
      ${history([...(b.history || [])])}`;
  }

  // ---------------------------------------------------------------- social
  function socialBody(s, o) {
    const bms = M.bmsShownIn(s, o.id);
    const shared = M.bmsSharedInto(s, o.id);
    const direct = M.rksIn(s, o.id, null);
    const all = M.allRksOfSocial(s, o.id);
    const c = M.counts(s, all);
    return html`
      ${o.archived ? html`<div class="note note-neutral">${icon('archive', 16)}<span>Соц в архіві разом зі своїми БМ і РК без резерву. <button type="button" class="link" data-act="restoreSocial">Відновити</button></span></div>` : ''}
      <section class="psec" aria-labelledby="ps-sst"><h3 class="sec" id="ps-sst">Стан соца</h3>
        <div class="seg seg-wide" role="radiogroup" aria-label="Стан соца">
          <button type="button" role="radio" aria-checked="${o.state !== 'selfie'}" data-sst="ok" data-key="sst-ok" ${raw(o.archived ? 'disabled' : '')}>Працює</button>
          <button type="button" role="radio" aria-checked="${o.state === 'selfie'}" data-sst="selfie" data-key="sst-selfie" ${raw(o.archived ? 'disabled' : '')}>${icon('selfie', 16)} Вилетів на селфі</button>
        </div>
        ${o.stateAt ? html`<p class="muted small">${o.state === 'selfie' ? 'На селфі' : 'Працює'} з ${fmtWhen(o.stateAt)}${o.stateBy ? ` · ${o.stateBy}` : ''}</p>` : ''}
        ${
          o.state === 'selfie' && bms.length
            ? html`<ul class="selfie-report">${bms.map((b) => {
                const via = M.workingAccess(s, b).filter((id) => id !== o.id);
                return html`<li class="${via.length ? '' : 'is-lost'}"><button type="button" class="link" data-open="bm:${b.id}">${b.name}</button> — ${via.length ? html`доступ через ${via.map((id) => M.socialOf(s, id).name).join(', ')}` : html`<b>немає доступу</b>`}</li>`;
              })}</ul>`
            : ''
        }
      </section>
      <div class="pills">${pill(count(bms.length, 'БМ', 'БМ', 'БМ'))}${pill(rkCount(c.total))}${c.on ? pill(`${c.on} запущено`, 'success') : ''}${c.off ? pill(`${c.off} вимкнено`, 'error') : ''}${shared.length ? pill(`${shared.length} резерв`, 'primary') : ''}</div>
      ${o.note ? html`<p class="note-text">${o.note}</p>` : ''}

      <section class="psec" aria-labelledby="ps-bms"><h3 class="sec" id="ps-bms">БМ, показані тут</h3>
        ${
          bms.length
            ? html`<div class="list">${bms.map((b) => {
                const n = M.reserveOf(s, b).length;
                return html`<button type="button" class="list-btn" data-open="bm:${b.id}"><span>${b.name} <span class="muted">· ${rkCount(M.allRksOfBm(s, b.id).length)}</span></span><span class="${n ? 'text-primary' : 'text-warning'} small">${n ? html`${icon('key', 14)} ще в ${count(n, 'соці', 'соцах', 'соцах')}` : 'без резерву'}</span></button>`;
              })}</div>`
            : html`<p class="muted">Немає.</p>`
        }
        <button type="button" class="btn btn-sm btn-secondary" data-act="addBmHere">${icon('plus', 16)} Додати БМ</button>
      </section>

      <section class="psec" aria-labelledby="ps-res"><h3 class="sec" id="ps-res">Резервний доступ до</h3>
        ${shared.length ? html`<div class="list">${shared.map((b) => html`<button type="button" class="list-btn" data-open="bm:${b.id}"><span>${icon('key', 14, 'text-primary')} ${b.name}</span><span class="muted small">показано в ${M.socialOf(s, b.homeSocialId).name}</span></button>`)}</div>` : html`<p class="muted small">Немає. Відкрийте БМ іншого соца й пошарте його сюди.</p>`}
      </section>

      <section class="psec" aria-labelledby="ps-direct"><h3 class="sec" id="ps-direct">РК прямо в соці</h3>
        ${direct.length ? html`<ul class="mini-list">${direct.map((r) => miniRk(s, r))}</ul>` : html`<p class="muted small">Немає.</p>`}
        <button type="button" class="btn btn-sm btn-secondary" data-act="addRkHere">${icon('plus', 16)} Додати РК</button>
      </section>

      ${purchaseSec(s, 'social', o)}

      ${o.archived ? '' : html`<section class="psec"><h3 class="sec">Архів</h3><button type="button" class="btn btn-danger-soft btn-block" data-act="archiveSocial">${icon('archive', 18)} Архівувати соц…</button></section>`}
      ${history([...(o.history || [])])}`;
  }

  // ---------------------------------------------------------------- shared bits
  function pill(t, tone = 'neutral') {
    return html`<span class="badge badge-${tone}">${t}</span>`;
  }
  function miniRk(s, r) {
    const st = M.stateOf(s, r);
    return html`<li><button type="button" class="mini-btn" data-open="rk:${r.id}"><span class="state-dot" data-st="${st}" aria-hidden="true"></span><span class="mini-name">${r.name}</span><span class="muted small">${M.hasConflict(s, r) ? 'вимкнений, але має запуск' : M.STATE_LABEL[st]}</span></button></li>`;
  }
  function purchaseSec(s, kind, o) {
    const p = M.purchaseOf(s, kind, o.id);
    const shop = p?.shopId ? M.shopOf(s, p.shopId) : null;
    const type = p?.typeId ? M.typeOf(s, p.typeId) : null;
    const warLeft = p?.warrantyDays && p?.date ? p.warrantyDays - daysBetween(p.date, today()) : null;
    return html`<section class="psec" aria-labelledby="ps-buy-${kind}"><h3 class="sec" id="ps-buy-${kind}">Покупка</h3>
      ${
        p
          ? html`<div class="kv kv-box">
          <div class="kv-cell"><span class="kv-k">Магазин</span>${shop?.name ?? '—'}</div>
          <div class="kv-cell"><span class="kv-k">Ціна</span>${p.price != null ? (p.batchSize > 1 ? html`${money(p.share, p.currency)} <span class="muted small">з ${money(p.price, p.currency)}</span>` : money(p.price, p.currency)) : '—'}</div>
          <div class="kv-cell"><span class="kv-k">Куплено</span>${p.date ? `${fmtDate(p.date)} · ${daysBetween(p.date, today())} д тому` : '—'}</div>
          <div class="kv-cell"><span class="kv-k">Гарантія</span>${p.warrantyDays ? `${p.warrantyDays} д${warLeft > 0 ? ` · лишилось ${warLeft}` : ' · минула'}` : '—'}</div>
          ${type ? html`<div class="kv-cell"><span class="kv-k">Тип</span>${type.name}</div>` : ''}
          ${p.orderNo ? html`<div class="kv-cell"><span class="kv-k">Замовлення</span><span class="mono">${p.orderNo}</span></div>` : ''}
          ${p.url ? html`<div class="kv-cell is-wide"><span class="kv-k">Посилання</span><a class="link" href="${p.url}" target="_blank" rel="noopener">${icon('link', 14)} ${p.url.replace(/^https?:\/\//, '').slice(0, 42)}</a></div>` : ''}
          ${p.batchSize > 1 ? html`<div class="kv-cell is-wide"><span class="kv-k">Партія · ${p.batchSize} шт.</span>${batchNames(s, p)}</div>` : ''}
          ${p.note ? html`<div class="kv-cell is-wide"><span class="kv-k">Нотатка</span>${p.note}</div>` : ''}
        </div><button type="button" class="btn btn-sm btn-ghost" data-act="buy" data-kind="${kind}">${icon('pencil', 16)} Змінити покупку</button>`
          : html`<div class="empty-inline"><span class="muted">Покупку не записано.</span>
          <div class="row"><button type="button" class="btn btn-sm btn-secondary" data-act="buy" data-kind="${kind}">${icon('cart', 16)} Записати</button><button type="button" class="btn btn-sm btn-ghost" data-act="scan" title="Скрін-сканер 084 заповнить цю картку">${icon('scan', 16)} Сканувати скрін</button></div></div>`
      }</section>`;
  }
  function batchNames(s, p) {
    return p.targets.map((t, i) => {
      const o = t.kind === 'rk' ? M.rkOf(s, t.id) : t.kind === 'bm' ? M.bmOf(s, t.id) : M.socialOf(s, t.id);
      return html`${i ? ', ' : ''}<button type="button" class="link" data-open="${t.kind}:${t.id}">${o?.name ?? '—'}</button>`;
    });
  }
  function history(items) {
    const list = items.filter((x) => x.at).sort((a, b) => (a.at < b.at ? 1 : -1));
    if (!list.length) return '';
    return html`<section class="psec"><details class="hist" ${raw(list.length <= 4 ? 'open' : '')}><summary class="sec">${icon('history', 14)} Історія · ${list.length}</summary>
      <ol class="hist-list">${list.slice(0, 60).map((h) => html`<li><span class="muted">${fmtWhen(h.at)}${h.by ? ` · ${h.by}` : ''}</span><span>${h.text}</span></li>`)}</ol></details></section>`;
  }

  // ---------------------------------------------------------------- events
  el.addEventListener('click', async (e) => {
    const b = e.target.closest('button, a');
    if (!b || !sel) return;
    const s = app.state();
    const d = b.dataset;
    const cur = sel;
    const obj = cur.kind === 'social' ? M.socialOf(s, cur.id) : cur.kind === 'bm' ? M.bmOf(s, cur.id) : M.rkOf(s, cur.id);
    if (d.open) {
      const [k, id] = d.open.split(':');
      return app.select(k, id);
    }
    if (d.act === 'close') return close();
    if (d.act === 'edit') return cur.kind === 'social' ? F.socialForm(app, obj) : cur.kind === 'bm' ? F.bmForm(app, obj) : F.rkForm(app, obj);
    if (d.act === 'more') return moreMenu(b, cur, obj);
    if (d.mark !== undefined) {
      const m = d.mark || null;
      if ((obj.mark || null) === m) return;
      app.store.setRkMark(obj.id, m, null, null);
      app.signal('rk_mark', { from: obj.mark ?? null, to: m });
      return app.done(m === 'off' ? `${obj.name}: вимкнений. Вкажіть причину нижче` : m === 'idle' ? `${obj.name}: неактивний` : `${obj.name}: позначку знято`);
    }
    if (d.reason) {
      app.store.setRkReason(obj.id, obj.reasonCode === d.reason ? null : d.reason, obj.reasonText);
      return;
    }
    if (d.endrun) {
      app.store.endRun(d.endrun);
      return app.done('Запуск завершено');
    }
    if (d.act === 'addRun') return F.runForm(app, obj);
    if (d.act === 'addSpend') return F.spendForm(app, obj);
    if (d.editspend) return F.spendForm(app, obj, s.spends.find((x) => x.id === d.editspend));
    if (d.delspend) {
      app.store.removeSpend(d.delspend);
      return app.done('Витрати прибрано');
    }
    if (d.act === 'buy') return F.purchaseForm(app, { kind: cur.kind, id: cur.id }, obj.name);
    if (d.act === 'scan') return app.toast('Скрін-сканер 084 заповнить цю картку. У пісочниці його немає — запишіть вручну.');
    if (d.moveto) {
      const [socialId, bmId] = d.moveto.split('|');
      return A.moveRk(app, obj.id, { socialId, bmId: bmId || null }, 'menu');
    }
    if (d.act === 'restoreRk') {
      app.store.restoreRk(obj.id);
      return app.done(`${obj.name} відновлено`);
    }
    if (d.home) {
      app.store.setBmHome(obj.id, d.home);
      return app.done(`${obj.name} тепер показано в ${M.socialOf(s, d.home).name}`);
    }
    if (d.unshare) return A.unshare(app, obj.id, d.unshare);
    if (d.share) {
      app.store.shareBm(obj.id, d.share);
      return app.done(`${obj.name} пошарено в ${M.socialOf(s, d.share).name}`);
    }
    if (d.full) return A.moveBmFull(app, obj.id, d.full);
    if (d.act === 'addRkHere') return F.rkForm(app, null, cur.kind === 'bm' ? { socialId: obj.homeSocialId, bmId: obj.id } : { socialId: obj.id, bmId: null });
    if (d.act === 'addBmHere') return F.bmForm(app, null, { socialId: obj.id });
    if (d.sst) {
      if ((obj.state === 'selfie') === (d.sst === 'selfie')) return;
      app.store.setSocialState(obj.id, d.sst);
      return app.done(d.sst === 'selfie' ? `${obj.name} вилетів на селфі` : `${obj.name} знову працює`);
    }
    if (d.act === 'archiveSocial') return A.archiveSocial(app, obj.id);
    if (d.act === 'restoreSocial') {
      app.store.restoreSocial(obj.id);
      return app.done(`${obj.name} відновлено`);
    }
  });

  el.addEventListener('change', (e) => {
    if (!sel) return;
    const t = e.target;
    const s = app.state();
    if (t.matches('[data-balance]')) {
      const v = Number(t.value.replace(',', '.'));
      if (t.value.trim() === '' || !Number.isFinite(v) || v < 0) {
        t.setAttribute('aria-invalid', 'true');
        app.toast('Баланс — число, не менше нуля.', { tone: 'error' });
        return;
      }
      t.removeAttribute('aria-invalid');
      const r = M.rkOf(s, sel.id);
      if (r.balance !== v) {
        app.store.setBalance(sel.id, v);
        app.done(`Баланс ${r.name}: ${money(v)}`);
      }
    }
    if (t.matches('[data-reason-text]')) {
      const r = M.rkOf(s, sel.id);
      const v = t.value.trim() || null;
      if (v !== (r.reasonText ?? null)) app.store.setRkReason(sel.id, r.reasonCode, v);
    }
  });
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.matches('input[data-balance], input[data-reason-text]')) e.target.blur();
  });

  async function moreMenu(anchor, cur, obj) {
    const items =
      cur.kind === 'rk'
        ? [
            { label: 'Перемістити…', icon: 'move', value: 'move' },
            { label: 'Покупка партією…', icon: 'layers', value: 'batch' },
            '-',
            obj.archived ? { label: 'Відновити з архіву', icon: 'restore', value: 'restore' } : { label: 'Архівувати', icon: 'archive', value: 'archive' },
            { label: 'Видалити…', icon: 'trash', value: 'delete', danger: true },
          ]
        : cur.kind === 'bm'
          ? [
              { label: 'Додати РК сюди', icon: 'plus', value: 'addRk' },
              { label: 'Покупка партією…', icon: 'layers', value: 'batch' },
              '-',
              { label: 'Видалити БМ…', icon: 'trash', value: 'delete', danger: true },
            ]
          : [
              { label: 'Додати БМ', icon: 'briefcase', value: 'addBm' },
              { label: 'Додати РК', icon: 'megaphone', value: 'addRk' },
              '-',
              obj.archived ? { label: 'Відновити з архіву', icon: 'restore', value: 'restore' } : { label: 'Архівувати…', icon: 'archive', value: 'archive' },
              { label: 'Видалити…', icon: 'trash', value: 'delete', danger: true },
            ];
    const v = await menu(anchor, items);
    if (!v) return;
    if (cur.kind === 'rk') {
      if (v === 'move') return F.moveRkForm(app, obj);
      if (v === 'batch') return F.batchForm(app, [{ kind: 'rk', id: obj.id }]);
      if (v === 'archive') {
        app.store.archiveRk(obj.id);
        return app.done(`${obj.name} в архіві`, 'Відновити');
      }
      if (v === 'restore') {
        app.store.restoreRk(obj.id);
        return app.done(`${obj.name} відновлено`);
      }
      if (v === 'delete') return A.deleteRk(app, obj.id);
    }
    if (cur.kind === 'bm') {
      if (v === 'addRk') return F.rkForm(app, null, { socialId: obj.homeSocialId, bmId: obj.id });
      if (v === 'batch') return F.batchForm(app, [{ kind: 'bm', id: obj.id }]);
      if (v === 'delete') return A.deleteBm(app, obj.id);
    }
    if (cur.kind === 'social') {
      if (v === 'addBm') return F.bmForm(app, null, { socialId: obj.id });
      if (v === 'addRk') return F.rkForm(app, null, { socialId: obj.id, bmId: null });
      if (v === 'archive') return A.archiveSocial(app, obj.id);
      if (v === 'restore') {
        app.store.restoreSocial(obj.id);
        return app.done(`${obj.name} відновлено`);
      }
      if (v === 'delete') return A.deleteSocial(app, obj.id);
    }
  }

  return { open, close, render, current: () => sel, el };
}

export { esc };
