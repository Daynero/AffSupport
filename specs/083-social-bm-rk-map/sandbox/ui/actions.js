// Composite flows that need a decision from the user before the store is
// touched: moves across socials, a BM dropped on another social, archiving
// and deleting. Map drops, panel buttons, table menus and the keyboard all
// call these, so every path asks the same question in the same words.

import { html, raw, count } from './dom.js';
import { icon } from './icons.js';
import { modal, confirm } from './overlay.js';
import * as M from './model.js';

const rkCount = (n) => count(n, 'РК', 'РК', 'РК');
const bmCount = (n) => count(n, 'БМ', 'БМ', 'БМ');

// RK to another BM or straight into a social. Another social → confirmation
// (US4-3, FR-017); same social → silent, undo in the toast.
export async function moveRk(app, rkId, to, path = 'menu') {
  const s = app.state();
  const rk = M.rkOf(s, rkId);
  if (!rk) return false;
  if (rk.socialId === to.socialId && (rk.bmId ?? null) === (to.bmId ?? null)) return false;
  const toLabel = to.bmId ? `${M.socialOf(s, to.socialId).name} › ${M.bmOf(s, to.bmId).name}` : `${M.socialOf(s, to.socialId).name}, прямо в соц`;
  if (rk.socialId !== to.socialId) {
    const ok = await confirm({
      title: `Перенести ${rk.name} в інший соц?`,
      body: html`<p>${M.placeLabel(s, rk)} → <b>${toLabel}</b>.</p><p class="muted">Запуски, баланс, витрати, покупка й історія переходять разом із РК.</p>`,
      ok: 'Перенести',
    });
    if (!ok) {
      app.signal('rk_move', { path, result: 'cancelled' });
      return false;
    }
  }
  try {
    app.store.moveRk(rkId, to);
  } catch (e) {
    app.fail(e, () => moveRk(app, rkId, to, path));
    return false;
  }
  app.done(`${rk.name} → ${toLabel}`);
  app.signal('rk_move', { path, result: 'saved', target: rk.socialId === to.socialId ? 'same_social' : 'other_social' });
  return true;
}

// BM dropped on (or sent to) another social (US4-7, FR-021).
export async function bmToSocial(app, bmId, socialId) {
  const s = app.state();
  const bm = M.bmOf(s, bmId);
  const to = M.socialOf(s, socialId);
  const from = M.socialOf(s, bm.homeSocialId);
  if (!bm || !to || bm.homeSocialId === socialId) return false;
  if (M.accessOf(s, bmId).includes(socialId)) {
    app.store.setBmHome(bmId, socialId);
    app.done(`${bm.name} тепер показано в ${to.name}`);
    return true;
  }
  const n = M.allRksOfBm(s, bmId).length;
  const choice = await modal({
    title: `${bm.name} → ${to.name}`,
    body: html`<div class="choice-cards">
      <div class="choice-card"><div class="choice-title">${icon('key', 18)} Додати резервний доступ</div><p class="muted">Доступ буде в обох соців з рівними правами. БМ показано в ${to.name}, у ${from.name} лишиться двійник із ключем.</p></div>
      <div class="choice-card"><div class="choice-title">${icon('move', 18)} Перенести повністю</div><p class="muted">${from.name} втратить доступ. ${rkCount(n)} переходять разом із БМ; запуски, фінанси й історія лишаються при них.</p></div>
    </div>`,
    actions: [
      { label: 'Скасувати', kind: 'ghost', value: null },
      { label: 'Перенести повністю', kind: 'secondary', value: 'full' },
      { label: 'Додати резервний доступ', kind: 'primary', value: 'share' },
    ],
  });
  if (!choice) return false;
  if (choice === 'share')
    app.tx(`${bm.name}: резерв і показ`, () => {
      app.store.shareBm(bmId, socialId);
      app.store.setBmHome(bmId, socialId);
    });
  else app.store.moveBmFull(bmId, socialId);
  app.done(choice === 'share' ? `${bm.name} пошарено в ${to.name}` : `${bm.name} перенесено в ${to.name}`);
  return true;
}

