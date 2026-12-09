// Combobox: the one picker for every form (owner, 09.12). With search it
// filters as you type and, where a new value is allowed, offers «Додати «X»»
// — Enter picks the highlighted line. Without search it is a plain select.
// The form reads two hidden inputs: `name` (the picked value) and, where a
// new value is allowed, `name + 'New'` (the typed name to create on save).
// The list is fixed-positioned so a scrolling dialog body never clips it.

import { html, raw } from './dom.js';
import { icon } from './icons.js';

let seq = 0;

/**
 * @param {{ name: string, items: {value: string, label: string, group?: string, hint?: string}[],
 *   value?: string, placeholder?: string, search?: boolean, create?: boolean,
 *   newValue?: string, label?: string, autofocus?: boolean }} o
 */
export function combo({ name, items, value = '', placeholder = '', search = true, create = false, newValue = '', label = '', autofocus = false }) {
  const id = `cb${++seq}`;
  const cur = items.find((x) => x.value === value);
  const shown = cur ? cur.label : newValue;
  return html`<div class="combo" data-combo data-search="${search ? '1' : ''}" data-create="${create ? '1' : ''}" data-items="${JSON.stringify(items)}">
    <input type="hidden" name="${name}" value="${cur ? value : ''}">
    ${create ? html`<input type="hidden" name="${name}New" value="${cur ? '' : newValue}">` : ''}
    <input class="input combo-input" id="${id}" role="combobox" aria-expanded="false" aria-autocomplete="${search ? 'list' : 'none'}" aria-controls="${id}-list" ${raw(label ? `aria-label="${label.replace(/"/g, '&quot;')}"` : '')}
      value="${shown}" placeholder="${placeholder}" autocomplete="off" spellcheck="false" ${raw(search ? '' : 'readonly')} ${raw(autofocus ? 'autofocus' : '')}>
    <span class="combo-caret" aria-hidden="true">${icon('chevronDown', 18)}</span>
    <ul class="combo-list" id="${id}-list" role="listbox" hidden></ul>
  </div>`;
}

const fold = (t) => String(t ?? '').trim().toLowerCase();

/** Wires every combobox under `root`; call once from a dialog's onMount. */
export function wireCombos(root) {
  for (const box of root.querySelectorAll('[data-combo]')) wire(box);
}

function wire(box) {
  const items = JSON.parse(box.dataset.items || '[]');
  const search = !!box.dataset.search;
  const create = !!box.dataset.create;
  const [valEl, newEl] = box.querySelectorAll('input[type=hidden]');
  const input = box.querySelector('.combo-input');
  const list = box.querySelector('.combo-list');
  let shown = []; // [{ value, label, add? }]
  let active = -1;
  let filtering = false;

  const selectedLabel = () => items.find((x) => x.value === valEl.value)?.label ?? (create ? newEl.value : '');

  function place() {
    const r = input.getBoundingClientRect();
    const below = innerHeight - r.bottom - 8;
    const up = below < 180 && r.top > below;
    list.style.left = `${r.left}px`;
    list.style.width = `${r.width}px`;
    list.style.top = up ? '' : `${r.bottom + 4}px`;
    list.style.bottom = up ? `${innerHeight - r.top + 4}px` : '';
    list.style.maxHeight = `${Math.max(120, Math.min(280, (up ? r.top : below) - 8))}px`;
  }
  function render() {
    const q = filtering ? fold(input.value) : '';
    shown = q ? items.filter((x) => fold(x.label).includes(q)) : items.slice();
    // an exact match first, so Enter picks it
    shown.sort((a, b) => (fold(b.label) === q) - (fold(a.label) === q));
    if (create && q && !items.some((x) => fold(x.label) === q)) shown.push({ value: '', label: input.value.trim(), add: true });
    if (active >= shown.length || active < 0) active = shown.length ? (filtering ? 0 : Math.max(0, shown.findIndex((x) => x.value === valEl.value))) : -1;
    let group = null;
    const rows = [];
    shown.forEach((x, i) => {
      if (!filtering && x.group && x.group !== group) {
        group = x.group;
        rows.push(html`<li class="combo-group" role="presentation">${x.group}</li>`);
      }
      const sel = !x.add && x.value === valEl.value;
      rows.push(
        html`<li class="combo-opt ${i === active ? 'is-active' : ''} ${x.add ? 'is-add' : ''}" role="option" id="${input.id}-o${i}" data-i="${i}" aria-selected="${sel}">${x.add ? html`${icon('plus', 16)} Додати «${x.label}»` : html`<span>${x.label}</span>${x.hint ? html`<span class="combo-hint">${x.hint}</span>` : ''}${sel ? icon('check', 16) : ''}`}</li>`,
      );
    });
    if (!rows.length) rows.push(html`<li class="combo-empty" role="presentation">Нічого не знайдено</li>`);
    list.innerHTML = String(html`${rows}`);
    input.setAttribute('aria-activedescendant', active >= 0 ? `${input.id}-o${active}` : '');
    list.querySelector('.is-active')?.scrollIntoView({ block: 'nearest' });
  }
  function open() {
    if (box.classList.contains('is-open')) return;
    box.classList.add('is-open');
    input.setAttribute('aria-expanded', 'true');
    list.hidden = false;
    active = -1;
    render();
    place();
    addEventListener('scroll', place, true);
    addEventListener('resize', place);
  }
  function close() {
    if (!box.classList.contains('is-open')) return;
    box.classList.remove('is-open');
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    list.hidden = true;
    filtering = false;
    removeEventListener('scroll', place, true);
    removeEventListener('resize', place);
  }
  function pick(x) {
    if (x.add) {
      valEl.value = '';
      newEl.value = x.label;
      input.value = x.label;
    } else {
      valEl.value = x.value;
      if (newEl) newEl.value = '';
      input.value = x.label;
    }
    input.removeAttribute('aria-invalid');
    close();
    box.dispatchEvent(new Event('change', { bubbles: true }));
  }
  // what was typed becomes the value when focus leaves
  function settle() {
    const t = input.value.trim();
    if (!t) {
      if (valEl.value || newEl?.value) {
        valEl.value = '';
        if (newEl) newEl.value = '';
        box.dispatchEvent(new Event('change', { bubbles: true }));
      }
      input.value = '';
      return;
    }
    if (t === selectedLabel()) return (input.value = t);
    const hit = items.find((x) => fold(x.label) === fold(t));
    if (hit) return pick(hit);
    if (create) return pick({ add: true, label: t });
    input.value = selectedLabel();
  }

  input.addEventListener('focus', () => {
    if (!search) return;
    input.select();
  });
  input.addEventListener('click', () => (box.classList.contains('is-open') ? close() : open()));
  input.addEventListener('input', () => {
    filtering = true;
    active = -1;
    if (!box.classList.contains('is-open')) open();
    else render();
  });
  input.addEventListener('keydown', (e) => {
    const isOpen = box.classList.contains('is-open');
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!isOpen) return open();
      if (!shown.length) return;
      active = (active + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % shown.length;
      render();
    } else if (e.key === 'Enter') {
      if (!isOpen) return; // a closed combobox lets Enter submit the form
      e.preventDefault();
      if (active >= 0 && shown[active]) pick(shown[active]);
      else close();
    } else if (e.key === 'Escape' && isOpen) {
      e.preventDefault();
      input.value = selectedLabel();
      close();
    } else if (!search && (e.key === ' ' || e.key === 'Home' || e.key === 'End')) {
      e.preventDefault();
      if (!isOpen) open();
      if (e.key !== ' ') {
        active = e.key === 'Home' ? 0 : shown.length - 1;
        render();
      }
    } else if (e.key === 'Tab' && isOpen && search && active >= 0 && filtering) {
      pick(shown[active]);
    }
  });
  list.addEventListener('mousedown', (e) => e.preventDefault());
  list.addEventListener('click', (e) => {
    const li = e.target.closest('[data-i]');
    if (li) pick(shown[Number(li.dataset.i)]);
  });
  box.addEventListener('focusout', (e) => {
    if (box.contains(e.relatedTarget)) return;
    close();
    if (search) settle();
  });
}
