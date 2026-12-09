// Sandbox shell for 083 «Соц → БМ → РК». Wires the store (../store.js by
// bm-core, or the temporary ui/dev-store.js), the map (map.js by bm-core),
// the panel, the table and the analytics. Owns the toolbar, filters, period,
// view and mode, undo shortcuts, empty states and the cross-tab banner.

import { $, html, raw, count, debounce, isoDate, DAY, today, isPhone } from './ui/dom.js';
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
const STATES = [
  ['all', 'Усі'],
  ['on', 'Запущені'],
  ['free', 'Вільні'],
  ['off', 'Вимкнені'],
  ['idle', 'Неактивні'],
];

window.__sandboxBooted = true;

// ---------------------------------------------------------------- store
async function loadStore() {
  try {
    const mod = await import('./store.js');
    const make = mod.createStore ?? mod.default;
    const st = typeof make === 'function' ? make() : mod.store;
    if (st) return { store: st, mod, real: true };
  } catch (e) {
    if (!/Failed to fetch|Cannot find|404|Importing a module script failed|error loading dynamically/i.test(String(e))) console.error('[083] store.js failed to load', e);
  }
  const mod = await import('./ui/dev-store.js');
  return { store: mod.createStore(), mod, real: false };
}

async function loadMap() {
  try {
    return await import('./map.js');
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- ui state
const ui = {
  view: 'map',
  mode: 'state',
  period: 'month',
  q: '',
  st: 'all',
  ghosts: true,
  archive: false,
  aq: 'life',
  by: 'shop',
  hl: null,
  hlIds: new Set(),
};
try {
  Object.assign(ui, JSON.parse(localStorage.getItem(UI_KEY) || '{}'), { q: '', hl: null, hlIds: new Set() });
} catch {
  /* fresh */
}
const saveUi = () => {
  try {
    const { view, mode, period, st, ghosts, archive, aq, by } = ui;
    localStorage.setItem(UI_KEY, JSON.stringify({ view, mode, period, st, ghosts, archive, aq, by }));
  } catch {
    /* ignore */
  }
};

function periodRange() {
  const t = today();
  const lab = PERIODS.find((p) => p[0] === ui.period)?.[2] ?? '';
  if (ui.period === 'today') return { from: t, to: t, label: lab, key: ui.period };
  if (ui.period === '7d') return { from: isoDate(Date.now() - 6 * DAY), to: t, label: lab, key: ui.period };
  if (ui.period === 'month') return { from: `${t.slice(0, 8)}01`, to: t, label: lab, key: ui.period };
  return { from: null, to: null, label: lab, key: ui.period };
}

// ---------------------------------------------------------------- boot
const { store, real } = await loadStore();
const mapMod = await loadMap();
let map = null;

const events = (window.__083events = []);
const app = {
  store,
  state: () => store.getState(),
  select: (k, id) => {
    panel.open(k, id);
    map?.select?.(k, id);
  },
  closePanel: () => panel.close(),
  onPanelClose: () => map?.select?.(null),
  period: periodRange,
  filters: () => ui,
  matches: (rk) => matches(rk),
  isHighlighted: (id) => ui.hlIds.has(id),
  clearFilters() {
    ui.q = '';
    ui.st = 'all';
    $('#q').value = '';
    renderAll();
  },
  toast,
  tx(label, fn) {
    if (store.transact) return store.transact(label, fn);
    return fn();
  },
  done(text, action = 'Скасувати') {
    toast(text, {
      action: store.canUndo?.() ? action : null,
      onAction: () => {
        const l = store.undo();
        if (l) toast(`Скасовано: ${l}`, { action: 'Повторити', onAction: () => store.redo() });
      },
    });
  },
  fail(err, retry) {
    console.error('[083]', err);
    toast(`Не вдалось: ${err?.message ?? err}`, { tone: 'error', action: retry ? 'Повторити' : null, onAction: retry });
  },
  signal(name, data = {}) {
    const ev = { name: `accounts.${name}`, at: new Date().toISOString(), ...data };
    events.push(ev);
    if (events.length > 200) events.shift();
    console.debug('[083 signal]', ev.name, data);
  },
  exportJSON,
  moveRk: (id, to, path) => A.moveRk(app, id, to, path),
};
window.__083app = app;

const panel = createPanel(app);
const table = createTable(app, $('#tableView'));

function matches(rk) {
  if (ui.st !== 'all' && M.stateOf(app.state(), rk) !== ui.st) return false;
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
  $('#undoBtn').disabled = !store.canUndo?.();
  $('#redoBtn').disabled = !store.canRedo?.();
  $('#undoBtn').title = store.undoLabel?.() ? `Скасувати: ${store.undoLabel()} (⌘Z)` : 'Скасувати (⌘Z)';
  $('#redoBtn').title = store.redoLabel?.() ? `Повторити: ${store.redoLabel()} (⇧⌘Z)` : 'Повторити (⇧⌘Z)';
  document.body.dataset.view = ui.view;
  document.body.dataset.mode = ui.mode;
  $('#anBar').hidden = ui.mode !== 'an';
  $('#qs').innerHTML = AN.QUESTIONS.map((q) => `<button type="button" role="radio" aria-checked="${q.k === ui.aq}" data-q="${q.k}" title="${q.what.replace(/"/g, '&quot;')}"><span class="qn">${q.n}</span>${q.t}</button>`).join('');
}
function setPressed(sel, key, val) {
  for (const b of $(sel).querySelectorAll('button')) b.setAttribute('aria-checked', String(b.dataset[key] === val));
}

$('#viewSeg').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  ui.view = b.dataset.view;
  app.signal('view_mode_changed', { view: ui.view });
  saveUi();
  renderAll();
});
$('#modeSeg').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  ui.mode = b.dataset.mode;
  ui.hl = null;
  ui.hlIds = new Set();
  saveUi();
  renderAll();
});
$('#periodSeg').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  ui.period = b.dataset.period;
  saveUi();
  renderAll();
});
$('#stateSeg').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  ui.st = b.dataset.st;
  saveUi();
  renderAll();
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
$('#qs').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  ui.aq = b.dataset.q;
  ui.hl = null;
  ui.hlIds = new Set();
  app.signal('analytics_question', { q: ui.aq });
  saveUi();
  renderAll();
});
$('#undoBtn').addEventListener('click', undo);
$('#redoBtn').addEventListener('click', redo);
function undo() {
  const l = store.undo?.();
  if (l) toast(`Скасовано: ${l}`, { action: 'Повторити', onAction: redo });
}
function redo() {
  const l = store.redo?.();
  if (l) toast(`Повторено: ${l}`, { action: 'Скасувати', onAction: undo });
}

