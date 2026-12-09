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
import * as F from './forms.js';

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
  const toLabel = to.bmId ? `${sName(s, to.socialId)} › ${M.bmShort(M.sel.bm(s, to.bmId))}` : `${sName(s, to.socialId)} · без БМ`;
  if (rk.socialId !== to.socialId) {
    const ok = await confirm({
      title: `${M.sel.rkShort(rk)} → ${sName(s, to.socialId)}`,
      body: html`<p>${M.sel.placeLabel(s, rk)} → <b>${toLabel}</b></p>`,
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

const reserveToast = (bm, names) => `${M.bmSay(bm)}: резервний доступ у ${names.join(', ')}`;

// BM dropped on (or sent to) another social (US4-7, FR-021). The main answer
// adds a reserve there and the BM stays in its own social (owner, 09.12).
// Returns true only when the BM itself moved — the map reverts otherwise.
export async function bmToSocial(app, bmId, socialId, via = 'menu') {
  const s = app.state();
  const bm = M.sel.bm(s, bmId);
  const to = M.sel.social(s, socialId);
  if (!bm || !to || bm.displaySocialId === socialId) return false;
  const from = M.sel.social(s, bm.displaySocialId);
  const n = M.sel.bmSummary(s, bmId).total;
  // the target already has access: only a full move is left to ask about
  const has = M.sel.accessOf(s, bmId).some((a) => a.socialId === socialId);
  const choice = await modal({
    title: `${M.bmSay(bm)} → ${to.name}`,
    body: html`<p class="muted">Перенести: ${from.name} втратить доступ${n ? `, ${rkCount(n)} переїдуть` : ''}.</p>`,
    actions: [
      { label: 'Скасувати', kind: 'ghost', value: null },
      { label: 'Перенести', kind: has ? 'primary' : 'secondary', value: 'full' },
      ...(has ? [] : [{ label: 'Додати резервний доступ', kind: 'primary', value: 'share' }]),
    ],
  });
  app.signal('bm_drop', { via, result: choice ?? 'cancelled' });
  if (!choice) return false;
  if (choice === 'share') {
    app.act(() => app.store.shareBm(bmId, socialId, { via }), reserveToast(bm, [to.name]));
    return 'reserve';
  }
  return app.act(() => app.store.moveBmFull(bmId, socialId, { via }), `${M.bmSay(bm)} → ${to.name}`);
}

export async function moveBmFull(app, bmId, socialId) {
  const s = app.state();
  const bm = M.sel.bm(s, bmId);
  const n = M.sel.bmSummary(s, bmId).total;
  const ok = await confirm({
    title: `${M.bmSay(bm)} → ${sName(s, socialId)}`,
    body: html`<p>${sName(s, bm.displaySocialId)} втратить доступ${n ? `, ${rkCount(n)} переїдуть` : ''}.</p>`,
    ok: 'Перенести',
  });
  if (!ok) return false;
  return app.act(() => app.store.moveBmFull(bmId, socialId, { via: 'panel' }), `${M.bmSay(bm)} → ${sName(s, socialId)}`);
}

export function share(app, bmId, socialId, via = 'panel') {
  const s = app.state();
  return app.act(() => app.store.shareBm(bmId, socialId, { via }), reserveToast(M.sel.bm(s, bmId), [sName(s, socialId)]));
}

/** «Додати резервний доступ…» in the BM panel: pick socials, one undo step. */
export async function addReserve(app, bmId) {
  const s = app.state();
  const bm = M.sel.bm(s, bmId);
  const has = new Set(M.sel.accessOf(s, bmId).map((a) => a.socialId));
  const others = M.sel.socials(s).filter((x) => !has.has(x.id));
  if (!others.length) return false;
  const res = await modal({
    title: `${M.bmSay(bm)} · резервний доступ`,
    form: true,
    body: F.socialPick('to', others),
    actions: [
      { label: 'Скасувати', kind: 'ghost', value: null },
      { label: 'Додати', kind: 'primary', submit: true, value: 'ok' },
    ],
    onMount: (el) => F.wirePick(el),
    validate: (f) => (f.querySelector('[name=to]:checked') ? null : 'Оберіть соц.'),
    submit(f) {
      const ids = [...f.querySelectorAll('[name=to]:checked')].map((c) => c.value);
      const run = () => ids.forEach((id) => app.store.shareBm(bmId, id, { via: 'panel' }));
      if (ids.length > 1) app.store.transact(reserveToast(bm, ids.map((id) => sName(s, id))), run, { via: 'panel' });
      else run();
      return ids;
    },
  });
  if (!res) return false;
  app.done(reserveToast(bm, res.result.map((id) => sName(s, id))));
  return true;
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
        <p>В архів: <b>${bmCount(plan.counts.bms)}, ${rkCount(plan.counts.rks)}</b>${running.length ? html`, з них <b class="text-success">${running.length} запущено</b>` : ''}.</p>
        ${running.length ? html`<div class="note note-warning">${icon('play', 16)}<span>Запущені: ${running.slice(0, 8).map((r) => M.sel.rkShort(r)).join(', ')}${running.length > 8 ? '…' : ''}</span></div>` : ''}
        ${
          plan.moves.length
            ? html`<h3 class="sec">Переїдуть у резервний соц</h3><ul class="plain">${plan.moves.map(
                (m) => html`<li class="row-between"><span>${icon('key', 16)} ${M.bmLabel(M.sel.bm(s, m.bmId))} · ${rkCount(M.sel.bmSummary(s, m.bmId).total)}</span>
                  ${
                    m.options.length > 1
                      ? html`<select class="input input-sm" data-move="${m.bmId}" aria-label="Куди переїде ${M.bmLabel(M.sel.bm(s, m.bmId))}">${m.options.map((o) => html`<option value="${o}" ${raw((moves[m.bmId] ?? m.toSocialId) === o ? 'selected' : '')}>${sName(s, o)}${M.isSelfie(s, o) ? ' · селфі' : ''}</option>`)}</select>`
                      : html`<span>→ ${sName(s, m.toSocialId)}${M.isSelfie(s, m.toSocialId) ? html` <span class="badge badge-warning">селфі</span>` : ''}</span>`
                  }</li>`,
              )}</ul>`
            : ''
        }
        ${
          plan.archiveBmIds.length
            ? html`<h3 class="sec">Без резерву — в архів</h3><ul class="plain">${plan.archiveBmIds.map((id) => {
                const b = M.sel.bm(s, id);
                return html`<li class="row-between"><span>${M.bmLabel(b)} · ${rkCount(M.sel.bmSummary(s, id).total)}</span>
                  ${others.length ? html`<button type="button" class="btn btn-sm btn-secondary" data-save="${id}">Додати резерв…</button>` : ''}</li>`;
              })}</ul>`
            : ''
        }
        ${plan.lostAccessBmIds.length ? html`<h3 class="sec">Зникне резервний доступ до</h3><p class="muted">${plan.lostAccessBmIds.map((id) => M.bmLabel(M.sel.bm(s, id))).join(', ')}</p>` : ''}`,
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
    title: `${M.bmSay(bm)} · резервний доступ`,
    body: html`<div class="list">${others.map((x) => html`<button type="button" class="list-btn" data-to="${x.id}"><span>${icon('key', 16)} ${x.name}</span><span class="muted">${M.isSelfie(s, x.id) ? 'на селфі' : ''}</span></button>`)}</div>`,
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
      : html`<p>Назавжди зникнуть ${bmCount(bms.length)} і ${rkCount(rks.length)} з усією історією.</p>`,
    ok: 'Видалити',
    kind: 'danger',
    extra: empty || soc.archivedAt ? [] : [{ label: 'Архівувати', kind: 'secondary', value: 'archive' }],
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
    title: `Видалити ${M.bmSay(bm)}?`,
    body: html`${n ? html`<p>${rkCount(n)} лишаться в ${sName(s, bm.displaySocialId)} без БМ.</p>` : html`<p>БМ порожній.</p>`}
      ${reserve.length ? html`<p class="muted">Зникне резервний доступ у ${reserve.map((a) => sName(s, a.socialId)).join(', ')}.</p>` : ''}`,
    ok: 'Видалити БМ',
    kind: 'danger',
  });
  if (!ok) return false;
  const done = app.act(() => app.store.deleteBm(bmId, { via: 'panel' }), `${M.bmSay(bm)} видалено`);
  if (done) app.closePanel();
  return done;
}

export async function deleteRk(app, rkId) {
  const s = app.state();
  const rk = M.sel.rk(s, rkId);
  const fin = M.sel.financeOf(s, rkId).length;
  const ok = await confirm({
    title: `Видалити ${M.sel.rkShort(rk)}?`,
    body: html`<p>Назавжди зникнуть запуски, ${count(fin, 'фінансовий запис', 'фінансові записи', 'фінансових записів')} та історія.</p>`,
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
      title: `Архівувати ${M.sel.rkShort(rk)}?`,
      body: html`<p>Запущений: ${runs.map((u) => u.text).join('; ')}.</p>`,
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
    body: html`<p>Зникнуть ${count(s.socials.length, 'соц', 'соци', 'соців')}, ${bmCount(s.bms.length)} і ${rkCount(s.rks.length)}.</p>`,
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
