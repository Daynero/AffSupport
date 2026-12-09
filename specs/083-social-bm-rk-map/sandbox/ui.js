// Sandbox shell for 083 «Соц → БМ → РК». Wires store.js and map.js (bm-core),
// analytics.js (bm-plan), the panel, the table and the analytics summary.
// Owns the toolbar, filters, period, view and mode, undo shortcuts, toasts for
// store errors, empty states, the map tooltip and the
// cross-tab notice. UI preferences live under their own localStorage key.

import { $, html, count, debounce, isoDate, DAY, today, copyText } from './ui/dom.js';
import { icon } from './ui/icons.js';
import { menu, toast, modal } from './ui/overlay.js';
import * as M from './ui/model.js';
import * as F from './ui/forms.js';
import * as A from './ui/actions.js';
import * as AN from './ui/analytics.js';
import { createPanel } from './ui/panel.js';
import { createTable } from './ui/table.js';

const UI_KEY = 'soty-083-ui';
const PERIODS = [
  ['today', 'Сьогодні', 'сьогодні'],
  ['7d', '7 днів', '7 днів'],
  ['month', 'Цей місяць', 'цей місяць'],
  ['all', 'Весь час', 'весь час'],
];
const STATES = ['all', 'running', 'free', 'disabled', 'inactive'];
const OLD_ST = { on: 'running', off: 'disabled', idle: 'inactive' };

window.__sandboxBooted = true;

// ---------------------------------------------------------------- modules
let storeMod;
try {
  storeMod = await import('./store.js');
} catch (e) {
  console.error('[083] store.js не завантажився', e);
  document.body.classList.add('is-ready');
  $('#workspace').hidden = true;
  $('#empty').hidden = false;
  $('#empty').innerHTML = String(html`<div class="onboard"><h2>Модель не завантажилась</h2><p class="muted">Не вдалось відкрити <code>store.js</code>: ${String(e?.message ?? e)}</p></div>`);
  throw e;
}
M.bind(storeMod);
const store = storeMod.store;
const mapMod = await import('./map.js').catch(() => null);
await AN.loadAnalytics();

// ---------------------------------------------------------------- ui state
const ui = { view: 'map', mode: 'state', period: 'month', q: '', st: 'all', ghosts: true, archive: false, aq: 'A1', hl: null, hlIds: new Set() };
try {
  Object.assign(ui, JSON.parse(localStorage.getItem(UI_KEY) || '{}'), { q: '', hl: null, hlIds: new Set() });
} catch {
  /* fresh */
}
ui.st = OLD_ST[ui.st] ?? (STATES.includes(ui.st) ? ui.st : 'all');
if (!/^A[1-8]$/.test(ui.aq)) ui.aq = 'A1';
const saveUi = () => {
  try {
    const { view, mode, period, st, ghosts, archive, aq } = ui;
    localStorage.setItem(UI_KEY, JSON.stringify({ view, mode, period, st, ghosts, archive, aq }));
  } catch {
    /* ignore */
  }
};

function periodRange() {
  const t = today();
  const label = PERIODS.find((p) => p[0] === ui.period)?.[2] ?? '';
  const r = (from) => ({ from, to: t, label, key: ui.period, today: t });
  if (ui.period === 'today') return r(t);
  if (ui.period === '7d') return r(isoDate(Date.now() - 6 * DAY));
  if (ui.period === 'month') return r(`${t.slice(0, 8)}01`);
  return { from: null, to: null, label, key: ui.period, today: t };
}