$('#addBtn').addEventListener('click', async (e) => {
  const s = app.state();
  const cur = panel.current();
  const ctxSocial = cur?.kind === 'social' ? cur.id : cur?.kind === 'bm' ? M.bmOf(s, cur.id)?.homeSocialId : cur?.kind === 'rk' ? M.rkOf(s, cur.id)?.socialId : undefined;
  const ctxBm = cur?.kind === 'bm' ? cur.id : cur?.kind === 'rk' ? M.rkOf(s, cur.id)?.bmId : null;
  const none = !M.liveSocials(s).length;
  const v = await menu(e.currentTarget, [
    { label: 'Соц', icon: 'user', value: 'social', hint: 'профіль' },
    { label: 'БМ', icon: 'briefcase', value: 'bm', disabled: none, hint: none ? 'спершу соц' : '' },
    { label: 'РК', icon: 'megaphone', value: 'rk', disabled: none, hint: none ? 'спершу соц' : '' },
    '-',
    { label: 'Покупку партією…', icon: 'layers', value: 'batch', disabled: !s.rks.length && !s.bms.length },
  ], { label: 'Додати' });
  if (v === 'social') F.socialForm(app);
  if (v === 'bm') F.bmForm(app, null, ctxSocial ? { socialId: ctxSocial } : {});
  if (v === 'rk') F.rkForm(app, null, ctxSocial ? { socialId: ctxSocial, bmId: ctxBm ?? null } : {});
  if (v === 'batch') F.batchForm(app);
});

