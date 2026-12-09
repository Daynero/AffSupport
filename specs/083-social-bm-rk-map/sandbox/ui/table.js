// The table view: socials › BMs › RKs as grouped rows (038 shape plus the BM
// level). State, balance and name edit in place; every row has the same
// menu as its bubble. Same filters and period as the map.

import { html, raw, money, count, fmtDate, daysBetween, today } from './dom.js';
import { icon } from './icons.js';
import { menu } from './overlay.js';
import * as M from './model.js';
import * as F from './forms.js';
import * as A from './actions.js';

const rkCount = (n) => count(n, 'РК', 'РК', 'РК');
const COLS = 8;
const FOLD_KEY = 'soty-083-table-folded';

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

  function render() {
    const s = app.state();
    const f = app.filters();
    const per = app.period();
    const socials = M.liveSocials(s, f.archive);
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
    const rows = [];
    for (const soc of socials) {
      const all = M.allRksOfSocial(s, soc.id, f.archive);
      const c = M.counts(s, all);
      const shared = M.bmsSharedInto(s, soc.id);
      const fs = folded.has(soc.id);
      rows.push(html`<tr class="grp grp-social ${soc.archived ? 'is-archived' : ''}" data-social="${soc.id}">
        <th colspan="${COLS}" scope="rowgroup"><div class="grp-line">
          <button type="button" class="fold" aria-expanded="${!fs}" data-fold="${soc.id}" aria-label="${fs ? 'Розгорнути' : 'Згорнути'} ${soc.name}">${icon(fs ? 'chevronRight' : 'chevronDown', 18)}</button>
          <button type="button" class="grp-name" data-open="social:${soc.id}">${icon('user', 16)} ${soc.name}</button>
          ${soc.state === 'selfie' ? html`<span class="badge badge-error">${icon('selfie', 14)} на селфі</span>` : ''}${soc.archived ? html`<span class="badge badge-neutral">в архіві</span>` : ''}
          <span class="muted small">${rkCount(c.total)}${c.on ? ` · ${c.on} запущено` : ''}${c.off ? ` · ${c.off} вимкнено` : ''}</span>
          <span class="grp-acts"><button type="button" class="icon-btn icon-btn-sm" data-gmenu="social:${soc.id}" aria-label="Дії для ${soc.name}" aria-haspopup="menu" title="">${icon('more', 18)}</button></span>
        </div></th></tr>`);
      if (fs) continue;
      if (shared.length && f.ghosts)
        rows.push(html`<tr class="grp-note"><td colspan="${COLS}"><span class="text-primary">${icon('key', 14)} Резервний доступ:</span> ${shared.map((b, i) => html`${i ? ', ' : ''}<button type="button" class="link" data-open="bm:${b.id}">${b.name}</button> <span class="muted">(показано в ${M.socialOf(s, b.homeSocialId).name})</span>`)}</td></tr>`);
      for (const r of M.rksIn(s, soc.id, null, f.archive)) if (pass(r)) rows.push(rkRow(s, r, per, 1));
      for (const b of [...M.bmsShownIn(s, soc.id), ...(f.archive ? s.bms.filter((x) => x.archived && x.homeSocialId === soc.id) : [])]) {
        const rks = M.rksIn(s, soc.id, b.id, f.archive);
        const bc = M.counts(s, rks);
        const reserve = M.reserveOf(s, b);
        const fb = folded.has(b.id);
        const down = soc.state === 'selfie';
        const via = M.workingAccess(s, b).filter((id) => id !== soc.id);
        rows.push(html`<tr class="grp grp-bm ${b.archived ? 'is-archived' : ''}" data-bm="${b.id}"><th colspan="${COLS}" scope="rowgroup"><div class="grp-line">
          <button type="button" class="fold" aria-expanded="${!fb}" data-fold="${b.id}" aria-label="${fb ? 'Розгорнути' : 'Згорнути'} ${b.name}">${icon(fb ? 'chevronRight' : 'chevronDown', 18)}</button>
          <button type="button" class="grp-name" data-open="bm:${b.id}">${icon('briefcase', 16)} ${b.name}</button>
          <span class="muted small">${rkCount(bc.total)}${bc.on ? ` · ${bc.on} запущено` : ''}${bc.off ? ` · ${bc.off} вимкнено` : ''}</span>
          ${
            down
              ? via.length
                ? html`<span class="small text-primary">${icon('key', 14)} доступ через ${via.map((id) => M.socialOf(s, id).name).join(', ')}</span>`
                : html`<span class="badge badge-error">немає доступу</span>`
              : reserve.length
                ? f.ghosts
                  ? html`<span class="small text-primary">${icon('key', 14)} доступ також у ${reserve.map((id) => M.socialOf(s, id).name).join(', ')}</span>`
                  : ''
                : html`<span class="badge badge-warning">без резервного соца</span>`
          }
          <span class="grp-acts"><button type="button" class="icon-btn icon-btn-sm" data-gmenu="bm:${b.id}" aria-label="Дії для ${b.name}" aria-haspopup="menu" title="">${icon('more', 18)}</button></span>
        </div></th></tr>`);
        if (fb) continue;
        for (const r of rks) if (pass(r)) rows.push(rkRow(s, r, per, 2));
        if (!rks.length) rows.push(html`<tr class="row-empty"><td colspan="${COLS}" class="lvl-2 muted small">Порожній БМ. <button type="button" class="link" data-addrk="${soc.id}|${b.id}">Додати РК</button></td></tr>`);
      }
      if (!all.length && !M.bmsShownIn(s, soc.id).length) rows.push(html`<tr class="row-empty"><td colspan="${COLS}" class="lvl-1 muted small">Порожній соц. <button type="button" class="link" data-addbm="${soc.id}">Додати БМ</button> або <button type="button" class="link" data-addrk="${soc.id}|">РК</button>.</td></tr>`);
    }
    root.innerHTML = String(html`${hidden ? html`<p class="muted small filter-note">${icon('search', 14)} Фільтр сховав ${rkCount(hidden)}. <button type="button" class="link" data-clearfilter>Показати всі</button></p>` : ''}
      <div class="table-wrap"><table class="tbl tbl-acc">
        <caption class="sr-only">Соци, БМ і РК</caption>
        <thead><tr><th scope="col">РК</th><th scope="col">Стан</th><th scope="col">Де запущений</th><th scope="col" class="n">Баланс</th><th scope="col" class="n">Витрати · ${per.label}</th><th scope="col">Покупка</th><th scope="col">Гарантія</th><th scope="col"><span class="sr-only">Дії</span></th></tr></thead>
        <tbody>${rows}</tbody></table></div>`);
  }

  function rkRow(s, r, per, lvl) {
    const st = M.stateOf(s, r);
    const conflict = M.hasConflict(s, r);
    const runs = M.activeRuns(s, r.id);
    const p = M.purchaseOf(s, 'rk', r.id);
    const shop = p?.shopId ? M.shopOf(s, p.shopId) : null;
    const w = M.warrantyOf(s, r);
    const spend = M.spendOf(s, r.id, per.from, per.to);
    return html`<tr class="rk-row ${r.archived ? 'is-archived' : ''} ${app.isHighlighted(r.id) ? 'is-hl' : ''}" data-rk="${r.id}">
      <th scope="row" class="lvl-${lvl}"><button type="button" class="cell-name" data-open="rk:${r.id}"><span class="state-dot" data-st="${st}" aria-hidden="true"></span><span class="nm" title="${r.name}">${r.name}</span></button>${r.extId ? html`<span class="mono muted small">${r.extId}</span>` : ''}</th>
      <td>${
        r.archived
          ? html`<span class="muted">В архіві</span>`
          : html`<select class="input input-sm cell-state ${conflict ? 'is-conflict' : ''}" data-state="${r.id}" aria-label="Стан ${r.name}">
          <option value="" ${raw(!r.mark ? 'selected' : '')}>${runs.length ? 'Запущений' : 'Вільний'}</option>
          <option value="off" ${raw(r.mark === 'off' ? 'selected' : '')}>Вимкнений</option>
          <option value="idle" ${raw(r.mark === 'idle' ? 'selected' : '')}>Неактивний</option></select>`
      }${conflict ? html`<span class="small text-warning cell-sub">${icon('alert', 14)} має запуск</span>` : r.mark === 'off' && r.reasonCode ? html`<span class="small muted cell-sub">${M.reasonLabel(r.reasonCode)}</span>` : ''}</td>
      <td class="cell-runs">${runs.length ? runs.map((u) => html`<span class="run-chip"><i class="marker" data-m="${u.marker ?? 'slate'}" aria-hidden="true"></i>${u.text}</span>`) : html`<span class="muted">—</span>`}</td>
      <td class="n">${r.archived ? money(r.balance) : html`<input class="input input-sm input-num cell-bal" data-bal="${r.id}" inputmode="decimal" value="${r.balance ?? ''}" aria-label="Баланс ${r.name}">`}</td>
      <td class="n">${spend ? money(spend) : html`<span class="muted">—</span>`}</td>
      <td>${p ? html`<button type="button" class="link cell-buy" data-buy="${r.id}">${shop?.name ?? 'Без магазину'}${p.share != null ? ` · ${money(p.share, p.currency)}` : ''}${p.batchSize > 1 ? html` <span class="badge badge-neutral" title="Партія з ${p.batchSize}">${icon('layers', 12)} ${p.batchSize}</span>` : ''}</button>` : html`<button type="button" class="link muted" data-buy="${r.id}">+ записати</button>`}</td>
      <td>${w ? (w.claim ? html`<span class="badge badge-primary" title="Бан на ${w.banDay}-й день">${icon('shield', 12)} заміна</span>` : w.left > 0 && !M.lifeOf(s, r).banned ? html`<span class="small">ще ${w.left} д</span>` : html`<span class="muted small">минула</span>`) : html`<span class="muted">—</span>`}</td>
      <td class="cell-acts"><button type="button" class="icon-btn icon-btn-sm" data-rkmenu="${r.id}" aria-label="Дії для ${r.name}" aria-haspopup="menu" title="">${icon('more', 18)}</button></td>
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
      const r = M.rkOf(s, d.buy);
      return F.purchaseForm(app, { kind: 'rk', id: r.id }, r.name);
    }
    if (d.rkmenu) return rkMenu(b, M.rkOf(s, d.rkmenu));
    if (d.gmenu) {
      const [k, id] = d.gmenu.split(':');
      return k === 'bm' ? bmMenu(b, M.bmOf(s, id)) : socialMenu(b, M.socialOf(s, id));
    }
  });
  root.addEventListener('change', (e) => {
    const t = e.target;
    const s = app.state();
    if (t.dataset.state) {
      const r = M.rkOf(s, t.dataset.state);
      const m = t.value || null;
      if (m === 'off') return F.markForm(app, r, 'off').then(() => render());
      app.store.setRkMark(r.id, m, null, null);
      app.done(m === 'idle' ? `${r.name}: неактивний` : `${r.name}: позначку знято`);
    }
    if (t.dataset.bal) {
      const r = M.rkOf(s, t.dataset.bal);
      const v = Number(t.value.replace(',', '.'));
      if (t.value.trim() === '' || !Number.isFinite(v) || v < 0) {
        t.setAttribute('aria-invalid', 'true');
        app.toast('Баланс — число, не менше нуля.', { tone: 'error' });
        return;
      }
      if (v !== r.balance) {
        app.store.setBalance(r.id, v);
        app.done(`Баланс ${r.name}: ${money(v)}`);
      }
    }
  });
  root.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.matches('.cell-bal')) e.target.blur();
  });

  async function rkMenu(anchor, r) {
    const v = await menu(anchor, [
      r.mark !== 'off' && { label: 'Позначити вимкненим…', icon: 'ban', value: 'off' },
      r.mark !== 'idle' && { label: 'Позначити неактивним', icon: 'pause', value: 'idle' },
      r.mark && { label: 'Зняти позначку', icon: 'check', value: 'clear' },
      { label: 'Додати запуск…', icon: 'play', value: 'run' },
      { label: 'Витрати за день…', icon: 'wallet', value: 'spend' },
      { label: 'Покупка…', icon: 'cart', value: 'buy' },
      '-',
      { label: 'Перемістити…', icon: 'move', value: 'move' },
      { label: 'Змінити…', icon: 'pencil', value: 'edit' },
      r.archived ? { label: 'Відновити', icon: 'restore', value: 'restore' } : { label: 'Архівувати', icon: 'archive', value: 'archive' },
      { label: 'Видалити…', icon: 'trash', value: 'delete', danger: true },
    ].filter(Boolean));
    if (!v) return;
    if (v === 'off') return F.markForm(app, r, 'off');
    if (v === 'idle' || v === 'clear') {
      app.store.setRkMark(r.id, v === 'idle' ? 'idle' : null, null, null);
      return app.done(v === 'idle' ? `${r.name}: неактивний` : `${r.name}: позначку знято`);
    }
    if (v === 'run') return F.runForm(app, r);
    if (v === 'spend') return F.spendForm(app, r);
    if (v === 'buy') return F.purchaseForm(app, { kind: 'rk', id: r.id }, r.name);
    if (v === 'move') return F.moveRkForm(app, r);
    if (v === 'edit') return F.rkForm(app, r);
    if (v === 'archive') {
      app.store.archiveRk(r.id);
      return app.done(`${r.name} в архіві`, 'Відновити');
    }
    if (v === 'restore') {
      app.store.restoreRk(r.id);
      return app.done(`${r.name} відновлено`);
    }
    if (v === 'delete') return A.deleteRk(app, r.id);
  }
  async function bmMenu(anchor, b) {
    const s = app.state();
    const sib = M.bmsShownIn(s, b.homeSocialId);
    const i = sib.findIndex((x) => x.id === b.id);
    const v = await menu(anchor, [
      { label: 'Додати РК сюди…', icon: 'plus', value: 'addRk' },
      { label: 'Відкрити панель', icon: 'eye', value: 'open' },
      { label: 'Змінити…', icon: 'pencil', value: 'edit' },
      '-',
      { label: 'Вище', icon: 'chevronUp', value: 'up', disabled: i <= 0 },
      { label: 'Нижче', icon: 'chevronDown', value: 'down', disabled: i < 0 || i >= sib.length - 1 },
      '-',
      { label: 'Видалити БМ…', icon: 'trash', value: 'delete', danger: true },
    ]);
    if (!v) return;
    if (v === 'addRk') return F.rkForm(app, null, { socialId: b.homeSocialId, bmId: b.id });
    if (v === 'open') return app.select('bm', b.id);
    if (v === 'edit') return F.bmForm(app, b);
    if (v === 'up' || v === 'down') {
      app.store.reorderBm(b.id, v === 'up' ? -1 : 1);
      return app.done(`${b.name} ${v === 'up' ? 'вище' : 'нижче'}`);
    }
    if (v === 'delete') return A.deleteBm(app, b.id);
  }
  async function socialMenu(anchor, o) {
    const v = await menu(anchor, [
      { label: 'Додати БМ…', icon: 'briefcase', value: 'bm' },
      { label: 'Додати РК…', icon: 'megaphone', value: 'rk' },
      { label: o.state === 'selfie' ? 'Працює' : 'Вилетів на селфі', icon: 'selfie', value: 'state', disabled: o.archived },
      { label: 'Змінити…', icon: 'pencil', value: 'edit' },
      '-',
      o.archived ? { label: 'Відновити', icon: 'restore', value: 'restore' } : { label: 'Архівувати…', icon: 'archive', value: 'archive' },
      { label: 'Видалити…', icon: 'trash', value: 'delete', danger: true },
    ]);
    if (!v) return;
    if (v === 'bm') return F.bmForm(app, null, { socialId: o.id });
    if (v === 'rk') return F.rkForm(app, null, { socialId: o.id, bmId: null });
    if (v === 'state') {
      const to = o.state === 'selfie' ? 'ok' : 'selfie';
      app.store.setSocialState(o.id, to);
      return app.done(to === 'selfie' ? `${o.name} вилетів на селфі` : `${o.name} знову працює`);
    }
    if (v === 'edit') return F.socialForm(app, o);
    if (v === 'archive') return A.archiveSocial(app, o.id);
    if (v === 'restore') {
      app.store.restoreSocial(o.id);
      return app.done(`${o.name} відновлено`);
    }
    if (v === 'delete') return A.deleteSocial(app, o.id);
  }

  return { render };
}

export { fmtDate, daysBetween, today };
