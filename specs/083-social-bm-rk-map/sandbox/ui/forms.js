// Create/edit forms for socials, BMs, RKs, purchases, runs, spends and the
// shop dictionary. Every form is a modal; every save is one store action, so
// one undo step. Validation shows only after the user tried to save
// (DESIGN.md «Валідація»).

import { html, raw, esc, readForm, today, count } from './dom.js';
import { icon } from './icons.js';
import { modal, toast } from './overlay.js';
import * as M from './model.js';

const NAME_MAX = 80;

export const field = (label, control, { hint = '', id = '', wide = false } = {}) =>
  html`<label class="field ${wide ? 'is-wide' : ''}" ${raw(id ? `for="${id}"` : '')}><span class="field-label">${label}</span>${control}${hint ? html`<span class="field-hint">${hint}</span>` : ''}</label>`;

const opt = (v, label, sel) => html`<option value="${v}" ${raw(sel ? 'selected' : '')}>${label}</option>`;

function invalid(form, name, msg) {
  const el = form.elements[name];
  if (el) {
    el.setAttribute('aria-invalid', 'true');
    el.addEventListener('input', () => el.removeAttribute('aria-invalid'), { once: true });
  }
  return msg;
}
function checkName(form, name = 'name', what = 'назву') {
  const v = form.elements[name].value.trim();
  if (!v) return invalid(form, name, `Вкажіть ${what}. З одних пробілів назва не складається.`);
  if (v.length > NAME_MAX) return invalid(form, name, `Назва задовга: ${v.length} символів, можна до ${NAME_MAX}.`);
  return null;
}
const nameInput = (value = '', placeholder = '') =>
  html`<input name="name" class="input" maxlength="${NAME_MAX + 40}" value="${value}" placeholder="${placeholder}" autocomplete="off" autofocus required>`;

// Where an RK can live: every live social, directly or in a BM shown there.
function placeOptions(s, cur) {
  const out = [];
  for (const soc of M.liveSocials(s)) {
    out.push(html`<optgroup label="${soc.name}">`);
    out.push(opt(`${soc.id}|`, `${soc.name} — прямо в соці`, cur && cur.socialId === soc.id && !cur.bmId));
    for (const b of M.bmsShownIn(s, soc.id)) out.push(opt(`${soc.id}|${b.id}`, `${soc.name} › ${b.name}`, cur && cur.bmId === b.id));
    out.push(raw('</optgroup>'));
  }
  return out;
}
const parsePlace = (v) => {
  const [socialId, bmId] = String(v).split('|');
  return { socialId, bmId: bmId || null };
};

// ---------------------------------------------------------------- social
export async function socialForm(app, social = null) {
  const s = app.state();
  const res = await modal({
    title: social ? 'Змінити соц' : 'Новий соц',
    sub: social ? '' : 'Соц — профіль. У ньому будуть БМ і РК.',
    form: true,
    body: html`<div class="form-grid">
      ${field('Назва', nameInput(social?.name, 'Напр. Соц Олена'))}
      ${field('Нотатка', html`<textarea name="note" class="input" rows="2" placeholder="Необов'язково">${social?.note ?? ''}</textarea>`, { wide: true })}
    </div>`,
    actions: [
      { label: 'Скасувати', kind: 'ghost', value: null },
      { label: social ? 'Зберегти' : 'Створити соц', kind: 'primary', submit: true, value: 'save' },
    ],
    validate: (f) => checkName(f),
  });
  if (!res) return null;
  const v = readForm(res.form);
  if (social) {
    app.store.updateSocial(social.id, { name: v.name, note: v.note });
    return social.id;
  }
  const id = app.store.createSocial({ name: v.name, note: v.note });
  const same = s.socials.filter((x) => x.name.trim().toLowerCase() === v.name.toLowerCase()).length;
  app.done(same ? `Соц «${v.name}» створено. Така назва вже є — розрізняйте за нотаткою.` : `Соц «${v.name}» створено`);
  app.select('social', id);
  return id;
}

