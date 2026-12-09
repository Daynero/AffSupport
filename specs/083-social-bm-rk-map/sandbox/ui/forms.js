// Create/edit forms for socials, BMs, RKs, purchases, runs, spends and the
// shop dictionary (CONTRACT.md §3). Every form is a modal; every save is one
// store action or one transact, so one undo step. Validation shows only after
// the user tried to save (DESIGN.md «Валідація»); a StoreError from the save
// shows inside the dialog, which stays open.

import { html, raw, esc, readForm, today, count } from './dom.js';
import { icon } from './icons.js';
import { modal, toast } from './overlay.js';
import * as M from './model.js';

// Name rules (CONTRACT.md v1.1): a social is 1–40 characters without «[ ]»
// and unique in the space; an RK name is its cabinet ID — 1–64, no spaces.
const NAME_MAX = 120;
const SOCIAL_MAX = 40;
const RK_MAX = 64;

export const field = (label, control, { id = '', wide = false } = {}) =>
  html`<label class="field ${wide ? 'is-wide' : ''}" ${raw(id ? `for="${id}"` : '')}><span class="field-label">${label}</span>${control}</label>`;

const opt = (v, label, sel) => html`<option value="${v}" ${raw(sel ? 'selected' : '')}>${label}</option>`;

export function invalid(form, name, msg) {
  const el = form.elements[name];
  if (el) {
    el.setAttribute('aria-invalid', 'true');
    el.addEventListener('input', () => el.removeAttribute('aria-invalid'), { once: true });
  }
  return msg;
}
function checkName(form, max = NAME_MAX, what = 'назву') {
  const v = form.elements.name.value.trim();
  if (!v) return invalid(form, 'name', `Вкажіть ${what}. З одних пробілів назва не складається.`);
  if (v.length > max) return invalid(form, 'name', `Задовго: ${v.length} символів, можна до ${max}.`);
  return null;
}
function checkSocialName(form, s, exceptId) {
  const e = checkName(form, SOCIAL_MAX);
  if (e) return e;
  const v = form.elements.name.value.trim();
  if (/[[\]]/.test(v)) return invalid(form, 'name', 'Назва соца не може містити «[» чи «]» — ними задачі позначають соц.');
  if (M.sel.socialNameTaken(s, v, exceptId)) return invalid(form, 'name', `Соц «${v}» уже є (можливо, в архіві). Назва соца має бути унікальною.`);
  return null;
}
function checkRkId(form) {
  const e = checkName(form, RK_MAX, 'ID кабінету');
  if (e) return e;
  if (/\s/.test(form.elements.name.value.trim())) return invalid(form, 'name', 'ID кабінету — без пробілів.');
  return null;
}
const nameInput = (value = '', placeholder = '', max = NAME_MAX, cls = '') =>
  html`<input name="name" class="input ${cls}" maxlength="${max + 20}" value="${value}" placeholder="${placeholder}" autocomplete="off" spellcheck="false" autofocus required>`;
const noteInput = (v) => field('Нотатка', html`<textarea name="note" class="input" rows="2" placeholder="Необов'язково">${v ?? ''}</textarea>`, { wide: true });
const moneyInput = (name, cents, cur = 'USD', ph = '0') =>
  html`<span class="input-suffix"><input name="${name}" class="input input-num" inputmode="decimal" value="${M.fromCents(cents)}" placeholder="${ph}" autocomplete="off"><span>${cur}</span></span>`;
function checkMoney(f, name, what) {
  const c = M.toCents(f.elements[name]?.value);
  if (Number.isNaN(c)) return invalid(f, name, `${what} — число, не менше нуля.`);
  return null;
}

