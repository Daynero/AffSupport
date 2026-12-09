// Composite flows that need a decision from the user before the store is
// touched: moves across socials, a BM dropped on another social, archiving
// and deleting. Map drops, panel buttons, table menus and the keyboard all
// call these, so every path asks the same question in the same words.
// Each returns true when the store changed, false when the user cancelled —
// the map reverts a pending drop on false (CONTRACT.md §7).

import { html, raw, count, today } from './dom.js';
import { icon } from './icons.js';
import { modal, confirm } from './overlay.js';
import * as M from './model.js';
import * as F from './forms.js';
import { combo, wireCombos } from './combo.js';

const rkCount = (n) => count(n, 'РК', 'РК', 'РК');
const bmCount = (n) => count(n, 'БМ', 'БМ', 'БМ');
const sName = (s, id) => M.sel.social(s, id)?.name ?? '—';

// «Соц › БМ» or «Соц · без БМ»: where an RK is, for a move toast
const placeTo = (s, to) => (to.bmId ? `${sName(s, to.socialId)} › ${M.bmShort(M.sel.bm(s, to.bmId))}` : `${sName(s, to.socialId)} · без БМ`);
// the toast text of a move the map made itself (state after, state before)
export function moveLabel(s, prev, rkId) {
  const rk = M.sel.rk(s, rkId) ?? M.sel.rk(prev, rkId);
  return rk ? `${M.sel.rkShort(rk, s)} → ${placeTo(s, { socialId: rk.socialId, bmId: rk.bmId ?? null })}` : '';
}

// Balance typed in the panel or the table. An empty field clears it: every
// balance record up to today goes, so the RK reads «—» instead of an older
// balance coming back unseen. One undo step («Скасувати» in the toast).
export function setBalance(app, rkId, cents, via) {
  const s = app.state();
  const r = M.sel.rk(s, rkId);
  if (!r || cents === M.sel.balanceOf(s, rkId)) return false;
  const nm = M.sel.rkShort(r);
  if (cents != null) return app.act(() => app.store.setBalance(rkId, today(), cents, { via }), `Баланс ${nm}: ${M.money(cents)}`);
  const days = M.sel.financeOf(s, rkId, { metric: 'balance', to: today() }).map((f) => f.date);
  return app.act(() => app.store.transact(`Баланс ${nm} очищено`, () => days.forEach((d) => app.store.setBalance(rkId, d, null, { via })), { via }), 'Баланс очищено');
}

// RK to another BM or straight into a social. Another social → confirmation
// (US4-3, FR-017); same social → silent, undo in the toast.
export async function moveRk(app, rkId, to, via = 'menu') {
  const s = app.state();
  const rk = M.sel.rk(s, rkId);
  if (!rk) return false;
  if (rk.socialId === to.socialId && (rk.bmId ?? null) === (to.bmId ?? null)) return false;
  const toLabel = placeTo(s, to);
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
  return app.act(() => app.store.unshareBm(bmId, socialId, { via }), `${sName(s, socialId)} більше не має доступу до ${M.bmSay(M.sel.bm(s, bmId))}`);
}

// ---------------------------------------------------------------- archive social
export async function archiveSocial(app, socialId) {
  const moves = {};
  const s = app.state();
  const soc = M.sel.social(s, socialId);
  const plan = M.sel.archivePlan(s, socialId);
  const running = plan.runningRkIds.length;
  const choices = plan.moves.filter((m) => m.options.length > 1);
  const res = await modal({
    title: `Архівувати ${soc.name}?`,
    wide: choices.length > 0,
    // one line of consequence; a choice only where the BM has several
    // socials to move to
    body: html`<p>В архів: ${[plan.counts.bms && bmCount(plan.counts.bms), plan.counts.rks && rkCount(plan.counts.rks), running && `${running} запущено`].filter(Boolean).join(', ') || 'лише соц'}.</p>
      ${choices.map(
        (m) => html`<div class="move-row"><span>${M.bmLabel(M.sel.bm(s, m.bmId))} →</span><span data-move="${m.bmId}">${combo({ name: `move-${m.bmId}`, items: m.options.map((o) => ({ value: o, label: sName(s, o) })), value: m.toSocialId, search: false, label: `Куди переїде ${M.bmLabel(M.sel.bm(s, m.bmId))}` })}</span></div>`,
      )}`,
    actions: [
      { label: 'Скасувати', kind: 'ghost', value: null },
      { label: 'Архівувати', kind: 'danger', value: 'archive' },
    ],
    onMount(el) {
      wireCombos(el);
      el.addEventListener('change', (e) => {
        const box = e.target.closest('[data-move]');
        if (box) moves[box.dataset.move] = box.querySelector('input[type=hidden]').value;
      });
    },
  });
  app.signal('social_archive', { warned: true, result: res ? 'archived' : 'cancelled' });
  if (!res) return false;
  const ok = app.act(() => app.store.archiveSocial(socialId, { moves, via: 'panel' }), `${soc.name} в архіві`, null, 'Відновити');
  if (ok) app.closePanel();
  return ok;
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
    body: html`<p>${n ? `${rkCount(n)} лишаться в ${sName(s, bm.displaySocialId)} без БМ` : 'БМ порожній'}${reserve.length ? `, резерв у ${count(reserve.length, 'соці', 'соцах', 'соцах')} зникне` : ''}.</p>`,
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
  const ok2 = app.act(() => app.store.reset(), 'Пісочницю очищено');
  app.overview();
  return ok2;
}
