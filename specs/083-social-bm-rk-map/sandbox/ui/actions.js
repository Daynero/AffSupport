// Composite flows that need a decision from the user before the store is
// touched: moves across socials, a BM dropped on another social, archiving
// and deleting. Map drops, panel buttons, table menus and the keyboard all
// call these, so every path asks the same question in the same words.
// Each returns true when the store changed, false when the user cancelled —
// the map reverts a pending drop on false (CONTRACT.md §7).

import { html, raw, count } from './dom.js';
import { icon } from './icons.js';
import { modal, confirm } from './overlay.js';
import * as M from './model.js';

const rkCount = (n) => count(n, 'РК', 'РК', 'РК');
const bmCount = (n) => count(n, 'БМ', 'БМ', 'БМ');
const sName = (s, id) => M.sel.social(s, id)?.name ?? '—';

// RK to another BM or straight into a social. Another social → confirmation
// (US4-3, FR-017); same social → silent, undo in the toast.
export async function moveRk(app, rkId, to, via = 'menu') {
  const s = app.state();
  const rk = M.sel.rk(s, rkId);
  if (!rk) return false;
  if (rk.socialId === to.socialId && (rk.bmId ?? null) === (to.bmId ?? null)) return false;
  const toLabel = to.bmId ? `${sName(s, to.socialId)} › ${M.sel.bm(s, to.bmId).name}` : `${sName(s, to.socialId)}, прямо в соц`;
  if (rk.socialId !== to.socialId) {
    const ok = await confirm({
      title: `Перенести ${M.sel.rkShort(rk)} в інший соц?`,
      body: html`<p>${M.sel.placeLabel(s, rk)} → <b>${toLabel}</b>.</p><p class="muted">Запуски, баланс, витрати, покупка й історія переходять разом із РК.</p>`,
      ok: 'Перенести',
    });
    if (!ok) {
      app.signal('rk_move', { via, result: 'cancelled' });
      return false;
    }
  }
  const done = app.act(() => app.store.moveRk(rkId, { socialId: to.socialId, bmId: to.bmId ?? null }, { via }), `${M.sel.rkShort(rk)} → ${toLabel}`, () => moveRk(app, rkId, to, via));
  app.signal('rk_move', { via, result: done ? 'saved' : 'failed', target: rk.socialId === to.socialId ? 'same_social' : 'other_social' });
  return done;
}

// BM dropped on (or sent to) another social (US4-7, FR-021).
export async function bmToSocial(app, bmId, socialId, via = 'menu') {
  const s = app.state();
  const bm = M.sel.bm(s, bmId);
  const to = M.sel.social(s, socialId);
  if (!bm || !to || bm.displaySocialId === socialId) return false;
  const from = M.sel.social(s, bm.displaySocialId);
  if (M.sel.accessOf(s, bmId).some((a) => a.socialId === socialId)) return app.act(() => app.store.setBmHome(bmId, socialId, { via }), `${bm.name} тепер показано в ${to.name}`);
  const n = M.sel.bmSummary(s, bmId).total;
  // ConfirmDialog in the product (contracts/ui-mapping.md): the main action
  // shares, the alternative moves fully, the third cancels. No choice cards.
  const choice = await modal({
    title: `Пошарити ${bm.name} у ${to.name}?`,
    body: html`<p>${to.name} отримає доступ з рівними правами, і БМ буде показано там. У ${from.name} лишиться двійник із ключем.</p>
      <p class="muted">Або перенесіть повністю: ${from.name} втратить доступ, ${rkCount(n)} переходять разом із БМ.</p>`,
    actions: [
      { label: 'Скасувати', kind: 'ghost', value: null },
      { label: 'Перенести повністю', kind: 'secondary', value: 'full' },
      { label: 'Додати резервний доступ', kind: 'primary', value: 'share' },
    ],
  });
  app.signal('bm_drop', { via, result: choice ?? 'cancelled' });
  if (!choice) return false;
  if (choice === 'share') return app.act(() => app.store.shareBm(bmId, socialId, { show: true, via }), `${bm.name} пошарено в ${to.name} і показано там`);
  return app.act(() => app.store.moveBmFull(bmId, socialId, { via }), `${bm.name} перенесено в ${to.name}`);
}