// ---------------------------------------------------------------- BM
export async function bmForm(app, bm = null, preset = {}) {
  const s = app.state();
  const socials = M.liveSocials(s);
  if (!socials.length) {
    toast('Спершу створіть соц: БМ живе в соці.');
    return null;
  }
  const home = bm?.homeSocialId ?? preset.socialId ?? socials[0].id;
  const res = await modal({
    title: bm ? 'Змінити БМ' : 'Новий БМ',
    form: true,
    body: html`<div class="form-grid">
      ${field('Назва', nameInput(bm?.name, 'Напр. БМ Альфа'))}
      ${field('Ідентифікатор', html`<input name="extId" class="input mono" inputmode="numeric" value="${bm?.extId ?? ''}" placeholder="Необов'язково" autocomplete="off">`, { hint: 'Розрізняє БМ з однаковою назвою' })}
      ${bm ? '' : field('Соц показу', html`<select name="socialId" class="input">${socials.map((x) => opt(x.id, x.name, x.id === home))}</select>`, { hint: 'Де БМ намальовано. На права не впливає.' })}
      ${
        bm || socials.length < 2
          ? ''
          : html`<fieldset class="field is-wide"><legend class="field-label">Пошарити також у</legend>
            <div class="check-list" data-share>${socials.map((x) => html`<label class="check"><input type="checkbox" name="shareWith" data-multi value="${x.id}" ${raw(x.id === home ? 'disabled' : '')}><span>${x.name}</span></label>`)}</div>
            <span class="field-hint">Права в усіх соців рівні. Якщо один вилетить на селфі, у БМ зайдуть через інший.</span></fieldset>`
      }
      ${field('Нотатка', html`<textarea name="note" class="input" rows="2" placeholder="Необов'язково">${bm?.note ?? ''}</textarea>`, { wide: true })}
      <p class="note note-warning is-wide" data-dup hidden>${icon('alert', 16)}<span></span></p>
    </div>`,
    actions: [
      { label: 'Скасувати', kind: 'ghost', value: null },
      { label: bm ? 'Зберегти' : 'Створити БМ', kind: 'primary', submit: true, value: 'save' },
    ],
    onMount(el) {
      const sel = el.elements.socialId;
      const dup = el.querySelector('[data-dup]');
      const sync = () => {
        const sid = sel ? sel.value : bm.homeSocialId;
        for (const c of el.querySelectorAll('[data-share] input')) {
          c.disabled = c.value === sid;
          if (c.disabled) c.checked = false;
        }
        const name = el.elements.name.value.trim().toLowerCase();
        const clash = name && s.bms.some((b) => b.id !== bm?.id && !b.archived && b.homeSocialId === sid && b.name.trim().toLowerCase() === name);
        dup.hidden = !clash;
        if (clash) dup.querySelector('span').textContent = 'У цьому соці вже є БМ з такою назвою. Можна, але вкажіть ідентифікатор, щоб їх розрізнити.';
      };
      sel?.addEventListener('change', sync);
      el.elements.name.addEventListener('input', sync);
      sync();
    },
    validate: (f) => checkName(f),
  });
  if (!res) return null;
  const v = readForm(res.form);
  if (bm) {
    app.store.updateBm(bm.id, { name: v.name, extId: v.extId, note: v.note });
    return bm.id;
  }
  const id = app.store.createBm({ name: v.name, extId: v.extId, note: v.note, socialId: v.socialId, shareWith: v.shareWith || [] });
  app.done(`БМ «${v.name}» створено`);
  app.select('bm', id);
  return id;
}