// ---------------------------------------------------------------- app
let map = null;
const events = (window.__083events = []);
// > 0 while app.act runs a store call (its toast is its own)
let inAct = 0;
const app = {
  store,
  state: () => store.getState(),
  select(kind, id) {
    panel.open(kind, id);
    map?.select({ kind, id });
  },
  closePanel: () => panel.close(),
  // new data (demo, import, reset): the whole map again
  overview: () => map?.overview?.(),
  // The panel lies over the map; the map neither narrows nor moves
  // (owner, 09.12). It only learns what the panel covers, so «+», «−»
  // zoom around the centre of the part still in sight.
  onPanelOpen: (el) => coverInsets(el),
  onPanelClose: () => {
    map?.select(null);
    map?.setInsets?.({ right: 0, bottom: 0 });
  },
  period: periodRange,
  filters: () => ui,
  matches: (rk) => matches(rk),
  isHighlighted: (id) => ui.hlIds.has(id),
  clearFilters() {
    ui.q = '';
    ui.st = 'all';
    $('#q').value = '';
    saveUi();
    renderAll();
  },
  toast,
  done(text, action = 'Скасувати') {
    if (!text) return;
    toast(text, {
      action: store.canUndo() ? action : null,
      onAction: () => {
        const l = store.undo();
        if (l) toast(`Скасовано: ${l}`, { action: 'Повторити', onAction: () => store.redo() });
      },
    });
  },
  // Runs one store call; a StoreError becomes a toast (with «Повторити» when
  // the store says it is retryable). Returns true on success.
  act(fn, text, retry, action) {
    try {
      inAct++;
      fn();
    } catch (e) {
      if (e?.name !== 'StoreError') throw e;
      app.fail(e, retry ?? (e.retryable ? () => app.act(fn, text, null, action) : null));
      return false;
    } finally {
      inAct--;
    }
    app.done(text, action);
    return true;
  },
  fail(err, retry) {
    console.warn('[083]', err?.code ?? '', err?.message ?? err);
    toast(err?.message ?? String(err), { tone: 'error', action: retry ? 'Повторити' : null, onAction: retry, ms: 8000 });
  },
  signal(name, data = {}) {
    const ev = { name: `accounts.${name}`, at: new Date().toISOString(), ...data };
    events.push(ev);
    if (events.length > 200) events.shift();
  },
  exportJSON,
  moveRk: (id, to, via) => A.moveRk(app, id, to, via),
  /** The mounted map or null — for QA scripts (locate, stats). */
  get map() {
    return map;
  },
};
window.__083app = app;

const panel = createPanel(app);
const table = createTable(app, $('#tableView'));

function matches(rk) {
  if (ui.st !== 'all' && M.sel.stateOf(app.state(), rk) !== ui.st) return false;
  return M.matchesQuery(app.state(), rk, ui.q);
}

// ---------------------------------------------------------------- toolbar
function renderToolbar() {
  setPressed('#viewSeg', 'view', ui.view);
  setPressed('#modeSeg', 'mode', ui.mode);
  setPressed('#periodSeg', 'period', ui.period);
  setPressed('#stateSeg', 'st', ui.st);
  $('#ghosts').checked = ui.ghosts;
  $('#archive').checked = ui.archive;
  $('#undoBtn').disabled = !store.canUndo();
  $('#redoBtn').disabled = !store.canRedo();
  $('#undoBtn').title = store.undoLabel() ? `Скасувати: ${store.undoLabel()} (⌘Z)` : 'Скасувати (⌘Z)';
  $('#redoBtn').title = store.redoLabel() ? `Повторити: ${store.redoLabel()} (⇧⌘Z)` : 'Повторити (⇧⌘Z)';
  document.body.dataset.view = ui.view;
  document.body.dataset.mode = ui.mode;
  $('#anBar').hidden = ui.mode !== 'an';
  // the chips are built once: rebuilding them on every render dropped the
  // focus to <body> after Enter on a chip
  const qs = AN.questions();
  if ($('#qs').children.length !== qs.length)
    $('#qs').innerHTML = qs
      .map((q) => `<button type="button" role="radio" aria-checked="false" data-q="${q.k}" title="${q.title.replace(/"/g, '&quot;')}"><span class="qn">${q.n}</span>${q.t}</button>`)
      .join('');
  setPressed('#qs', 'q', ui.aq);
}
// Radio groups use a roving tabindex: Tab stops on the chosen item only,
// arrows move between items and choose (WAI-ARIA radio group).
function setPressed(sel, key, val) {
  const bs = [...$(sel).querySelectorAll('button')];
  const on = bs.find((b) => b.dataset[key] === val) ?? bs[0];
  for (const b of bs) {
    b.setAttribute('aria-checked', String(b === on && b.dataset[key] === val));
    b.tabIndex = b === on ? 0 : -1;
  }
}
const ROVE = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1, Home: -Infinity, End: Infinity };
for (const g of document.querySelectorAll('[role=radiogroup]'))
  g.addEventListener('keydown', (e) => {
    if (!(e.key in ROVE) || e.metaKey || e.ctrlKey || e.altKey) return;
    const bs = [...g.querySelectorAll('button:not([disabled])')].filter((b) => b.offsetParent);
    const i = bs.indexOf(e.target.closest('button'));
    if (i < 0) return;
    e.preventDefault();
    const d = ROVE[e.key];
    const next = bs[d === -Infinity ? 0 : d === Infinity ? bs.length - 1 : (i + d + bs.length) % bs.length];
    next.click();
    next.focus();
  });