export async function moveBmFull(app, bmId, socialId) {
  const s = app.state();
  const bm = M.sel.bm(s, bmId);
  const ok = await confirm({
    title: `Перенести ${bm.name} повністю в ${sName(s, socialId)}?`,
    body: html`<p>${sName(s, bm.displaySocialId)} втратить доступ. ${rkCount(M.sel.bmSummary(s, bmId).total)} переходять разом із БМ; запуски, фінанси й історія лишаються при них.</p>`,
    ok: 'Перенести',
  });
  if (!ok) return false;
  return app.act(() => app.store.moveBmFull(bmId, socialId, { via: 'panel' }), `${bm.name} перенесено в ${sName(s, socialId)}`);
}

export function share(app, bmId, socialId, via = 'panel') {
  const s = app.state();
  return app.act(() => app.store.shareBm(bmId, socialId, { via }), `${M.sel.bm(s, bmId).name}: доступ також у ${sName(s, socialId)}`);
}

export function unshare(app, bmId, socialId, via = 'panel') {
  const s = app.state();
  return app.act(() => app.store.unshareBm(bmId, socialId, { via }), `${sName(s, socialId)} більше не має доступу до ${M.sel.bm(s, bmId).name}`);
}

// ---------------------------------------------------------------- archive social
export async function archiveSocial(app, socialId) {
  const moves = {};
  for (;;) {
    const s = app.state();
    const soc = M.sel.social(s, socialId);
    const plan = M.sel.archivePlan(s, socialId);
    const others = M.sel.socials(s).filter((x) => x.id !== socialId);
    const running = plan.runningRkIds.map((id) => M.sel.rk(s, id));
    const res = await modal({
      title: `Архівувати ${soc.name}?`,
      wide: true,
      body: html`
        <p>Разом із соцом в архів піде: <b>${bmCount(plan.counts.bms)}, ${rkCount(plan.counts.rks)}</b>${running.length ? html`, з них <b class="text-success">${running.length} запущено</b>` : ''}.</p>
        ${running.length ? html`<div class="note note-warning">${icon('play', 16)}<span>Активні запуски: ${running.slice(0, 8).map((r) => M.sel.rkShort(r)).join(', ')}${running.length > 8 ? '…' : ''}. Soty їх не зупиняє.</span></div>` : ''}
        ${
          plan.moves.length
            ? html`<h3 class="sec">Лишаться — переїдуть у соц з доступом</h3><ul class="plain">${plan.moves.map(
                (m) => html`<li class="row-between"><span>${icon('key', 16)} ${M.sel.bm(s, m.bmId).name} · ${rkCount(M.sel.bmSummary(s, m.bmId).total)}</span>
                  ${
                    m.options.length > 1
                      ? html`<select class="input input-sm" data-move="${m.bmId}" aria-label="Куди переїде ${M.sel.bm(s, m.bmId).name}">${m.options.map((o) => html`<option value="${o}" ${raw((moves[m.bmId] ?? m.toSocialId) === o ? 'selected' : '')}>${sName(s, o)}${M.isSelfie(s, o) ? ' · селфі' : ''}</option>`)}</select>`
                      : html`<span>→ ${sName(s, m.toSocialId)}${M.isSelfie(s, m.toSocialId) ? html` <span class="badge badge-warning">селфі</span>` : ''}</span>`
                  }</li>`,
              )}</ul>`
            : ''
        }
        ${
          plan.archiveBmIds.length
            ? html`<h3 class="sec">Підуть в архів — без резерву</h3><ul class="plain">${plan.archiveBmIds.map((id) => {
                const b = M.sel.bm(s, id);
                return html`<li class="row-between"><span>${b.name} · ${rkCount(M.sel.bmSummary(s, id).total)}</span>
                  ${others.length ? html`<button type="button" class="btn btn-sm btn-secondary" data-save="${id}">Спершу зберегти БМ…</button>` : ''}</li>`;
              })}</ul>`
            : ''
        }
        ${plan.lostAccessBmIds.length ? html`<h3 class="sec">Втратить резервний доступ до</h3><p class="muted">${plan.lostAccessBmIds.map((id) => `${M.sel.bm(s, id).name} (показано в ${sName(s, M.sel.bm(s, id).displaySocialId)})`).join(', ')}</p>` : ''}
        <p class="muted">Архів можна відновити.</p>`,
      actions: [
        { label: 'Скасувати', kind: 'ghost', value: null },
        { label: 'Архівувати', kind: 'danger', value: 'archive' },
      ],
      onMount(el, { close }) {
        el.addEventListener('click', (e) => {
          const b = e.target.closest('[data-save]');
          if (b) close({ save: b.dataset.save });
        });
        el.addEventListener('change', (e) => {
          const sel = e.target.closest('[data-move]');
          if (sel) moves[sel.dataset.move] = sel.value;
        });
      },
    });
    app.signal('social_archive', { warned: true, result: res?.save ? 'save_bm_first' : res ? 'archived' : 'cancelled' });
    if (!res) return false;
    if (res.save) {
      await saveBmFirst(app, res.save, socialId);
      continue;
    }
    const ok = app.act(() => app.store.archiveSocial(socialId, { moves, via: 'panel' }), `${soc.name} в архіві`, null, 'Відновити');
    if (ok) app.closePanel();
    return ok;
  }
}

