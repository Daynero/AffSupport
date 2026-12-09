// Sandbox shell for 083 «Соц → БМ → РК». Wires store.js and map.js (bm-core),
// analytics.js (bm-plan), the panel, the table and the analytics summary.
// Owns the toolbar, filters, period, view and mode, undo shortcuts, toasts for
// store errors, empty states, the map tooltip and breadcrumbs, and the
// cross-tab notice. UI preferences live under their own localStorage key.

import { $, html, count, debounce, isoDate, DAY, today } from './ui/dom.js';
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
const app = {
  store,
  state: () => store.getState(),
  select(kind, id) {
    panel.open(kind, id);
    map?.select({ kind, id });
  },
  closePanel: () => panel.close(),
  onPanelClose: () => map?.select(null),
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
      fn();
    } catch (e) {
      if (e?.name !== 'StoreError') throw e;
      app.fail(e, retry ?? (e.retryable ? () => app.act(fn, text, null, action) : null));
      return false;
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
  $('#qs').innerHTML = AN.questions()
    .map((q) => `<button type="button" role="radio" aria-checked="${q.k === ui.aq}" data-q="${q.k}" title="${q.title.replace(/"/g, '&quot;')}"><span class="qn">${q.n}</span>${q.t}</button>`)
    .join('');
}
function setPressed(sel, key, val) {
  for (const b of $(sel).querySelectorAll('button')) b.setAttribute('aria-checked', String(b.dataset[key] === val));
}
const onSeg = (sel, fn) =>
  $(sel).addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    fn(b.dataset);
    saveUi();
    renderAll();
  });