// ---------------------------------------------------------------- RK
export async function rkForm(app, rk = null, preset = {}) {
  const s = app.state();
  if (!M.liveSocials(s).length) {
    toast('Спершу створіть соц: РК лежить у соці або в його БМ.');
    return null;
  }
  const cur = rk ? { socialId: rk.socialId, bmId: rk.bmId } : preset.socialId ? preset : { socialId: M.liveSocials(s)[0].id, bmId: null };
  const res = await modal({
    title: rk ? 'Змінити РК' : 'Новий РК',
    form: true,
    body: html`<div class="form-grid">
      ${field('Назва', nameInput(rk?.name, 'Напр. РК 01'), rk ? {} : { hint: 'Якщо РК кілька, назва з числом на кінці продовжиться: РК 01, РК 02…' })}
      ${rk ? '' : field('Скільки', html`<input name="count" class="input input-num" type="number" min="1" max="100" step="1" value="1">`)}
      ${field('Ідентифікатор', html`<input name="extId" class="input mono" value="${rk?.extId ?? ''}" placeholder="Необов'язково" autocomplete="off">`)}
      ${rk ? '' : field('Де лежить', html`<select name="place" class="input">${placeOptions(s, cur)}</select>`, { wide: true })}
      ${rk ? '' : field('Баланс', html`<span class="input-suffix"><input name="balance" class="input input-num" inputmode="decimal" data-num placeholder="0"><span>USD</span></span>`)}
      ${field('Нотатка', html`<textarea name="note" class="input" rows="2" placeholder="Необов'язково">${rk?.note ?? ''}</textarea>`, { wide: true })}
    </div>`,
    actions: [
      { label: 'Скасувати', kind: 'ghost', value: null },
      { label: rk ? 'Зберегти' : 'Створити', kind: 'primary', submit: true, value: 'save' },
    ],
    onMount(el) {
      const c = el.elements.count;
      const btn = el.querySelector('footer [type=submit]');
      c?.addEventListener('input', () => {
        const n = Number(c.value) || 1;
        btn.textContent = n > 1 ? `Створити ${count(n, 'РК', 'РК', 'РК')}` : 'Створити';
      });
    },
    validate(f) {
      const e = checkName(f);
      if (e) return e;
      if (f.elements.count) {
        const n = Number(f.elements.count.value);
        if (!Number.isInteger(n) || n < 1 || n > 100) return invalid(f, 'count', 'Кількість — ціле число від 1 до 100.');
      }
      if (f.elements.balance && f.elements.balance.value.trim()) {
        const b = Number(f.elements.balance.value.replace(',', '.'));
        if (!Number.isFinite(b) || b < 0) return invalid(f, 'balance', 'Баланс — число, не менше нуля.');
      }
      return null;
    },
  });
  if (!res) return null;
  const v = readForm(res.form);
  if (rk) {
    app.store.updateRk(rk.id, { name: v.name, extId: v.extId, note: v.note });
    return rk.id;
  }
  const place = parsePlace(v.place);
  const ids = app.store.createRk({ name: v.name, extId: v.extId, note: v.note, ...place, balance: v.balance ?? 0, count: v.count || 1 });
  const list = Array.isArray(ids) ? ids : [ids];
  app.done(list.length > 1 ? `Створено ${count(list.length, 'РК', 'РК', 'РК')}` : `РК «${v.name}» створено`);
  if (list.length === 1) app.select('rk', list[0]);
  return list;
}

// ---------------------------------------------------------------- mark (one action)
export async function markForm(app, rk, mark) {
  const isOff = mark === 'off';
  const res = await modal({
    title: isOff ? `Позначити ${rk.name} вимкненим` : `Позначити ${rk.name} неактивним`,
    sub: isOff ? 'Причина необов’язкова, але без неї аналітика не відрізнить бан від зупинки.' : 'Живий, але зараз не використовується.',
    form: true,
    body: isOff
      ? html`<div class="form-grid">
        <fieldset class="field is-wide"><legend class="field-label">Причина</legend>
          <div class="chip-radio" role="radiogroup">${M.REASONS.map(([k, l], i) => html`<label class="chip-opt"><input type="radio" name="reasonCode" value="${k}" ${raw(i === 0 ? 'checked' : '')}><span>${l}</span></label>`)}</div></fieldset>
        ${field('Коротко', html`<input name="reasonText" class="input" maxlength="120" placeholder="Необов'язково: напр. «policy, реклама алко»">`, { wide: true })}
      </div>`
      : '',
    actions: [
      { label: 'Скасувати', kind: 'ghost', value: null },
      { label: isOff ? 'Позначити вимкненим' : 'Позначити неактивним', kind: isOff ? 'danger' : 'primary', submit: true, value: 'ok' },
    ],
  });
  if (!res) return;
  const v = readForm(res.form);
  app.store.setRkMark(rk.id, mark, v.reasonCode ?? null, v.reasonText ?? null);
  app.done(isOff ? `${rk.name}: вимкнений` : `${rk.name}: неактивний`);
}