const onSeg = (sel, fn) =>
  $(sel).addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    fn(b.dataset);
    saveUi();
    renderAll();
  });
// The hidden map refits when it comes back; its camera (zoom and pan) is
// kept across «Таблиця ↔ Карта» and put back once the map has its size.
let keptView = null;
onSeg('#viewSeg', (d) => {
  if (ui.view === 'map' && d.view !== 'map') keptView = map?.getView?.() ?? null;
  if (d.view === 'map' && keptView && map?.setView) {
    const v = keptView;
    keptView = null;
    requestAnimationFrame(() => requestAnimationFrame(() => map?.setView(v)));
  }
  ui.view = d.view;
  app.signal('view_mode_changed', { view: ui.view });
});
onSeg('#modeSeg', (d) => {
  ui.mode = d.mode;
  ui.hl = null;
  ui.hlIds = new Set();
});
onSeg('#periodSeg', (d) => (ui.period = d.period));
onSeg('#stateSeg', (d) => (ui.st = d.st));
onSeg('#qs', (d) => {
  ui.aq = d.q;
  ui.hl = null;
  ui.hlIds = new Set();
  app.signal('analytics_question', { q: ui.aq });
});
$('#q').addEventListener(
  'input',
  debounce((e) => {
    ui.q = e.target.value.trim();
    renderAll();
  }, 120),
);
$('#ghosts').addEventListener('change', (e) => {
  ui.ghosts = e.target.checked;
  saveUi();
  renderAll();
});
$('#archive').addEventListener('change', (e) => {
  ui.archive = e.target.checked;
  saveUi();
  renderAll();
});
$('#undoBtn').addEventListener('click', undo);
$('#redoBtn').addEventListener('click', redo);
function undo() {
  const l = store.undo();
  if (l) toast(`Скасовано: ${l}`, { action: 'Повторити', onAction: redo });
}
function redo() {
  const l = store.redo();
  if (l) toast(`Повторено: ${l}`, { action: 'Скасувати', onAction: undo });
}

$('#addBtn').addEventListener('click', async (e) => {
  const s = app.state();
  const cur = panel.current();
  const obj = cur ? M.objOf(s, cur.kind, cur.id) : null;
  const ctxSocial = cur?.kind === 'social' ? cur.id : cur?.kind === 'bm' ? obj?.displaySocialId : cur?.kind === 'rk' ? obj?.socialId : undefined;
  const ctxBm = cur?.kind === 'bm' ? cur.id : cur?.kind === 'rk' ? obj?.bmId : null;
  const live = ctxSocial && !M.sel.social(s, ctxSocial)?.archivedAt;
  const none = !M.sel.socials(s).length;
  const v = await menu(
    e.currentTarget,
    [
      { label: 'Соц', icon: 'user', value: 'social' },
      { label: 'БМ', icon: 'briefcase', value: 'bm', disabled: none },
      { label: 'РК', icon: 'megaphone', value: 'rk', disabled: none },
      '-',
      { label: 'Покупку партією…', icon: 'layers', value: 'batch', disabled: s.rks.length + s.bms.length + s.socials.length < 2 },
    ],
    { label: 'Додати' },
  );
  if (v === 'social') F.socialForm(app);
  if (v === 'bm') F.bmForm(app, null, live ? { socialId: ctxSocial } : {});
  if (v === 'rk') F.rkForm(app, null, live ? { socialId: ctxSocial, bmId: ctxBm ?? null } : {});
  if (v === 'batch') F.batchForm(app);
});

