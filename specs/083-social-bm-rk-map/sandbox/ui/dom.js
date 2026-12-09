// Small DOM and format helpers shared by every UI module. No framework: the
// sandbox renders strings and delegates events by `data-act`.

export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);

// Tagged template: interpolations are escaped unless wrapped with raw().
export class Raw {
  constructor(s) {
    this.s = s;
  }
  toString() {
    return this.s;
  }
}
export const raw = (s) => new Raw(String(s ?? ''));
export function html(strings, ...vals) {
  let out = strings[0];
  for (let i = 0; i < vals.length; i++) {
    // Inside an attribute value (aria-checked="${x}") a boolean is spelled
    // out; elsewhere false renders nothing, so `${cond && part}` works.
    const v = vals[i];
    out += (typeof v === 'boolean' && strings[i].endsWith('="') ? String(v) : flat(v)) + strings[i + 1];
  }
  return raw(out);
}
function flat(v) {
  if (v == null || v === false) return '';
  if (Array.isArray(v)) return v.map(flat).join('');
  if (v instanceof Raw) return v.s;
  return esc(v);
}

export const DAY = 86400000;
export const today = () => isoDate(new Date());
export const isoDate = (d) => {
  const x = new Date(d);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
};
export const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);

const MONTHS = ['січ.', 'лют.', 'бер.', 'квіт.', 'трав.', 'черв.', 'лип.', 'серп.', 'вер.', 'жовт.', 'лист.', 'груд.'];
export function fmtDate(d) {
  if (!d) return '—';
  const x = new Date(d);
  return `${x.getDate()} ${MONTHS[x.getMonth()]}`;
}
export function fmtWhen(ts) {
  if (!ts) return '';
  const x = new Date(ts);
  return `${fmtDate(x)}, ${String(x.getHours()).padStart(2, '0')}:${String(x.getMinutes()).padStart(2, '0')}`;
}

const SYM = { USD: '$', EUR: '€', UAH: '₴' };
export function money(v, cur = 'USD', compact = false) {
  if (v == null || Number.isNaN(v)) return '—';
  const s = SYM[cur] ?? '';
  const n = Math.round(v * 100) / 100;
  if (compact && Math.abs(n) >= 1000) return `${s}${(n / 1000).toFixed(1).replace('.0', '')}k${s ? '' : ' ' + cur}`;
  const body = n.toLocaleString('uk-UA', { maximumFractionDigits: Number.isInteger(n) ? 0 : 2 });
  return s ? `${s}${body}` : `${body} ${cur}`;
}
export const plural = (n, one, few, many) => {
  const a = Math.abs(n) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b === 1) return one;
  if (b > 1 && b < 5) return few;
  return many;
};
export const count = (n, one, few, many) => `${n} ${plural(n, one, few, many)}`;

export function debounce(fn, ms) {
  let t;
  return (...a) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...a), ms);
  };
}

export const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
export const isPhone = () => matchMedia('(max-width: 700px)').matches;

// Reads a form into a plain object; numbers stay numbers, empty becomes null.
export function readForm(form) {
  const o = {};
  for (const el of form.elements) {
    if (!el.name || el.disabled) continue;
    if (el.type === 'checkbox') {
      if (el.dataset.multi != null) {
        (o[el.name] ||= []);
        if (el.checked) o[el.name].push(el.value);
      } else o[el.name] = el.checked;
      continue;
    }
    if (el.type === 'radio') {
      if (el.checked) o[el.name] = el.value;
      continue;
    }
    const v = el.value.trim();
    o[el.name] = v === '' ? null : el.type === 'number' || el.dataset.num != null ? Number(v.replace(',', '.')) : v;
  }
  return o;
}

/** Clipboard from the click handler; a frame without clipboard rights falls
 * back to a selected textarea and execCommand. */
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.className = 'sr-only';
    document.body.append(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    ta.remove();
    return ok;
  }
}