async function saveBmFirst(app, bmId, fromSocialId) {
  const s = app.state();
  const bm = M.sel.bm(s, bmId);
  const others = M.sel.socials(s).filter((x) => x.id !== fromSocialId);
  const res = await modal({
    title: `Зберегти ${bm.name}`,
    sub: 'Дайте доступ іншому соцу — тоді БМ переїде туди, а не в архів.',
    body: html`<div class="list">${others.map((x) => html`<button type="button" class="list-btn" data-to="${x.id}"><span>${icon('key', 16)} ${x.name}</span><span class="muted">${M.isSelfie(s, x.id) ? 'на селфі' : '+ пошарити'}</span></button>`)}</div>`,
    actions: [{ label: 'Назад', kind: 'ghost', value: null }],
    onMount(el, { close }) {
      el.addEventListener('click', (e) => {
        const b = e.target.closest('[data-to]');
        if (b) close(b.dataset.to);
      });
    },
  });
  if (res) share(app, bmId, res, 'panel');
}

export async function restoreSocial(app, socialId) {
  const s = app.state();
  return app.act(() => app.store.restoreSocial(socialId, { via: 'panel' }), `${sName(s, socialId)} відновлено`);
}

// ---------------------------------------------------------------- delete
export async function deleteSocial(app, socialId) {
  const s = app.state();
  const soc = M.sel.social(s, socialId);
  const bms = M.sel.bmsIn(s, socialId);
  const rks = M.sel.allRksOfSocial(s, socialId, { archived: true });
  const empty = !bms.length && !rks.length;
  const ok = await confirm({
    title: `Видалити ${soc.name}?`,
    body: empty
      ? html`<p>Соц порожній.</p>`
      : html`<p>Зникнуть назавжди: <b>${bmCount(bms.length)}, ${rkCount(rks.length)}</b>, їхні запуски, витрати, покупки й історія. Пошарені сюди БМ інших соців лишаться, але без цього доступу.</p>
        <div class="note note-info">${icon('info', 16)}<span>Краще архівувати: архів можна відновити, і БМ з резервом переїдуть самі.</span></div>`,
    ok: 'Видалити',
    kind: 'danger',
    extra: empty || soc.archivedAt ? [] : [{ label: 'Архівувати замість цього', kind: 'secondary', value: 'archive' }],
  });
  if (ok === 'archive') return archiveSocial(app, socialId);
  if (!ok) return false;
  const done = app.act(() => app.store.deleteSocial(socialId, { cascade: !empty, via: 'panel' }), `${soc.name} видалено`);
  if (done) app.closePanel();
  return done;
}