$('#moreBtn').addEventListener('click', async (e) => {
  const s = app.state();
  const v = await menu(
    e.currentTarget,
    [
      { label: 'Демо-дані', icon: 'sparkles', value: 'small', hint: '3 соци, 44 РК' },
      { label: 'Еталонний набір', icon: 'check', value: 'reference' },
      { label: 'Великий набір', icon: 'layers', value: 'big', hint: '300 РК' },
      { label: 'Магазини…', icon: 'store', value: 'shops' },
      '-',
      { label: 'Експорт JSON', icon: 'download', value: 'export', disabled: M.sel.isEmpty(s) },
      { label: 'Копіювати JSON', icon: 'copy', value: 'copy', disabled: M.sel.isEmpty(s) },
      { label: 'Імпорт JSON…', icon: 'upload', value: 'import' },
      '-',
      { label: 'Очистити все…', icon: 'trash', value: 'reset', danger: true, disabled: M.sel.isEmpty(s) },
      { label: 'Про пісочницю', icon: 'help', value: 'about' },
    ],
    { label: 'Ще дії' },
  );
  if (v === 'small' || v === 'reference' || v === 'big') loadDemo(v);
  if (v === 'shops') F.shopsDialog(app);
  if (v === 'export') exportJSON();
  if (v === 'copy') copyJSON();
  if (v === 'import') importDialog();
  if (v === 'reset') A.resetAll(app);
  if (v === 'about') about();
});

async function loadDemo(kind = 'small') {
  const s = app.state();
  if (!M.sel.isEmpty(s)) {
    const ok = await modal({
      title: 'Замінити дані демо-даними?',
      body: html`<p>${count(s.socials.length, 'соц', 'соци', 'соців')} і ${count(s.rks.length, 'РК', 'РК', 'РК')} буде замінено.</p>`,
      actions: [
        { label: 'Скасувати', kind: 'ghost', value: false },
        { label: 'Спершу експорт', kind: 'secondary', value: 'export' },
        { label: 'Замінити', kind: 'primary', value: true },
      ],
    });
    if (ok === 'export') return exportJSON();
    if (!ok) return;
  }
  panel.close();
  store.loadDemo(kind);
  app.overview();
  app.done(store.undoLabel() ?? 'Демо-дані завантажено');
}

// ---------------------------------------------------------------- export / import
// Inside a sandboxed frame (the published claude.ai page) the browser blocks
// downloads silently, so there the export opens the JSON as text to copy.
const FRAMED = (() => {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
})();
const sizeOf = (text) => (text.length < 1024 ? `${text.length} Б` : `${Math.round(text.length / 1024)} КБ`);

function exportJSON() {
  const text = store.exportJSON();
  if (!FRAMED) {
    try {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
      a.download = `soty-083-sandbox-${today()}.json`;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      toast('Експорт збережено у файл');
      return;
    } catch {
      /* fall through to the text */
    }
  }
  exportDialog(text, FRAMED ? '' : 'Файл не вдалось завантажити.');
}

async function copyJSON() {
  const text = store.exportJSON();
  if (await copyText(text)) return toast(`JSON скопійовано (${sizeOf(text)}). Вставте його в «Імпорт JSON».`);
  exportDialog(text, 'Не вдалось скопіювати автоматично.');
}

function exportDialog(text, note) {
  return modal({
    title: 'Експорт JSON',
    sub: sizeOf(text),
    wide: true,
    body: html`${note ? html`<p class="muted">${note}</p>` : ''}<textarea class="input mono json-box" readonly rows="12" spellcheck="false" aria-label="Дані пісочниці в JSON">${text}</textarea>`,
    actions: [
      { label: 'Закрити', kind: 'ghost', value: null },
      { label: 'Копіювати', kind: 'primary', value: 'copy' },
    ],
    onMount(el, { setError }) {
      const box = el.querySelector('.json-box');
      box.addEventListener('focus', () => box.select());
      const btn = el.querySelector('footer [data-i="1"]');
      // copying keeps the dialog open: the text stays at hand if it failed
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        box.select();
        const ok = await copyText(text);
        setError(ok ? '' : 'Не вдалось скопіювати. Текст виділено — натисніть ⌘C / Ctrl+C.');
        if (ok) {
          btn.textContent = 'Скопійовано';
          setTimeout(() => (btn.textContent = 'Копіювати'), 2000);
        }
      });
    },
  });
}

function importDone(res, from) {
  // the same data again: nothing changed, no undo step (CONTRACT v1.5)
  if (res?.unchanged) return toast('Без змін');
  panel.close();
  app.overview();
  const c = res?.counts ?? {};
  // BMs without a valid ID get a temporary one on import (CONTRACT v1.4)
  const tmp = res?.migrated?.length ?? 0;
  app.done(`Імпортовано з ${from}: ${count(c.socials ?? 0, 'соц', 'соци', 'соців')}, ${count(c.bms ?? 0, 'БМ', 'БМ', 'БМ')}, ${count(c.rks ?? 0, 'РК', 'РК', 'РК')}${tmp ? ` · ${tmp} БМ з тимчасовим ID` : ''}`);
}
// Each store detail is a whole sentence with its full stop: joined by a
// space, the rest counted («Ще 4.»), and «Дані не змінено.» said once.
function importFailText(err) {
  const d = err?.details ?? [];
  const parts = [err.message, ...d.slice(0, 3), d.length > 3 ? `Ще ${d.length - 3}.` : ''];
  if (!String(err.message).includes('Дані не змінено')) parts.push('Дані не змінено.');
  return parts.filter(Boolean).join(' ');
}