onSeg('#viewSeg', (d) => {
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
      { label: 'Соц', icon: 'user', value: 'social', hint: 'профіль' },
      { label: 'БМ', icon: 'briefcase', value: 'bm', disabled: none, hint: none ? 'спершу соц' : '' },
      { label: 'РК', icon: 'megaphone', value: 'rk', disabled: none, hint: none ? 'спершу соц' : '' },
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
      { label: 'Еталонний набір', icon: 'check', value: 'reference', hint: 'для перевірки A1–A8' },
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
  panel.close();
  store.loadDemo(kind);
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
  exportDialog(text, FRAMED ? 'Тут браузер не дає завантажити файл. Скопіюйте JSON і збережіть у будь-якому текстовому файлі — або вставте одразу в «Імпорт JSON» в іншому браузері.' : 'Файл не вдалось завантажити. Скопіюйте JSON нижче.');
}

/** Clipboard from the click handler; a frame without clipboard rights falls
 * back to a selected textarea and execCommand. */
async function copyText(text) {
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

async function copyJSON() {
  const text = store.exportJSON();
  if (await copyText(text)) return toast(`JSON скопійовано (${sizeOf(text)}). Вставте його в «Імпорт JSON».`);
  exportDialog(text, 'Браузер не дав скопіювати автоматично. Виділіть текст нижче й скопіюйте (⌘C / Ctrl+C).');
}

function exportDialog(text, note) {
  return modal({
    title: 'Експорт JSON',
    sub: sizeOf(text),
    wide: true,
    body: html`<p class="muted">${note}</p><textarea class="input mono json-box" readonly rows="12" spellcheck="false" aria-label="Дані пісочниці в JSON">${text}</textarea>`,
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
  panel.close();
  const c = res?.counts ?? {};
  app.done(`Імпортовано з ${from}: ${count(c.socials ?? 0, 'соц', 'соци', 'соців')}, ${count(c.bms ?? 0, 'БМ', 'БМ', 'БМ')}, ${count(c.rks ?? 0, 'РК', 'РК', 'РК')}`);
}
const importFailText = (err) => `${err.message}${err?.details?.length ? ` ${err.details.slice(0, 3).join('; ')}${err.details.length > 3 ? '…' : ''}` : ''} Дані не змінено.`;

// a file picked from the import dialog closes it on success
let closeImportDialog = null;
async function importDialog() {
  const res = await modal({
    title: 'Імпорт JSON',
    wide: true,
    form: true,
    body: html`<p class="muted">Дані з експорту цієї пісочниці. Імпорт замінить усе, що зараз тут; скасувати можна в тості.</p>
      <p><button type="button" class="btn btn-secondary" data-file>${icon('upload', 18)} Вибрати файл…</button></p>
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
    title: 'Пісочниця 083 · Соц → БМ → РК',
    body: html`<ul class="plain about">
      <li>${icon('info', 16)} Дані — лише в цьому браузері (localStorage), сервер нічого не зберігає. Відкривати через <code>python3 -m http.server</code>, не як файл.</li>
      <li>${icon('undo', 16)} ⌘Z / Ctrl+Z — скасувати, ⇧⌘Z / Ctrl+Y — повторити. «/» — пошук.</li>
      <li>${icon('map', 16)} На карті: клік — панель; затиснути й тягнути — перенести РК чи БМ; подвійний клік — наблизити.</li>
      <li>${icon('download', 16)} Експорт/імпорт JSON — щоб перенести дані в інший браузер.</li>
      ${mapMod ? '' : html`<li class="muted">Карта (map.js) ще не підключена.</li>`}
      ${AN.ready() ? '' : html`<li class="muted">Аналітика (analytics.js) ще не підключена.</li>`}
    </ul>`,
  });
}

// ---------------------------------------------------------------- keyboard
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
    host.innerHTML = String(html`<div class="map-missing">${icon('map', 28)}<p>Карта підключиться, коли з'явиться <code>map.js</code>. Таблиця, панелі й аналітика вже працюють.</p><button type="button" class="btn btn-secondary" data-goto="table">${icon('table', 18)} Відкрити таблицю</button></div>`);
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
  map.on('dropRequest', async (req) => {
    hideTip();
    const ok = req.kind === 'rk' ? await A.moveRk(app, req.id, { socialId: req.to.socialId, bmId: req.to.bmId ?? null }, req.via) : await A.bmToSocial(app, req.id, req.to.socialId, req.via);
    if (!ok) map.revert(req.id);
  });
  map.on('error', ({ error, retry }) => app.fail(error, error?.retryable ? retry : null));
  map.on('path', renderCrumbs);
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
    body = html`<b class="mono">${r.name}</b><span>${M.STATE_LABEL[st]}${r.mark === 'disabled' && r.markReason ? ` · ${M.reasonLabel(r.markReason)}` : ''}${M.sel.hasConflict(s, r) ? ' · має запуск!' : ''}</span>${runs.length ? html`<br><span class="muted">${runs.map((u) => u.text).join('; ')}</span>` : ''}${bal != null ? html`<br><span class="muted">Баланс ${M.money(bal)}</span>` : ''}`;
  } else if (target.kind === 'bm') {
    const b = M.sel.bm(s, target.id);
    if (!b) return hideTip();
    const c = M.sel.bmSummary(s, b.id);
    const n = M.sel.accessOf(s, b.id).filter((a) => !a.display && !a.archived).length;
    body = html`<b>${b.name}</b><span>${count(c.total, 'РК', 'РК', 'РК')}${c.running ? ` · ${c.running} запущено` : ''}</span><br><span class="muted">${n ? `доступ ще в ${count(n, 'соці', 'соцах', 'соцах')}` : 'без резервного соца'}</span>`;
  } else if (target.kind === 'ghost') {
    const b = M.sel.bm(s, target.bmId);
    if (!b) return hideTip();
    body = html`<b>${icon('key', 14)} ${b.name}</b><span class="muted">Резервний доступ. БМ показано в ${M.sel.social(s, b.displaySocialId)?.name}.</span>`;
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

function renderCrumbs(path) {
  const nav = $('#mapCrumbs');
  if (!path?.length) {
    nav.hidden = true;
    nav.innerHTML = '';
    return;
  }
  nav.hidden = false;
  nav.innerHTML = String(html`<button type="button" data-zoom="">${icon('map', 14)} Усі соци</button>${path.map(
    (p, i) => html`<span class="muted" aria-hidden="true">›</span><button type="button" data-zoom="${p.kind}:${p.id}" ${i === path.length - 1 ? html`aria-current="location"` : ''}>${p.name}</button>`,
  )}`);
}
$('#mapCrumbs').addEventListener('click', (e) => {
  const b = e.target.closest('[data-zoom]');
  if (!b || !map) return;
  const [kind, id] = b.dataset.zoom.split(':');
  map.zoomTo(kind ? { kind, id } : null);
});

function pushMapView() {
  if (!map) return;
  map.setFilter({ match: (rk) => matches(rk), showGhosts: ui.ghosts, showArchive: ui.archive });
  const metric = ui.mode === 'an' ? AN.metricFor(anRes) : null;
  if (metric) map.setMode('analytics', { metric, group: AN.groupFor(app.state(), ui.aq, app.period()) });
  else map.setMode('state');
  map.highlight(ui.hlIds.size ? [...ui.hlIds] : null);
}

// ---------------------------------------------------------------- empty state
function renderEmpty(s) {
  const empty = M.sel.isEmpty(s);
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
  $('#stats').innerHTML = String(html`<span>${count(M.sel.socials(s).length, 'соц', 'соци', 'соців')}</span><span>${count(bms, 'БМ', 'БМ', 'БМ')}</span><span>${count(t.rks, 'РК', 'РК', 'РК')}</span>${t.running ? html`<span class="text-success">${t.running} запущено</span>` : ''}${t.disabled ? html`<span class="text-error">${t.disabled} вимкнено</span>` : ''}${t.conflict ? html`<span class="text-warning">${icon('alert', 14)} ${t.conflict} з розбіжністю</span>` : ''}${t.noRes ? html`<span class="text-warning" title="БМ без резервного соца">${icon('key', 14)} ${t.noRes} без резерву</span>` : ''}`);
}

store.subscribe((ch) => {
  if (ch.type === 'persist') {
    if (!ch.ok) toast('Не вдалось зберегти в браузері. Зробіть експорт, щоб не втратити зміни.', { tone: 'error', action: 'Експорт', onAction: exportJSON, ms: 12000 });
    return;
  }
  if (ch.type === 'external') {
    // the store names the writing page when it is another one (CONTRACT v1.3)
    $('#staleBar span').textContent = `${ch.label || 'Дані змінено в іншій вкладці'} — показано новий стан. Скасування з цієї вкладки очищено.`;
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
renderAll();
document.body.classList.add('is-ready');