// ---------------------------------------------------------------- run
export const MARKERS = [
  ['green', 'Зелений'],
  ['blue', 'Синій'],
  ['purple', 'Фіолетовий'],
  ['honey', 'Медовий'],
  ['red', 'Червоний'],
  ['slate', 'Сірий'],
];
export async function runForm(app, rk) {
  const res = await modal({
    title: `Де запущений ${rk.name}`,
    sub: 'Нотатка запуску: офер, кампанія, гео. Поки запуск активний, РК — «запущений».',
    form: true,
    body: html`<div class="form-grid">
      ${field('Де запущений', html`<input name="text" class="input" maxlength="140" placeholder="Напр. Nutra DE · кампанія 12" autofocus autocomplete="off">`, { wide: true })}
      <fieldset class="field is-wide"><legend class="field-label">Маркер</legend>
        <div class="chip-radio" role="radiogroup">${MARKERS.map(([k, l], i) => html`<label class="chip-opt" title="${l}"><input type="radio" name="marker" value="${k}" ${raw(i === 0 ? 'checked' : '')}><span><i class="marker" data-m="${k}"></i>${l}</span></label>`)}</div>
      </fieldset>
    </div>`,
    actions: [
      { label: 'Скасувати', kind: 'ghost', value: null },
      { label: 'Додати запуск', kind: 'primary', submit: true, value: 'ok' },
    ],
    validate: (f) => (f.elements.text.value.trim() ? null : invalid(f, 'text', 'Напишіть, де запущений РК.')),
  });
  if (!res) return;
  const v = readForm(res.form);
  app.store.addRun(rk.id, { text: v.text, marker: v.marker });
  app.done(rk.mark === 'off' ? `${rk.name} вимкнений, але тепер має запуск` : `${rk.name}: запущений`);
}

// ---------------------------------------------------------------- spend
export async function spendForm(app, rk, spend = null) {
  const res = await modal({
    title: spend ? 'Змінити витрати' : `Витрати ${rk.name}`,
    sub: 'Скільки РК проспендив за день. Аналітика бере витрати лише звідси.',
    form: true,
    body: html`<div class="form-grid">
      ${field('Дата', html`<input name="date" class="input" type="date" max="${today()}" value="${spend?.date ?? today()}">`)}
      ${field('Сума', html`<span class="input-suffix"><input name="amount" class="input input-num" inputmode="decimal" data-num value="${spend?.amount ?? ''}" autofocus placeholder="0"><span>USD</span></span>`)}
    </div>`,
    actions: [
      { label: 'Скасувати', kind: 'ghost', value: null },
      { label: spend ? 'Зберегти' : 'Додати', kind: 'primary', submit: true, value: 'ok' },
    ],
    validate(f) {
      if (!f.elements.date.value) return invalid(f, 'date', 'Вкажіть дату.');
      if (f.elements.date.value > today()) return invalid(f, 'date', 'Витрати не можуть бути в майбутньому.');
      const a = Number(f.elements.amount.value.replace(',', '.'));
      if (!f.elements.amount.value.trim() || !Number.isFinite(a) || a < 0) return invalid(f, 'amount', 'Сума — число, не менше нуля.');
      return null;
    },
  });
  if (!res) return;
  const v = readForm(res.form);
  if (spend) app.store.updateSpend(spend.id, { date: v.date, amount: v.amount });
  else app.store.addSpend(rk.id, { date: v.date, amount: v.amount });
  app.done(spend ? 'Витрати змінено' : 'Витрати додано');
}