// a file picked from the import dialog closes it on success
let closeImportDialog = null;
async function importDialog() {
  const res = await modal({
    title: 'Імпорт JSON',
    wide: true,
    form: true,
    body: html`<p><button type="button" class="btn btn-secondary" data-file>${icon('upload', 18)} Вибрати файл…</button></p>
      ${F.field('Або вставте JSON', html`<textarea name="json" class="input mono json-box" rows="10" spellcheck="false" autocomplete="off" placeholder="{ … }"></textarea>`, { wide: true })}`,
    actions: [
      { label: 'Скасувати', kind: 'ghost', value: null },
      { label: 'Імпортувати', kind: 'primary', submit: true, value: 'go' },
    ],
    validate: (f) => (f.elements.json.value.trim() ? null : F.invalid(f, 'json', 'Вставте JSON або виберіть файл.')),
    submit: (f) => store.importJSON(f.elements.json.value),
    onMount(el, { close }) {
      el.querySelector('[data-file]').addEventListener('click', () => {
        closeImportDialog = close;
        $('#importFile').click();
      });
    },
  });
  closeImportDialog = null;
  if (res?.result) importDone(res.result, 'вставленого тексту');
}

$('#importFile').addEventListener('change', async (e) => {
  const f = e.target.files?.[0];
  e.target.value = '';
  if (!f) return;
  let res;
  try {
    res = store.importJSON(await f.text());
  } catch (err) {
    toast(`Імпорт не вдався: ${importFailText(err)}`, { tone: 'error', ms: 10000 });
    return;
  }
  closeImportDialog?.(null);
  closeImportDialog = null;
  importDone(res, `«${f.name}»`);
});

function about() {
  modal({
    title: 'Пісочниця 083',
    body: html`<ul class="plain about">
      <li><span class="kbd">⌘Z</span> — скасувати</li>
      <li><span class="kbd">⇧⌘Z</span> — повторити</li>
      <li><span class="kbd">/</span> — пошук</li>
      <li><span class="kbd">Esc</span> — закрити</li>
      <li><span class="kbd">+</span> <span class="kbd">−</span> — масштаб</li>
      <li><span class="kbd">0</span> — вся карта</li>
      ${mapMod ? '' : html`<li class="muted">Карта не підключена.</li>`}
      ${AN.ready() ? '' : html`<li class="muted">Аналітика не підключена.</li>`}
    </ul>`,
  });
}

// ---------------------------------------------------------------- keyboard
// ---------------------------------------------------------------- zoom
function coverInsets(el) {
  if (!map?.setInsets) return;
  // next frame, once the panel is laid out: no forced layout on open
  requestAnimationFrame(() => {
    const phone = matchMedia('(max-width: 700px)').matches;
    const cs = getComputedStyle(el);
    map?.setInsets(phone ? { right: 0, bottom: el.offsetHeight + (parseFloat(cs.bottom) || 0) } : { right: el.offsetWidth + (parseFloat(cs.right) || 0), bottom: 0 });
  });
}
const ZOOM_KEYS = { '+': 'in', '=': 'in', '-': 'out', _: 'out', 0: 'all' };
function zoomMap(how) {
  if (!map) return;
  if (how === 'in') map.zoomIn?.();
  else if (how === 'out') map.zoomOut?.();
  else map.overview?.();
}
$('#mapZoom').addEventListener('click', (e) => {
  const b = e.target.closest('[data-zoom-btn]');
  if (b) zoomMap(b.dataset.zoomBtn);
});
function syncZoom(v = {}) {
  const box = $('#mapZoom');
  box.hidden = !map?.zoomIn;
  box.querySelector('[data-zoom-btn="out"]').disabled = !!v.atMin;
  box.querySelector('[data-zoom-btn="in"]').disabled = !!v.atMax;
  box.querySelector('[data-zoom-btn="all"]').disabled = !!v.isOverview;
}