$('#moreBtn').addEventListener('click', async (e) => {
  const s = app.state();
  const v = await menu(e.currentTarget, [
    { label: 'Завантажити демо-дані', icon: 'sparkles', value: 'demo' },
    { label: 'Магазини…', icon: 'store', value: 'shops' },
    '-',
    { label: 'Експорт JSON', icon: 'download', value: 'export' },
    { label: 'Імпорт JSON…', icon: 'upload', value: 'import' },
    '-',
    { label: 'Очистити все…', icon: 'trash', value: 'reset', danger: true, disabled: !s.socials.length },
    { label: 'Про пісочницю', icon: 'help', value: 'about' },
  ], { label: 'Ще дії' });
  if (v === 'demo') loadDemo();
  if (v === 'shops') F.shopsDialog(app);
  if (v === 'export') exportJSON();
  if (v === 'import') $('#importFile').click();
  if (v === 'reset') A.resetAll(app);
  if (v === 'about') about();
});

async function loadDemo() {
  const s = app.state();
  if (s.socials.length) {
    const ok = await modal({
      title: 'Замінити дані демо-даними?',
      body: html`<p>Зараз у пісочниці ${count(s.socials.length, 'соц', 'соци', 'соців')} і ${count(s.rks.length, 'РК', 'РК', 'РК')}. Демо-дані їх замінять. Скасувати можна в тості.</p>`,
      actions: [
        { label: 'Скасувати', kind: 'ghost', value: false },
        { label: 'Спершу експорт', kind: 'secondary', value: 'export' },
        { label: 'Замінити', kind: 'primary', value: true },
      ],
    });
    if (ok === 'export') return exportJSON();
    if (!ok) return;
  }
  store.loadDemo();
  panel.close();
  app.done('Демо-дані завантажено');
}