export async function deleteBm(app, bmId) {
  const s = app.state();
  const bm = M.sel.bm(s, bmId);
  const n = M.sel.rksIn(s, { socialId: bm.displaySocialId, bmId }, { archived: true }).length;
  const reserve = M.sel.accessOf(s, bmId).filter((a) => !a.display);
  const ok = await confirm({
    title: `Видалити ${bm.name}?`,
    body: html`${n ? html`<p>У БМ ${rkCount(n)}. Вони лишаться прямо в ${sName(s, bm.displaySocialId)}; запуски, витрати, покупки й позначки — при них.</p>` : html`<p>БМ порожній.</p>`}
      ${reserve.length ? html`<p class="muted">Двійники в ${reserve.map((a) => sName(s, a.socialId)).join(', ')} зникнуть разом із нитками.</p>` : ''}`,
    ok: 'Видалити БМ',
    kind: 'danger',
  });
  if (!ok) return false;
  const done = app.act(() => app.store.deleteBm(bmId, { via: 'panel' }), `${bm.name} видалено${n ? `, ${rkCount(n)} тепер прямо в соці` : ''}`);
  if (done) app.closePanel();
  return done;
}

export async function deleteRk(app, rkId) {
  const s = app.state();
  const rk = M.sel.rk(s, rkId);
  const fin = M.sel.financeOf(s, rkId).length;
  const ok = await confirm({
    title: `Видалити ${M.sel.rkShort(rk)}?`,
    body: html`<p>Зникнуть запуски, ${count(fin, 'фінансовий запис', 'фінансові записи', 'фінансових записів')}, частка покупки й історія РК.</p><div class="note note-info">${icon('info', 16)}<span>Щоб зберегти дані для аналітики, краще архівувати.</span></div>`,
    ok: 'Видалити',
    kind: 'danger',
    extra: rk.archivedAt ? [] : [{ label: 'Архівувати', kind: 'secondary', value: 'archive' }],
  });
  if (ok === 'archive') return archiveRk(app, rkId);
  if (!ok) return false;
  const done = app.act(() => app.store.deleteRk(rkId, { via: 'panel' }), `${M.sel.rkShort(rk)} видалено`);
  if (done) app.closePanel();
  return done;
}

export async function archiveRk(app, rkId) {
  const s = app.state();
  const rk = M.sel.rk(s, rkId);
  const runs = M.sel.activeRuns(s, rkId);
  if (runs.length) {
    const ok = await confirm({
      title: `Архівувати ${M.sel.rkShort(rk)} з активним запуском?`,
      body: html`<p>Запущено: ${runs.map((u) => u.text).join('; ')}.</p><p class="muted">Soty запуск не зупиняє — зупиніть його в рекламному кабінеті. Запуск лишиться в історії РК.</p>`,
      ok: 'Архівувати',
      kind: 'danger',
    });
    if (!ok) return false;
  }
  const done = app.act(() => app.store.archiveRk(rkId, { via: 'panel' }), `${M.sel.rkShort(rk)} в архіві`, null, 'Відновити');
  if (done && !app.filters().archive) app.closePanel();
  return done;
}

export async function resetAll(app) {
  const s = app.state();
  const ok = await confirm({
    title: 'Очистити пісочницю?',
    body: html`<p>Зітре ${count(s.socials.length, 'соц', 'соци', 'соців')}, ${bmCount(s.bms.length)}, ${rkCount(s.rks.length)}, покупки й витрати.</p><p class="muted">Скасувати можна в тості. Щоб зберегти копію, спершу зробіть експорт.</p>`,
    ok: 'Очистити',
    kind: 'danger',
    extra: [{ label: 'Спершу експорт', kind: 'secondary', value: 'export' }],
  });
  if (ok === 'export') {
    app.exportJSON();
    return false;
  }
  if (!ok) return false;
  app.closePanel();
  return app.act(() => app.store.reset(), 'Пісочницю очищено');
}