document.addEventListener('keydown', (e) => {
  const inField = e.target.closest('input, textarea, select, [contenteditable]');
  const mod = e.metaKey || e.ctrlKey;
  const modalOpen = !!document.querySelector('.modal-back');
  if (mod && e.key.toLowerCase() === 'z' && !inField && !modalOpen) {
    e.preventDefault();
    e.shiftKey ? redo() : undo();
  } else if (mod && e.key.toLowerCase() === 'y' && !inField && !modalOpen) {
    e.preventDefault();
    redo();
  } else if (!mod && !e.altKey && !inField && !modalOpen && !e.defaultPrevented && document.body.dataset.view === 'map' && ZOOM_KEYS[e.key]) {
    e.preventDefault();
    zoomMap(ZOOM_KEYS[e.key]);
  } else if (e.key === '/' && !inField && !modalOpen) {
    e.preventDefault();
    $('#q').focus();
  } else if (e.key === 'Escape' && !e.defaultPrevented && !modalOpen && !document.querySelector('.menu') && panel.current()) {
    // The map handles its own Escape first (cancel a drag, zoom out) and
    // marks it handled; anything else — wherever focus is — closes the panel.
    panel.close();
  }
});

// ---------------------------------------------------------------- analytics summary
let anRes = null;
$('#anSum').addEventListener('click', (e) => {
  const an = e.target.closest('[data-an]');
  if (an) {
    if (an.dataset.an === 'demo') return loadDemo('small');
    if (an.dataset.an === 'all') {
      ui.period = 'all';
      saveUi();
      return renderAll();
    }
    return F.batchForm(app);
  }
  const row = e.target.closest('[data-row]');
  if (row && !e.target.closest('a')) toggleHl(Number(row.dataset.row));
});
$('#anSum').addEventListener('keydown', (e) => {
  const row = e.target.closest('[data-row]');
  if (row && (e.key === 'Enter' || e.key === ' ')) {
    e.preventDefault();
    toggleHl(Number(row.dataset.row));
  }
});
function toggleHl(i) {
  const rows = $('#anSum')._rows || [];
  if (ui.hl === i || !rows[i]?.ids.length) {
    ui.hl = null;
    ui.hlIds = new Set();
  } else {
    ui.hl = i;
    ui.hlIds = new Set(rows[i].ids);
  }
  renderAll();
  for (const tr of $('#anSum').querySelectorAll('[data-row]')) if (Number(tr.dataset.row) === i) tr.focus();
}

// ---------------------------------------------------------------- map
const tip = $('#mapTip');
function mountMap() {
  const host = $('#mapHost');
  if (!mapMod) {
    host.innerHTML = String(html`<div class="map-missing">${icon('map', 28)}<p>Карта не підключена.</p><button type="button" class="btn btn-secondary" data-goto="table">${icon('table', 18)} Відкрити таблицю</button></div>`);
    host.querySelector('[data-goto]').addEventListener('click', () => {
      ui.view = 'table';
      saveUi();
      renderAll();
    });
    return;
  }
  try {
    map = mapMod.createMap(host, store, { autoHeight: true });
  } catch (err) {
    console.error('[083] карта не запустилась', err);
    host.innerHTML = String(html`<div class="map-missing">${icon('alert', 28)}<p>Карта не запустилась: ${String(err?.message ?? err)}</p></div>`);
    map = null;
    return;
  }
  map.on('select', (t) => {
    hideTip();
    if (!t) return panel.close();
    panel.open(t.kind, t.id);
  });
  map.on('hover', (h) => (h ? showTip(h) : hideTip()));
  map.on('view', (v) => syncZoom(v));
  map.on('copy', (c) => (c?.ok === false ? toast('Не вдалось скопіювати', { tone: 'error' }) : toast(c?.text ? `${c.text} скопійовано` : 'Скопійовано')));
  syncZoom();
  map.on('dropRequest', async (req) => {
    hideTip();
    const ok = req.kind === 'rk' ? await A.moveRk(app, req.id, { socialId: req.to.socialId, bmId: req.to.bmId ?? null }, req.via) : await A.bmToSocial(app, req.id, req.to.socialId, req.via);
    // only a real move keeps the bubble where it was dropped; a reserve
    // leaves the BM in its own social (owner, 09.12)
    if (ok !== true) map.revert(req.id);
  });
  map.on('error', ({ error, retry }) => app.fail(error, error?.retryable ? retry : null));
}