function exportJSON() {
  const text = store.exportJSON();
  const blob = new Blob([text], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `soty-083-sandbox-${today()}.json`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  toast('Експорт збережено у файл');
}
$('#importFile').addEventListener('change', async (e) => {
  const f = e.target.files?.[0];
  e.target.value = '';
  if (!f) return;
  let text = '';
  try {
    text = await f.text();
    if (!text.trim()) throw new Error('Файл порожній.');
    try {
      JSON.parse(text);
    } catch {
      throw new Error('Це не JSON.');
    }
    store.importJSON(text);
  } catch (err) {
    toast(`Імпорт не вдався: ${err.message} Дані не змінено.`, { tone: 'error', ms: 9000 });
    return;
  }
  panel.close();
  app.done(`Імпортовано з «${f.name}»`);
});

function about() {
  modal({
    title: 'Пісочниця 083 · Соц → БМ → РК',
    body: html`<ul class="plain about">
      <li>${icon('info', 16)} Працює без сервера. Дані — лише в цьому браузері (localStorage).</li>
      <li>${icon('undo', 16)} ⌘Z / Ctrl+Z — скасувати, ⇧⌘Z / Ctrl+Y — повторити.</li>
      <li>${icon('map', 16)} На карті: клік — панель; затиснути й тягнути — перенести РК чи БМ.</li>
      <li>${icon('download', 16)} Експорт/імпорт JSON — щоб перенести дані в інший браузер.</li>
      <li class="muted">${real ? 'Модель — store.js.' : 'Модель — тимчасова ui/dev-store.js (store.js ще не підключено).'} ${mapMod ? '' : 'Карта (map.js) ще не підключена.'}</li>
    </ul>`,
  });
}

// ---------------------------------------------------------------- keyboard
document.addEventListener('keydown', (e) => {
  const inField = e.target.closest('input, textarea, select, [contenteditable]');
  const mod = e.metaKey || e.ctrlKey;
  if (mod && e.key.toLowerCase() === 'z' && !inField && !document.querySelector('.modal-back')) {
    e.preventDefault();
    e.shiftKey ? redo() : undo();
  } else if (mod && e.key.toLowerCase() === 'y' && !inField) {
    e.preventDefault();
    redo();
  } else if (e.key === '/' && !inField && !document.querySelector('.modal-back')) {
    e.preventDefault();
    $('#q').focus();
  } else if (e.key === 'Escape' && !document.querySelector('.modal-back, .menu') && panel.current()) {
    panel.close();
  }
});

// ---------------------------------------------------------------- analytics summary
$('#anSum').addEventListener('click', (e) => {
  const by = e.target.closest('[data-by]');
  if (by) {
    ui.by = by.dataset.by;
    saveUi();
    return renderAll();
  }
  const an = e.target.closest('[data-an]');
  if (an) return an.dataset.an === 'demo' ? loadDemo() : F.batchForm(app);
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
  if (ui.hl === i) {
    ui.hl = null;
    ui.hlIds = new Set();
  } else {
    ui.hl = i;
    ui.hlIds = new Set(rows[i]?.ids || []);
  }
  renderAll();
  for (const tr of $('#anSum').querySelectorAll('[data-row]')) if (Number(tr.dataset.row) === i) tr.focus();
}

// ---------------------------------------------------------------- map
function mountMap() {
  const host = $('#mapHost');
  if (!mapMod) {
    host.innerHTML = String(html`<div class="map-missing">${icon('map', 28)}<p>Карта підключиться, коли з'явиться <code>map.js</code>. Таблиця, панелі й аналітика вже працюють.</p><button type="button" class="btn btn-secondary" data-goto="table">${icon('table', 18)} Відкрити таблицю</button></div>`);
    host.querySelector('[data-goto]').addEventListener('click', () => {
      ui.view = 'table';
      saveUi();
      renderAll();
    });
    return;
  }
  const make = mapMod.createMap ?? mapMod.default;
  try {
    map = make({
      host,
      canvas: $('#cv'),
      store,
      onSelect: (k, id) => (k ? panel.open(k, id) : panel.close()),
      onDropRequest: dropRequest,
      onHover: () => {},
    });
  } catch (err) {
    console.error('[083] map failed', err);
    map = null;
  }
}
// Drop decisions the map hands back (contract: kind, id, to). Returns a promise
// of true (saved) / false (cancelled) so the map can settle the bubble.
async function dropRequest(req) {
  if (req.kind === 'rk') return A.moveRk(app, req.id, { socialId: req.to.socialId, bmId: req.to.bmId ?? null }, 'drag');
  if (req.kind === 'bm') return A.bmToSocial(app, req.id, req.to.socialId);
  return false;
}
function pushMapView() {
  if (!map) return;
  const s = app.state();
  map.setFilter?.({ match: (rk) => matches(rk), showGhosts: ui.ghosts, showArchive: ui.archive });
  if (ui.mode === 'an') map.setMode?.('analytics', { metric: AN.metricFor(s, ui.aq, periodRange()) });
  else map.setMode?.('state');
  map.highlight?.([...ui.hlIds]);
}

// ---------------------------------------------------------------- empty state
function renderEmpty(s) {
  const empty = !s.socials.length;
  $('#empty').hidden = !empty;
  $('#workspace').hidden = empty;
  document.body.classList.toggle('is-empty', empty);
  if (!empty) return;
  $('#empty').innerHTML = String(html`<div class="onboard">
    <div class="onboard-art" aria-hidden="true"><span class="ob ob-soc">${icon('user', 28)}</span><span class="ob-arrow">${icon('chevronRight', 20)}</span><span class="ob ob-bm">${icon('briefcase', 24)}</span><span class="ob-arrow">${icon('chevronRight', 20)}</span><span class="ob ob-rk">${icon('megaphone', 20)}</span></div>
    <h2>Почніть із соца</h2>
    <p class="muted">Соц — профіль. У ньому БМ, у БМ — РК. РК може лежати й прямо в соці. Пошарте БМ в інші соци — якщо один вилетить на селфі, зайдете через інший.</p>
    <ol class="onboard-steps"><li><b>Соц</b> — назва профілю.</li><li><b>БМ</b> — у соці; пошарте в інші соци.</li><li><b>РК</b> — у БМ або прямо в соці; стан, запуски, витрати, покупка.</li></ol>
    <div class="row row-center"><button type="button" class="btn btn-primary btn-lg" data-ob="social">${icon('plus', 20)} Створити перший соц</button><button type="button" class="btn btn-secondary btn-lg" data-ob="demo">${icon('sparkles', 20)} Завантажити демо-дані</button></div>
    <p class="small muted">Є файл експорту? <button type="button" class="link" data-ob="import">Імпорт JSON</button></p>
  </div>`);
}
$('#empty').addEventListener('click', (e) => {
  const b = e.target.closest('[data-ob]');
  if (!b) return;
  if (b.dataset.ob === 'social') F.socialForm(app);
  if (b.dataset.ob === 'demo') loadDemo();
  if (b.dataset.ob === 'import') $('#importFile').click();
});

// ---------------------------------------------------------------- render
function renderAll() {
  const s = app.state();
  renderToolbar();
  renderEmpty(s);
  if (s.socials.length) {
    if (ui.view === 'table') table.render();
    if (ui.mode === 'an') AN.renderSummary($('#anSum'), app, { q: ui.aq, by: ui.by, hl: ui.hl });
    pushMapView();
    renderStats(s);
  }
  panel.render();
}
function renderStats(s) {
  const live = s.rks.filter((r) => !r.archived);
  const c = M.counts(s, live);
  const noRes = s.bms.filter((b) => !b.archived && M.accessOf(s, b.id).length < 2).length;
  $('#stats').innerHTML = String(html`<span>${count(M.liveSocials(s).length, 'соц', 'соци', 'соців')}</span><span>${count(s.bms.filter((b) => !b.archived).length, 'БМ', 'БМ', 'БМ')}</span><span>${count(c.total, 'РК', 'РК', 'РК')}</span>${c.on ? html`<span class="text-success">${c.on} запущено</span>` : ''}${c.off ? html`<span class="text-error">${c.off} вимкнено</span>` : ''}${c.conflict ? html`<span class="text-warning">${icon('alert', 14)} ${c.conflict} з розбіжністю</span>` : ''}${noRes ? html`<span class="text-warning" title="БМ без резервного соца">${icon('key', 14)} ${noRes} без резерву</span>` : ''}`);
}

store.subscribe((ch) => {
  if (ch?.type === 'save-error') {
    toast('Не вдалось зберегти в браузері. Зробіть експорт, щоб не втратити зміни.', { tone: 'error', action: 'Експорт', onAction: exportJSON, ms: 12000 });
    return;
  }
  renderAll();
});

// Another tab changed the data (S0.8): offer a reload instead of silently
// overwriting it on the next change here.
window.addEventListener('storage', (e) => {
  if (!e.key || e.key === UI_KEY || e.key.startsWith('soty-083-table')) return;
  if (!e.key.startsWith('soty-083')) return;
  const bar = $('#staleBar');
  bar.hidden = false;
});
$('#staleBar').addEventListener('click', (e) => {
  if (e.target.closest('[data-reload]')) location.reload();
  if (e.target.closest('[data-dismiss]')) $('#staleBar').hidden = true;
});

matchMedia('(max-width: 700px)').addEventListener('change', () => renderAll());
mountMap();
renderAll();
document.body.classList.add('is-ready');
if (!real) console.info('[083] store.js не знайдено — працює тимчасова ui/dev-store.js');
void raw;
void isPhone;