// ---------------------------------------------------------------- purchase
const NEW = '__new__';
function purchaseFields(s, p) {
  return html`<div class="form-grid">
    ${field('Магазин', html`<select name="shopId" class="input" data-dict="shop"><option value="">— не вказано —</option>${s.shops.map((x) => opt(x.id, x.name, p?.shopId === x.id))}<option value="${NEW}">+ Новий магазин…</option></select><input name="shopNew" class="input" placeholder="Назва нового магазину" hidden autocomplete="off">`)}
    ${field('Ціна', html`<span class="input-row"><input name="price" class="input input-num" inputmode="decimal" data-num value="${p?.price ?? ''}" placeholder="—"><select name="currency" class="input input-cur" aria-label="Валюта">${M.CURRENCIES.map((c) => opt(c, c, (p?.currency ?? 'USD') === c))}</select></span>`, { hint: p?.batchSize > 1 ? `Уся партія: ${p.batchSize} шт., на кожен — порівну` : '' })}
    ${field('Дата покупки', html`<input name="date" class="input" type="date" max="${today()}" value="${p?.date ?? ''}">`)}
    ${field('Гарантія', html`<span class="input-suffix"><input name="warrantyDays" class="input input-num" inputmode="numeric" data-num value="${p?.warrantyDays ?? ''}" placeholder="—"><span>днів</span></span>`)}
    ${field('Тип акаунта', html`<select name="typeId" class="input" data-dict="type"><option value="">— не вказано —</option>${s.accountTypes.map((x) => opt(x.id, x.name, p?.typeId === x.id))}<option value="${NEW}">+ Новий тип…</option></select><input name="typeNew" class="input" placeholder="Напр. Фарм" hidden autocomplete="off">`)}
    ${field('Номер замовлення', html`<input name="orderNo" class="input mono" value="${p?.orderNo ?? ''}" placeholder="—" autocomplete="off">`)}
    ${field('Посилання', html`<input name="url" class="input" type="url" inputmode="url" value="${p?.url ?? ''}" placeholder="https://…" autocomplete="off">`, { wide: true })}
    ${field('Нотатка', html`<textarea name="note" class="input" rows="2" placeholder="Необов'язково">${p?.note ?? ''}</textarea>`, { wide: true })}
  </div>`;
}
function wireDicts(el) {
  for (const sel of el.querySelectorAll('[data-dict]')) {
    const input = sel.nextElementSibling;
    sel.addEventListener('change', () => {
      input.hidden = sel.value !== NEW;
      if (!input.hidden) input.focus();
    });
  }
}
function validatePurchase(f) {
  const num = (n) => f.elements[n].value.trim();
  if (num('price')) {
    const v = Number(num('price').replace(',', '.'));
    if (!Number.isFinite(v) || v < 0) return invalid(f, 'price', 'Ціна — число, не менше нуля.');
  }
  if (num('warrantyDays')) {
    const v = Number(num('warrantyDays'));
    if (!Number.isInteger(v) || v < 0 || v > 3650) return invalid(f, 'warrantyDays', 'Гарантія — ціле число днів.');
  }
  if (f.elements.date.value && f.elements.date.value > today()) return invalid(f, 'date', 'Дата покупки не може бути в майбутньому.');
  if (num('url') && !/^https?:\/\/\S+\.\S+/i.test(num('url'))) return invalid(f, 'url', 'Посилання має починатись з http:// або https://');
  if (f.elements.shopId.value === NEW && !f.elements.shopNew.value.trim()) return invalid(f, 'shopNew', 'Вкажіть назву нового магазину або оберіть наявний.');
  if (f.elements.typeId.value === NEW && !f.elements.typeNew.value.trim()) return invalid(f, 'typeNew', 'Вкажіть новий тип або оберіть наявний.');
  return null;
}
function purchaseValues(app, v) {
  let shopId = v.shopId;
  if (shopId === NEW) shopId = app.store.createShop({ name: v.shopNew });
  let typeId = v.typeId;
  if (typeId === NEW) typeId = app.store.addAccountType(v.typeNew);
  return { shopId: shopId || null, typeId: typeId || null, price: v.price, currency: v.currency, date: v.date, warrantyDays: v.warrantyDays, orderNo: v.orderNo, url: v.url, note: v.note };
}