function showTip({ target, clientX, clientY }) {
  const s = app.state();
  let body = null;
  if (target.kind === 'rk') {
    const r = M.sel.rk(s, target.id);
    if (!r) return hideTip();
    const st = M.sel.stateOf(s, r);
    const runs = M.sel.activeRuns(s, r.id);
    const bal = M.sel.balanceOf(s, r.id);
    body = html`<b class="mono">${r.name}</b><span>${M.STATE_LABEL[st]}${r.mark === 'disabled' && r.markReason ? ` · ${M.reasonLabel(r.markReason)}` : ''}${M.sel.hasConflict(s, r) ? ' · має запуск' : ''}</span>${runs.length ? html`<br><span class="muted">${runs.map((u) => u.text).join('; ')}</span>` : ''}${bal != null ? html`<br><span class="muted">Баланс ${M.money(bal)}</span>` : ''}`;
  } else if (target.kind === 'bm') {
    const b = M.sel.bm(s, target.id);
    if (!b) return hideTip();
    const c = M.sel.bmSummary(s, b.id);
    const n = M.sel.accessOf(s, b.id).filter((a) => !a.display && !a.archived).length;
    body = html`<b>${M.bmLabel(b)}</b><span>${count(c.total, 'РК', 'РК', 'РК')}${c.running ? ` · ${c.running} запущено` : ''}</span><br><span class="muted">${n ? `резерв у ${count(n, 'соці', 'соцах', 'соцах')}` : 'без резерву'}</span>`;
  } else if (target.kind === 'ghost') {
    const b = M.sel.bm(s, target.bmId);
    if (!b) return hideTip();
    const at = M.sel.social(s, target.socialId)?.name;
    body = html`<b>${icon('key', 14)} Резервний доступ</b><span class="muted">${M.bmSay(b)}${at ? ` · ${at}` : ''}</span>`;
  } else if (target.kind === 'social') {
    const o = M.sel.social(s, target.id);
    if (!o) return hideTip();
    const c = M.sel.socialSummary(s, o.id);
    body = html`<b>${o.name}</b><span>${count(c.bms, 'БМ', 'БМ', 'БМ')} · ${count(c.rks, 'РК', 'РК', 'РК')}${o.accessState === 'selfie' ? ' · на селфі' : ''}</span>`;
  }
  if (!body) return hideTip();
  tip.innerHTML = String(body);
  tip.hidden = false;
  const w = tip.offsetWidth;
  const h = tip.offsetHeight;
  tip.style.left = `${Math.min(clientX + 14, innerWidth - w - 8)}px`;
  tip.style.top = `${clientY + 16 + h > innerHeight ? clientY - h - 12 : clientY + 16}px`;
}
function hideTip() {
  tip.hidden = true;
}

function pushMapView() {
  if (!map) return;
  map.setFilter({ match: (rk) => matches(rk), showGhosts: ui.ghosts, showArchive: ui.archive });
  const metric = ui.mode === 'an' ? AN.metricFor(anRes) : null;
  if (metric) map.setMode('analytics', { metric, group: AN.groupFor(app.state(), ui.aq, app.period()) });
  else map.setMode('state');
  map.highlight(ui.hlIds.size ? [...ui.hlIds] : null);
  // spend for the period, drawn on a close zoom (CONTRACT, map.setPeriod)
  const per = app.period();
  const pk = `${per.from}|${per.to}`;
  if (map.setPeriod && pk !== sentPeriod) {
    sentPeriod = pk;
    map.setPeriod({ from: per.from, to: per.to });
  }
}
let sentPeriod = null;

