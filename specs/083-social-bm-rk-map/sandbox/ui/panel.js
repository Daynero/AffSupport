// The side panel: one for a social, a BM or an RK. On a wide screen it floats
// over the right edge of the map or table; on a phone it is a bottom sheet.
// It re-renders from the store on every change, keeping scroll and focus.
// Every derived fact comes from the store's `sel` (CONTRACT.md §5).

import { $, html, raw, esc, fmtDate, fmtWhen, count, daysBetween, today, copyText } from './dom.js';
import { icon } from './icons.js';
import { menu } from './overlay.js';
import * as M from './model.js';
import * as F from './forms.js';
import * as A from './actions.js';

const rkCount = (n) => count(n, 'РК', 'РК', 'РК');
const KIND = { social: 'Соц', bm: 'БМ', rk: 'РК' };
const sName = (s, id) => M.sel.social(s, id)?.name ?? '—';

export function createPanel(app) {
  const el = $('#panel');
  let cur = null;
  let returnTo = null;

  function open(kind, id) {
    const first = !cur;
    // Opened from outside the panel (the table, the «Додати» button…): that
    // is where focus goes back on close, not to whatever opened it first.
    if (first || !el.contains(document.activeElement)) returnTo = document.activeElement;
    cur = { kind, id };
    render();
    el.hidden = false;
    requestAnimationFrame(() => el.classList.add('is-open'));
    document.body.classList.add('has-panel');
    if (first) app.onPanelOpen?.(el);
    if (first || !el.contains(document.activeElement)) $('.panel-title', el)?.focus({ preventScroll: true });
  }
  function close() {
    if (!cur) return;
    cur = null;
    el.classList.remove('is-full');
    el.classList.remove('is-open');
    document.body.classList.remove('has-panel');
    setTimeout(() => {
      if (!cur) el.hidden = true;
    }, 320);
    app.onPanelClose?.();
    if (returnTo && document.contains(returnTo)) returnTo.focus({ preventScroll: true });
    returnTo = null;
  }

  function render() {
    if (!cur) return;
    const s = app.state();
    const obj = M.objOf(s, cur.kind, cur.id);
    if (!obj) return close();
    const scroll = $('.panel-scroll', el)?.scrollTop ?? 0;
    const focusKey = document.activeElement?.dataset?.key;
    const body = cur.kind === 'social' ? socialBody(s, obj) : cur.kind === 'bm' ? bmBody(s, obj) : rkBody(s, obj);
    const title = cur.kind === 'bm' ? M.bmLabel(obj) : obj.name;
    el.setAttribute('aria-label', `${KIND[cur.kind]} ${title}`);
    const full = el.classList.contains('is-full');
    el.innerHTML = String(html`<button type="button" class="panel-grip" data-act="grip" aria-label="${full ? 'Згорнути панель' : 'Розгорнути панель'}" aria-expanded="${full}"></button>
      <header class="panel-head">
        <div class="panel-head-text">
          <span class="kind-chip" data-kind="${cur.kind}">${KIND[cur.kind]}</span>
          <h2 class="panel-title ${cur.kind === 'rk' || (cur.kind === 'bm' && !obj.name) ? 'mono' : ''}" id="panel-title" tabindex="-1" title="${title}">${title}</h2>
          <div class="panel-sub">${sub(s, cur.kind, obj)}</div>
        </div>
        <div class="panel-head-acts">
          <button type="button" class="icon-btn" data-act="edit" aria-label="Змінити ${title}" title="Змінити">${icon('pencil', 18)}</button>
          <button type="button" class="icon-btn" data-act="more" aria-label="Ще дії" aria-haspopup="menu" title="">${icon('more')}</button>
          <button type="button" class="icon-btn" data-act="close" aria-label="Закрити панель" title="">${icon('x')}</button>
        </div>
      </header>
      <div class="panel-scroll">${body}</div>`);
    $('.panel-scroll', el).scrollTop = scroll;
    if (focusKey) el.querySelector(`[data-key="${CSS.escape(focusKey)}"]`)?.focus({ preventScroll: true });
  }

  function sub(s, kind, o) {
    if (kind === 'social') return html`${o.archivedAt ? html`<span class="badge badge-neutral">в архіві</span> ` : ''}${o.accessState === 'selfie' ? html`<span class="badge badge-error">${icon('selfie', 14)} на селфі</span>` : ''}`;
    // the BM's ID is always in sight, with a copy button
    if (kind === 'bm')
      return html`<span class="id-line">${o.name ? html`<span class="mono">${o.externalId}</span>` : ''}<button type="button" class="icon-btn icon-btn-sm" data-copyid="${o.externalId}" aria-label="Копіювати ID БМ" title="Копіювати ID">${icon('copy', 16)}</button></span><button type="button" class="link" data-open="social:${o.displaySocialId}">${sName(s, o.displaySocialId)}</button>`;
    const bm = o.bmId ? M.sel.bm(s, o.bmId) : null;
    return html`<nav class="crumbs" aria-label="Де лежить"><button type="button" class="link" data-open="social:${o.socialId}">${sName(s, o.socialId)}</button>${bm ? html` › <button type="button" class="link" data-open="bm:${bm.id}">${M.bmShort(bm)}</button>` : html` <span class="muted">· без БМ</span>`}</nav>`;
  }

  // ---------------------------------------------------------------- RK
  function rkBody(s, r) {
    const st = M.sel.stateOf(s, r);
    const archived = st === 'archived';
    const live = M.sel.activeRuns(s, r.id);
    const past = M.sel.runsOf(s, r.id).filter((u) => !u.active);
    const per = app.period();
    const spendP = M.sel.sumFinance(s, r.id, 'spend', { from: per.from ?? undefined, to: per.to ?? undefined });
    const spendAll = M.sel.sumFinance(s, r.id, 'spend');
    const spends = M.sel.financeOf(s, r.id, { metric: 'spend' }).reverse();
    const balance = M.sel.balanceOf(s, r.id);
    const share = M.sel.purchaseShare(s, 'rk', r.id);
    const w = M.warrantyOf(s, r);
    const life = M.lifeOf(s, r);
    const socArchived = !!M.sel.social(s, r.socialId)?.archivedAt;
    return html`
      ${archived ? html`<div class="note note-neutral">${icon('archive', 16)}<span>${socArchived ? 'Соц в архіві.' : html`В архіві. <button type="button" class="link" data-act="restoreRk">Відновити</button>`}</span></div>` : ''}
      ${M.sel.hasConflict(s, r) ? html`<div class="note note-warning" role="alert">${icon('alert', 16)}<span><b>Вимкнений, але має запуск.</b></span></div>` : ''}
      ${w?.claim && w.left >= 0 ? html`<div class="note note-secondary">${icon('shield', 16)}<span><b>Можна вимагати заміну.</b> Бан на ${w.banDay}-й день · гарантія ще ${w.left} д.${w.purchase.url ? html` <a class="link" href="${w.purchase.url}" target="_blank" rel="noopener">Замовлення</a>` : ''}</span></div>` : ''}

      <section class="psec" aria-labelledby="ps-state"><h3 class="sec" id="ps-state">Стан</h3>
        <div class="state-line"><span class="state-dot" data-st="${st}" aria-hidden="true"></span><b>${M.STATE_LABEL[st]}</b><span class="muted"> · живе ${life.days} д</span></div>
        <div class="seg seg-wide" role="radiogroup" aria-label="Позначка РК">
          ${[
            ['', 'Без позначки'],
            ['disabled', 'Вимкнений'],
            ['inactive', 'Неактивний'],
          ].map(([k, t]) => html`<button type="button" role="radio" aria-checked="${(r.mark || '') === k}" data-mark="${k}" data-key="mark-${k}" ${raw(archived ? 'disabled' : '')}>${t}</button>`)}
        </div>
        ${
          r.mark === 'disabled'
            ? html`<div class="reason">
            <div class="chip-radio" role="radiogroup" aria-label="Причина">${M.REASONS().map(([k, l]) => html`<button type="button" role="radio" class="chip-btn" aria-checked="${r.markReason === k}" data-reason="${k}" data-key="reason-${k}" ${raw(archived ? 'disabled' : '')}>${l}</button>`)}</div>
            <input class="input input-sm" data-reason-text data-key="reason-text" maxlength="${M.LIMITS.markText}" value="${r.markText ?? ''}" placeholder="Коротко про причину" aria-label="Причина текстом" ${raw(archived ? 'disabled' : '')}>
          </div>`
            : ''
        }
      </section>

      <section class="psec" aria-labelledby="ps-run"><h3 class="sec" id="ps-run">Де запущений</h3>
        ${live.length ? html`<ul class="run-list">${live.map((u) => html`<li class="run"><i class="marker" data-m="${u.marker || 'grey'}" aria-hidden="true"></i><button type="button" class="run-text link-plain" data-editrun="${u.id}" title="Змінити">${u.text}</button><span class="muted run-when">з ${fmtDate(u.startedAt)}</span><button type="button" class="btn btn-xs btn-ghost" data-endrun="${u.id}" data-key="end-${u.id}">Завершити</button></li>`)}</ul>` : html`<p class="muted">${r.busy ? 'Зайнятий, без запуску.' : 'Ніде.'}</p>`}
        ${archived ? '' : html`<button type="button" class="btn btn-sm btn-secondary" data-act="addRun">${icon('plus', 16)} Додати запуск</button>`}
        ${past.length ? html`<details class="spends"><summary>${count(past.length, 'завершений запуск', 'завершені запуски', 'завершених запусків')}</summary><ul class="spend-list">${past.slice(0, 20).map((u) => html`<li><span>${u.text}</span><span class="muted">${fmtDate(u.startedAt)} – ${fmtDate(u.endedAt)}</span><button type="button" class="icon-btn icon-btn-sm" data-delrun="${u.id}" aria-label="Прибрати запуск ${u.text}" title="Прибрати">${icon('x', 16)}</button></li>`)}</ul></details>` : ''}
      </section>

      <section class="psec" aria-labelledby="ps-money"><h3 class="sec" id="ps-money">Гроші</h3>
        <div class="kv">
          <label class="kv-cell"><span class="kv-k">Баланс сьогодні</span><span class="affix"><input class="input input-num" data-balance data-key="balance" inputmode="decimal" value="${M.fromCents(balance)}" placeholder="0.00" aria-label="Баланс сьогодні" aria-describedby="bal-err" autocomplete="off" ${raw(archived ? 'disabled' : '')}><span class="affix-unit">USD</span></span><span class="field-error" id="bal-err" role="alert" hidden></span></label>
          ${per.key === 'all' ? '' : html`<div class="kv-cell"><span class="kv-k">Витрати · ${per.label}</span><b>${M.money(spendP)}</b></div>`}
          <div class="kv-cell"><span class="kv-k">Витрати за весь час</span><b>${M.money(spendAll)}</b></div>
          ${share?.shareCents && spendAll != null && (share.purchase.currency ?? 'USD') === 'USD' ? html`<div class="kv-cell"><span class="kv-k">Окупність</span><b>×${(spendAll / share.shareCents).toFixed(1)}</b></div>` : ''}
        </div>
        ${
          spends.length
            ? html`<details class="spends"><summary>${count(spends.length, 'запис', 'записи', 'записів')} витрат</summary><ul class="spend-list">${spends.slice(0, 40).map(
                (x) => html`<li><span>${fmtDate(x.date)}</span><b>${M.money(x.amountCents)}</b><button type="button" class="icon-btn icon-btn-sm" data-editspend="${x.date}" aria-label="Змінити витрати за ${fmtDate(x.date)}" title="Змінити">${icon('pencil', 16)}</button><button type="button" class="icon-btn icon-btn-sm" data-delspend="${x.date}" aria-label="Прибрати витрати за ${fmtDate(x.date)}" title="Прибрати">${icon('x', 16)}</button></li>`,
              )}</ul></details>`
            : ''
        }
        ${archived ? '' : html`<button type="button" class="btn btn-sm btn-secondary" data-act="addSpend">${icon('plus', 16)} Витрати за день</button>`}
      </section>

      ${purchaseSec(s, 'rk', r)}

      ${
        archived
          ? ''
          : html`<section class="psec" aria-labelledby="ps-move"><h3 class="sec" id="ps-move">Перемістити</h3>
        <div class="list">${moveTargets(s, r).map((t) => html`<button type="button" class="list-btn" data-moveto="${t.socialId}|${t.bmId ?? ''}"><span>${t.label}</span><span class="muted">${t.hint}</span></button>`)}</div>
        <button type="button" class="btn btn-sm btn-ghost" data-act="moveAny">${icon('move', 16)} Інше місце…</button></section>`
      }

      ${history(M.sel.historyOf(s, 'rk', r.id))}`;
  }

  function moveTargets(s, r) {
    const out = [];
    if (r.bmId) out.push({ socialId: r.socialId, bmId: null, label: `${sName(s, r.socialId)} · без БМ`, hint: '' });
    for (const b of M.sel.bmsIn(s, r.socialId)) if (b.id !== r.bmId) out.push({ socialId: r.socialId, bmId: b.id, label: M.bmLabel(b), hint: rkCount(M.sel.bmSummary(s, b.id).total) });
    return out.slice(0, 10);
  }

  // ---------------------------------------------------------------- BM
  function bmBody(s, b) {
    const home = M.sel.social(s, b.displaySocialId);
    const c = M.sel.bmSummary(s, b.id);
    const rks = M.sel.rksIn(s, { socialId: b.displaySocialId, bmId: b.id }, { archived: app.filters().archive });
    const acc = M.sel.accessOf(s, b.id);
    const others = M.sel.socials(s).filter((x) => !acc.some((a) => a.socialId === x.id));
    const reach = M.sel.reachOf(s, b.id);
    return html`
      ${
        reach.status === 'via'
          ? html`<div class="note note-secondary">${icon('key', 16)}<span><b>${home.name} на селфі.</b> Доступ через ${acc.filter((a) => !a.display && !a.selfie && !a.archived).map((a) => sName(s, a.socialId)).join(', ')}.<br><button type="button" class="btn btn-sm btn-primary" data-home="${reach.viaSocialId}">Зробити основним ${sName(s, reach.viaSocialId)}</button></span></div>`
          : reach.status === 'none'
            ? html`<div class="note note-error" role="alert">${icon('alert', 16)}<span><b>Немає доступу.</b> ${home.accessState === 'selfie' ? `${home.name} на селфі.` : ''}</span></div>`
            : ''
      }
      <div class="pills">${pill(rkCount(c.total))}${c.running ? pill(`${c.running} запущено`, 'success') : ''}${c.disabled ? pill(`${c.disabled} вимкнено`, 'error') : ''}${c.inactive ? pill(`${c.inactive} неактивні`) : ''}${c.conflict ? pill(`${c.conflict} вимкнений із запуском`, 'warning') : ''}${c.archived ? pill(`${c.archived} в архіві`) : ''}</div>
      ${b.note ? html`<p class="note-text">${b.note}</p>` : ''}

      <section class="psec" aria-labelledby="ps-acc"><h3 class="sec" id="ps-acc">Доступ · ${count(acc.length, 'соц', 'соци', 'соців')}</h3>
        <ul class="acc-list">${acc.map(
          (a) => html`<li class="acc-row"><span class="acc-name">${a.display ? '' : icon('key', 16, 'text-secondary')}<button type="button" class="link" data-open="social:${a.socialId}">${sName(s, a.socialId)}</button>${a.selfie ? html` <span class="badge badge-error">на селфі</span>` : ''}${a.archived ? html` <span class="badge badge-neutral">в архіві</span>` : ''}<span class="muted small">${a.display ? 'Основний соц' : 'Резерв'}</span></span>
            ${a.display ? '' : html`<span class="acc-acts">${a.archived ? '' : html`<button type="button" class="btn btn-xs btn-ghost" data-home="${a.socialId}">Зробити основним</button>`}<button type="button" class="icon-btn icon-btn-sm" data-unshare="${a.socialId}" aria-label="Прибрати доступ ${sName(s, a.socialId)}" title="Прибрати доступ">${icon('x', 16)}</button></span>`}</li>`,
        )}</ul>
        ${M.sel.hasReserve(s, b.id) ? '' : html`<div class="note note-warning">${icon('alert', 16)}<span>Без резерву.</span></div>`}
        ${others.length ? html`<button type="button" class="btn btn-sm btn-secondary" data-act="addReserve">${icon('key', 16)} Додати резервний доступ…</button>` : ''}
      </section>

      <section class="psec" aria-labelledby="ps-rks"><h3 class="sec" id="ps-rks">РК у БМ</h3>
        ${rks.length ? html`<ul class="mini-list">${rks.map((r) => miniRk(s, r))}</ul>` : html`<p class="muted">Немає РК.</p>`}
        <button type="button" class="btn btn-sm btn-secondary" data-act="addRkHere">${icon('plus', 16)} Додати РК</button>
      </section>

      ${purchaseSec(s, 'bm', b)}

      ${
        others.length || acc.length > 1
          ? html`<section class="psec" aria-labelledby="ps-full"><h3 class="sec" id="ps-full">Перенести в інший соц</h3>
        <div class="list">${M.sel
          .socials(s)
          .filter((x) => x.id !== home.id)
          .map((x) => html`<button type="button" class="list-btn" data-full="${x.id}"><span>${x.name}</span><span class="muted">з ${rkCount(c.total)}</span></button>`)}</div></section>`
          : ''
      }
      ${history(M.sel.historyOf(s, 'bm', b.id))}`;
  }

  // ---------------------------------------------------------------- social
  function socialBody(s, o) {
    const bms = M.sel.bmsIn(s, o.id);
    const shared = M.sel.sharedInto(s, o.id);
    const direct = M.sel.rksIn(s, { socialId: o.id, bmId: null }, { archived: app.filters().archive || !!o.archivedAt });
    const c = M.sel.socialSummary(s, o.id);
    const selfie = o.accessState === 'selfie';
    const arch = !!o.archivedAt;
    return html`
      ${arch ? html`<div class="note note-neutral">${icon('archive', 16)}<span>В архіві. <button type="button" class="link" data-act="restoreSocial">Відновити</button></span></div>` : ''}
      <section class="psec" aria-labelledby="ps-sst"><h3 class="sec" id="ps-sst">Стан соца</h3>
        <div class="seg seg-wide" role="radiogroup" aria-label="Стан соца">
          <button type="button" role="radio" aria-checked="${!selfie}" data-sst="working" data-key="sst-working" ${raw(arch ? 'disabled' : '')}>Працює</button>
          <button type="button" role="radio" aria-checked="${selfie}" data-sst="selfie" data-key="sst-selfie" ${raw(arch ? 'disabled' : '')}>${icon('selfie', 16)} Вилетів на селфі</button>
        </div>
        ${o.accessStateAt ? html`<p class="muted small">${selfie ? 'На селфі' : 'Працює'} з ${fmtWhen(o.accessStateAt)}${o.accessStateBy ? ` · ${o.accessStateBy}` : ''}</p>` : ''}
        ${
          selfie && bms.length
            ? html`<ul class="selfie-report">${bms.map((b) => {
                const r = M.sel.reachOf(s, b.id);
                return html`<li class="${r.status === 'none' ? 'is-lost' : ''}"><button type="button" class="link" data-open="bm:${b.id}">${M.bmLabel(b)}</button> — ${r.status === 'via' ? html`доступ через ${sName(s, r.viaSocialId)}` : html`<b>немає доступу</b>`}</li>`;
              })}</ul>`
            : ''
        }
      </section>
      <div class="pills">${pill(count(c.bms, 'БМ', 'БМ', 'БМ'))}${pill(rkCount(c.rks))}${c.running ? pill(`${c.running} запущено`, 'success') : ''}${c.disabled ? pill(`${c.disabled} вимкнено`, 'error') : ''}${c.sharedIn ? pill(`${c.sharedIn} резерв`, 'primary') : ''}${c.ownWithoutReserve ? pill(`${c.ownWithoutReserve} без резерву`, 'warning') : ''}</div>
      ${o.note ? html`<p class="note-text">${o.note}</p>` : ''}

      <section class="psec" aria-labelledby="ps-bms"><h3 class="sec" id="ps-bms">БМ</h3>
        ${
          bms.length
            ? html`<div class="list">${bms.map((b) => {
                const n = M.sel.accessOf(s, b.id).filter((a) => !a.display && !a.archived).length;
                return html`<button type="button" class="list-btn" data-open="bm:${b.id}"><span>${M.bmLabel(b)} <span class="muted">· ${rkCount(M.sel.bmSummary(s, b.id).total)}</span></span><span class="${n ? 'text-secondary' : 'text-warning'} small">${n ? html`${icon('key', 14)} резерв у ${count(n, 'соці', 'соцах', 'соцах')}` : 'без резерву'}</span></button>`;
              })}</div>`
            : html`<p class="muted">Немає.</p>`
        }
        ${arch ? '' : html`<button type="button" class="btn btn-sm btn-secondary" data-act="addBmHere">${icon('plus', 16)} Додати БМ</button>`}
      </section>

      <section class="psec" aria-labelledby="ps-res"><h3 class="sec" id="ps-res">Резервний доступ до</h3>
        ${shared.length ? html`<div class="list">${shared.map((b) => html`<button type="button" class="list-btn" data-open="bm:${b.id}"><span>${icon('key', 14, 'text-secondary')} ${M.bmLabel(b)}</span><span class="muted small">${sName(s, b.displaySocialId)}</span></button>`)}</div>` : html`<p class="muted small">Немає.</p>`}
      </section>

      <section class="psec" aria-labelledby="ps-direct"><h3 class="sec" id="ps-direct">РК прямо в соці</h3>
        ${direct.length ? html`<ul class="mini-list">${direct.map((r) => miniRk(s, r))}</ul>` : html`<p class="muted small">Немає.</p>`}
        ${arch ? '' : html`<button type="button" class="btn btn-sm btn-secondary" data-act="addRkHere">${icon('plus', 16)} Додати РК</button>`}
      </section>

      ${purchaseSec(s, 'social', o)}

      ${arch ? '' : html`<section class="psec"><h3 class="sec">Архів</h3><button type="button" class="btn btn-danger-soft btn-block" data-act="archiveSocial">${icon('archive', 18)} Архівувати соц…</button></section>`}
      ${history(M.sel.historyOf(s, 'social', o.id))}`;
  }

  // ---------------------------------------------------------------- shared bits
  function pill(t, tone = 'neutral') {
    return html`<span class="badge badge-${tone}">${t}</span>`;
  }
  function miniRk(s, r) {
    const st = M.sel.stateOf(s, r);
    return html`<li><button type="button" class="mini-btn" data-open="rk:${r.id}" title="${r.name}"><span class="state-dot" data-st="${st}" aria-hidden="true"></span><span class="mini-name mono">${M.sel.rkShort(r)}</span><span class="muted small">${M.sel.hasConflict(s, r) ? 'вимкнений, але має запуск' : M.STATE_LABEL[st]}</span></button></li>`;
  }
  function purchaseSec(s, kind, o) {
    const sh = M.sel.purchaseShare(s, kind, o.id);
    const p = sh?.purchase;
    const shop = p?.shopId ? M.sel.shop(s, p.shopId) : null;
    const type = p?.accountTypeId ? M.sel.accountType(s, p.accountTypeId) : null;
    const cur = p?.currency ?? 'USD';
    const warLeft = p?.warrantyDays != null && p?.purchasedOn ? p.warrantyDays - daysBetween(p.purchasedOn, today()) : null;
    return html`<section class="psec" aria-labelledby="ps-buy-${kind}"><h3 class="sec" id="ps-buy-${kind}">Покупка</h3>
      ${
        p
          ? html`<div class="kv kv-box">
          <div class="kv-cell"><span class="kv-k">Магазин</span>${shop?.name ?? '—'}</div>
          <div class="kv-cell"><span class="kv-k">Ціна</span>${p.priceCents != null ? (sh.size > 1 ? html`${M.money(sh.shareCents, cur)} <span class="muted small">з ${M.money(p.priceCents, cur)}</span>` : M.money(p.priceCents, cur)) : p.priceCents === 0 ? 'подарунок' : '—'}</div>
          <div class="kv-cell"><span class="kv-k">Куплено</span>${p.purchasedOn ? `${fmtDate(p.purchasedOn)} · ${daysBetween(p.purchasedOn, today())} д тому` : '—'}</div>
          <div class="kv-cell"><span class="kv-k">Гарантія</span>${p.warrantyDays != null ? `${p.warrantyDays} д${warLeft == null ? '' : warLeft >= 0 ? ` · лишилось ${warLeft}` : ' · минула'}` : '—'}</div>
          ${type ? html`<div class="kv-cell"><span class="kv-k">Тип</span>${type.name}</div>` : ''}
          ${orderCell(p)}
          ${sh.size > 1 ? html`<div class="kv-cell is-wide"><span class="kv-k">Партія · ${sh.size} шт.</span>${batchNames(s, p)}</div>` : ''}
        </div>${sellerView(p)}<button type="button" class="btn btn-sm btn-ghost" data-act="buy">${icon('pencil', 16)} Змінити покупку</button>`
          : html`<div class="empty-inline"><span class="muted">Покупку не записано.</span>
          <div class="row"><button type="button" class="btn btn-sm btn-secondary" data-act="buy">${icon('cart', 16)} Записати</button><button type="button" class="btn btn-sm btn-ghost" data-act="scan">${icon('scan', 16)} Сканувати скрін</button></div></div>`
      }</section>`;
  }
  // one «Замовлення»: a link opens, a number reads as text
  function orderCell(p) {
    const v = (p.order ?? p.url ?? p.orderRef ?? '').trim();
    if (!v) return '';
    return /^https?:\/\/\S+\.\S+/i.test(v)
      ? html`<div class="kv-cell is-wide"><span class="kv-k">Замовлення</span><a class="link" href="${v}" target="_blank" rel="noopener noreferrer">${icon('link', 14)} ${v.replace(/^https?:\/\//, '').slice(0, 48)}</a></div>`
      : html`<div class="kv-cell"><span class="kv-k">Замовлення</span><span class="mono">${v}</span></div>`;
  }
  // «Дані від продавця»: folded to six lines, copied whole
  const unfolded = new Set();
  function sellerView(p) {
    const t = p.sellerNote ?? p.note ?? '';
    if (!t.trim()) return '';
    const long = t.split('\n').length > 6 || t.length > 480;
    const open = unfolded.has(p.id);
    return html`<div class="seller-view">
      <div class="row-between"><span class="kv-k">Дані від продавця</span><button type="button" class="btn btn-sm btn-ghost" data-copyseller="${p.id}">${icon('copy', 14)} Копіювати</button></div>
      <div class="seller-pre ${long && !open ? 'is-folded' : ''}">${t}</div>
      ${long ? html`<button type="button" class="link small" data-foldseller="${p.id}">${open ? 'Згорнути' : 'Показати все'}</button>` : ''}
    </div>`;
  }
  function batchNames(s, p) {
    return p.items.map((t, i) => {
      const o = M.objOf(s, t.kind, t.id);
      const label = !o ? '—' : t.kind === 'rk' ? M.sel.rkShort(o) : t.kind === 'bm' ? M.bmShort(o) : o.name;
      const full = !o ? '' : t.kind === 'bm' ? M.bmLabel(o) : o.name;
      return html`${i ? ', ' : ''}<button type="button" class="link" data-open="${t.kind}:${t.id}" title="${full}">${label}</button>`;
    });
  }
  function history(list) {
    if (!list.length) return '';
    return html`<section class="psec"><details class="hist" ${raw(list.length <= 4 ? 'open' : '')}><summary class="sec">${icon('history', 14)} Історія · ${list.length}</summary>
      <ol class="hist-list">${list.slice(0, 60).map((h) => html`<li><span class="muted">${fmtWhen(h.at)}${h.by ? ` · ${h.by}` : ''}</span><span>${h.text}</span></li>`)}</ol></details></section>`;
  }

  // ---------------------------------------------------------------- events
  const VIA = { via: 'panel' };
  async function copyId(id) {
    app.toast((await copyText(id)) ? `ID ${id} скопійовано` : 'Не вдалось скопіювати ID.');
  }
  el.addEventListener('click', async (e) => {
    // phone, map: the sheet opens at half height so the map stays in view;
    // the grip lifts it to full height and back
    if (e.target.closest('[data-act="grip"]')) {
      el.classList.toggle('is-full');
      render();
      return el.querySelector('[data-act="grip"]')?.focus();
    }
    const b = e.target.closest('button, a');
    if (!b || !cur) return;
    const s = app.state();
    const d = b.dataset;
    const at = cur;
    const obj = M.objOf(s, at.kind, at.id);
    const nm = at.kind === 'rk' ? M.sel.rkShort(obj) : at.kind === 'bm' ? M.bmSay(obj) : obj.name;
    if (d.open) {
      const [k, id] = d.open.split(':');
      return app.select(k, id);
    }
    if (d.act === 'close') return close();
    if (d.act === 'edit') return at.kind === 'social' ? F.socialForm(app, obj) : at.kind === 'bm' ? F.bmForm(app, obj) : F.rkForm(app, obj);
    if (d.act === 'more') return moreMenu(b, at, obj);
    if (d.mark !== undefined) {
      const m = d.mark || null;
      if ((obj.mark || null) === m) return;
      app.signal('rk_mark', { from: obj.mark ?? null, to: m, via: 'panel' });
      return app.act(() => app.store.setRkMark(obj.id, m, m === 'disabled' ? { reason: null, text: '', ...VIA } : VIA), m === 'disabled' ? `${nm}: вимкнений. Вкажіть причину нижче` : m === 'inactive' ? `${nm}: неактивний` : `${nm}: позначку знято`);
    }
    if (d.reason) return app.act(() => app.store.setRkMark(obj.id, 'disabled', { reason: obj.markReason === d.reason ? null : d.reason, text: obj.markText ?? '', ...VIA }));
    if (d.endrun) return app.act(() => app.store.endRun(d.endrun, VIA), 'Запуск завершено');
    if (d.editrun) return F.runForm(app, obj, s.runs.find((u) => u.id === d.editrun));
    if (d.delrun) return app.act(() => app.store.removeRun(d.delrun), 'Запуск прибрано');
    if (d.act === 'addRun') return F.runForm(app, obj);
    if (d.act === 'addSpend') return F.spendForm(app, obj);
    if (d.editspend) return F.spendForm(app, obj, M.sel.financeOf(s, obj.id, { metric: 'spend', from: d.editspend, to: d.editspend })[0]);
    if (d.delspend) return app.act(() => app.store.setSpend(obj.id, d.delspend, null, VIA), `Витрати за ${fmtDate(d.delspend)} прибрано`);
    if (d.act === 'buy') return F.purchaseForm(app, { kind: at.kind, id: at.id }, at.kind === 'rk' ? M.sel.rkShort(obj) : at.kind === 'bm' ? M.bmSay(obj) : obj.name);
    if (d.act === 'scan') return app.toast('Скрін-сканера в пісочниці немає.');
    if (d.act === 'addReserve') return A.addReserve(app, obj.id);
    if (d.copyid) return copyId(d.copyid);
    if (d.copyseller) {
      const p = s.purchases.find((x) => x.id === d.copyseller);
      return app.toast((await copyText(p?.sellerNote ?? p?.note ?? '')) ? 'Дані від продавця скопійовано' : 'Не вдалось скопіювати');
    }
    if (d.foldseller) {
      unfolded.has(d.foldseller) ? unfolded.delete(d.foldseller) : unfolded.add(d.foldseller);
      return render();
    }
    if (d.moveto) {
      const [socialId, bmId] = d.moveto.split('|');
      return A.moveRk(app, obj.id, { socialId, bmId: bmId || null }, 'panel');
    }
    if (d.act === 'moveAny') return F.moveRkForm(app, obj);
    if (d.act === 'restoreRk') return app.act(() => app.store.restoreRk(obj.id, VIA), `${nm} відновлено`);
    if (d.home) return app.act(() => app.store.setBmHome(obj.id, d.home, VIA), `${nm}: основний соц — ${sName(s, d.home)}`);
    if (d.unshare) return A.unshare(app, obj.id, d.unshare);
    if (d.share) return A.share(app, obj.id, d.share);
    if (d.full) return A.moveBmFull(app, obj.id, d.full);
    if (d.act === 'addRkHere') return F.rkForm(app, null, at.kind === 'bm' ? { socialId: obj.displaySocialId, bmId: obj.id } : { socialId: obj.id, bmId: null });
    if (d.act === 'addBmHere') return F.bmForm(app, null, { socialId: obj.id });
    if (d.sst) {
      if ((obj.accessState === 'selfie') === (d.sst === 'selfie')) return;
      app.signal('social_selfie', { to: d.sst });
      return app.act(() => app.store.setSocialState(obj.id, d.sst, VIA), d.sst === 'selfie' ? `${nm} вилетів на селфі` : `${nm} знову працює`);
    }
    if (d.act === 'archiveSocial') return A.archiveSocial(app, obj.id);
    if (d.act === 'restoreSocial') return A.restoreSocial(app, obj.id);
  });

  el.addEventListener('change', (e) => {
    if (!cur) return;
    const t = e.target;
    const s = app.state();
    const r = M.sel.rk(s, cur.id);
    if (!r) return;
    const nm = M.sel.rkShort(r);
    if (t.matches('[data-balance]')) {
      // the error stays by the field (role=alert), not in a toast
      const err = el.querySelector('#bal-err');
      const issue = M.moneyIssue(t.value, 'Баланс');
      if (issue) t.setAttribute('aria-invalid', 'true');
      else t.removeAttribute('aria-invalid');
      err.textContent = issue ?? '';
      err.hidden = !issue;
      if (issue) return;
      const c = M.toCents(t.value);
      if (c !== M.sel.balanceOf(s, r.id)) app.act(() => app.store.setBalance(r.id, today(), c, VIA), c == null ? `Баланс ${nm} на сьогодні прибрано` : `Баланс ${nm}: ${M.money(c)}`);
    }
    if (t.matches('[data-reason-text]')) {
      const v = t.value.trim();
      if (v !== (r.markText ?? '')) app.act(() => app.store.setRkMark(r.id, 'disabled', { reason: r.markReason, text: v, ...VIA }));
    }
  });
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.matches('input[data-balance], input[data-reason-text]')) e.target.blur();
    // Escape in a field takes back what was typed; the panel stays open
    if (e.key === 'Escape' && e.target.matches('input[data-balance], input[data-reason-text]')) {
      e.preventDefault();
      const t = e.target;
      t.value = t.defaultValue;
      if (t.matches('[data-balance]')) {
        t.removeAttribute('aria-invalid');
        const err = el.querySelector('#bal-err');
        err.textContent = '';
        err.hidden = true;
      }
      t.blur();
    }
  });

  async function moreMenu(anchor, at, obj) {
    const s = app.state();
    const nm = at.kind === 'rk' ? M.sel.rkShort(obj) : at.kind === 'bm' ? M.bmSay(obj) : obj.name;
    const archived = at.kind === 'rk' ? !!obj.archivedAt : at.kind === 'social' ? !!obj.archivedAt : false;
    const items =
      at.kind === 'rk'
        ? [
            { label: 'Перемістити…', icon: 'move', value: 'move', disabled: archived },
            { label: 'Покупка партією…', icon: 'layers', value: 'batch' },
            { label: obj.busy ? 'Зняти «зайнятий»' : 'Позначити зайнятим', icon: 'play', value: 'busy' },
            '-',
            archived ? { label: 'Відновити з архіву', icon: 'restore', value: 'restore', disabled: !!M.sel.social(s, obj.socialId)?.archivedAt } : { label: 'Архівувати', icon: 'archive', value: 'archive' },
            { label: 'Видалити…', icon: 'trash', value: 'delete', danger: true },
          ]
        : at.kind === 'bm'
          ? [
              { label: 'Додати РК сюди', icon: 'plus', value: 'addRk' },
              { label: 'Покупка партією…', icon: 'layers', value: 'batch' },
              '-',
              { label: 'Видалити БМ…', icon: 'trash', value: 'delete', danger: true },
            ]
          : [
              { label: 'Додати БМ', icon: 'briefcase', value: 'addBm', disabled: archived },
              { label: 'Додати РК', icon: 'megaphone', value: 'addRk', disabled: archived },
              '-',
              archived ? { label: 'Відновити з архіву', icon: 'restore', value: 'restore' } : { label: 'Архівувати…', icon: 'archive', value: 'archive' },
              { label: 'Видалити…', icon: 'trash', value: 'delete', danger: true },
            ];
    const v = await menu(anchor, items);
    if (!v) return;
    if (at.kind === 'rk') {
      if (v === 'move') return F.moveRkForm(app, obj);
      if (v === 'batch') return F.batchForm(app, [{ kind: 'rk', id: obj.id }]);
      if (v === 'busy') return app.act(() => app.store.updateRk(obj.id, { busy: !obj.busy }, VIA), obj.busy ? `${nm}: не зайнятий` : `${nm}: зайнятий`);
      if (v === 'archive') return A.archiveRk(app, obj.id);
      if (v === 'restore') return app.act(() => app.store.restoreRk(obj.id, VIA), `${nm} відновлено`);
      if (v === 'delete') return A.deleteRk(app, obj.id);
    }
    if (at.kind === 'bm') {
      if (v === 'addRk') return F.rkForm(app, null, { socialId: obj.displaySocialId, bmId: obj.id });
      if (v === 'batch') return F.batchForm(app, [{ kind: 'bm', id: obj.id }]);
      if (v === 'delete') return A.deleteBm(app, obj.id);
    }
    if (at.kind === 'social') {
      if (v === 'addBm') return F.bmForm(app, null, { socialId: obj.id });
      if (v === 'addRk') return F.rkForm(app, null, { socialId: obj.id, bmId: null });
      if (v === 'archive') return A.archiveSocial(app, obj.id);
      if (v === 'restore') return A.restoreSocial(app, obj.id);
      if (v === 'delete') return A.deleteSocial(app, obj.id);
    }
  }

  return { open, close, render, current: () => cur, el };
}

export { esc };