export async function purchaseForm(app, target, name) {
  const s = app.state();
  const p = M.purchaseOf(s, target.kind, target.id);
  const res = await modal({
    title: `Покупка · ${name}`,
    sub: p?.batchSize > 1 ? `Це партія з ${p.batchSize} елементів: зміни торкнуться всієї партії.` : 'Жодне поле не обов’язкове. Без покупки все працює так само.',
    form: true,
    wide: true,
    body: purchaseFields(s, p),
    actions: [
      ...(p ? [{ label: p.batchSize > 1 ? 'Прибрати з партії' : 'Прибрати покупку', kind: 'ghost', value: 'clear' }] : []),
      { label: 'Скасувати', kind: 'ghost', value: null },
      { label: 'Зберегти', kind: 'primary', submit: true, value: 'save' },
    ],
    onMount: wireDicts,
    validate: validatePurchase,
  });
  if (!res) return;
  if (res === 'clear') {
    app.store.clearPurchase(target);
    app.done('Покупку прибрано');
    return;
  }
  const v = readForm(res.form);
  app.tx('Покупку записано', () => app.store.setPurchase(target, purchaseValues(app, v)));
  app.done('Покупку записано');
}

// Batch: one purchase for several elements; price splits evenly (US6-3).
export async function batchForm(app, preset = []) {
  const s = app.state();
  const groups = [];
  for (const soc of M.liveSocials(s)) {
    const items = [
      { kind: 'social', id: soc.id, label: soc.name, sub: 'соц' },
      ...M.bmsShownIn(s, soc.id).map((b) => ({ kind: 'bm', id: b.id, label: b.name, sub: 'БМ' })),
      ...M.allRksOfSocial(s, soc.id).map((r) => ({ kind: 'rk', id: r.id, label: r.name, sub: r.bmId ? M.bmOf(s, r.bmId)?.name : 'без БМ' })),
    ];
    groups.push({ soc, items });
  }
  const isPre = (it) => preset.some((t) => t.kind === it.kind && t.id === it.id);
  const res = await modal({
    title: 'Покупка партією',
    sub: 'Одна покупка на кілька елементів. Сума ділиться порівну, партію видно з кожного елемента.',
    form: true,
    wide: true,
    body: html`<fieldset class="field is-wide"><legend class="field-label">Що куплено <span class="muted" data-picked></span></legend>
      <input class="input" type="search" placeholder="Знайти соц, БМ чи РК" data-filter aria-label="Фільтр елементів">
      <div class="pick-list">${groups.map(
        (g) => html`<div class="pick-group"><div class="pick-head">${g.soc.name}</div>${g.items.map(
          (it) => html`<label class="check" data-hay="${(it.label + ' ' + (it.sub ?? '')).toLowerCase()}"><input type="checkbox" name="targets" data-multi value="${it.kind}:${it.id}" ${raw(isPre(it) ? 'checked' : '')}><span>${it.label}</span><span class="muted">${it.sub ?? ''}</span>${M.purchaseOf(s, it.kind, it.id) ? html`<span class="badge badge-neutral" title="Вже має покупку: її замінить ця партія">${icon('receipt', 14)}</span>` : ''}</label>`,
        )}</div>`,
      )}</div></fieldset>
      ${purchaseFields(s, null)}`,
    actions: [
      { label: 'Скасувати', kind: 'ghost', value: null },
      { label: 'Записати партію', kind: 'primary', submit: true, value: 'save' },
    ],
    onMount(el) {
      wireDicts(el);
      const flt = el.querySelector('[data-filter]');
      const picked = el.querySelector('[data-picked]');
      const sync = () => {
        const n = el.querySelectorAll('[name=targets]:checked').length;
        picked.textContent = n ? `· обрано ${n}` : '';
        const price = Number(el.elements.price.value.replace(',', '.'));
        el.querySelector('footer [type=submit]').textContent = n > 1 && price ? `Записати партію · по ${Math.round((price / n) * 100) / 100}` : 'Записати партію';
      };
      flt.addEventListener('input', () => {
        const q = flt.value.trim().toLowerCase();
        for (const l of el.querySelectorAll('.pick-list .check')) l.hidden = q && !l.dataset.hay.includes(q);
      });
      el.addEventListener('change', sync);
      el.elements.price.addEventListener('input', sync);
      sync();
    },
    validate(f) {
      const n = f.querySelectorAll('[name=targets]:checked').length;
      if (n < 2) return 'Партія — це щонайменше два елементи. Для одного запишіть покупку в його панелі.';
      return validatePurchase(f);
    },
  });
  if (!res) return;
  const v = readForm(res.form);
  const targets = v.targets.map((x) => {
    const [kind, id] = x.split(':');
    return { kind, id };
  });
  app.tx(`Партія: ${targets.length}`, () => app.store.createBatch(targets, purchaseValues(app, v)));
  app.done(`Партію з ${targets.length} записано`);
}

