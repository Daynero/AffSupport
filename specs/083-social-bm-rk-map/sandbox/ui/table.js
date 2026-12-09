// The table view: socials › BMs › RKs as grouped rows (038 shape plus the BM
// level). State and balance edit in place; every row has the same menu as its
// bubble. Same filters and period as the map. Data comes from `sel` only.

import { html, raw, count, today } from './dom.js';
import { icon } from './icons.js';
import { menu } from './overlay.js';
import * as M from './model.js';
import * as F from './forms.js';
import * as A from './actions.js';

const rkCount = (n) => count(n, 'РК', 'РК', 'РК');
const COLS = 8;
const FOLD_KEY = 'soty-083-table-folded';
const VIA = { via: 'table' };

export function createTable(app, root) {
  let folded = new Set();
  try {
    folded = new Set(JSON.parse(localStorage.getItem(FOLD_KEY) || '[]'));
  } catch {
    /* no storage: folds just don't persist */
  }
  const saveFold = () => {
    try {
      localStorage.setItem(FOLD_KEY, JSON.stringify([...folded]));
    } catch {
      /* ignore */
    }
  };
  const sName = (s, id) => M.sel.social(s, id)?.name ?? '—';

  // Big spaces build the table in parts (QA: no frame over 100 ms). Most of
  // the cost is the browser's style and layout of the new rows, not the
  // strings, so the parts are counted in rows: a screenful goes in at once,
  // the rest follow a part per task. A row is a thunk until its part is due,
  // so its sums are not computed ahead of time. A newer render cancels the
  // parts still queued.
  const ROW_PX = 40;
  const PART_ROWS = 8;
  // the rows that fit between the table's top and the bottom of the window
  const screenRows = () => Math.max(8, Math.ceil((window.innerHeight - Math.max(0, root.getBoundingClientRect().top)) / ROW_PX) + 1);
  let gen = 0;
  const out = (r) => String(typeof r === 'function' ? r() : r);
  function appendRest(my, rows, from) {
    let i = from;
    const step = () => {
      const body = root.querySelector('tbody');
      if (my !== gen || !body) return;
      let chunk = '';
      for (const end = Math.min(rows.length, i + PART_ROWS); i < end; i++) chunk += out(rows[i]);
      body.insertAdjacentHTML('beforeend', chunk);
      // after the browser has drawn this part
      if (i < rows.length) requestAnimationFrame(() => setTimeout(step, 0));
    };
    requestAnimationFrame(() => setTimeout(step, 0));
  }

  function render() {
    const my = ++gen;
    const was = root.querySelector('.table-wrap');
    const keep = was ? { top: was.scrollTop, left: was.scrollLeft, h: was.clientHeight } : null;
    const s = app.state();
    const f = app.filters();
    const per = app.period();
    const socials = M.sel.socials(s, { archived: f.archive });
    if (!socials.length) {
      root.innerHTML = '';
      return;
    }
    let hidden = 0;
    const pass = (r) => {
      const ok = app.matches(r);
      if (!ok) hidden++;
      return ok;
    };
    const arch = { archived: f.archive };
    const rows = [];
    for (const soc of socials) {
      const c = M.sel.socialSummary(s, soc.id);
      const shared = M.sel.sharedInto(s, soc.id);
      const fs = folded.has(soc.id);
      const socArch = !!soc.archivedAt;
      rows.push(html`<tr class="grp grp-social ${socArch ? 'is-archived' : ''}" data-social="${soc.id}">
        <th colspan="${COLS}" scope="rowgroup"><div class="grp-line">
          <button type="button" class="fold" aria-expanded="${!fs}" data-fold="${soc.id}" aria-label="${fs ? 'Розгорнути' : 'Згорнути'} ${soc.name}">${icon(fs ? 'chevronRight' : 'chevronDown', 18)}</button>
          <button type="button" class="grp-name" data-open="social:${soc.id}">${icon('user', 16)} ${soc.name}</button>
          ${soc.accessState === 'selfie' ? html`<span class="badge badge-error">${icon('selfie', 14)} на селфі</span>` : ''}${socArch ? html`<span class="badge badge-neutral">в архіві</span>` : ''}
          <span class="muted small">${rkCount(socArch ? c.archivedRks : c.rks)}${c.running ? ` · ${c.running} запущено` : ''}${c.disabled ? ` · ${c.disabled} вимкнено` : ''}</span>
          <span class="grp-acts"><button type="button" class="icon-btn icon-btn-sm" data-gmenu="social:${soc.id}" aria-label="Дії для ${soc.name}" aria-haspopup="menu" title="">${icon('more', 18)}</button></span>
        </div></th></tr>`);
      if (fs) continue;
      if (shared.length && f.ghosts)
        rows.push(html`<tr class="grp-note"><td colspan="${COLS}"><span class="text-secondary">${icon('key', 14)} Резервний доступ:</span> ${shared.map((b, i) => html`${i ? ', ' : ''}<button type="button" class="link" data-open="bm:${b.id}">${M.bmLabel(b)}</button> <span class="muted">· ${sName(s, b.displaySocialId)}</span>`)}</td></tr>`);
      const direct = M.sel.rksIn(s, { socialId: soc.id, bmId: null }, arch);
      for (const r of direct) if (pass(r)) rows.push(() => rkRow(s, r, per, 1));
      const bms = M.sel.bmsIn(s, soc.id);
      for (const b of bms) {
        const rks = M.sel.rksIn(s, { socialId: soc.id, bmId: b.id }, arch);
        const bc = M.sel.bmSummary(s, b.id);
        const others = M.sel.accessOf(s, b.id).filter((a) => !a.display && !a.archived);
        const reach = M.sel.reachOf(s, b.id);
        const fb = folded.has(b.id);
        rows.push(html`<tr class="grp grp-bm ${socArch ? 'is-archived' : ''} ${app.isHighlighted(b.id) ? 'is-hl' : ''}" data-bm="${b.id}"><th colspan="${COLS}" scope="rowgroup"><div class="grp-line">
          <button type="button" class="fold" aria-expanded="${!fb}" data-fold="${b.id}" aria-label="${fb ? 'Розгорнути' : 'Згорнути'} ${M.bmLabel(b)}">${icon(fb ? 'chevronRight' : 'chevronDown', 18)}</button>
          <button type="button" class="grp-name" data-open="bm:${b.id}">${icon('briefcase', 16)} ${M.bmLabel(b)}</button>
          <span class="muted small">${rkCount(bc.total)}${bc.running ? ` · ${bc.running} запущено` : ''}${bc.disabled ? ` · ${bc.disabled} вимкнено` : ''}</span>
          ${
            socArch
              ? ''
              : reach.status === 'via'
                ? html`<span class="small text-secondary">${icon('key', 14)} доступ через ${sName(s, reach.viaSocialId)}</span>`
                : reach.status === 'none'
                  ? html`<span class="badge badge-error">немає доступу</span>`
                  : others.length
                    ? f.ghosts
                      ? html`<span class="small text-secondary">${icon('key', 14)} резерв у ${others.map((a) => sName(s, a.socialId)).join(', ')}</span>`
                      : ''
                    : html`<span class="badge badge-warning">без резерву</span>`
          }
          <span class="grp-acts"><button type="button" class="icon-btn icon-btn-sm" data-gmenu="bm:${b.id}" aria-label="Дії для ${M.bmLabel(b)}" aria-haspopup="menu" title="">${icon('more', 18)}</button></span>
        </div></th></tr>`);
        if (fb) continue;
        for (const r of rks) if (pass(r)) rows.push(() => rkRow(s, r, per, 2));
        if (!rks.length) rows.push(html`<tr class="row-empty"><td colspan="${COLS}" class="lvl-2 muted small">Немає РК.${socArch ? '' : html` <button type="button" class="link" data-addrk="${soc.id}|${b.id}">Додати РК</button>`}</td></tr>`);
      }
      if (!direct.length && !bms.length && !socArch) rows.push(html`<tr class="row-empty"><td colspan="${COLS}" class="lvl-1 muted small">Порожньо. <button type="button" class="link" data-addbm="${soc.id}">Додати БМ</button> · <button type="button" class="link" data-addrk="${soc.id}|">Додати РК</button></td></tr>`);
    }
    // a re-render keeps the scroll: rows down to the old view go in at once
    const first = Math.max(screenRows(), keep ? Math.ceil((keep.top + keep.h) / ROW_PX) + 20 : 0);
    root.innerHTML = String(html`${hidden ? html`<p class="muted small filter-note">${icon('search', 14)} Фільтр сховав ${rkCount(hidden)}. <button type="button" class="link" data-clearfilter>Показати всі</button></p>` : ''}
      <div class="table-wrap"><table class="tbl tbl-acc">
        <caption class="sr-only">Соци, БМ і РК</caption>
        <thead><tr><th scope="col">РК</th><th scope="col">Стан</th><th scope="col">Де запущений</th><th scope="col" class="n">Баланс</th><th scope="col" class="n">Витрати · ${per.label}</th><th scope="col">Покупка</th><th scope="col">Гарантія</th><th scope="col"><span class="sr-only">Дії</span></th></tr></thead>
        <tbody>${raw(rows.slice(0, first).map(out).join(''))}</tbody></table></div>`);
    if (keep) {
      const wrap = root.querySelector('.table-wrap');
      wrap.scrollTop = keep.top;
      wrap.scrollLeft = keep.left;
    }
    if (rows.length > first) appendRest(my, rows, first);
  }

  function rkRow(s, r, per, lvl) {
    const st = M.sel.stateOf(s, r);
    const archived = st === 'archived';
    const conflict = M.sel.hasConflict(s, r);
    const runs = M.sel.activeRuns(s, r.id);
    const sh = M.sel.purchaseShare(s, 'rk', r.id);
    const p = sh?.purchase;
    const shop = p?.shopId ? M.sel.shop(s, p.shopId) : null;
    const w = M.warrantyOf(s, r);
    const spend = M.sel.sumFinance(s, r.id, 'spend', { from: per.from ?? undefined, to: per.to ?? undefined });
    const bal = M.sel.balanceOf(s, r.id);
    const short = M.sel.rkShort(r);
    return html`<tr class="rk-row ${archived ? 'is-archived' : ''} ${app.isHighlighted(r.id) ? 'is-hl' : ''}" data-rk="${r.id}">
      <th scope="row" class="lvl-${lvl}"><button type="button" class="cell-name" data-open="rk:${r.id}" title="${M.sel.rkShort(r)}"><span class="state-dot" data-st="${st}" aria-hidden="true"></span><span class="nm mono">${short}</span></button>${r.note ? html`<span class="muted small cell-note" title="${r.note}">${r.note}</span>` : ''}</th>
      <td>${
        archived
          ? html`<span class="muted">В архіві</span>`
          : html`<select class="input input-sm cell-state ${conflict ? 'is-conflict' : ''}" data-state="${r.id}" aria-label="Стан ${M.sel.rkShort(r)}">
          <option value="" ${raw(!r.mark ? 'selected' : '')}>${M.sel.isRunning(s, r) ? 'Запущений' : 'Вільний'}</option>
          <option value="disabled" ${raw(r.mark === 'disabled' ? 'selected' : '')}>Вимкнений</option>
          <option value="inactive" ${raw(r.mark === 'inactive' ? 'selected' : '')}>Неактивний</option></select>`
      }${conflict ? html`<span class="small text-warning cell-sub">${icon('alert', 14)} має запуск</span>` : r.mark === 'disabled' && r.markReason ? html`<span class="small muted cell-sub" title="${r.markText ?? ''}">${M.reasonLabel(r.markReason)}</span>` : ''}</td>
      <td class="cell-runs">${runs.length ? runs.map((u) => html`<span class="run-chip"><i class="marker" data-m="${u.marker || 'grey'}" aria-hidden="true"></i>${u.text}</span>`) : r.busy ? html`<span class="muted">зайнятий</span>` : html`<span class="muted">—</span>`}</td>
      <td class="n">${archived ? M.money(bal) : html`<input class="input input-sm input-num cell-bal" data-bal="${r.id}" inputmode="decimal" value="${M.fromCents(bal)}" placeholder="—" aria-label="Баланс ${M.sel.rkShort(r)} на сьогодні">`}</td>
      <td class="n">${spend != null ? M.money(spend) : html`<span class="muted">—</span>`}</td>
      <td>${p ? html`<button type="button" class="link cell-buy" data-buy="${r.id}">${shop?.name ?? 'Без магазину'}${sh.shareCents != null ? ` · ${M.money(sh.shareCents, p.currency ?? 'USD')}` : ''}${sh.size > 1 ? html` <span class="badge badge-neutral" title="Партія з ${sh.size}">${icon('layers', 12)} ${sh.size}</span>` : ''}</button>` : html`<button type="button" class="link muted" data-buy="${r.id}">+ записати</button>`}</td>
      <td>${w ? (w.claim ? (w.left >= 0 ? html`<span class="badge badge-secondary" title="Ще ${w.left} д">${icon('shield', 12)} заміна</span>` : html`<span class="muted small">заміну пропущено</span>`) : w.banDay != null ? html`<span class="muted small">бан поза гарантією</span>` : w.left >= 0 ? html`<span class="small">ще ${w.left} д</span>` : html`<span class="muted small">минула</span>`) : html`<span class="muted">—</span>`}</td>
      <td class="cell-acts"><button type="button" class="icon-btn icon-btn-sm" data-rkmenu="${r.id}" aria-label="Дії для ${M.sel.rkShort(r)}" aria-haspopup="menu" title="">${icon('more', 18)}</button></td>
    </tr>`;
  }

  root.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const d = b.dataset;
    const s = app.state();
    if (d.fold) {
      folded.has(d.fold) ? folded.delete(d.fold) : folded.add(d.fold);
      saveFold();
      return render();
    }
    if (d.open) {
      const [k, id] = d.open.split(':');
      return app.select(k, id);
    }
    if (d.clearfilter) return app.clearFilters();
    if (d.addbm) return F.bmForm(app, null, { socialId: d.addbm });
    if (d.addrk) {
      const [socialId, bmId] = d.addrk.split('|');
      return F.rkForm(app, null, { socialId, bmId: bmId || null });
    }
    if (d.buy) {
      const r = M.sel.rk(s, d.buy);
      return F.purchaseForm(app, { kind: 'rk', id: r.id }, M.sel.rkShort(r));
    }
    if (d.rkmenu) return rkMenu(b, M.sel.rk(s, d.rkmenu));
    if (d.gmenu) {
      const [k, id] = d.gmenu.split(':');
      return k === 'bm' ? bmMenu(b, M.sel.bm(s, id)) : socialMenu(b, M.sel.social(s, id));
    }
  });
  root.addEventListener('change', (e) => {
    const t = e.target;
    const s = app.state();
    if (t.dataset.state) {
      const r = M.sel.rk(s, t.dataset.state);
      const m = t.value || null;
      app.signal('rk_mark', { from: r.mark ?? null, to: m, via: 'table' });
      if (m === 'disabled') return F.markForm(app, r, 'disabled', 'table').then(() => render());
      return app.act(() => app.store.setRkMark(r.id, m, VIA), m === 'inactive' ? `${M.sel.rkShort(r)}: неактивний` : `${M.sel.rkShort(r)}: позначку знято`);
    }
    if (t.dataset.bal) {
      const r = M.sel.rk(s, t.dataset.bal);
      const issue = M.moneyIssue(t.value, 'Баланс');
      if (issue) {
        t.setAttribute('aria-invalid', 'true');
        app.toast(issue, { tone: 'error' });
        return;
      }
      t.removeAttribute('aria-invalid');
      const c = M.toCents(t.value);
      if (c !== M.sel.balanceOf(s, r.id)) app.act(() => app.store.setBalance(r.id, today(), c, VIA), c == null ? `Баланс ${M.sel.rkShort(r)} прибрано` : `Баланс ${M.sel.rkShort(r)}: ${M.money(c)}`);
    }
  });
  root.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.matches('.cell-bal')) e.target.blur();
    if (e.key === 'Escape' && e.target.matches('.cell-bal')) {
      e.preventDefault();
      e.target.value = e.target.defaultValue;
      e.target.removeAttribute('aria-invalid');
      e.target.blur();
    }
  });

  async function rkMenu(anchor, r) {
    const s = app.state();
    const archived = M.sel.stateOf(s, r) === 'archived';
    const v = await menu(
      anchor,
      [
        !archived && r.mark !== 'disabled' && { label: 'Позначити вимкненим…', icon: 'ban', value: 'off' },
        !archived && r.mark !== 'inactive' && { label: 'Позначити неактивним', icon: 'pause', value: 'idle' },
        !archived && r.mark && { label: 'Зняти позначку', icon: 'check', value: 'clear' },
        !archived && { label: 'Додати запуск…', icon: 'play', value: 'run' },
        !archived && { label: 'Витрати за день…', icon: 'wallet', value: 'spend' },
        { label: 'Покупка…', icon: 'cart', value: 'buy' },
        '-',
        !archived && { label: 'Перемістити…', icon: 'move', value: 'move' },
        { label: 'Змінити…', icon: 'pencil', value: 'edit' },
        archived ? { label: 'Відновити', icon: 'restore', value: 'restore', disabled: !!M.sel.social(s, r.socialId)?.archivedAt } : { label: 'Архівувати', icon: 'archive', value: 'archive' },
        { label: 'Видалити…', icon: 'trash', value: 'delete', danger: true },
      ].filter(Boolean),
      { label: `Дії для ${M.sel.rkShort(r)}` },
    );
    if (!v) return;
    if (v === 'off') return F.markForm(app, r, 'disabled', 'table');
    if (v === 'idle' || v === 'clear') return app.act(() => app.store.setRkMark(r.id, v === 'idle' ? 'inactive' : null, VIA), v === 'idle' ? `${M.sel.rkShort(r)}: неактивний` : `${M.sel.rkShort(r)}: позначку знято`);
    if (v === 'run') return F.runForm(app, r);
    if (v === 'spend') return F.spendForm(app, r);
    if (v === 'buy') return F.purchaseForm(app, { kind: 'rk', id: r.id }, M.sel.rkShort(r));
    if (v === 'move') return F.moveRkForm(app, r);
    if (v === 'edit') return F.rkForm(app, r);
    if (v === 'archive') return A.archiveRk(app, r.id);
    if (v === 'restore') return app.act(() => app.store.restoreRk(r.id, VIA), `${M.sel.rkShort(r)} відновлено`);
    if (v === 'delete') return A.deleteRk(app, r.id);
  }
  async function bmMenu(anchor, b) {
    const s = app.state();
    const sib = M.sel.bmsIn(s, b.displaySocialId);
    const i = sib.findIndex((x) => x.id === b.id);
    const v = await menu(
      anchor,
      [
        { label: 'Додати РК сюди…', icon: 'plus', value: 'addRk' },
        { label: 'Відкрити панель', icon: 'eye', value: 'open' },
        { label: 'Змінити…', icon: 'pencil', value: 'edit' },
        '-',
        { label: 'Вище', icon: 'chevronUp', value: 'up', disabled: i <= 0 },
        { label: 'Нижче', icon: 'chevronDown', value: 'down', disabled: i < 0 || i >= sib.length - 1 },
        '-',
        { label: 'Видалити БМ…', icon: 'trash', value: 'delete', danger: true },
      ],
      { label: `Дії для ${M.bmLabel(b)}` },
    );
    if (!v) return;
    if (v === 'addRk') return F.rkForm(app, null, { socialId: b.displaySocialId, bmId: b.id });
    if (v === 'open') return app.select('bm', b.id);
    if (v === 'edit') return F.bmForm(app, b);
    if (v === 'up' || v === 'down') {
      const ids = sib.map((x) => x.id);
      const j = v === 'up' ? i - 1 : i + 1;
      [ids[i], ids[j]] = [ids[j], ids[i]];
      return app.act(() => app.store.reorderBms(b.displaySocialId, ids, VIA), `${M.bmLabel(b)} ${v === 'up' ? 'вище' : 'нижче'}`);
    }
    if (v === 'delete') return A.deleteBm(app, b.id);
  }
  async function socialMenu(anchor, o) {
    const archived = !!o.archivedAt;
    const v = await menu(
      anchor,
      [
        { label: 'Додати БМ…', icon: 'briefcase', value: 'bm', disabled: archived },
        { label: 'Додати РК…', icon: 'megaphone', value: 'rk', disabled: archived },
        { label: o.accessState === 'selfie' ? 'Знову працює' : 'Вилетів на селфі', icon: 'selfie', value: 'state', disabled: archived },
        { label: 'Змінити…', icon: 'pencil', value: 'edit' },
        '-',
        archived ? { label: 'Відновити', icon: 'restore', value: 'restore' } : { label: 'Архівувати…', icon: 'archive', value: 'archive' },
        { label: 'Видалити…', icon: 'trash', value: 'delete', danger: true },
      ],
      { label: `Дії для ${o.name}` },
    );
    if (!v) return;
    if (v === 'bm') return F.bmForm(app, null, { socialId: o.id });
    if (v === 'rk') return F.rkForm(app, null, { socialId: o.id, bmId: null });
    if (v === 'state') {
      const to = o.accessState === 'selfie' ? 'working' : 'selfie';
      return app.act(() => app.store.setSocialState(o.id, to, VIA), to === 'selfie' ? `${o.name} вилетів на селфі` : `${o.name} знову працює`);
    }
    if (v === 'edit') return F.socialForm(app, o);
    if (v === 'archive') return A.archiveSocial(app, o.id);
    if (v === 'restore') return A.restoreSocial(app, o.id);
    if (v === 'delete') return A.deleteSocial(app, o.id);
  }

  return { render };
}