// ---------------------------------------------------------------- empty state
function renderEmpty(s) {
  const empty = M.sel.isEmpty(s);
  $('#empty').hidden = !empty;
  $('#workspace').hidden = empty;
  document.body.classList.toggle('is-empty', empty);
  if (!empty) return;
  $('#empty').innerHTML = String(html`<div class="onboard">
    <div class="onboard-art" aria-hidden="true"><span class="ob ob-soc">${icon('user', 28)}</span><span class="ob-arrow">${icon('chevronRight', 20)}</span><span class="ob ob-bm">${icon('briefcase', 24)}</span><span class="ob-arrow">${icon('chevronRight', 20)}</span><span class="ob ob-rk">${icon('megaphone', 20)}</span></div>
    <h2>Акаунтів ще немає</h2>
    <div class="row row-center"><button type="button" class="btn btn-primary btn-lg" data-ob="social">${icon('plus', 20)} Створити соц</button><button type="button" class="btn btn-secondary btn-lg" data-ob="demo">${icon('sparkles', 20)} Демо-дані</button><button type="button" class="btn btn-ghost btn-lg" data-ob="import">${icon('upload', 20)} Імпорт</button></div>
  </div>`);
}
$('#empty').addEventListener('click', (e) => {
  const b = e.target.closest('[data-ob]');
  if (!b) return;
  if (b.dataset.ob === 'social') F.socialForm(app);
  if (b.dataset.ob === 'demo') loadDemo('small');
  if (b.dataset.ob === 'import') importDialog();
});

// ---------------------------------------------------------------- render
function renderAll() {
  const s = app.state();
  renderToolbar();
  renderEmpty(s);
  if (!M.sel.isEmpty(s)) {
    if (ui.view === 'table') table.render();
    anRes = ui.mode === 'an' ? AN.renderSummary($('#anSum'), app, { q: ui.aq, hl: ui.hl }) : null;
    pushMapView();
    renderStats(s);
  }
  panel.render();
}
function renderStats(s) {
  const t = { rks: 0, running: 0, disabled: 0, conflict: 0, noRes: 0 };
  for (const soc of M.sel.socials(s)) {
    const c = M.sel.socialSummary(s, soc.id);
    t.rks += c.rks;
    t.running += c.running;
    t.disabled += c.disabled;
    t.conflict += c.conflict;
    t.noRes += c.ownWithoutReserve;
  }
  const bms = M.sel.socials(s).reduce((n, x) => n + M.sel.bmsIn(s, x.id).length, 0);
  $('#stats').innerHTML = String(html`<span>${count(M.sel.socials(s).length, 'соц', 'соци', 'соців')}</span><span>${count(bms, 'БМ', 'БМ', 'БМ')}</span><span>${count(t.rks, 'РК', 'РК', 'РК')}</span>${t.running ? html`<span class="text-success">${t.running} запущено</span>` : ''}${t.disabled ? html`<span class="text-error">${t.disabled} вимкнено</span>` : ''}${t.conflict ? html`<span class="text-warning">${icon('alert', 14)} ${t.conflict} вимкнений із запуском</span>` : ''}${t.noRes ? html`<span class="text-warning" title="Без резерву">${icon('key', 14)} ${t.noRes} без резерву</span>` : ''}`);
}

store.subscribe((ch) => {
  // The map writes a same-social move itself (drag or M + arrows): it gets
  // the same «… → …» toast with «Скасувати» as a move made from the menu.
  // Moves made through app.act already have theirs.
  if (ch.type === 'action' && !inAct && (ch.via === 'drag' || ch.via === 'keyboard'))
    app.done(ch.action === 'moveRk' && ch.touched?.rks?.length === 1 ? A.moveLabel(ch.state, ch.prev, ch.touched.rks[0]) : ch.label);
  if (ch.type === 'persist') {
    if (!ch.ok) toast('Не вдалось зберегти в браузері.', { tone: 'error', action: 'Експорт', onAction: exportJSON, ms: 12000 });
    return;
  }
  if (ch.type === 'external') {
    // the store names the writing page when it is another one (CONTRACT v1.3)
    $('#staleBar span').textContent = ch.label || 'Дані змінено в іншій вкладці';
    $('#staleBar').hidden = false;
  }
  // Highlights from an analytics row may point at deleted records.
  if (ui.hlIds.size && ch.type !== 'action') {
    ui.hl = null;
    ui.hlIds = new Set();
  }
  renderAll();
});
$('#staleBar').addEventListener('click', (e) => {
  if (e.target.closest('[data-dismiss]')) $('#staleBar').hidden = true;
});

matchMedia('(max-width: 700px)').addEventListener('change', () => renderAll());
mountMap();
{
  // saved data where a BM had no valid ID: the store gave it a temporary one
  const mig = store.persistStatus?.().migrated ?? [];
  if (mig.length) toast(`${count(mig.length, 'БМ', 'БМ', 'БМ')} з тимчасовим ID — вкажіть ID у панелі БМ.`, { ms: 10000 });
}
renderAll();
document.body.classList.add('is-ready');