// ---------------------------------------------------------------- shops dictionary
export async function shopsDialog(app) {
  for (;;) {
    const s = app.state();
    const used = (id) => s.purchases.filter((p) => p.shopId === id).length;
    const res = await modal({
      title: 'Магазини простору',
      sub: 'Довідник для картки «Покупка». Однакові назви не дублюються.',
      form: true,
      body: html`<ul class="dict-list">${
        s.shops.length
          ? s.shops.map(
              (x) => html`<li class="dict-row"><span class="dict-name">${x.name}</span><span class="muted">${x.site ?? ''}</span><span class="muted">${count(used(x.id), 'покупка', 'покупки', 'покупок')}</span>
            <button type="button" class="icon-btn" data-del="${x.id}" aria-label="Видалити ${x.name}" title="Видалити">${icon('trash', 18)}</button></li>`,
            )
          : html`<li class="muted">Магазинів ще немає.</li>`
      }</ul>
      <div class="form-grid">${field('Новий магазин', html`<input name="name" class="input" placeholder="Назва" autocomplete="off">`)}${field('Сайт', html`<input name="site" class="input" placeholder="Необов'язково" autocomplete="off">`)}</div>`,
      actions: [
        { label: 'Готово', kind: 'ghost', value: null },
        { label: 'Додати', kind: 'primary', submit: true, value: 'add' },
      ],
      onMount(el, { close }) {
        el.addEventListener('click', (e) => {
          const b = e.target.closest('[data-del]');
          if (b) close({ del: b.dataset.del });
        });
      },
      validate(f) {
        const n = f.elements.name.value.trim();
        if (!n) return invalid(f, 'name', 'Вкажіть назву магазину.');
        if (s.shops.some((x) => x.name.trim().toLowerCase() === n.toLowerCase())) return invalid(f, 'name', `«${n}» вже є в довіднику.`);
        return null;
      },
    });
    if (!res) return;
    if (res.del) {
      const x = M.shopOf(s, res.del);
      app.store.deleteShop(res.del);
      app.done(`Магазин «${x?.name}» видалено`);
      continue;
    }
    const v = readForm(res.form);
    app.store.createShop({ name: v.name, site: v.site });
    app.done(`Магазин «${v.name}» додано`);
  }
}

// ---------------------------------------------------------------- move RK (menu path)
export async function moveRkForm(app, rk) {
  const s = app.state();
  const res = await modal({
    title: `Перемістити ${rk.name}`,
    sub: `Зараз: ${M.placeLabel(s, rk)}. Запуски, фінанси, мітки й історія лишаються при РК.`,
    form: true,
    body: field('Куди', html`<select name="place" class="input" autofocus>${placeOptions(s, rk)}</select>`, { wide: true }),
    actions: [
      { label: 'Скасувати', kind: 'ghost', value: null },
      { label: 'Перемістити', kind: 'primary', submit: true, value: 'ok' },
    ],
  });
  if (!res) return;
  const to = parsePlace(readForm(res.form).place);
  await app.moveRk(rk.id, to, 'menu');
}

export { esc };
