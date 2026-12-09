// One overlay stack for the sandbox: modal dialogs, anchored menus and the
// toast. Mirrors the product rule (DESIGN.md «Шари»): Escape closes the
// deepest layer, focus goes back to whatever opened it.

import { $, esc, html, raw } from './dom.js';
import { icon } from './icons.js';

const stack = [];
const FOCUSABLE = 'button:not([disabled]),[href],input:not([disabled]):not([type=hidden]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

export function topLayer() {
  return stack.at(-1) ?? null;
}

function push(layer) {
  layer.returnTo = document.activeElement;
  stack.push(layer);
}
function pop(layer) {
  const i = stack.indexOf(layer);
  if (i >= 0) stack.splice(i, 1);
  const back = layer.returnTo;
  if (back && document.contains(back)) back.focus({ preventScroll: true });
}

document.addEventListener(
  'keydown',
  (e) => {
    const top = topLayer();
    if (!top) return;
    // an open combobox list takes its own Escape first
    if (e.key === 'Escape' && e.target.closest?.('[data-combo].is-open')) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      top.close('escape');
    } else if (e.key === 'Tab' && top.trap) {
      const els = [...top.el.querySelectorAll(FOCUSABLE)].filter((x) => x.offsetParent !== null);
      if (!els.length) return;
      const first = els[0];
      const last = els.at(-1);
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  },
  true,
);

/**
 * Modal dialog. `body` is HTML (use html``), `actions` is
 * [{label, kind:'primary'|'danger'|'secondary'|'ghost', value, submit}].
 * Resolves with the chosen action's value, or null on dismiss.
 * When `form` is true the body is wrapped in a <form>; a submit action resolves
 * with the form element so the caller can read and validate it, and
 * `validate(form)` may return an error string to keep the dialog open.
 */
export function modal({ title, body = '', actions = [{ label: 'Закрити', value: null }], form = false, validate, submit, onMount, wide = false, sub = '' }) {
  return new Promise((resolve) => {
    const id = `dlg${Math.random().toString(36).slice(2, 8)}`;
    const back = document.createElement('div');
    back.className = 'modal-back';
    const tag = form ? 'form' : 'div';
    back.innerHTML = String(html`<${raw(tag)} class="modal ${wide === 'form' ? 'is-form' : wide ? 'is-wide' : ''}" role="dialog" aria-modal="true" aria-labelledby="${id}" ${raw(form ? 'novalidate' : '')}>
      <header class="modal-head">
        <div><h2 id="${id}" class="modal-title">${title}</h2>${sub ? html`<p class="muted modal-sub">${sub}</p>` : ''}</div>
        <button type="button" class="icon-btn" data-x aria-label="Закрити" title="">${icon('x')}</button>
      </header>
      <div class="modal-body">${body}</div>
      <p class="field-error modal-error" id="${id}-err" role="alert" hidden></p>
      <footer class="modal-foot">${actions.map(
        (a, i) => html`<button type="${a.submit ? 'submit' : 'button'}" class="btn ${raw(btnKind(a.kind))}" data-i="${i}">${a.label}</button>`,
      )}</footer>
    </${raw(tag)}>`);
    document.body.append(back);
    document.body.classList.add('has-modal');
    const el = back.firstElementChild;
    const errEl = $('.modal-error', el);
    const layer = {
      el,
      trap: true,
      close(reason) {
        done(null, reason);
      },
    };
    push(layer);
    let settled = false;
    function done(v) {
      if (settled) return;
      settled = true;
      back.classList.add('is-leaving');
      const remove = () => {
        back.remove();
        if (!document.querySelector('.modal-back')) document.body.classList.remove('has-modal');
      };
      back.addEventListener('animationend', remove, { once: true });
      setTimeout(remove, 400);
      pop(layer);
      resolve(v);
    }
    // The message is tied to the invalid field so a screen reader reads it
    // with the field (aria-describedby), and focus lands on that field.
    function showError(text) {
      errEl.textContent = text;
      errEl.hidden = false;
      for (const x of el.querySelectorAll('[aria-describedby="' + errEl.id + '"]')) if (x.getAttribute('aria-invalid') !== 'true') x.removeAttribute('aria-describedby');
      const bad = el.querySelector('[aria-invalid="true"]');
      if (bad) {
        bad.setAttribute('aria-describedby', errEl.id);
        bad.addEventListener('input', () => bad.removeAttribute('aria-describedby'), { once: true });
        bad.focus();
      }
    }
    const choose = (i) => {
      const a = actions[i];
      if (a.submit && form) {
        const err = validate?.(el);
        if (err) {
          showError(err);
          return;
        }
        // submit(form) runs the store action while the dialog is still open:
        // a StoreError (name taken, bad date…) shows here instead of a toast.
        let result;
        if (submit) {
          try {
            result = submit(el);
          } catch (e) {
            if (e?.name !== 'StoreError') throw e;
            showError(e.message + (e.details?.length ? ` ${e.details.join('; ')}` : ''));
            return;
          }
        }
        done({ value: a.value, form: el, result });
        return;
      }
      done(a.value ?? null);
    };
    back.addEventListener('mousedown', (e) => {
      if (e.target === back) done(null);
    });
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-x]')) return done(null);
      const b = e.target.closest('footer [data-i]');
      if (b && b.type !== 'submit') choose(Number(b.dataset.i));
    });
    if (form)
      el.addEventListener('submit', (e) => {
        e.preventDefault();
        const i = actions.findIndex((a) => a.submit);
        if (i >= 0) choose(i);
      });
    onMount?.(el, { close: done, setError: (t) => ((errEl.textContent = t || ''), (errEl.hidden = !t)) });
    requestAnimationFrame(() => {
      const first = el.querySelector('[autofocus]') || el.querySelector('.modal-body ' + FOCUSABLE) || el.querySelector('footer .btn-primary, footer .btn-danger, footer .btn');
      first?.focus();
    });
  });
}