// Where an RK can live: every live social, directly or in a BM shown there.
export function placeOptions(s, cur) {
  const out = [];
  for (const soc of M.sel.socials(s)) {
    out.push(html`<optgroup label="${soc.name}">`);
    out.push(opt(`${soc.id}|`, `${soc.name} — прямо в соці`, cur && cur.socialId === soc.id && !cur.bmId));
    for (const b of M.sel.bmsIn(s, soc.id)) out.push(opt(`${soc.id}|${b.id}`, `${soc.name} › ${b.name}`, cur && cur.bmId === b.id));
    out.push(raw('</optgroup>'));
  }
  return out;
}
export const parsePlace = (v) => {
  const [socialId, bmId] = String(v).split('|');
  return { socialId, bmId: bmId || null };
};

// «act_017» → «act_017», «act_018»…; without a trailing number → «id-1», «id-2».
function numbered(name, n) {
  if (n === 1) return [name];
  const m = name.match(/^(.*?)(\d+)$/);
  if (!m) return Array.from({ length: n }, (_, i) => `${name}-${i + 1}`);
  const [, head, num] = m;
  return Array.from({ length: n }, (_, i) => head + String(Number(num) + i).padStart(num.length, '0'));
}

// ---------------------------------------------------------------- social
export async function socialForm(app, social = null) {
  const s = app.state();
  const res = await modal({
    title: social ? 'Змінити соц' : 'Новий соц',
    form: true,
    body: html`<div class="form-grid">
      ${field('Назва', nameInput(social?.name, 'Напр. Соц Олена', SOCIAL_MAX))}
      ${noteInput(social?.note)}
    </div>`,
    actions: [
      { label: 'Скасувати', kind: 'ghost', value: null },
      { label: social ? 'Зберегти' : 'Створити соц', kind: 'primary', submit: true, value: 'save' },
    ],
    validate: (f) => checkSocialName(f, s, social?.id),
    submit(f) {
      const v = readForm(f);
      if (social) return app.store.updateSocial(social.id, { name: v.name, note: v.note ?? '' }, { via: 'panel' });
      return app.store.createSocial({ name: v.name, note: v.note ?? '' }, { via: 'menu' });
    },
  });
  if (!res || social) return social?.id ?? null;
  const v = readForm(res.form);
  app.done(`Соц «${v.name}» створено`);
  app.select('social', res.result);
  return res.result;
}

// ---------------------------------------------------------------- BM
const BM_ID_MAX = 64;
function checkBmId(form, s, selfId) {
  const v = form.elements.externalId.value.trim();
  if (!v) return invalid(form, 'externalId', 'Вкажіть ID БМ.');
  if (/\s/.test(v)) return invalid(form, 'externalId', 'ID БМ без пробілів.');
  if ([...v].length > BM_ID_MAX) return invalid(form, 'externalId', `Задовгий ID: до ${BM_ID_MAX} символів.`);
  const twin = s.bms.find((b) => b.id !== selfId && (b.externalId || '').toLowerCase() === v.toLowerCase());
  if (twin || M.sel.bmIdTaken?.(s, v, selfId)) return invalid(form, 'externalId', `БМ з ID ${v} уже є${twin ? ` в ${M.sel.social(s, twin.displaySocialId)?.name}` : ''}.`);
  return null;
}

/**
 * Many socials to pick from: chips of the picked ones, a search and a short
 * scrolling list. `exclude` hides one social (the BM's own).
 */