export async function moveBmFull(app, bmId, socialId) {
  const s = app.state();
  const bm = M.bmOf(s, bmId);
  const to = M.socialOf(s, socialId);
  const from = M.socialOf(s, bm.homeSocialId);
  const ok = await confirm({
    title: `Перенести ${bm.name} повністю в ${to.name}?`,
    body: html`<p>${from.name} втратить доступ. ${rkCount(M.allRksOfBm(s, bmId).length)} переходять разом із БМ; запуски, фінанси й історія лишаються при них.</p>`,
    ok: 'Перенести',
  });
  if (!ok) return;
  app.store.moveBmFull(bmId, socialId);
  app.done(`${bm.name} перенесено в ${to.name}`);
}

export function unshare(app, bmId, socialId) {
  const s = app.state();
  const bm = M.bmOf(s, bmId);
  try {
    app.store.unshareBm(bmId, socialId);
  } catch (e) {
    app.fail(e);
    return;
  }
  app.done(`${M.socialOf(s, socialId).name} більше не має доступу до ${bm.name}`);
}

// ---------------------------------------------------------------- archive social
export async function archiveSocial(app, socialId) {
  for (;;) {
    const s = app.state();
    const soc = M.socialOf(s, socialId);
    const plan = M.archivePlan(s, socialId);
    const others = M.liveSocials(s).filter((x) => x.id !== socialId);
    const res = await modal({
      title: `Архівувати ${soc.name}?`,
      wide: true,
      body: html`
        <p>Разом із соцом в архів піде: <b>${bmCount(plan.lost.length)}, ${rkCount(plan.rks.length)}</b>${plan.running.length ? html`, з них <b class="text-success">${plan.running.length} запущено</b>` : ''}.</p>
        ${
          plan.running.length
            ? html`<div class="note note-warning">${icon('play', 16)}<span>Активні запуски: ${plan.running.slice(0, 8).map((r) => r.name).join(', ')}${plan.running.length > 8 ? '…' : ''}. Soty їх не зупиняє.</span></div>`
            : ''
        }
        ${
          plan.moving.length
            ? html`<h3 class="sec">Лишаться — переїдуть</h3><ul class="plain">${plan.moving.map((m) => html`<li>${icon('key', 16)} ${m.bm.name} → ${M.socialOf(s, m.to).name}</li>`)}</ul>`
            : ''
        }
        ${
          plan.lost.length
            ? html`<h3 class="sec">Підуть в архів — без резерву</h3><ul class="plain">${plan.lost.map(
                (b) => html`<li class="row-between"><span>${b.name} · ${rkCount(M.rksIn(s, socialId, b.id).length)}</span>
                  ${others.length ? html`<button type="button" class="btn btn-sm btn-secondary" data-save="${b.id}">Спершу зберегти БМ…</button>` : ''}</li>`,
              )}</ul>`
            : ''
        }
        ${plan.losesAccessTo.length ? html`<h3 class="sec">Втратить резервний доступ до</h3><p class="muted">${plan.losesAccessTo.map((b) => `${b.name} (показано в ${M.socialOf(s, b.homeSocialId).name})`).join(', ')}</p>` : ''}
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
      },
    });
    app.signal('social_archive', { warned: true, result: res?.save ? 'save_bm_first' : res ? 'archived' : 'cancelled' });
    if (!res) return;
    if (res.save) {
      await saveBmFirst(app, res.save, socialId);
      continue;
    }
    app.store.archiveSocial(socialId);
    app.closePanel();
    app.done(`${soc.name} в архіві`, 'Відновити');
    return;
  }
}

async function saveBmFirst(app, bmId, fromSocialId) {
  const s = app.state();
  const bm = M.bmOf(s, bmId);
  const others = M.liveSocials(s).filter((x) => x.id !== fromSocialId);
  const res = await modal({
    title: `Зберегти ${bm.name}`,
    sub: 'Додайте резервний доступ іншому соцу — тоді БМ переїде туди, а не в архів.',
    body: html`<div class="list">${others.map((x) => html`<button type="button" class="list-btn" data-to="${x.id}"><span>${icon('key', 16)} ${x.name}</span><span class="muted">${M.isDown(s, x.id) ? 'на селфі' : '+ пошарити'}</span></button>`)}</div>`,
    actions: [{ label: 'Назад', kind: 'ghost', value: null }],
    onMount(el, { close }) {
      el.addEventListener('click', (e) => {
        const b = e.target.closest('[data-to]');
        if (b) close(b.dataset.to);
      });
    },
  });
  if (!res) return;
  app.store.shareBm(bmId, res);
  app.done(`${bm.name} пошарено в ${M.socialOf(app.state(), res).name}`);
}

// ---------------------------------------------------------------- delete
export async function deleteSocial(app, socialId) {
  const s = app.state();
  const soc = M.socialOf(s, socialId);
  const bms = s.bms.filter((b) => b.homeSocialId === socialId);
  const rks = s.rks.filter((r) => r.socialId === socialId);
  const empty = !bms.length && !rks.length;
  const ok = await confirm({
    title: `Видалити ${soc.name}?`,
    body: empty
      ? html`<p>Соц порожній.</p>`
      : html`<p>Зникнуть назавжди: <b>${bmCount(bms.length)}, ${rkCount(rks.length)}</b>, їхні запуски, витрати, покупки й історія. Пошарені сюди БМ інших соців лишаться, але без цього доступу.</p>
        <div class="note note-info">${icon('info', 16)}<span>Краще архівувати: архів можна відновити, і БМ з резервом переїдуть самі.</span></div>`,
    ok: 'Видалити',
    kind: 'danger',
    extra: empty ? [] : [{ label: 'Архівувати замість цього', kind: 'secondary', value: 'archive' }],
  });
  if (ok === 'archive') return archiveSocial(app, socialId);
  if (!ok) return;
  app.store.deleteSocial(socialId);
  app.closePanel();
  app.done(`${soc.name} видалено`);
}

export async function deleteBm(app, bmId) {
  const s = app.state();
  const bm = M.bmOf(s, bmId);
  const n = M.allRksOfBm(s, bmId, true).length;
  const reserve = M.reserveOf(s, bm);
  const ok = await confirm({
    title: `Видалити ${bm.name}?`,
    body: html`${n ? html`<p>У БМ ${rkCount(n)}. Вони лишаться прямо в ${M.socialOf(s, bm.homeSocialId).name}; запуски, витрати, покупки й мітки — при них.</p>` : html`<p>БМ порожній.</p>`}
      ${reserve.length ? html`<p class="muted">Двійники в ${reserve.map((id) => M.socialOf(s, id).name).join(', ')} зникнуть разом із нитками.</p>` : ''}`,
    ok: 'Видалити БМ',
    kind: 'danger',
  });
  if (!ok) return;
  app.store.deleteBm(bmId);
  app.closePanel();
  app.done(`${bm.name} видалено${n ? `, ${rkCount(n)} тепер прямо в соці` : ''}`);
}

export async function deleteRk(app, rkId) {
  const s = app.state();
  const rk = M.rkOf(s, rkId);
  const spends = s.spends.filter((x) => x.rkId === rkId).length;
  const ok = await confirm({
    title: `Видалити ${rk.name}?`,
    body: html`<p>Зникнуть запуски, ${count(spends, 'запис', 'записи', 'записів')} витрат, покупка й історія РК.</p><div class="note note-info">${icon('info', 16)}<span>Щоб зберегти дані для аналітики, краще архівувати.</span></div>`,
    ok: 'Видалити',
    kind: 'danger',
    extra: [{ label: 'Архівувати', kind: 'secondary', value: 'archive' }],
  });
  if (ok === 'archive') {
    app.store.archiveRk(rkId);
    app.closePanel();
    app.done(`${rk.name} в архіві`, 'Відновити');
    return;
  }
  if (!ok) return;
  app.store.deleteRk(rkId);
  app.closePanel();
  app.done(`${rk.name} видалено`);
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
    return;
  }
  if (!ok) return;
  app.store.reset();
  app.closePanel();
  app.done('Пісочницю очищено');
}

export { raw };