const btnKind = (k) => ({ primary: 'btn-primary', danger: 'btn-danger', secondary: 'btn-secondary', ghost: 'btn-ghost' })[k] ?? '';

export function confirm({ title, body, ok = 'Так', kind = 'primary', cancel = 'Скасувати', extra = [] }) {
  return modal({ title, body, actions: [{ label: cancel, value: false, kind: 'ghost' }, ...extra, { label: ok, value: true, kind }] });
}

// ---------------------------------------------------------------- menu
/**
 * Anchored menu. items: [{label, icon, value, danger, disabled, hint}] or '-'.
 * Resolves with the chosen value or null.
 */
export function menu(anchor, items, { label = 'Дії', align = 'end' } = {}) {
  return new Promise((resolve) => {
    const el = document.createElement('div');
    el.className = 'menu';
    el.setAttribute('role', 'menu');
    el.setAttribute('aria-label', label);
    el.innerHTML = items
      .map((it, i) =>
        it === '-'
          ? '<div class="menu-sep" role="separator"></div>'
          : it.heading
            ? `<div class="menu-head">${esc(it.heading)}</div>`
            : `<button type="button" role="menuitem" class="menu-item${it.danger ? ' is-danger' : ''}" data-i="${i}" ${it.disabled ? 'disabled' : ''}>${it.icon ? icon(it.icon) : '<span class="ic-gap"></span>'}<span class="menu-label">${esc(it.label)}</span>${it.hint ? `<span class="menu-hint">${esc(it.hint)}</span>` : ''}</button>`,
      )
      .join('');
    document.body.append(el);
    const r = anchor.getBoundingClientRect();
    const mw = el.offsetWidth;
    const mh = el.offsetHeight;
    let x = align === 'end' ? r.right - mw : r.left;
    x = Math.max(8, Math.min(innerWidth - mw - 8, x));
    let y = r.bottom + 6;
    if (y + mh > innerHeight - 8) y = Math.max(8, r.top - mh - 6);
    el.style.left = `${x}px`;
    el.style.top = `${y}px`;
    anchor.setAttribute('aria-expanded', 'true');
    const layer = {
      el,
      trap: false,
      close() {
        done(null);
      },
    };
    push(layer);
    // Focus goes back to the button that opened the menu even when a click
    // did not focus it (Safari, scripted clicks) — then a dialog opened from
    // the menu also returns there.
    layer.returnTo = anchor;
    const btns = [...el.querySelectorAll('.menu-item:not([disabled])')];
    btns[0]?.focus();
    let settled = false;
    function done(v) {
      if (settled) return;
      settled = true;
      anchor.setAttribute('aria-expanded', 'false');
      el.remove();
      document.removeEventListener('mousedown', outside, true);
      pop(layer);
      resolve(v);
    }
    const outside = (e) => {
      if (!el.contains(e.target)) done(null);
    };
    setTimeout(() => document.addEventListener('mousedown', outside, true));
    el.addEventListener('click', (e) => {
      const b = e.target.closest('.menu-item');
      if (b) done(items[Number(b.dataset.i)].value);
    });
    el.addEventListener('keydown', (e) => {
      const i = btns.indexOf(document.activeElement);
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        btns[(i + 1) % btns.length]?.focus();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        btns[(i - 1 + btns.length) % btns.length]?.focus();
      } else if (e.key === 'Tab') done(null);
    });
  });
}

// ---------------------------------------------------------------- toast
let toastTimer = null;
export function toast(text, { action, onAction, tone = 'neutral', ms = 6000 } = {}) {
  let el = $('#toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    el.className = 'toast';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    document.body.append(el);
  }
  el.dataset.tone = tone;
  el.innerHTML = `<span class="toast-text">${esc(text)}</span>${action ? `<button type="button" class="btn btn-sm btn-ghost toast-act">${esc(action)}</button>` : ''}<button type="button" class="icon-btn icon-btn-sm toast-x" aria-label="Закрити" title="">${icon('x', 16)}</button>`;
  el.classList.add('is-on');
  const hide = () => el.classList.remove('is-on');
  el.querySelector('.toast-act')?.addEventListener('click', () => {
    hide();
    onAction?.();
  });
  el.querySelector('.toast-x').addEventListener('click', hide);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hide, ms);
}