export function socialPick(name, socials) {
  return html`<div class="mpick" data-mpick="${name}">
    <div class="mpick-chips" data-chips></div>
    ${socials.length > 6 ? html`<input class="input" type="search" placeholder="Знайти соц" data-mfind aria-label="Знайти соц" autocomplete="off">` : ''}
    <div class="mpick-list" role="group">${socials.map(
      (x) => html`<label class="check" data-hay="${x.name.toLowerCase()}" data-sid="${x.id}"><input type="checkbox" name="${name}" data-multi value="${x.id}"><span>${x.name}</span>${x.accessState === 'selfie' ? html`<span class="badge badge-warning">селфі</span>` : ''}</label>`,
    )}</div>
  </div>`;
}
export function wirePick(el, exclude = () => null) {
  const box = el.querySelector('[data-mpick]');
  if (!box) return () => {};
  const chips = box.querySelector('[data-chips]');
  const find = box.querySelector('[data-mfind]');
  const sync = () => {
    const ex = exclude();
    const q = (find?.value ?? '').trim().toLowerCase();
    for (const row of box.querySelectorAll('[data-sid]')) {
      const c = row.querySelector('input');
      if (row.dataset.sid === ex) c.checked = false;
      row.hidden = row.dataset.sid === ex || (!!q && !row.dataset.hay.includes(q) && !c.checked);
    }
    const on = [...box.querySelectorAll('input:checked')];
    chips.hidden = !on.length;
    chips.innerHTML = String(html`${on.map((c) => html`<button type="button" class="chip" data-unpick="${c.value}">${c.closest('label').querySelector('span').textContent} ${icon('x', 14)}</button>`)}`);
  };
  box.addEventListener('change', sync);
  find?.addEventListener('input', sync);
  chips.addEventListener('click', (e) => {
    const b = e.target.closest('[data-unpick]');
    if (!b) return;
    box.querySelector(`input[value="${b.dataset.unpick}"]`).checked = false;
    sync();
  });
  sync();
  return sync;
}

export async function bmForm(app, bm = null, preset = {}) {
  const s = app.state();
  const socials = M.sel.socials(s);
  if (!socials.length) {
    toast('Спершу створіть соц.');
    return null;
  }
  const home = bm?.displaySocialId ?? preset.socialId ?? socials[0].id;
  const res = await modal({
    title: bm ? `Змінити ${M.bmSay(bm)}` : 'Новий БМ',
    form: true,
    body: html`<div class="form-grid">
      ${field('ID БМ', html`<input name="externalId" class="input mono" value="${bm?.externalId ?? ''}" placeholder="Повний ID БМ" maxlength="${BM_ID_MAX}" autofocus autocomplete="off" spellcheck="false">`)}
      ${field('Назва', nameInput(bm?.name, "Необов'язково"))}
      ${bm ? '' : field('Соц', html`<select name="socialId" class="input">${socials.map((x) => opt(x.id, x.name, x.id === home))}</select>`, { wide: true })}
      ${bm || socials.length < 2 ? '' : html`<fieldset class="field is-wide"><legend class="field-label">Резервний доступ у</legend>${socialPick('shareWith', socials)}</fieldset>`}
      ${noteInput(bm?.note)}
    </div>`,
    actions: [
      { label: 'Скасувати', kind: 'ghost', value: null },
      { label: bm ? 'Зберегти' : 'Створити БМ', kind: 'primary', submit: true, value: 'save' },
    ],
    onMount(el) {
      const sel = el.elements.socialId;
      const sync = wirePick(el, () => sel?.value ?? null);
      sel?.addEventListener('change', sync);
    },
    validate(f) {
      const e = checkBmId(f, s, bm?.id);
      if (e) return e;
      const n = f.elements.name.value.trim();
      return n.length > NAME_MAX ? invalid(f, 'name', `Задовго: ${n.length} символів, можна до ${NAME_MAX}.`) : null;
    },
    submit(f) {
      const v = readForm(f);
      const fields = { externalId: (v.externalId ?? '').trim(), name: v.name ?? '', note: v.note ?? '' };
      if (bm) return app.store.updateBm(bm.id, fields, { via: 'panel' });
      const share = (v.shareWith || []).filter((x) => x !== v.socialId);
      const make = () => {
        const id = app.store.createBm({ ...fields, socialId: v.socialId }, { via: 'menu' });
        for (const sid of share) app.store.shareBm(id, sid, { via: 'menu' });
        return id;
      };
      return share.length ? app.store.transact('БМ створено з резервним доступом', make, { via: 'menu' }) : make();
    },
  });
  if (!res || bm) return bm?.id ?? null;
  const made = M.sel.bm(app.state(), res.result);
  const n = (readForm(res.form).shareWith || []).length;
  app.done(n ? `${M.bmSay(made)} створено · резерв у ${count(n, 'соці', 'соцах', 'соцах')}` : `${M.bmSay(made)} створено`);
  app.select('bm', res.result);
  return res.result;
}

// ---------------------------------------------------------------- RK
export async function rkForm(app, rk = null, preset = {}) {
  const s = app.state();
  const socials = M.sel.socials(s);
  if (!socials.length) {
    toast('Спершу створіть соц.');
    return null;
  }
  const cur = rk ? { socialId: rk.socialId, bmId: rk.bmId } : preset.socialId ? preset : { socialId: socials[0].id, bmId: null };
  const res = await modal({
    title: rk ? 'Змінити РК' : 'Новий РК',
    form: true,
    body: html`<div class="form-grid">
      ${field('ID РК', nameInput(rk?.name, 'Повний ID РК', RK_MAX, 'mono'))}
      ${rk ? '' : field('Скільки', html`<input name="count" class="input input-num" type="number" min="1" max="100" step="1" value="1">`)}
      ${rk ? '' : field('Де лежить', html`<select name="place" class="input">${placeOptions(s, cur)}</select>`, { wide: true })}
      ${rk ? '' : field('Баланс', moneyInput('balance', null, 'USD', 'Необов’язково'))}
      ${noteInput(rk?.note)}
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
      const e = checkRkId(f);
      if (e) return e;
      if (f.elements.count) {
        const n = Number(f.elements.count.value);
        if (!Number.isInteger(n) || n < 1 || n > 100) return invalid(f, 'count', 'Кількість — ціле число від 1 до 100.');
      }
      return f.elements.balance ? checkMoney(f, 'balance', 'Баланс') : null;
    },
    submit(f) {
      const v = readForm(f);
      if (rk) return app.store.updateRk(rk.id, { name: v.name, note: v.note ?? '' }, { via: 'panel' });
      const place = parsePlace(v.place);
      const names = numbered(v.name, v.count || 1);
      const balanceCents = M.toCents(f.elements.balance.value);
      const one = (name) => app.store.createRk({ name, ...place, note: v.note ?? '', ...(balanceCents != null ? { balanceCents } : {}) }, { via: 'menu' });
      return names.length > 1 ? app.store.transact(`Створено ${count(names.length, 'РК', 'РК', 'РК')}`, () => names.map(one), { via: 'menu' }) : [one(names[0])];
    },
  });
  if (!res || rk) return rk?.id ?? null;
  const ids = res.result;
  app.done(ids.length > 1 ? `Створено ${count(ids.length, 'РК', 'РК', 'РК')}` : `РК ${readForm(res.form).name} створено`);
  if (ids.length === 1) app.select('rk', ids[0]);
  return ids;
}

// ---------------------------------------------------------------- mark (one action)
// From a table cell or a menu: the mark and its reason in one dialog (SC-004).
export async function markForm(app, rk, mark, via = 'menu') {
  const isOff = mark === 'disabled';
  const res = await modal({
    title: isOff ? `Позначити ${M.sel.rkShort(rk)} вимкненим` : `Позначити ${M.sel.rkShort(rk)} неактивним`,
    form: true,
    body: isOff
      ? html`<div class="form-grid">
        <fieldset class="field is-wide"><legend class="field-label">Причина</legend>
          <div class="chip-radio" role="radiogroup">${M.REASONS().map(([k, l], i) => html`<label class="chip-opt"><input type="radio" name="reason" value="${k}" ${raw(i === 0 ? 'checked' : '')}><span>${l}</span></label>`)}</div></fieldset>
        ${field('Коротко', html`<input name="text" class="input" maxlength="200" placeholder="Необов'язково">`, { wide: true })}
      </div>`
      : '',
    actions: [
      { label: 'Скасувати', kind: 'ghost', value: null },
      { label: isOff ? 'Позначити вимкненим' : 'Позначити неактивним', kind: isOff ? 'danger' : 'primary', submit: true, value: 'ok' },
    ],
    submit(f) {
      const v = readForm(f);
      app.store.setRkMark(rk.id, mark, isOff ? { reason: v.reason ?? null, text: v.text ?? '', via } : { via });
    },
  });
  if (!res) return false;
  const runs = M.sel.activeRuns(app.state(), rk.id).length;
  app.done(isOff && runs ? `${M.sel.rkShort(rk)}: вимкнений, але має запуск — перевірте` : isOff ? `${M.sel.rkShort(rk)}: вимкнений` : `${M.sel.rkShort(rk)}: неактивний`);
  return true;
}

// ---------------------------------------------------------------- run
export async function runForm(app, rk, run = null) {
  const res = await modal({
    title: run ? 'Змінити запуск' : `Де запущений ${M.sel.rkShort(rk)}`,
    form: true,
    body: html`<div class="form-grid">
      ${field('Де запущений', html`<input name="text" class="input" maxlength="200" value="${run?.text ?? ''}" placeholder="Напр. Nutra DE · кампанія 12" autofocus autocomplete="off">`, { wide: true })}
      <fieldset class="field is-wide"><legend class="field-label">Маркер</legend>
        <div class="chip-radio" role="radiogroup">${M.MARKERS.map(([k, l], i) => html`<label class="chip-opt" title="${l}"><input type="radio" name="marker" value="${k}" ${raw((run ? run.marker === k : i === 0) ? 'checked' : '')}><span><i class="marker" data-m="${k}"></i>${l}</span></label>`)}</div>
      </fieldset>
    </div>`,
    actions: [
      { label: 'Скасувати', kind: 'ghost', value: null },
      { label: run ? 'Зберегти' : 'Додати запуск', kind: 'primary', submit: true, value: 'ok' },
    ],
    validate: (f) => (f.elements.text.value.trim() ? null : invalid(f, 'text', 'Напишіть, де запущений РК.')),
    submit(f) {
      const v = readForm(f);
      if (run) return app.store.updateRun(run.id, { text: v.text, marker: v.marker ?? '' });
      return app.store.addRun(rk.id, { text: v.text, marker: v.marker ?? '' }, { via: 'panel' });
    },
  });
  if (!res) return;
  if (!run) app.done(rk.mark === 'disabled' ? `${M.sel.rkShort(rk)} вимкнений, але тепер має запуск` : `${M.sel.rkShort(rk)}: запущений`);
}

// ---------------------------------------------------------------- spend (finance 038)
// One record per RK, date and metric; editing the date moves the record.
export async function spendForm(app, rk, rec = null) {
  const res = await modal({
    title: rec ? 'Змінити витрати' : `Витрати ${M.sel.rkShort(rk)}`,
    form: true,
    body: html`<div class="form-grid">
      ${field('Дата', html`<input name="date" class="input" type="date" max="${today()}" value="${rec?.date ?? today()}">`)}
      ${field('Сума', html`<span class="input-suffix"><input name="amount" class="input input-num" inputmode="decimal" value="${M.fromCents(rec?.amountCents)}" autofocus placeholder="0" autocomplete="off"><span>USD</span></span>`)}
    </div>`,
    actions: [
      { label: 'Скасувати', kind: 'ghost', value: null },
      { label: rec ? 'Зберегти' : 'Додати', kind: 'primary', submit: true, value: 'ok' },
    ],
    validate(f) {
      if (!f.elements.date.value) return invalid(f, 'date', 'Вкажіть дату.');
      if (f.elements.date.value > today()) return invalid(f, 'date', 'Витрати не можуть бути в майбутньому.');
      if (!f.elements.amount.value.trim()) return invalid(f, 'amount', 'Вкажіть суму.');
      return checkMoney(f, 'amount', 'Сума');
    },
    submit(f) {
      const date = f.elements.date.value;
      const cents = M.toCents(f.elements.amount.value);
      if (rec && rec.date !== date)
        return app.store.transact('Витрати змінено', () => {
          app.store.setSpend(rk.id, rec.date, null);
          app.store.setSpend(rk.id, date, cents);
        }, { via: 'panel' });
      return app.store.setSpend(rk.id, date, cents, { via: 'panel' });
    },
  });
  if (res) app.done(rec ? 'Витрати змінено' : 'Витрати додано');
}

// ---------------------------------------------------------------- purchase
const NEW = '__new__';
function purchaseFields(s, p, size = 1) {
  return html`<div class="form-grid">
    ${field('Магазин', html`<select name="shopId" class="input" data-dict="shop"><option value="">— не вказано —</option>${s.shops.map((x) => opt(x.id, x.name, p?.shopId === x.id))}<option value="${NEW}">+ Новий магазин…</option></select><input name="shopName" class="input" placeholder="Назва нового магазину" hidden autocomplete="off">`)}
    ${field('Ціна', html`<span class="input-row"><input name="price" class="input input-num" inputmode="decimal" value="${M.fromCents(p?.priceCents)}" placeholder="—" autocomplete="off"><select name="currency" class="input input-cur" aria-label="Валюта">${M.CURRENCIES.map((c) => opt(c, c, (p?.currency ?? 'USD') === c))}</select></span>`, { hint: size > 1 ? `Уся партія: ${size} шт., на кожен — порівну` : '' })}
    ${field('Дата покупки', html`<input name="purchasedOn" class="input" type="date" max="${today()}" value="${p?.purchasedOn ?? ''}">`)}
    ${field('Гарантія', html`<span class="input-suffix"><input name="warrantyDays" class="input input-num" inputmode="numeric" value="${p?.warrantyDays ?? ''}" placeholder="—" autocomplete="off"><span>днів</span></span>`)}
    ${field('Тип акаунта', html`<select name="accountTypeId" class="input" data-dict="type"><option value="">— не вказано —</option>${s.accountTypes.map((x) => opt(x.id, x.name, p?.accountTypeId === x.id))}<option value="${NEW}">+ Новий тип…</option></select><input name="accountTypeName" class="input" placeholder="Напр. Фарм" hidden autocomplete="off">`)}
    ${field('Номер замовлення', html`<input name="orderRef" class="input mono" value="${p?.orderRef ?? ''}" placeholder="—" autocomplete="off">`)}
    ${field('Посилання', html`<input name="url" class="input" type="url" inputmode="url" value="${p?.url ?? ''}" placeholder="https://…" autocomplete="off">`, { wide: true })}
    ${noteInput(p?.note)}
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
  const e = checkMoney(f, 'price', 'Ціна');
  if (e) return e;
  const w = f.elements.warrantyDays.value.trim();
  if (w) {
    const v = Number(w);
    if (!Number.isInteger(v) || v < 0 || v > 3650) return invalid(f, 'warrantyDays', 'Гарантія — ціле число днів.');
  }
  if (f.elements.purchasedOn.value && f.elements.purchasedOn.value > today()) return invalid(f, 'purchasedOn', 'Дата покупки не може бути в майбутньому.');
  const url = f.elements.url.value.trim();
  if (url && !/^https?:\/\/\S+\.\S+/i.test(url)) return invalid(f, 'url', 'Посилання має починатись з http:// або https://');
  if (f.elements.shopId.value === NEW && !f.elements.shopName.value.trim()) return invalid(f, 'shopName', 'Вкажіть назву нового магазину або оберіть наявний.');
  if (f.elements.accountTypeId.value === NEW && !f.elements.accountTypeName.value.trim()) return invalid(f, 'accountTypeName', 'Вкажіть новий тип або оберіть наявний.');
  return null;
}
// Contract fields; a new shop or type goes by name and the store ensures it.
function purchaseValues(f) {
  const v = readForm(f);
  const o = {
    priceCents: M.toCents(f.elements.price.value),
    currency: v.currency || 'USD',
    purchasedOn: v.purchasedOn || null,
    warrantyDays: v.warrantyDays == null ? null : Number(v.warrantyDays),
    orderRef: v.orderRef ?? '',
    url: v.url ?? '',
    note: v.note ?? '',
  };
  if (v.shopId === NEW) o.shopName = v.shopName;
  else o.shopId = v.shopId || null;
  if (v.accountTypeId === NEW) o.accountTypeName = v.accountTypeName;
  else o.accountTypeId = v.accountTypeId || null;
  return o;
}

export async function purchaseForm(app, target, name) {
  const s = app.state();
  const sh = M.sel.purchaseShare(s, target.kind, target.id);
  const p = sh?.purchase;
  const res = await modal({
    title: `Покупка · ${name}`,
    sub: sh?.size > 1 ? `Партія · ${count(sh.size, 'елемент', 'елементи', 'елементів')}` : '',
    form: true,
    wide: true,
    body: purchaseFields(s, p, sh?.size ?? 1),
    actions: [
      ...(p ? [{ label: sh.size > 1 ? 'Вийти з партії' : 'Прибрати покупку', kind: 'ghost', value: 'clear' }] : []),
      { label: 'Скасувати', kind: 'ghost', value: null },
      { label: 'Зберегти', kind: 'primary', submit: true, value: 'save' },
    ],
    onMount: wireDicts,
    validate: validatePurchase,
    submit: (f) => app.store.setPurchase(target, purchaseValues(f), { via: 'panel' }),
  });
  if (!res) return;
  if (res === 'clear') {
    app.act(() => app.store.clearPurchase(target, { via: 'panel' }), sh.size > 1 ? `${name} вийшов з партії` : 'Покупку прибрано');
    return;
  }
  app.done(sh?.size > 1 ? 'Партію змінено' : 'Покупку записано');
}

// Batch: one purchase for several elements; price splits evenly (US6-3).
export async function batchForm(app, preset = []) {
  const s = app.state();
  const groups = [];
  for (const soc of M.sel.socials(s)) {
    const items = [
      { kind: 'social', id: soc.id, label: soc.name, sub: 'соц' },
      ...M.sel.bmsIn(s, soc.id).map((b) => ({ kind: 'bm', id: b.id, label: b.name, sub: 'БМ' })),
      ...M.sel.allRksOfSocial(s, soc.id).map((r) => ({ kind: 'rk', id: r.id, label: r.name, sub: r.bmId ? M.sel.bm(s, r.bmId)?.name : 'без БМ' })),
    ];
    groups.push({ soc, items });
  }
  const isPre = (it) => preset.some((t) => t.kind === it.kind && t.id === it.id);
  const res = await modal({
    title: 'Покупка партією',
    form: true,
    wide: true,
    body: html`<fieldset class="field is-wide"><legend class="field-label">Що куплено <span class="muted" data-picked></span></legend>
      <input class="input" type="search" placeholder="Знайти соц, БМ чи РК" data-filter aria-label="Фільтр елементів">
      <div class="pick-list">${groups.map(
        (g) => html`<div class="pick-group"><div class="pick-head">${g.soc.name}</div>${g.items.map(
          (it) => html`<label class="check" data-hay="${(it.label + ' ' + (it.sub ?? '')).toLowerCase()}"><input type="checkbox" name="targets" data-multi value="${it.kind}:${it.id}" ${raw(isPre(it) ? 'checked' : '')}><span>${it.label}</span><span class="muted">${it.sub ?? ''}</span>${M.sel.purchaseOf(s, it.kind, it.id) ? html`<span class="badge badge-neutral" title="Вже має покупку: її замінить ця партія">${icon('receipt', 14)}</span>` : ''}</label>`,
        )}</div>`,
      )}</div></fieldset>
      <p class="note note-warning" data-replace hidden>${icon('alert', 16)}<span></span></p>
      ${purchaseFields(s, null)}`,
    actions: [
      { label: 'Скасувати', kind: 'ghost', value: null },
      { label: 'Записати партію', kind: 'primary', submit: true, value: 'save' },
    ],
    onMount(el) {
      wireDicts(el);
      const flt = el.querySelector('[data-filter]');
      const picked = el.querySelector('[data-picked]');
      const btn = el.querySelector('footer [type=submit]');
      const warn = el.querySelector('[data-replace]');
      const sync = () => {
        const checked = [...el.querySelectorAll('[name=targets]:checked')];
        const n = checked.length;
        picked.textContent = n ? `· обрано ${n}` : '';
        // S6.4: a batch takes its items out of their own purchases — say so.
        const had = checked.filter((c) => {
          const [kind, id] = c.value.split(':');
          return M.sel.purchaseOf(s, kind, id);
        }).length;
        warn.hidden = !had;
        if (had) warn.querySelector('span').textContent = `Партія замінить покупку в ${count(had, 'елементі', 'елементах', 'елементах')}.`;
        const c = M.toCents(el.elements.price.value);
        btn.textContent = n > 1 && c ? `Записати партію · по ${M.money(Math.floor(c / n), el.elements.currency.value)}` : 'Записати партію';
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
      if (n < 2) return 'Оберіть щонайменше два елементи.';
      return validatePurchase(f);
    },
    submit(f) {
      const targets = readForm(f).targets.map((x) => {
        const [kind, id] = x.split(':');
        return { kind, id };
      });
      app.store.createBatch(targets, purchaseValues(f), { via: 'menu' });
      return targets.length;
    },
  });
  if (res) app.done(`Партію з ${res.result} записано`);
}

// ---------------------------------------------------------------- shops dictionary
export async function shopsDialog(app) {
  for (;;) {
    const s = app.state();
    const used = (id) => s.purchases.filter((p) => p.shopId === id).length;
    const res = await modal({
      title: 'Магазини простору',
      form: true,
      body: html`<ul class="dict-list">${
        s.shops.length
          ? s.shops.map(
              (x) => html`<li class="dict-row"><span class="dict-name">${x.name}</span><span class="muted">${x.site ?? ''}</span><span class="muted">${count(used(x.id), 'покупка', 'покупки', 'покупок')}</span>
            <button type="button" class="icon-btn" data-del="${x.id}" aria-label="Видалити ${x.name}" title="${used(x.id) ? 'Є покупки' : 'Видалити'}" ${raw(used(x.id) ? 'disabled' : '')}>${icon('trash', 18)}</button></li>`,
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
          if (b && !b.disabled) close({ del: b.dataset.del });
        });
      },
      validate(f) {
        const n = f.elements.name.value.trim();
        if (!n) return invalid(f, 'name', 'Вкажіть назву магазину.');
        if (s.shops.some((x) => x.name.trim().toLowerCase() === n.toLowerCase())) return invalid(f, 'name', `«${n}» вже є в довіднику.`);
        return null;
      },
      submit(f) {
        const v = readForm(f);
        app.store.transact(`Магазин «${v.name}» додано`, () => {
          const id = app.store.ensureShop(v.name);
          if (v.site) app.store.updateShop(id, { site: v.site });
        });
      },
    });
    if (!res) return;
    if (res.del) {
      const x = M.sel.shop(s, res.del);
      app.act(() => app.store.deleteShop(res.del), `Магазин «${x?.name}» видалено`);
      continue;
    }
    app.done(`Магазин «${readForm(res.form).name}» додано`);
  }
}

// ---------------------------------------------------------------- move RK (menu path)
export async function moveRkForm(app, rk) {
  const s = app.state();
  const res = await modal({
    title: `Перемістити ${M.sel.rkShort(rk)}`,
    sub: M.sel.placeLabel(s, rk),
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
