// store.js — the sandbox model for 083 «Соц → БМ → РК».
// One source of truth: actions, undo, localStorage, JSON import/export, demo data.
// The API is described in CONTRACT.md; keep the two in step.

export const SCHEMA = 1;
export const FORMAT = 'soty-083-sandbox';
const STORAGE_KEY = 'soty.083.sandbox';
const UNDO_DEPTH = 100;
const NAME_MAX = 120; // BM, shop, account type
const SOCIAL_NAME_MAX = 40; // product: team_accounts.name, task labels point at it
const RK_NAME_MAX = 64; // product: agent_id
const BM_ID_MAX = 64; // a BM is known by its ID (owner, 09.12); the name is optional

export const MARKS = Object.freeze(['disabled', 'inactive']);
export const MARK_REASONS = Object.freeze({ ban: 'бан', restricted: 'обмеження', stopped: 'зупинено вручну', other: 'інше' });
export const RK_STATES = Object.freeze({ running: 'Запущений', free: 'Вільний', disabled: 'Вимкнений', inactive: 'Неактивний', archived: 'В архіві' });
export const RUN_MARKERS = Object.freeze(['red', 'orange', 'yellow', 'green', 'blue', 'purple', 'grey']);
const MARK_NAMES = { null: 'Без позначки', disabled: 'Вимкнений', inactive: 'Неактивний' };

const TABLES = ['socials', 'bms', 'bmAccess', 'rks', 'runs', 'finance', 'purchases', 'shops', 'accountTypes', 'markEvents', 'structureEvents'];
const KIND_TABLE = { social: 'socials', bm: 'bms', rk: 'rks' };
const keyOf = (table, r) => (table === 'bmAccess' ? r.bmId + '|' + r.socialId : r.id);

/* ------------------------------------------------------------------ errors */

const MESSAGES = {
  NAME_REQUIRED: 'Вкажіть назву.',
  NAME_TOO_LONG: `Назва задовга.`,
  NAME_INVALID: 'Назва містить недозволені символи.',
  NAME_TAKEN: 'Така назва вже є.',
  NOT_FOUND: 'Запис не знайдено. Можливо, його вже видалено.',
  ARCHIVED: 'Запис в архіві. Спершу відновіть його.',
  BM_ID_REQUIRED: 'Вкажіть ID БМ.',
  BM_ID_INVALID: 'ID БМ — без пробілів, до 64 символів.',
  BM_ID_TAKEN: 'БМ з таким ID уже є.',
  BM_SOCIAL_MISMATCH: 'Цей БМ в іншому соці.',
  SAME_SOCIAL: 'Цей соц уже має доступ до БМ.',
  ACCESS_MISSING: 'У цього соца немає доступу до БМ. Спершу додайте резервний доступ.',
  DISPLAY_ACCESS: 'Це основний соц БМ. Спершу зробіть основним інший соц.',
  LAST_ACCESS: 'Це останній соц із доступом. БМ має бути хоча б в одному соці.',
  AGENT_ID_TAKEN: 'У цьому соці вже є РК з таким ID.',
  SOCIAL_NOT_EMPTY: 'У соці є БМ або РК. Краще архівувати соц.',
  SHOP_IN_USE: 'Магазин записано в покупках. Спершу змініть магазин у них.',
  TYPE_IN_USE: 'Тип записано в покупках. Спершу змініть тип у них.',
  BATCH_TOO_SMALL: 'Партія — це щонайменше два елементи.',
  INVALID_AMOUNT: 'Сума має бути числом, не меншим за нуль.',
  INVALID_CURRENCY: 'Валюта — три латинські літери, наприклад USD.',
  INVALID_URL: 'Посилання має починатися з http:// або https://.',
  INVALID_DATE: 'Дата некоректна або в майбутньому.',
  INVALID_WARRANTY: 'Гарантія — ціле число днів, не менше нуля.',
  INVALID_VALUE: 'Некоректне значення.',
  IMPORT_EMPTY: 'Файл порожній.',
  IMPORT_NOT_JSON: 'Це не JSON. Оберіть файл, збережений кнопкою «Експорт».',
  IMPORT_WRONG_FORMAT: 'Це не файл пісочниці «Соц → БМ → РК».',
  IMPORT_FUTURE_SCHEMA: 'Файл зроблено новішою версією пісочниці. Оновіть сторінку й спробуйте ще раз.',
  IMPORT_INVALID: 'У файлі є помилки. Дані не змінено.',
  SAVE_FAILED: 'Не вдалось зберегти. Спробуйте ще раз.',
};

export class StoreError extends Error {
  constructor(code, message, { details, retryable = false } = {}) {
    super(message || MESSAGES[code] || code);
    this.name = 'StoreError';
    this.code = code;
    this.details = details;
    this.retryable = retryable;
  }
}
const fail = (code, message, extra) => {
  throw new StoreError(code, message, extra);
};

/* ------------------------------------------------------------- small utils */

const pad = (n) => String(n).padStart(2, '0');
export const localDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const isDate = (v) => {
  if (typeof v !== 'string') return false;
  const m = DATE_RE.exec(v);
  if (!m) return false;
  const d = new Date(+m[1], +m[2] - 1, +m[3]);
  return d.getFullYear() === +m[1] && d.getMonth() === +m[2] - 1 && d.getDate() === +m[3];
};
const isIso = (v) => typeof v === 'string' && v.length >= 10 && !Number.isNaN(Date.parse(v));
const clen = (s) => [...s].length;
const given = (o, k) => o != null && o[k] !== undefined;
function allowOnly(obj, keys) {
  if (obj == null) return;
  for (const k of Object.keys(obj)) if (k !== 'via' && !keys.includes(k)) fail('INVALID_VALUE', `Невідоме поле «${k}».`);
}
const normName = (s) => String(s ?? '').trim().replace(/\s+/g, ' ');
const foldName = (s) => normName(s).toLocaleLowerCase('uk');
let idSeq = 0;
const newId = (prefix) => `${prefix}_${Date.now().toString(36)}${(idSeq++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
}

function checkName(v, max = NAME_MAX) {
  const n = normName(v);
  if (!n) fail('NAME_REQUIRED');
  if (clen(n) > max) fail('NAME_TOO_LONG', `Назва довша за ${max} символів.`);
  return n;
}
function checkSocialName(v) {
  const n = checkName(v, SOCIAL_NAME_MAX);
  if (/[\[\]]/.test(n)) fail('NAME_INVALID', 'Назва соца не може містити «[» чи «]».');
  return n;
}
function checkRkName(v) {
  const n = String(v ?? '').trim();
  if (!n) fail('NAME_REQUIRED', 'Вкажіть ID кабінету.');
  if (/\s/.test(n)) fail('NAME_INVALID', 'ID кабінету — без пробілів.');
  if (clen(n) > RK_NAME_MAX) fail('NAME_TOO_LONG', `ID кабінету довший за ${RK_NAME_MAX} символи.`);
  return n;
}
function checkBmId(v) {
  const n = String(v ?? '').trim();
  if (!n) fail('BM_ID_REQUIRED');
  if (/\s/.test(n)) fail('BM_ID_INVALID', 'ID БМ — без пробілів.');
  if (clen(n) > BM_ID_MAX) fail('BM_ID_INVALID', `ID БМ довший за ${BM_ID_MAX} символи.`);
  return n;
}
const isBmId = (v) => typeof v === 'string' && v !== '' && !/\s/.test(v) && clen(v) <= BM_ID_MAX;
const foldId = (v) => String(v ?? '').toLocaleLowerCase('uk');
function checkBmName(v) {
  const n = normName(v);
  if (clen(n) > NAME_MAX) fail('NAME_TOO_LONG', `Назва довша за ${NAME_MAX} символів.`);
  return n;
}
// The longest value each field takes, in characters (code points). Exported
// for the forms: a field's maxlength and the store's refusal are one number.
export const LIMITS = Object.freeze({
  name: NAME_MAX, // a BM's, a shop's, an account type's name
  socialName: SOCIAL_NAME_MAX,
  rkName: RK_NAME_MAX, // an RK's ID
  bmId: BM_ID_MAX,
  note: 1000,
  externalId: 200,
  tag: 60,
  markText: 300,
  runText: 300,
  order: 300,
  sellerNote: 20000,
  site: 300,
  warrantyDays: 3650,
});
function checkText(v, max = LIMITS.note, label = 'Нотатка') {
  const t = String(v ?? '').trim();
  if (clen(t) > max) fail('INVALID_VALUE', `${label}: не довше за ${max} символів.`);
  return t;
}
const checkTags = (tags) => (tags || []).map((t) => checkText(t, LIMITS.tag, 'Мітка')).filter(Boolean);
function checkCents(v, code = 'INVALID_AMOUNT') {
  if (!Number.isInteger(v) || v < 0) fail(code);
  return v;
}

/* ----------------------------------------------------------------- the draft */
// A draft copies a table only when the action first writes to it. Records are
// replaced, never mutated, so every earlier snapshot stays intact for undo.

class Draft {
  constructor(base, now, actor, via, stamp) {
    this.base = base;
    this.stamp = stamp;
    this.maps = {};
    this.snap = null;
    this.dirty = false;
    this.now = now;
    this.today = localDate(now);
    this.actor = actor;
    this.via = via ?? null;
    this.label = '';
    this.touched = { socials: new Set(), bms: new Set(), rks: new Set() };
  }
  // Each read gives a later moment than the last one (+1 ms at most), so
  // history keeps its order even when the clock does not move.
  get nowIso() {
    return this.stamp(this.now);
  }
  map(t) {
    let m = this.maps[t];
    if (!m) {
      m = new Map();
      for (const r of this.base[t]) m.set(keyOf(t, r), r);
      this.maps[t] = m;
    }
    return m;
  }
  get(t, key) {
    return this.maps[t] ? this.maps[t].get(key) : ix(this.base).byKey[t].get(key);
  }
  all(t) {
    return this.maps[t] ? [...this.maps[t].values()] : this.base[t];
  }
  put(t, rec) {
    this.map(t).set(keyOf(t, rec), deepFreeze(rec));
    this.dirty = true;
    this.snap = null;
    return rec;
  }
  patch(t, key, patch) {
    const old = this.get(t, key);
    if (!old) fail('NOT_FOUND');
    return this.put(t, { ...old, ...patch });
  }
  del(t, key) {
    if (this.map(t).delete(key)) {
      this.dirty = true;
      this.snap = null;
    }
  }
  delWhere(t, pred) {
    for (const r of this.all(t)) if (pred(r)) this.del(t, keyOf(t, r));
  }
  touch(kind, ...ids) {
    const set = this.touched[kind];
    for (const id of ids) if (id) set.add(id);
  }
  // Current state as a plain snapshot, so selectors can read mid-action.
  state() {
    if (!this.snap) {
      const s = { schema: SCHEMA };
      for (const t of TABLES) s[t] = this.maps[t] ? [...this.maps[t].values()] : this.base[t];
      this.snap = s;
    }
    return this.snap;
  }
  commit() {
    const s = { schema: SCHEMA };
    for (const t of TABLES) s[t] = this.maps[t] ? Object.freeze([...this.maps[t].values()]) : this.base[t];
    return Object.freeze(s);
  }
  event(kind, fields) {
    return this.put('structureEvents', { id: newId('ev'), kind, at: this.nowIso, by: this.actor, via: this.via, ...fields });
  }
  touchedOut() {
    return { socials: [...this.touched.socials], bms: [...this.touched.bms], rks: [...this.touched.rks] };
  }
}

/* --------------------------------------------------------------- selectors */

const ixCache = new WeakMap();
const byRank = (a, b) => a.sortRank - b.sortRank || (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0);
const push = (map, k, v) => {
  const a = map.get(k);
  if (a) a.push(v);
  else map.set(k, [v]);
};
const placeKey = (socialId, bmId) => socialId + '|' + (bmId || '');

function ix(s) {
  let x = ixCache.get(s);
  if (x) return x;
  x = { byKey: {}, bmsBySocial: new Map(), rksByPlace: new Map(), rksBySocial: new Map(), accessByBm: new Map(), accessBySocial: new Map(), runsByRk: new Map(), finByRk: new Map(), purchaseByItem: new Map(), marksByRk: new Map() };
  for (const t of TABLES) {
    const m = new Map();
    for (const r of s[t]) m.set(keyOf(t, r), r);
    x.byKey[t] = m;
  }
  for (const b of s.bms) push(x.bmsBySocial, b.displaySocialId, b);
  for (const r of s.rks) {
    push(x.rksByPlace, placeKey(r.socialId, r.bmId), r);
    push(x.rksBySocial, r.socialId, r);
  }
  for (const a of s.bmAccess) {
    push(x.accessByBm, a.bmId, a);
    push(x.accessBySocial, a.socialId, a);
  }
  for (const r of s.runs) push(x.runsByRk, r.rkId, r);
  for (const f of s.finance) push(x.finByRk, f.rkId, f);
  for (const p of s.purchases) for (const it of p.items) x.purchaseByItem.set(it.kind + ':' + it.id, p);
  for (const e of s.markEvents) push(x.marksByRk, e.rkId, e);
  for (const a of x.bmsBySocial.values()) a.sort(byRank);
  for (const a of x.rksByPlace.values()) a.sort(byRank);
  for (const a of x.runsByRk.values()) a.sort((p, q) => (p.startedAt < q.startedAt ? 1 : -1));
  for (const a of x.finByRk.values()) a.sort((p, q) => (p.date < q.date ? -1 : p.date > q.date ? 1 : 0));
  x.short = new Map();
  for (const list of x.rksBySocial.values()) assignShort(list, (r) => r.name, x.short);
  for (const list of x.bmsBySocial.values()) assignShort(list.filter((b) => !b.name), (b) => b.externalId, x.short);
  lastShort = x.short;
  ixCache.set(s, x);
  return x;
}

// Short form of a long numeric ID for the map, the table and toasts: its last
// three digits — people say «the social's name and three digits». Two IDs of
// one social that end alike get a digit more, until they differ.
const ID_RE = /^(?:act_)?(\d{8,})$/;
const SHORT_DIGITS = 3;
let lastShort = null; // of the state indexed last, for callers that have no state at hand
function shortId(v, n = SHORT_DIGITS) {
  const m = ID_RE.exec(v ?? '');
  return m ? (m[1].length <= n ? m[1] : '…' + m[1].slice(-n)) : v ?? '';
}
function assignShort(rows, idOf, out) {
  let rest = [];
  for (const r of rows) {
    const d = ID_RE.exec(idOf(r) ?? '')?.[1];
    if (d) rest.push([r, d]);
  }
  for (let n = SHORT_DIGITS; rest.length; n++) {
    const by = new Map();
    for (const e of rest) push(by, e[1].slice(-n), e);
    rest = [];
    for (const g of by.values()) {
      for (const e of g) {
        if (g.length === 1 || e[1].length <= n) out.set(e[0].id, shortId(e[1], n));
        else rest.push(e);
      }
    }
  }
}
// The short form in state `s`; without a state, in the one indexed last. A
// row that is not in that state (renamed since, or not saved yet) gets the plain form.
function shortOf(row, id, s) {
  const v = row?.id ? (s && Array.isArray(s.rks) ? ix(s).short : lastShort)?.get(row.id) : null;
  if (!v) return shortId(id);
  const tail = v.startsWith('…') ? v.slice(1) : v;
  return String(id ?? '').endsWith(tail) ? v : shortId(id);
}

const EMPTY = Object.freeze([]);

function socialArchived(s, socialId) {
  const soc = ix(s).byKey.socials.get(socialId);
  return !soc || !!soc.archivedAt;
}

function stateOf(s, rk) {
  if (rk.archivedAt || socialArchived(s, rk.socialId)) return 'archived';
  if (rk.mark === 'disabled') return 'disabled';
  if (rk.mark === 'inactive') return 'inactive';
  return isRunning(s, rk) ? 'running' : 'free';
}
function isRunning(s, rk) {
  if (rk.busy) return true;
  const runs = ix(s).runsByRk.get(rk.id);
  return !!runs && runs.some((r) => r.active);
}
const hasConflict = (s, rk) => rk.mark === 'disabled' && !rk.archivedAt && !socialArchived(s, rk.socialId) && isRunning(s, rk);

function rksIn(s, { socialId, bmId = null }, { archived = false } = {}) {
  const list = ix(s).rksByPlace.get(placeKey(socialId, bmId)) || EMPTY;
  return archived ? list : list.filter((r) => !r.archivedAt);
}
function allRksOfSocial(s, socialId, { archived = false } = {}) {
  const out = [...rksIn(s, { socialId, bmId: null }, { archived })];
  for (const b of bmsIn(s, socialId)) out.push(...rksIn(s, { socialId, bmId: b.id }, { archived }));
  return out;
}
const bmsIn = (s, socialId) => ix(s).bmsBySocial.get(socialId) || EMPTY;

function summarize(s, rks) {
  const o = { total: 0, running: 0, disabled: 0, inactive: 0, free: 0, conflict: 0, archived: 0 };
  for (const r of rks) {
    const st = stateOf(s, r);
    if (st === 'archived') {
      o.archived++;
      continue;
    }
    o.total++;
    o[st]++;
    if (hasConflict(s, r)) o.conflict++;
  }
  return o;
}

function accessOf(s, bmId) {
  const x = ix(s);
  const bm = x.byKey.bms.get(bmId);
  if (!bm) return [];
  return (x.accessByBm.get(bmId) || EMPTY)
    .map((a) => {
      const soc = x.byKey.socials.get(a.socialId);
      return { socialId: a.socialId, addedAt: a.addedAt, addedBy: a.addedBy, display: a.socialId === bm.displaySocialId, selfie: soc?.accessState === 'selfie', archived: !!soc?.archivedAt };
    })
    .sort((p, q) => (p.display ? -1 : q.display ? 1 : 0) || (p.addedAt < q.addedAt ? -1 : 1));
}
const hasReserve = (s, bmId) => accessOf(s, bmId).filter((a) => !a.archived).length >= 2;

function reachOf(s, bmId) {
  const acc = accessOf(s, bmId);
  const home = acc.find((a) => a.display);
  if (home && !home.selfie && !home.archived) return { status: 'ok', viaSocialId: home.socialId };
  const via = acc.find((a) => !a.display && !a.selfie && !a.archived);
  return via ? { status: 'via', viaSocialId: via.socialId } : { status: 'none', viaSocialId: null };
}

function archivePlan(s, socialId, overrides = {}) {
  const x = ix(s);
  const moves = [];
  const archiveBmIds = [];
  for (const b of bmsIn(s, socialId)) {
    const options = accessOf(s, b.id)
      .filter((a) => a.socialId !== socialId && !a.archived)
      .sort((p, q) => (p.selfie === q.selfie ? 0 : p.selfie ? 1 : -1))
      .map((a) => a.socialId);
    if (options.length) {
      const want = overrides[b.id];
      moves.push({ bmId: b.id, toSocialId: options.includes(want) ? want : options[0], options });
    } else archiveBmIds.push(b.id);
  }
  const archiveRks = [...rksIn(s, { socialId, bmId: null })];
  for (const id of archiveBmIds) archiveRks.push(...rksIn(s, { socialId, bmId: id }));
  const runningRkIds = archiveRks.filter((r) => isRunning(s, r)).map((r) => r.id);
  const lostAccessBmIds = (x.accessBySocial.get(socialId) || EMPTY).map((a) => a.bmId).filter((id) => x.byKey.bms.get(id)?.displaySocialId !== socialId);
  return {
    moves,
    archiveBmIds,
    archiveRkIds: archiveRks.map((r) => r.id),
    runningRkIds,
    lostAccessBmIds,
    counts: { bms: archiveBmIds.length, rks: archiveRks.length, running: runningRkIds.length },
  };
}

function financeOf(s, rkId, { from, to, metric } = {}) {
  return (ix(s).finByRk.get(rkId) || EMPTY).filter((f) => (!metric || f.metric === metric) && (!from || f.date >= from) && (!to || f.date <= to));
}
// The balance known on a day: the last record on it or before. A record
// without a sum says «not known from this day on» (the balance was cleared):
// then nothing is known, however much was written before.
function balanceOf(s, rkId, onDate) {
  const list = financeOf(s, rkId, { metric: 'balance', to: onDate });
  return list.length ? list[list.length - 1].amountCents : null;
}
function sumFinance(s, rkId, metric, range = {}) {
  const list = financeOf(s, rkId, { ...range, metric }).filter((f) => f.amountCents != null);
  return list.length ? list.reduce((a, f) => a + f.amountCents, 0) : null;
}
const purchaseOf = (s, kind, id) => ix(s).purchaseByItem.get(kind + ':' + id) || null;
function shareCents(priceCents, size, index) {
  if (priceCents == null) return null;
  const base = Math.floor(priceCents / size);
  return base + (index < priceCents % size ? 1 : 0);
}
// The extra cents go to the first items ordered by (kind, id), kind social < bm < rk:
// the product's item table has no order of its own.
const KIND_ORDER = { social: 0, bm: 1, rk: 2 };
const itemOrder = (a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
function purchaseShare(s, kind, id) {
  const p = purchaseOf(s, kind, id);
  if (!p) return null;
  const index = [...p.items].sort(itemOrder).findIndex((it) => it.kind === kind && it.id === id);
  return { purchase: p, shareCents: shareCents(p.priceCents, p.items.length, index), index, size: p.items.length };
}

function nameTaken(list, name, exceptId) {
  const f = foldName(name);
  return list.some((r) => r.id !== exceptId && foldName(r.name) === f);
}
const bmNameTaken = (s, socialId, name, exceptId) => nameTaken(bmsIn(s, socialId), name, exceptId);
const rkNameTaken = (s, socialId, name, exceptId) => nameTaken(ix(s).rksBySocial.get(socialId) || EMPTY, name, exceptId);
const socialNameTaken = (s, name, exceptId) => nameTaken(s.socials, name, exceptId);
const rkShort = (rk, s) => shortOf(rk, rk.name, s);
// A BM is known by its ID; a name, when given, is what people read instead.
const bmLabel = (b) => (b ? b.name || b.externalId : '');
const bmShort = (b, s) => (b ? b.name || shortOf(b, b.externalId, s) : '');
// «БМ …721», «БМ Альфа»; a name that already says БМ stays as it is.
const titled = (t) => (/^(бм|bm)(?!\p{L})/iu.test(t) ? t : `БМ ${t}`);
const bmTitle = (b, s) => titled(bmShort(b, s));

// Life and warranty of an RK, as the panel words them. Life: from its own
// purchase date, else from its creation (`approx`); to the first «disabled ·
// ban», else to the archive, else to today. Warranty: of its own purchase,
// the boundary day included.
const DAY_MS = 86400000;
const dayOf = (iso) => (iso ? String(iso).slice(0, 10) : null);
const localDay = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / DAY_MS);
function firstBanOn(s, rkId) {
  let best = null;
  for (const e of ix(s).marksByRk.get(rkId) || EMPTY) if (e.to === 'disabled' && e.reason === 'ban' && (!best || e.at < best)) best = e.at;
  return dayOf(best);
}
function lifeOf(s, rkId, today = localDay()) {
  const rk = ix(s).byKey.rks.get(rkId);
  if (!rk) return null;
  const p = purchaseOf(s, 'rk', rkId);
  const start = p?.purchasedOn || dayOf(rk.createdAt);
  const ban = firstBanOn(s, rkId);
  const end = ban || dayOf(rk.archivedAt) || today;
  return { start, end, days: Math.max(0, daysBetween(start, end)), banned: !!ban, approx: !p?.purchasedOn };
}
function warrantyOf(s, rkId, today = localDay()) {
  const sh = purchaseShare(s, 'rk', rkId);
  const p = sh?.purchase;
  if (!p || p.warrantyDays == null || !p.purchasedOn) return null;
  const ban = firstBanOn(s, rkId);
  const banDay = ban ? daysBetween(p.purchasedOn, ban) : null;
  return { days: p.warrantyDays, left: p.warrantyDays - daysBetween(p.purchasedOn, today), banDay, claim: banDay != null && banDay <= p.warrantyDays, purchase: p, shareCents: sh.shareCents };
}
// How a purchase is named to a person: by its shop and type, else by its
// day; never by its internal id.
function purchaseSay(p, shopName, typeName) {
  const what = [shopName, typeName].filter(Boolean).join(' · ');
  if (what) return `Покупка «${what}»`;
  const d = /^(\d{4})-(\d{2})-(\d{2})/.exec(p?.purchasedOn ?? '');
  return d ? `Покупка від ${d[3]}.${d[2]}.${d[1]}` : 'Покупка без магазину';
}
const bmIdTaken = (s, v, exceptId) => {
  const f = foldId(String(v ?? '').trim());
  return s.bms.some((b) => b.id !== exceptId && foldId(b.externalId) === f);
};

function placeLabel(s, rk) {
  const x = ix(s);
  const soc = x.byKey.socials.get(rk.socialId);
  const bm = rk.bmId && x.byKey.bms.get(rk.bmId);
  return bm ? `${soc?.name ?? '?'} › ${bmShort(bm)}` : `${soc?.name ?? '?'} · без БМ`;
}

const fmtMoney = (c, cur = 'USD') => (c == null ? '—' : `${(c / 100).toLocaleString('uk', { minimumFractionDigits: c % 100 ? 2 : 0, maximumFractionDigits: 2 })} ${cur === 'USD' ? '$' : cur}`);

function historyOf(s, kind, id) {
  const x = ix(s);
  const sn = (sid) => x.byKey.socials.get(sid)?.name ?? 'видалений соц';
  const bn = (bid) => {
    const b = x.byKey.bms.get(bid);
    return b ? bmTitle(b) : 'видалений БМ';
  };
  const place = (sid, bid) => (bid ? bn(bid) : `${sn(sid)} (без БМ)`);
  const out = [];
  const add = (at, by, k, text) => out.push({ at, by, kind: k, text, seq: out.length });
  const own = x.byKey[KIND_TABLE[kind]]?.get(id);
  if (own) add(own.createdAt, own.createdBy ?? null, 'created', 'Створено');
  for (const e of s.structureEvents) {
    const mine =
      (kind === 'rk' && (e.rkId === id || (e.rkIds && e.rkIds.includes(id)))) ||
      (kind === 'bm' && e.bmId === id) ||
      (kind === 'social' && (e.socialId === id || ((e.kind === 'display_moved' || e.kind === 'bm_transferred') && (e.fromSocialId === id || e.toSocialId === id))));
    if (!mine) continue;
    let t;
    switch (e.kind) {
      case 'rk_moved':
        t = e.fromSocialId === e.toSocialId ? `${place(e.fromSocialId, e.fromBmId)} → ${place(e.toSocialId, e.toBmId)}` : `Перенесено між соцами: ${sn(e.fromSocialId)}${e.fromBmId ? ' › ' + bn(e.fromBmId) : ''} → ${sn(e.toSocialId)}${e.toBmId ? ' › ' + bn(e.toBmId) : ''}`;
        break;
      case 'rk_archived':
        t = 'Архівовано';
        break;
      case 'rk_restored':
        t = 'Відновлено з архіву';
        break;
      case 'access_added':
        t = kind === 'social' ? `Отримав доступ до ${bn(e.bmId)}` : `Додано доступ: ${sn(e.socialId)}`;
        break;
      case 'access_removed':
        t = kind === 'social' ? `Втратив доступ до ${bn(e.bmId)}` : `Прибрано доступ: ${sn(e.socialId)}`;
        break;
      case 'display_moved':
        t = kind === 'bm' ? `Основний соц: ${sn(e.fromSocialId)} → ${sn(e.toSocialId)}` : `Основний соц ${bn(e.bmId)}: ${sn(e.fromSocialId)} → ${sn(e.toSocialId)}`;
        break;
      case 'bm_transferred':
        t = kind === 'bm' ? `Перенесено: ${sn(e.fromSocialId)} → ${sn(e.toSocialId)}` : `${bn(e.bmId)} перенесено: ${sn(e.fromSocialId)} → ${sn(e.toSocialId)}`;
        break;
      case 'bm_created':
        if (kind === 'bm') continue;
        t = `Створено ${titled(shortId(e.name))}`;
        break;
      case 'bm_deleted':
        t = kind === 'rk' ? `${titled(shortId(e.name))} видалено, РК лишився в соці` : `Видалено ${titled(shortId(e.name))}`;
        break;
      case 'selfie_set':
        t = 'Вилетів на селфі';
        break;
      case 'selfie_cleared':
        t = 'Знову працює';
        break;
      case 'social_archived':
        t = kind === 'social' ? `Архівовано${e.moves?.length ? '. Переїхали: ' + e.moves.map((m) => `${bn(m.bmId)} → ${sn(m.toSocialId)}`).join(', ') : ''}` : kind === 'bm' ? (e.moves?.some((m) => m.bmId === id) ? `Соц ${sn(e.socialId)} архівовано, БМ переїхав` : `Архівовано разом із ${sn(e.socialId)}`) : `Архівовано разом із ${sn(e.socialId)}`;
        break;
      case 'social_restored':
        t = 'Відновлено з архіву';
        break;
      default:
        t = e.kind;
    }
    add(e.at, e.by, e.kind, t);
  }
  if (kind === 'rk') {
    for (const m of x.marksByRk.get(id) || EMPTY) {
      add(m.at, m.by, 'mark', `${MARK_NAMES[m.from]} → ${MARK_NAMES[m.to]}${m.reason ? `, «${MARK_REASONS[m.reason]}»` : ''}${m.text ? ` — ${m.text}` : ''}`);
    }
    for (const r of x.runsByRk.get(id) || EMPTY) {
      add(r.startedAt, r.startedBy ?? null, 'run_started', `Запуск: ${r.text || 'без нотатки'}`);
      if (r.endedAt) add(r.endedAt, r.endedBy ?? null, 'run_ended', `Запуск завершено: ${r.text || 'без нотатки'}`);
    }
  }
  // Newest first; equal moments keep the order they were written in, reversed.
  return out
    .sort((p, q) => (p.at < q.at ? 1 : p.at > q.at ? -1 : q.seq - p.seq))
    .map(({ seq, ...e }) => e);
}

function validate(s) {
  const out = [];
  const x = ix(s);
  for (const t of TABLES) {
    if (!Array.isArray(s[t])) {
      out.push(`Немає розділу «${SECTION_SAY[t]}».`);
      continue;
    }
    if (x.byKey[t].size !== s[t].length) out.push(`Розділ «${SECTION_SAY[t]}»: два записи з одним внутрішнім ідентифікатором.`);
  }
  if (out.length) return out;
  const soc = x.byKey.socials;
  const bms = x.byKey.bms;
  const bmIds = new Map();
  for (const b of s.bms) {
    if (!soc.has(b.displaySocialId)) out.push(`${bmTitle(b)}: основний соц не існує.`);
    if (!x.byKey.bmAccess.has(b.id + '|' + b.displaySocialId)) out.push(`${bmTitle(b)}: немає доступу до основного соца.`);
    if (!isBmId(b.externalId)) out.push(`${bmTitle(b)}: немає коректного ID.`);
    else if (bmIds.has(foldId(b.externalId))) out.push(`Два БМ з ID ${b.externalId}.`);
    bmIds.set(foldId(b.externalId), b.id);
  }
  for (const a of s.bmAccess) {
    if (!bms.has(a.bmId)) out.push(`${soc.has(a.socialId) ? `Соц «${soc.get(a.socialId).name}»` : 'Соц'}: доступ до БМ, якого немає.`);
    if (!soc.has(a.socialId)) out.push(`${bms.has(a.bmId) ? bmTitle(bms.get(a.bmId)) : 'БМ'}: доступ у соца, якого немає.`);
  }
  for (const r of s.rks) {
    if (!soc.has(r.socialId)) out.push(`РК ${r.name}: соц не існує.`);
    if (r.bmId) {
      const b = bms.get(r.bmId);
      if (!b) out.push(`РК ${r.name}: БМ не існує.`);
      else if (b.displaySocialId !== r.socialId) out.push(`РК ${r.name}: соц не збігається з основним соцом БМ.`);
    }
    if (r.markReason && r.mark !== 'disabled') out.push(`РК ${r.name}: причина без позначки «вимкнений».`);
  }
  const rks = x.byKey.rks;
  s.runs.forEach((r, i) => {
    if (!rks.has(r.rkId)) out.push(`Запуск ${quoted(r.text, 30) || `№${i + 1}`}: РК не існує.`);
  });
  const fk = new Set();
  for (const [i, f] of s.finance.entries()) {
    if (!rks.has(f.rkId)) out.push(`Запис фінансів №${i + 1} за ${daySay(f.date)}: РК не існує.`);
    if (f.amountCents === null && f.metric !== 'balance') out.push(`РК ${rks.get(f.rkId)?.name ?? ''}: запис без суми за ${daySay(f.date)}.`);
    const k = f.rkId + '|' + f.date + '|' + f.metric;
    if (fk.has(k)) out.push(`РК ${rks.get(f.rkId)?.name ?? ''}: два записи «${{ balance: 'Баланс', topup: 'Поповнення', spend: 'Витрати' }[f.metric] ?? f.metric}» за ${daySay(f.date)}.`);
    fk.add(k);
  }
  const seen = new Set();
  for (const p of s.purchases) {
    const say = purchaseSay(p, x.byKey.shops.get(p.shopId)?.name, x.byKey.accountTypes.get(p.accountTypeId)?.name);
    if (!p.items.length) out.push(`${say}: немає елементів.`);
    if (p.shopId && !x.byKey.shops.has(p.shopId)) out.push(`${say}: магазин не існує.`);
    if (p.accountTypeId && !x.byKey.accountTypes.has(p.accountTypeId)) out.push(`${say}: тип не існує.`);
    for (const it of p.items) {
      const k = it.kind + ':' + it.id;
      const row = x.byKey[KIND_TABLE[it.kind]]?.get(it.id);
      const itemSay = !row ? null : it.kind === 'rk' ? `РК ${row.name}` : it.kind === 'bm' ? bmTitle(row) : row.name;
      if (seen.has(k)) out.push(`${itemSay ?? 'Елемент'} у двох покупках.`);
      seen.add(k);
      if (!row) out.push(`${say}: ${{ rk: 'РК', bm: 'БМ', social: 'соц' }[it.kind] ?? 'елемент'} з покупки не існує.`);
    }
  }
  s.markEvents.forEach((e, i) => {
    if (!rks.has(e.rkId)) out.push(`Запис історії позначок №${i + 1}: РК не існує.`);
  });
  return out;
}

const isEmpty = (s) => !s.socials.length;

export const sel = Object.freeze({
  social: (s, id) => ix(s).byKey.socials.get(id) || null,
  bm: (s, id) => ix(s).byKey.bms.get(id) || null,
  rk: (s, id) => ix(s).byKey.rks.get(id) || null,
  shop: (s, id) => ix(s).byKey.shops.get(id) || null,
  accountType: (s, id) => ix(s).byKey.accountTypes.get(id) || null,
  purchase: (s, id) => ix(s).byKey.purchases.get(id) || null,
  run: (s, id) => ix(s).byKey.runs.get(id) || null,
  socials: (s, { archived = false } = {}) => [...s.socials].filter((x) => archived || !x.archivedAt).sort(byRank),
  bmsIn,
  rksIn,
  allRksOfSocial,
  sharedInto: (s, socialId) => (ix(s).accessBySocial.get(socialId) || EMPTY).map((a) => ix(s).byKey.bms.get(a.bmId)).filter((b) => b && b.displaySocialId !== socialId),
  isEmpty,
  stateOf,
  isRunning,
  hasConflict,
  activeRuns: (s, rkId) => (ix(s).runsByRk.get(rkId) || EMPTY).filter((r) => r.active),
  runsOf: (s, rkId) => ix(s).runsByRk.get(rkId) || EMPTY,
  bmSummary: (s, bmId) => {
    const b = ix(s).byKey.bms.get(bmId);
    return summarize(s, b ? rksIn(s, { socialId: b.displaySocialId, bmId }, { archived: true }) : EMPTY);
  },
  socialSummary: (s, socialId) => {
    const all = allRksOfSocial(s, socialId, { archived: true });
    const sum = summarize(s, all);
    const own = bmsIn(s, socialId);
    return {
      bms: own.length,
      rks: sum.total,
      direct: rksIn(s, { socialId, bmId: null }).length,
      running: sum.running,
      disabled: sum.disabled,
      inactive: sum.inactive,
      free: sum.free,
      conflict: sum.conflict,
      archivedRks: sum.archived,
      sharedIn: sel.sharedInto(s, socialId).length,
      ownShared: own.filter((b) => hasReserve(s, b.id)).length,
      ownWithoutReserve: own.filter((b) => !hasReserve(s, b.id)).length,
    };
  },
  accessOf,
  hasReserve,
  bmsWithoutReserve: (s) => s.bms.filter((b) => !socialArchived(s, b.displaySocialId) && !hasReserve(s, b.id)).map((b) => b.id),
  reachOf,
  archivePlan,
  financeOf,
  balanceOf,
  sumFinance,
  purchaseOf,
  // «Дані від продавця» of the purchase a social, a BM or an RK belongs to ('' if none).
  sellerNoteOf: (s, kind, id) => purchaseOf(s, kind, id)?.sellerNote ?? '',
  purchaseShare,
  lifeOf,
  warrantyOf,
  historyOf,
  bmNameTaken,
  bmIdTaken,
  bmLabel,
  bmShort,
  bmTitle,
  rkNameTaken,
  socialNameTaken,
  rkShort,
  placeLabel,
  validate,
  fmtMoney,
});

/* --------------------------------------------------- normalize (import/load) */
// Coerces a parsed state into the exact contract shape. Unknown fields are
// dropped, missing optional fields get defaults, bad values become problems.

const T = {
  id: (v) => (typeof v === 'string' && v ? v : undefined),
  str: (v) => (v == null ? '' : typeof v === 'string' ? v : undefined),
  strMax: (n) => (v) => (v == null ? '' : typeof v === 'string' && clen(v) <= n ? v : undefined),
  strN: (v) => (v == null ? null : typeof v === 'string' ? v : undefined),
  name: (v) => (typeof v === 'string' && normName(v) && clen(normName(v)) <= NAME_MAX ? normName(v) : undefined),
  nameOpt: (v) => (v == null ? '' : typeof v === 'string' && clen(normName(v)) <= NAME_MAX ? normName(v) : undefined),
  idRaw: (v) => (v == null ? '' : typeof v === 'string' || typeof v === 'number' ? String(v) : undefined),
  socName: (v) => (typeof v === 'string' && normName(v) && clen(normName(v)) <= SOCIAL_NAME_MAX && !/[\[\]]/.test(v) ? normName(v) : undefined),
  rkName: (v) => (typeof v === 'string' && v.trim() && clen(v.trim()) <= RK_NAME_MAX && !/\s/.test(v.trim()) ? v.trim() : undefined),
  num: (v) => (v == null ? 0 : Number.isFinite(v) ? v : undefined),
  intN: (v) => (v == null ? null : Number.isInteger(v) && v >= 0 ? v : undefined),
  int: (v) => (Number.isInteger(v) && v >= 0 ? v : undefined),
  bool: (v) => (v == null ? false : typeof v === 'boolean' ? v : undefined),
  iso: (v) => (isIso(v) ? v : undefined),
  isoN: (v) => (v == null ? null : isIso(v) ? v : undefined),
  date: (v) => (isDate(v) ? v : undefined),
  dateN: (v) => (v == null ? null : isDate(v) ? v : undefined),
  en: (...vals) => (v) => (vals.includes(v ?? null) ? v ?? null : undefined),
  strs: (v) => (v == null ? [] : Array.isArray(v) && v.every((x) => typeof x === 'string') ? [...v] : undefined),
  items: (v) => (Array.isArray(v) && v.every((it) => it && KIND_TABLE[it.kind] && typeof it.id === 'string') ? v.map((it) => ({ kind: it.kind, id: it.id })) : undefined),
  moves: (v) => (v == null ? [] : Array.isArray(v) ? v.map((m) => ({ bmId: String(m?.bmId ?? ''), toSocialId: String(m?.toSocialId ?? '') })) : undefined),
  any: (v) => v ?? null,
};

const SPEC = {
  socials: { id: T.id, name: T.socName, note: T.str, accessState: T.en('working', 'selfie'), accessStateAt: T.isoN, accessStateBy: T.strN, archivedAt: T.isoN, sortRank: T.num, createdAt: T.iso, createdBy: T.strN },
  bms: { id: T.id, name: T.nameOpt, externalId: T.idRaw, note: T.str, displaySocialId: T.id, sortRank: T.num, createdAt: T.iso, createdBy: T.strN },
  bmAccess: { bmId: T.id, socialId: T.id, addedAt: T.iso, addedBy: T.str },
  rks: { id: T.id, name: T.rkName, externalId: T.str, note: T.str, socialId: T.id, bmId: (v) => (v == null ? null : T.id(v)), mark: T.en(null, 'disabled', 'inactive'), markReason: T.en(null, 'ban', 'restricted', 'stopped', 'other'), markText: T.str, markAt: T.isoN, busy: T.bool, tags: T.strs, archivedAt: T.isoN, sortRank: T.num, createdAt: T.iso, createdBy: T.strN },
  runs: { id: T.id, rkId: T.id, text: T.str, marker: T.en('', ...RUN_MARKERS), active: T.bool, startedAt: T.iso, startedBy: T.strN, endedAt: T.isoN, endedBy: T.strN },
  finance: { id: T.id, rkId: T.id, date: T.date, metric: T.en('balance', 'topup', 'spend'), amountCents: T.int },
  purchases: { id: T.id, shopId: (v) => (v == null ? null : T.id(v)), priceCents: T.intN, currency: (v) => (v == null ? null : typeof v === 'string' && /^[A-Z]{3}$/.test(v) ? v : undefined), order: T.strMax(LIMITS.order), purchasedOn: T.dateN, warrantyDays: T.intN, accountTypeId: (v) => (v == null ? null : T.id(v)), sellerNote: T.strMax(LIMITS.sellerNote), items: T.items, createdAt: T.iso },
  shops: { id: T.id, name: T.name, site: T.str, note: T.str, createdAt: T.iso },
  accountTypes: { id: T.id, name: T.name, createdAt: T.iso },
  markEvents: { id: T.id, rkId: T.id, from: T.en(null, 'disabled', 'inactive'), to: T.en(null, 'disabled', 'inactive'), reason: T.en(null, 'ban', 'restricted', 'stopped', 'other'), text: T.str, at: T.iso, by: T.strN },
  structureEvents: null, // shape depends on kind; copied with a light check
};
const DEFAULTS = { socials: { accessState: 'working' }, runs: { marker: '' } };
const EVENT_KINDS = ['rk_moved', 'rk_archived', 'rk_restored', 'access_added', 'access_removed', 'display_moved', 'bm_transferred', 'bm_created', 'bm_deleted', 'selfie_set', 'selfie_cleared', 'social_archived', 'social_restored'];
const EVENT_FIELDS = { rkId: T.id, bmId: T.id, socialId: T.id, fromSocialId: T.id, toSocialId: T.id, fromBmId: (v) => (v == null ? null : T.id(v)), toBmId: (v) => (v == null ? null : T.id(v)), rkIds: T.strs, archivedBmIds: T.strs, moves: T.moves, name: T.str };

// Until v1.7 a purchase had a link, an order number and a short note. Now:
// one `order` line (a number or a link, the UI tells them apart) and
// `sellerNote`, what the seller sent. Both link and number → the link stays
// the order, the number moves to the seller's data.
function legacyPurchase(row) {
  if (!row || typeof row !== 'object' || 'order' in row || 'sellerNote' in row) return row;
  if (!('url' in row) && !('orderRef' in row) && !('note' in row)) return row;
  const str = (v) => (typeof v === 'string' ? v.trim() : '');
  const url = str(row.url);
  const ref = str(row.orderRef);
  const extra = [];
  let order = '';
  if (url && clen(url) <= LIMITS.order) {
    order = url;
    if (ref) extra.push(`Замовлення: ${ref}`);
  } else {
    order = ref.slice(0, LIMITS.order);
    if (url) extra.push(url);
  }
  return { ...row, order, sellerNote: [str(row.note), ...extra].filter(Boolean).join('\n') };
}

// A row's name in a table that is not checked yet (an import in progress).
const nameIn = (rows, id) => {
  const r = Array.isArray(rows) ? rows.find((x) => x && x.id === id) : null;
  return r && typeof r.name === 'string' ? r.name : '';
};
/* How a problem in a file names a record and a field to a person: by what
   they know it by (a social's name, the tail of an ID), with its place in
   the file when there is nothing else. Never a path into the JSON. */
const SECTION_SAY = { socials: 'Соци', bms: 'БМ', bmAccess: 'Доступи', rks: 'РК', runs: 'Запуски', finance: 'Фінанси', purchases: 'Покупки', shops: 'Магазини', accountTypes: 'Типи покупок', markEvents: 'Історія позначок', structureEvents: 'Історія змін' };
const ROW_SAY = { socials: 'Соц', bms: 'БМ', bmAccess: 'Доступ', rks: 'РК', runs: 'Запуск', finance: 'Запис фінансів', purchases: 'Покупка', shops: 'Магазин', accountTypes: 'Тип покупки', markEvents: 'Запис історії позначок', structureEvents: 'Запис історії змін' };
const cutTo = (t, max) => (clen(t) > max ? [...t].slice(0, max).join('') + '…' : t);
const quoted = (v, max = 40) => {
  const t = typeof v === 'string' ? v.trim() : '';
  return t ? `«${cutTo(t, max)}»` : '';
};
// «…721» for an ID of digits, a short name as it is, a long one cut.
const idSay = (v) => {
  const t = typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '';
  if (!t) return '';
  const sh = shortId(t);
  return sh !== t ? sh : cutTo(t, 24);
};
const daySay = (v) => {
  const d = /^(\d{4})-(\d{2})-(\d{2})/.exec(typeof v === 'string' ? v : '');
  return d ? `${d[3]}.${d[2]}.${d[1]}` : '';
};
const rawRow = (rows, id) => (Array.isArray(rows) && id != null ? rows.find((x) => x && x.id === id) : null) || null;
function rowSay(raw, t, row, i) {
  const n = `${ROW_SAY[t]} №${i + 1}`;
  const rk = () => idSay(rawRow(raw.rks, row.rkId)?.name);
  switch (t) {
    case 'socials':
      return quoted(row.name) ? `Соц ${quoted(row.name)}` : n;
    case 'bms':
      return idSay(row.externalId) ? `БМ ${idSay(row.externalId)}` : quoted(row.name) ? `БМ ${quoted(row.name)}` : n;
    case 'rks':
      return idSay(row.name) ? `${n} (${idSay(row.name)})` : n;
    case 'bmAccess': {
      const b = rawRow(raw.bms, row.bmId);
      const so = quoted(rawRow(raw.socials, row.socialId)?.name);
      const bm = b ? idSay(b.externalId) || quoted(b.name) : '';
      return so && bm ? `Доступ соца ${so} до БМ ${bm}` : n;
    }
    case 'runs':
      return rk() ? `Запуск ${quoted(row.text, 30) || `№${i + 1}`} (РК ${rk()})` : n;
    case 'finance':
      return rk() ? `Фінанси РК ${rk()}${daySay(row.date) ? ` за ${daySay(row.date)}` : ''}` : n;
    case 'purchases': {
      const say = purchaseSay(row, nameIn(raw.shops, row.shopId), nameIn(raw.accountTypes, row.accountTypeId));
      return say === 'Покупка без магазину' ? n : say;
    }
    case 'shops':
    case 'accountTypes':
      return quoted(row.name) ? `${ROW_SAY[t]} ${quoted(row.name)}` : n;
    case 'markEvents':
      return rk() ? `Історія позначок РК ${rk()}` : n;
    default:
      return n;
  }
}
// What is wrong with a field: [the value is bad, the field is missing].
const AUTHOR = ['некоректний автор'];
const FIELD_SAY = {
  '*': {
    id: ['некоректний внутрішній ідентифікатор', 'немає внутрішнього ідентифікатора'],
    name: ['некоректна назва (до 120 символів)', 'немає назви'],
    note: ['некоректна нотатка'],
    sortRank: ['некоректний порядок у списку'],
    createdAt: ['некоректна дата створення', 'немає дати створення'],
    createdBy: AUTHOR,
    archivedAt: ['некоректна дата архівації'],
    socialId: ['некоректний соц', 'не вказано соц'],
    bmId: ['некоректний БМ', 'не вказано БМ'],
    rkId: ['некоректний РК', 'не вказано РК'],
  },
  socials: {
    name: ['некоректна назва (до 40 символів, без «[» і «]»)', 'немає назви'],
    accessState: ['некоректний стан доступу'],
    accessStateAt: ['некоректна дата стану доступу'],
    accessStateBy: AUTHOR,
  },
  bms: { externalId: ['некоректний ID'], displaySocialId: ['некоректний основний соц', 'не вказано основний соц'] },
  bmAccess: { addedAt: ['некоректна дата доступу', 'немає дати доступу'], addedBy: AUTHOR },
  rks: {
    name: ['некоректний ID (до 64 символів, без пробілів)', 'немає ID'],
    externalId: ['некоректний зовнішній ID'],
    mark: ['некоректна позначка'],
    markReason: ['некоректна причина позначки'],
    markText: ['некоректне пояснення позначки'],
    markAt: ['некоректна дата позначки'],
    busy: ['некоректна ознака «зайнятий»'],
    tags: ['некоректні мітки'],
  },
  runs: {
    text: ['некоректний текст'],
    marker: ['некоректний колір'],
    active: ['некоректна ознака «запущений»'],
    startedAt: ['некоректна дата початку', 'немає дати початку'],
    startedBy: AUTHOR,
    endedAt: ['некоректна дата завершення'],
    endedBy: AUTHOR,
  },
  finance: { date: ['некоректна дата', 'немає дати'], metric: ['некоректний вид запису', 'не вказано вид запису'], amountCents: ['некоректна сума', 'немає суми'] },
  purchases: {
    shopId: ['некоректний магазин'],
    priceCents: ['некоректна ціна'],
    currency: ['некоректна валюта (три латинські літери)'],
    order: [`некоректне замовлення (до ${LIMITS.order} символів)`],
    purchasedOn: ['некоректна дата покупки'],
    warrantyDays: ['некоректна гарантія'],
    accountTypeId: ['некоректний тип покупки'],
    sellerNote: ['некоректні дані від продавця'],
    items: ['некоректний список купленого', 'немає списку купленого'],
  },
  shops: { site: ['некоректний сайт'] },
  markEvents: {
    from: ['некоректна попередня позначка'],
    to: ['некоректна нова позначка'],
    reason: ['некоректна причина'],
    text: ['некоректне пояснення'],
    at: ['некоректна дата', 'немає дати'],
    by: AUTHOR,
  },
};
const fieldSay = (t, f, missing) => {
  const e = FIELD_SAY[t]?.[f] || FIELD_SAY['*'][f];
  return e ? (missing && e[1]) || e[0] : missing ? 'бракує даних' : 'некоректні дані';
};

function normalize(raw) {
  const problems = [];
  const s = { schema: SCHEMA };
  for (const t of TABLES) {
    const rows = raw[t] == null ? [] : raw[t];
    if (!Array.isArray(rows)) {
      problems.push(`Розділ «${SECTION_SAY[t]}» має бути списком.`);
      s[t] = [];
      continue;
    }
    const spec = SPEC[t];
    s[t] = rows.map((row, i) => {
      if (t === 'purchases') row = legacyPurchase(row);
      if (!row || typeof row !== 'object') {
        problems.push(`${ROW_SAY[t]} №${i + 1}: не запис.`);
        return null;
      }
      if (!spec) {
        // structure event
        if (!T.id(row.id) || !EVENT_KINDS.includes(row.kind) || !isIso(row.at)) {
          problems.push(`${ROW_SAY[t]} №${i + 1}: невідома подія або немає дати.`);
          return null;
        }
        const e = { id: row.id, kind: row.kind, at: row.at, by: typeof row.by === 'string' ? row.by : null, via: typeof row.via === 'string' ? row.via : null };
        for (const [f, check] of Object.entries(EVENT_FIELDS)) {
          if (!(f in row)) continue;
          const v = check(row[f]);
          if (v === undefined) problems.push(`${ROW_SAY[t]} №${i + 1}: некоректні дані.`);
          else e[f] = v;
        }
        return e;
      }
      const out = {};
      for (const [f, check] of Object.entries(spec)) {
        let v = row[f];
        if (v === undefined && DEFAULTS[t]?.[f] !== undefined) v = DEFAULTS[t][f];
        // a balance record with `amountCents: null` written out: «not known from this day on»
        const c = t === 'finance' && f === 'amountCents' && v === null && row.metric === 'balance' ? null : check(v);
        if (c === undefined && t === 'purchases' && f === 'sellerNote' && typeof v === 'string') problems.push(`${rowSay(raw, t, row, i)}: дані від продавця довші за 20 000 символів.`);
        else if (c === undefined) problems.push(`${rowSay(raw, t, row, i)}: ${fieldSay(t, f, v == null)}.`);
        out[f] = c;
      }
      return out;
    }).filter(Boolean);
  }
  if (problems.length) return { problems };
  const seenNames = new Set();
  for (const x of s.socials) {
    if (seenNames.has(foldName(x.name))) problems.push(`Два соци з назвою «${x.name}».`);
    seenNames.add(foldName(x.name));
  }
  const rkNames = new Set();
  for (const r of s.rks) {
    const k = r.socialId + '|' + foldName(r.name);
    if (rkNames.has(k)) problems.push(`Два РК «${r.name}» в одному соці.`);
    rkNames.add(k);
  }
  if (problems.length) return { problems };
  const migrated = migrateBmIds(s);
  const frozen = deepFreeze(s);
  const inv = validate(frozen);
  return inv.length ? { problems: inv } : { state: frozen, migrated };
}

// Before 09.12 a BM's ID was optional free text. A BM without a valid,
// unique ID gets a stable one made from its record id; a former value that
// does not fit moves to the note. Returns what changed, for the import report.
function migrateBmIds(s) {
  const seen = new Set();
  const keep = new Set();
  for (const b of s.bms) {
    const v = b.externalId.trim();
    if (isBmId(v) && !seen.has(foldId(v))) {
      seen.add(foldId(v));
      keep.add(b);
    }
  }
  const migrated = [];
  s.bms = s.bms.map((b) => {
    const v = b.externalId.trim();
    if (keep.has(b)) return v === b.externalId ? b : { ...b, externalId: v };
    const base = ('auto-' + b.id.replace(/\s+/g, '')).slice(0, BM_ID_MAX - 4);
    let to = base;
    for (let i = 2; seen.has(foldId(to)); i++) to = `${base}-${i}`;
    seen.add(foldId(to));
    migrated.push({ bmId: b.id, from: v, to });
    const note = v ? [b.note, `Попередній ID: ${v}`].filter(Boolean).join('\n') : b.note;
    return { ...b, externalId: to, note };
  });
  return migrated;
}

export function emptyState() {
  const s = { schema: SCHEMA };
  for (const t of TABLES) s[t] = [];
  return deepFreeze(s);
}

/* ------------------------------------------------------------------- store */

function defaultStorage() {
  try {
    const ls = globalThis.localStorage;
    return ls || null;
  } catch {
    return null;
  }
}

// JSON with object keys sorted: two snapshots with the same data compare equal
// whatever order their fields were written in.
function canonical(v) {
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
  return JSON.stringify(v ?? null);
}

export function createStore({ storage = defaultStorage(), key = STORAGE_KEY, clock = () => new Date(), listenStorage = true } = {}) {
  let state = emptyState();
  let undoStack = [];
  let redoStack = [];
  let draft = null;
  let actor = 'Ви';
  let failNextCode = null;
  let persist = { ok: true, at: null, error: null };
  let lastMigrated = []; // BMs that got a generated ID in the last parsed import
  const subs = new Set();
  let lastMs = 0;
  const stamp = (now) => {
    const t = Math.max(now.getTime(), lastMs + 1);
    lastMs = t;
    return new Date(t).toISOString();
  };

  /* ---- persistence */
  function readStored() {
    if (!storage) return;
    let text;
    try {
      text = storage.getItem(key);
    } catch (e) {
      persist = { ok: false, at: null, error: 'Сховище браузера недоступне. Дані живуть лише до закриття вкладки.' };
      return;
    }
    if (!text) return;
    lastText = text;
    try {
      const obj = JSON.parse(text);
      const res = normalize(obj.state ?? {});
      if (obj.schema > SCHEMA) throw new Error('future');
      if (res.state) {
        state = res.state;
        if (res.migrated.length) persist = { ...persist, migrated: res.migrated };
      } else throw new Error(res.problems.join(' '));
    } catch (e) {
      try {
        storage.setItem(key + '.broken', text);
      } catch {}
      persist = { ok: false, at: null, error: 'Збережені дані пошкоджені. Почато з порожнього стану, копію збережено.' };
    }
  }
  let lastText = null; // what this store last wrote or read under `key`
  // Who wrote a snapshot: lets another tab say where a change came from.
  const writer = { tab: Math.random().toString(36).slice(2, 10), page: typeof location !== 'undefined' ? location.pathname + location.search : '' };
  function write() {
    if (!storage) return;
    try {
      const text = JSON.stringify({ format: FORMAT, schema: SCHEMA, savedAt: clock().toISOString(), writer, state });
      lastText = text;
      storage.setItem(key, text);
      const was = persist.ok;
      persist = { ok: true, at: clock().toISOString(), error: null };
      if (!was) emit({ type: 'persist', ok: true, label: 'Збережено' });
    } catch (e) {
      persist = { ok: false, at: persist.at, error: 'Не вдалось зберегти в сховище браузера. Зробіть експорт, щоб не втратити зміни.' };
      emit({ type: 'persist', ok: false, error: persist.error, label: persist.error });
    }
  }

  /* ---- events */
  function emit(change) {
    const full = { action: null, label: '', via: null, touched: { socials: [], bms: [], rks: [] }, state, prev: state, ...change };
    for (const fn of [...subs]) {
      try {
        fn(full);
      } catch (e) {
        console.error('[store] subscriber failed', e);
      }
    }
  }
  function setState(next, change, { record = true } = {}) {
    const prev = state;
    state = next;
    if (record) {
      undoStack.push({ prev, next, action: change.action, label: change.label, via: change.via, touched: change.touched, type: change.type });
      if (undoStack.length > UNDO_DEPTH) undoStack.shift();
      redoStack = [];
    }
    write();
    emit({ ...change, state: next, prev });
  }

  /* ---- action runner */
  function exec(action, opts, fn) {
    if (draft) {
      const outerVia = draft.via;
      if (opts?.via) draft.via = opts.via;
      try {
        return fn(draft);
      } finally {
        draft.via = outerVia;
      }
    }
    if (failNextCode) {
      const code = failNextCode;
      failNextCode = null;
      throw new StoreError(code, undefined, { retryable: true });
    }
    const d = new Draft(state, clock(), actor, opts?.via, stamp);
    draft = d;
    let result;
    try {
      result = fn(d);
    } finally {
      draft = null;
    }
    if (!d.dirty) return result;
    const next = d.commit();
    const problems = validate(next);
    if (problems.length) throw new StoreError('INVALID_VALUE', 'Дія порушила б цілісність даних. Нічого не змінено.', { details: problems });
    setState(next, { type: 'action', action, label: d.label, via: d.via, touched: d.touchedOut() });
    return result;
  }
  // `arity` — how many arguments come before the options object. `via` is read
  // from that object, or from the last argument if it is an object with `via`.
  const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
  const act = (action, arity, fn) => (...args) => {
    const opts = isObj(args[arity]) ? args[arity] : isObj(args[arity - 1]) && 'via' in args[arity - 1] ? args[arity - 1] : undefined;
    return exec(action, opts, (d) => fn(d, ...args));
  };

  /* ---- lookups inside a draft */
  const must = (d, t, id) => {
    const r = d.get(t, id);
    if (!r) fail('NOT_FOUND');
    return r;
  };
  const liveSocial = (d, id) => {
    const s = must(d, 'socials', id);
    if (s.archivedAt) fail('ARCHIVED', `${s.name} в архіві. Спершу відновіть соц.`);
    return s;
  };
  const nextRank = (list) => list.reduce((m, r) => Math.max(m, r.sortRank), 0) + 1000;
  const rksAt = (d, socialId, bmId) => d.all('rks').filter((r) => r.socialId === socialId && (r.bmId || null) === (bmId || null));
  function assertRkNameFree(d, socialId, name, exceptIds = []) {
    const f = foldName(name);
    const clash = d.all('rks').find((r) => r.socialId === socialId && !exceptIds.includes(r.id) && foldName(r.name) === f);
    if (clash) fail('AGENT_ID_TAKEN', `У соці ${d.get('socials', socialId)?.name ?? ''} уже є РК «${clash.name}»${clash.archivedAt ? ' (в архіві)' : ''}.`);
  }
  function assertBmIdFree(d, v, exceptId) {
    const f = foldId(v);
    const clash = d.all('bms').find((b) => b.id !== exceptId && foldId(b.externalId) === f);
    if (clash) fail('BM_ID_TAKEN', `БМ з ID ${clash.externalId} уже є в ${d.get('socials', clash.displaySocialId)?.name ?? 'іншому соці'}.`);
  }
  function assertSocialNameFree(d, name, exceptId) {
    const f = foldName(name);
    const clash = d.all('socials').find((x) => x.id !== exceptId && foldName(x.name) === f);
    if (clash) fail('NAME_TAKEN', `Соц «${clash.name}» уже є${clash.archivedAt ? ' (в архіві)' : ''}.`);
  }
  const placeName = (d, socialId, bmId, withSocial) => {
    const soc = d.get('socials', socialId);
    if (bmId) return withSocial ? `${soc?.name} › ${bmShort(d.get('bms', bmId))}` : bmTitle(d.get('bms', bmId));
    return `${soc?.name} (без БМ)`;
  };
  function removeItemFromPurchases(d, kind, id) {
    for (const p of d.all('purchases')) {
      if (!p.items.some((it) => it.kind === kind && it.id === id)) continue;
      const items = p.items.filter((it) => !(it.kind === kind && it.id === id));
      if (items.length) d.put('purchases', { ...p, items });
      else d.del('purchases', p.id);
    }
  }
  function moveBmDisplay(d, bm, toSocialId) {
    const rks = d.all('rks').filter((r) => r.bmId === bm.id);
    for (const r of rks) assertRkNameFree(d, toSocialId, r.name, rks.map((x) => x.id));
    const from = bm.displaySocialId;
    d.put('bms', { ...bm, displaySocialId: toSocialId, sortRank: nextRank(d.all('bms').filter((b) => b.displaySocialId === toSocialId)) });
    for (const r of rks) d.put('rks', { ...r, socialId: toSocialId });
    d.touch('bms', bm.id);
    d.touch('socials', from, toSocialId);
    d.touch('rks', ...rks.map((r) => r.id));
    return { from, rkIds: rks.map((r) => r.id) };
  }

  /* ---- purchase fields */
  // `url`, `orderRef`, `note` — the names before v1.7, still accepted: they fill `order` and `sellerNote`.
  const PURCHASE_KEYS = ['shopId', 'shopName', 'priceCents', 'currency', 'order', 'purchasedOn', 'warrantyDays', 'accountTypeId', 'accountTypeName', 'sellerNote', 'url', 'orderRef', 'note'];
  const oneLine = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
  // What the seller sent: many lines, pasted from files. Line ends unified, the tail trimmed.
  function checkSellerNote(v) {
    const t = String(v ?? '').replace(/\r\n?/g, '\n').replace(/^\s*\n/, '').replace(/\s+$/, '');
    if (clen(t) > LIMITS.sellerNote) fail('INVALID_VALUE', 'Дані від продавця — до 20 000 символів.');
    return t;
  }
  function purchaseFields(d, fields) {
    allowOnly(fields, PURCHASE_KEYS);
    const out = {};
    const has = (k) => given(fields, k);
    if (has('shopName')) out.shopId = fields.shopName && normName(fields.shopName) ? ensureShopIn(d, fields.shopName) : null;
    else if (has('shopId')) out.shopId = fields.shopId ? must(d, 'shops', fields.shopId).id : null;
    if (has('accountTypeName')) out.accountTypeId = fields.accountTypeName && normName(fields.accountTypeName) ? ensureTypeIn(d, fields.accountTypeName) : null;
    else if (has('accountTypeId')) out.accountTypeId = fields.accountTypeId ? must(d, 'accountTypes', fields.accountTypeId).id : null;
    if (has('priceCents')) out.priceCents = fields.priceCents == null ? null : checkCents(fields.priceCents);
    if (has('currency')) {
      const c = fields.currency == null ? '' : String(fields.currency).trim().toUpperCase();
      if (c && !/^[A-Z]{3}$/.test(c)) fail('INVALID_CURRENCY');
      out.currency = c || null;
    }
    if (has('order')) out.order = checkText(oneLine(fields.order), LIMITS.order, 'Замовлення');
    else if (has('url') || has('orderRef')) out.order = checkText(oneLine(fields.url) || oneLine(fields.orderRef), LIMITS.order, 'Замовлення');
    if (has('purchasedOn')) {
      const v = fields.purchasedOn || null;
      if (v != null && (!isDate(v) || v > d.today)) fail('INVALID_DATE');
      out.purchasedOn = v;
    }
    if (has('warrantyDays')) {
      const w = fields.warrantyDays;
      if (w != null && (!Number.isInteger(w) || w < 0 || w > LIMITS.warrantyDays)) fail('INVALID_WARRANTY', `Гарантія — ціле число днів від 0 до ${LIMITS.warrantyDays}.`);
      out.warrantyDays = w ?? null;
    }
    if (has('sellerNote')) out.sellerNote = checkSellerNote(fields.sellerNote);
    else if (has('note')) out.sellerNote = checkSellerNote(fields.note);
    return out;
  }
  const BLANK_PURCHASE = { shopId: null, priceCents: null, currency: null, order: '', purchasedOn: null, warrantyDays: null, accountTypeId: null, sellerNote: '' };
  // Toasts name a cabinet the way the map does: the short form of its ID.
  function targetName(d, t) {
    if (!t || typeof t !== 'object' || !Object.hasOwn(KIND_TABLE, t.kind) || typeof t.id !== 'string') fail('INVALID_VALUE', 'Ціль покупки — { kind: "social" | "bm" | "rk", id }.');
    const r = must(d, KIND_TABLE[t.kind], t.id);
    return t.kind === 'rk' ? rkShort(r) : t.kind === 'bm' ? bmTitle(r) : r.name;
  }
  function ensureNamed(d, table, prefix, name, extra = {}) {
    const n = checkName(name);
    const f = foldName(n);
    const found = d.all(table).find((r) => foldName(r.name) === f);
    if (found) return found.id;
    const id = newId(prefix);
    d.put(table, { id, name: n, ...extra, createdAt: d.nowIso });
    return id;
  }
  const ensureShopIn = (d, name) => ensureNamed(d, 'shops', 'shop', name, { site: '', note: '' });
  const ensureTypeIn = (d, name) => ensureNamed(d, 'accountTypes', 'type', name);

  /* ---- actions: socials */
  const actions = {
    createSocial: act('createSocial', 1, (d, fields = {}) => {
      allowOnly(fields, ['name', 'note']);
      const { name, note } = fields;
      const id = newId('soc');
      const n = checkSocialName(name);
      assertSocialNameFree(d, n);
      d.put('socials', { id, name: n, note: checkText(note), accessState: 'working', accessStateAt: null, accessStateBy: null, archivedAt: null, sortRank: nextRank(d.all('socials')), createdAt: d.nowIso, createdBy: d.actor });
      d.touch('socials', id);
      d.label = `Створено ${n}`;
      return id;
    }),
    updateSocial: act('updateSocial', 2, (d, id, patch = {}) => {
      allowOnly(patch, ['name', 'note']);
      const s = must(d, 'socials', id);
      const next = {};
      if (given(patch, 'name')) {
        next.name = checkSocialName(patch.name);
        assertSocialNameFree(d, next.name, id);
      }
      if (given(patch, 'note')) next.note = checkText(patch.note);
      if (Object.keys(next).every((k) => next[k] === s[k])) return;
      d.patch('socials', id, next);
      d.touch('socials', id);
      d.label = next.name && next.name !== s.name ? `${s.name} → ${next.name}` : `Змінено ${s.name}`;
    }),
    setSocialState: act('setSocialState', 2, (d, id, value) => {
      if (value !== 'working' && value !== 'selfie') fail('INVALID_VALUE');
      const s = must(d, 'socials', id);
      if (s.accessState === value) return;
      d.patch('socials', id, { accessState: value, accessStateAt: d.nowIso, accessStateBy: d.actor });
      d.event(value === 'selfie' ? 'selfie_set' : 'selfie_cleared', { socialId: id });
      d.touch('socials', id);
      for (const a of d.all('bmAccess')) if (a.socialId === id) d.touch('bms', a.bmId);
      d.label = value === 'selfie' ? `${s.name} вилетів на селфі` : `${s.name} знову працює`;
    }),
    archiveSocial: act('archiveSocial', 1, (d, id, opts = {}) => {
      allowOnly(opts, ['moves']);
      const moves = opts.moves || {};
      const s = liveSocial(d, id);
      const plan = archivePlan(d.state(), id, moves);
      for (const m of plan.moves) {
        const bm = must(d, 'bms', m.bmId);
        moveBmDisplay(d, bm, m.toSocialId);
      }
      d.patch('socials', id, { archivedAt: d.nowIso });
      d.event('social_archived', { socialId: id, moves: plan.moves.map(({ bmId, toSocialId }) => ({ bmId, toSocialId })), archivedBmIds: plan.archiveBmIds, rkIds: plan.archiveRkIds });
      d.touch('socials', id);
      d.touch('bms', ...plan.archiveBmIds, ...plan.lostAccessBmIds);
      d.touch('rks', ...plan.archiveRkIds);
      d.label = `${s.name} в архіві`;
    }),
    restoreSocial: act('restoreSocial', 1, (d, id) => {
      const s = must(d, 'socials', id);
      if (!s.archivedAt) return;
      d.patch('socials', id, { archivedAt: null });
      d.event('social_restored', { socialId: id });
      d.touch('socials', id);
      for (const b of d.all('bms')) if (b.displaySocialId === id) d.touch('bms', b.id);
      for (const a of d.all('bmAccess')) if (a.socialId === id) d.touch('bms', a.bmId);
      d.touch('rks', ...d.all('rks').filter((r) => r.socialId === id).map((r) => r.id));
      d.label = `${s.name} відновлено`;
    }),
    deleteSocial: act('deleteSocial', 1, (d, id, opts = {}) => {
      allowOnly(opts, ['cascade']);
      const cascade = !!opts.cascade;
      const s = must(d, 'socials', id);
      const ownBms = d.all('bms').filter((b) => b.displaySocialId === id);
      const ownRks = d.all('rks').filter((r) => r.socialId === id);
      if ((ownBms.length || ownRks.length) && !cascade) fail('SOCIAL_NOT_EMPTY');
      for (const r of ownRks) deleteRkIn(d, r.id);
      for (const b of ownBms) {
        d.delWhere('bmAccess', (a) => a.bmId === b.id);
        removeItemFromPurchases(d, 'bm', b.id);
        d.del('bms', b.id);
        d.touch('bms', b.id);
      }
      for (const a of d.all('bmAccess')) if (a.socialId === id) {
        d.del('bmAccess', keyOf('bmAccess', a));
        d.touch('bms', a.bmId);
      }
      removeItemFromPurchases(d, 'social', id);
      d.delWhere('structureEvents', (e) => e.socialId === id && (e.kind === 'selfie_set' || e.kind === 'selfie_cleared' || e.kind === 'social_archived' || e.kind === 'social_restored'));
      d.del('socials', id);
      d.touch('socials', id);
      d.label = `Видалено ${s.name}`;
    }),
    reorderSocials: act('reorderSocials', 1, (d, ids) => {
      reorder(d, 'socials', d.all('socials'), ids);
      d.touch('socials', ...ids);
      d.label = 'Порядок соців змінено';
    }),

    /* ---- BMs */
    createBm: act('createBm', 1, (d, fields = {}) => {
      allowOnly(fields, ['name', 'socialId', 'externalId', 'note']);
      const { name, socialId, externalId, note } = fields;
      const soc = liveSocial(d, socialId);
      const ext = checkBmId(externalId);
      assertBmIdFree(d, ext);
      const id = newId('bm');
      const row = { id, name: checkBmName(name), externalId: ext, note: checkText(note), displaySocialId: socialId, sortRank: nextRank(d.all('bms').filter((b) => b.displaySocialId === socialId)), createdAt: d.nowIso, createdBy: d.actor };
      d.put('bms', row);
      d.put('bmAccess', { bmId: id, socialId, addedAt: d.nowIso, addedBy: d.actor });
      d.event('bm_created', { bmId: id, socialId, name: bmLabel(row), rkIds: [] });
      d.touch('bms', id);
      d.touch('socials', socialId);
      d.label = `Створено ${bmTitle(row)} у ${soc.name}`;
      return id;
    }),
    updateBm: act('updateBm', 2, (d, id, patch = {}) => {
      allowOnly(patch, ['name', 'externalId', 'note']);
      const b = must(d, 'bms', id);
      const next = {};
      if (patch && 'name' in patch) next.name = checkBmName(patch.name); // null or '' clears it
      if (given(patch, 'externalId')) {
        next.externalId = checkBmId(patch.externalId);
        assertBmIdFree(d, next.externalId, id);
      }
      if (given(patch, 'note')) next.note = checkText(patch.note);
      if (Object.keys(next).every((k) => next[k] === b[k])) return;
      d.patch('bms', id, next);
      d.touch('bms', id);
      const was = bmTitle(b);
      const now = bmTitle({ ...b, ...next });
      d.label = now !== was ? `${was} → ${now}` : `Змінено ${was}`;
    }),
    deleteBm: act('deleteBm', 1, (d, id) => {
      const b = must(d, 'bms', id);
      const rks = d.all('rks').filter((r) => r.bmId === id);
      let rank = nextRank(rksAt(d, b.displaySocialId, null));
      for (const r of rks) {
        d.put('rks', { ...r, bmId: null, sortRank: rank });
        rank += 1000;
      }
      for (const a of d.all('bmAccess')) if (a.bmId === id) d.touch('socials', a.socialId);
      d.delWhere('bmAccess', (a) => a.bmId === id);
      removeItemFromPurchases(d, 'bm', id);
      d.del('bms', id);
      d.event('bm_deleted', { bmId: id, socialId: b.displaySocialId, name: bmLabel(b), rkIds: rks.map((r) => r.id) });
      d.touch('bms', id);
      d.touch('rks', ...rks.map((r) => r.id));
      d.label = `Видалено ${bmTitle(b)}${rks.length ? `, ${rks.length} РК лишились у соці` : ''}`;
    }),
    // Adds a reserve access only: where the BM stands does not change
    // (owner, 09.12). Only setBmHome moves it, and moveBmFull.
    shareBm: act('shareBm', 2, (d, bmId, socialId, opts = {}) => {
      allowOnly(opts, []);
      const b = must(d, 'bms', bmId);
      const soc = liveSocial(d, socialId);
      if (d.get('bmAccess', bmId + '|' + socialId)) fail('SAME_SOCIAL', `${soc.name} уже має доступ до ${bmTitle(b)}.`);
      d.put('bmAccess', { bmId, socialId, addedAt: d.nowIso, addedBy: d.actor });
      d.event('access_added', { bmId, socialId });
      d.touch('bms', bmId);
      d.touch('socials', socialId);
      d.label = `${bmTitle(b)} додано в резерв ${soc.name}`;
    }),
    unshareBm: act('unshareBm', 2, (d, bmId, socialId) => {
      const b = must(d, 'bms', bmId);
      const row = d.get('bmAccess', bmId + '|' + socialId);
      if (!row) fail('ACCESS_MISSING');
      if (b.displaySocialId === socialId) fail('DISPLAY_ACCESS');
      if (d.all('bmAccess').filter((a) => a.bmId === bmId).length <= 1) fail('LAST_ACCESS');
      d.del('bmAccess', bmId + '|' + socialId);
      d.event('access_removed', { bmId, socialId });
      d.touch('bms', bmId);
      d.touch('socials', socialId);
      d.label = `${d.get('socials', socialId)?.name} більше не має доступу до ${bmTitle(b)}`;
    }),
    setBmHome: act('setBmHome', 2, (d, bmId, socialId) => {
      const b = must(d, 'bms', bmId);
      if (b.displaySocialId === socialId) return;
      const soc = liveSocial(d, socialId);
      if (!d.get('bmAccess', bmId + '|' + socialId)) fail('ACCESS_MISSING');
      const { from, rkIds } = moveBmDisplay(d, b, socialId);
      d.event('display_moved', { bmId, fromSocialId: from, toSocialId: socialId, rkIds });
      d.label = `Основний соц ${bmTitle(b)}: ${soc.name}`;
    }),
    moveBmFull: act('moveBmFull', 2, (d, bmId, socialId) => {
      const b = must(d, 'bms', bmId);
      if (b.displaySocialId === socialId) fail('SAME_SOCIAL', `${bmTitle(b)} уже в цьому соці.`);
      const soc = liveSocial(d, socialId);
      if (!d.get('bmAccess', bmId + '|' + socialId)) d.put('bmAccess', { bmId, socialId, addedAt: d.nowIso, addedBy: d.actor });
      const { from, rkIds } = moveBmDisplay(d, b, socialId);
      d.del('bmAccess', bmId + '|' + from);
      d.event('bm_transferred', { bmId, fromSocialId: from, toSocialId: socialId, rkIds });
      d.label = `${bmTitle(b)} перенесено в ${soc.name}`;
    }),
    reorderBms: act('reorderBms', 2, (d, socialId, ids) => {
      reorder(d, 'bms', d.all('bms').filter((b) => b.displaySocialId === socialId), ids);
      d.touch('bms', ...ids);
      d.label = 'Порядок БМ змінено';
    }),

    /* ---- RKs */
    createRk: act('createRk', 1, (d, fields = {}) => {
      allowOnly(fields, ['name', 'socialId', 'bmId', 'externalId', 'note', 'busy', 'tags', 'balanceCents']);
      const { name, socialId, bmId = null, externalId, note, busy = false, tags = [], balanceCents } = fields;
      const soc = liveSocial(d, socialId);
      if (bmId) {
        const b = must(d, 'bms', bmId);
        if (b.displaySocialId !== socialId) fail('BM_SOCIAL_MISMATCH');
      }
      const n = checkRkName(name);
      assertRkNameFree(d, socialId, n);
      const id = newId('rk');
      d.put('rks', { id, name: n, externalId: checkText(externalId, LIMITS.externalId, 'Зовнішній ID'), note: checkText(note), socialId, bmId: bmId || null, mark: null, markReason: null, markText: '', markAt: null, busy: !!busy, tags: checkTags(tags), archivedAt: null, sortRank: nextRank(rksAt(d, socialId, bmId)), createdAt: d.nowIso, createdBy: d.actor });
      if (balanceCents != null) d.put('finance', { id: newId('fin'), rkId: id, date: d.today, metric: 'balance', amountCents: checkCents(balanceCents) });
      d.touch('rks', id);
      d.touch('socials', socialId);
      if (bmId) d.touch('bms', bmId);
      d.label = `Створено ${rkShort({ name: n })} у ${bmId ? bmTitle(d.get('bms', bmId)) : soc.name}`;
      return id;
    }),
    updateRk: act('updateRk', 2, (d, id, patch = {}) => {
      allowOnly(patch, ['name', 'externalId', 'note', 'busy', 'tags']);
      const r = must(d, 'rks', id);
      const next = {};
      if (given(patch, 'name')) {
        next.name = checkRkName(patch.name);
        assertRkNameFree(d, r.socialId, next.name, [id]);
      }
      if (given(patch, 'externalId')) next.externalId = checkText(patch.externalId, LIMITS.externalId, 'Зовнішній ID');
      if (given(patch, 'note')) next.note = checkText(patch.note);
      if (given(patch, 'busy')) next.busy = !!patch.busy;
      if (given(patch, 'tags')) next.tags = checkTags(patch.tags);
      if (Object.keys(next).every((k) => JSON.stringify(next[k]) === JSON.stringify(r[k]))) return;
      d.patch('rks', id, next);
      d.touch('rks', id);
      d.label = next.name && next.name !== r.name ? `${r.name} → ${next.name}` : 'busy' in next && Object.keys(next).length === 1 ? `${rkShort(r)}: ${next.busy ? 'зайнятий' : 'вільний'}` : `Змінено ${rkShort(r)}`;
    }),
    moveRk: act('moveRk', 2, (d, id, to = {}) => {
      allowOnly(to, ['socialId', 'bmId']);
      let { socialId, bmId = null } = to;
      const r = must(d, 'rks', id);
      if (r.archivedAt) fail('ARCHIVED');
      const toSoc = liveSocial(d, socialId);
      if (bmId) {
        const b = must(d, 'bms', bmId);
        if (b.displaySocialId !== socialId) fail('BM_SOCIAL_MISMATCH');
      }
      bmId = bmId || null;
      if (r.socialId === socialId && (r.bmId || null) === bmId) return;
      const cross = r.socialId !== socialId;
      if (cross) assertRkNameFree(d, socialId, r.name, [id]);
      d.put('rks', { ...r, socialId, bmId, sortRank: nextRank(rksAt(d, socialId, bmId)) });
      d.event('rk_moved', { rkId: id, fromSocialId: r.socialId, fromBmId: r.bmId || null, toSocialId: socialId, toBmId: bmId });
      d.touch('rks', id);
      d.touch('socials', r.socialId, socialId);
      d.touch('bms', r.bmId, bmId);
      d.label = `${rkShort(r)} → ${cross ? placeName(d, socialId, bmId, true) : bmId ? bmTitle(d.get('bms', bmId)) : `${toSoc.name} (без БМ)`}`;
    }),
    setRkMark: act('setRkMark', 2, (d, id, mark, opts = {}) => {
      allowOnly(opts, ['reason', 'text']);
      const { reason = null, text = '' } = opts;
      if (mark !== null && !MARKS.includes(mark)) fail('INVALID_VALUE');
      const r = must(d, 'rks', id);
      const rs = mark === 'disabled' ? reason || null : null;
      if (rs && !MARK_REASONS[rs]) fail('INVALID_VALUE');
      const tx = checkText(text, LIMITS.markText, 'Пояснення');
      if (r.mark === mark && r.markReason === rs && r.markText === tx) return;
      const last = d.all('markEvents').filter((e) => e.rkId === id).sort((p, q) => (p.at < q.at ? 1 : -1))[0];
      if (r.mark === mark && last && last.to === mark) {
        // Same mark, new reason or text: amend the record instead of writing a second one.
        d.patch('rks', id, { markReason: rs, markText: tx });
        d.put('markEvents', { ...last, reason: rs, text: tx });
      } else {
        d.patch('rks', id, { mark, markReason: rs, markText: tx, markAt: d.nowIso });
        d.put('markEvents', { id: newId('ev'), rkId: id, from: r.mark, to: mark, reason: rs, text: tx, at: d.nowIso, by: d.actor });
      }
      d.touch('rks', id);
      d.touch('bms', r.bmId);
      d.touch('socials', r.socialId);
      d.label = mark === 'disabled' ? `${rkShort(r)}: вимкнений${rs ? ` · ${MARK_REASONS[rs]}` : ''}` : mark === 'inactive' ? `${rkShort(r)}: неактивний` : `${rkShort(r)}: позначку знято`;
    }),
    archiveRk: act('archiveRk', 1, (d, id) => {
      const r = must(d, 'rks', id);
      if (r.archivedAt) return;
      d.patch('rks', id, { archivedAt: d.nowIso });
      d.event('rk_archived', { rkId: id });
      d.touch('rks', id);
      d.touch('bms', r.bmId);
      d.touch('socials', r.socialId);
      d.label = `${rkShort(r)} в архіві`;
    }),
    restoreRk: act('restoreRk', 1, (d, id) => {
      const r = must(d, 'rks', id);
      if (!r.archivedAt) return;
      liveSocial(d, r.socialId);
      d.patch('rks', id, { archivedAt: null });
      d.event('rk_restored', { rkId: id });
      d.touch('rks', id);
      d.touch('bms', r.bmId);
      d.touch('socials', r.socialId);
      d.label = `${rkShort(r)} відновлено`;
    }),
    deleteRk: act('deleteRk', 1, (d, id) => {
      const r = must(d, 'rks', id);
      deleteRkIn(d, id);
      d.label = `Видалено ${rkShort(r)}`;
    }),
    reorderRks: act('reorderRks', 2, (d, { socialId, bmId = null }, ids) => {
      reorder(d, 'rks', rksAt(d, socialId, bmId), ids);
      d.touch('rks', ...ids);
      d.label = 'Порядок РК змінено';
    }),

    /* ---- runs and finance */
    addRun: act('addRun', 2, (d, rkId, fields = {}) => {
      allowOnly(fields, ['text', 'marker', 'active']);
      const { text = '', marker = '', active = true } = fields;
      const r = must(d, 'rks', rkId);
      if (marker && !RUN_MARKERS.includes(marker)) fail('INVALID_VALUE');
      const id = newId('run');
      d.put('runs', { id, rkId, text: checkText(text, LIMITS.runText, 'Запуск'), marker: marker || '', active: !!active, startedAt: d.nowIso, startedBy: d.actor, endedAt: active ? null : d.nowIso, endedBy: active ? null : d.actor });
      d.touch('rks', rkId);
      d.touch('bms', r.bmId);
      d.touch('socials', r.socialId);
      d.label = `${rkShort(r)}: запуск додано`;
      return id;
    }),
    updateRun: act('updateRun', 2, (d, id, patch = {}) => {
      allowOnly(patch, ['text', 'marker']);
      const run = must(d, 'runs', id);
      const next = {};
      if (given(patch, 'text')) next.text = checkText(patch.text, LIMITS.runText, 'Запуск');
      if (given(patch, 'marker')) {
        if (patch.marker && !RUN_MARKERS.includes(patch.marker)) fail('INVALID_VALUE');
        next.marker = patch.marker || '';
      }
      if (Object.keys(next).every((k) => next[k] === run[k])) return;
      d.patch('runs', id, next);
      d.touch('rks', run.rkId);
      d.label = `${rkShort(d.get('rks', run.rkId) ?? { name: '' })}: запуск змінено`;
    }),
    endRun: act('endRun', 1, (d, id) => {
      const run = must(d, 'runs', id);
      if (!run.active) return;
      d.patch('runs', id, { active: false, endedAt: d.nowIso, endedBy: d.actor });
      const r = d.get('rks', run.rkId);
      d.touch('rks', run.rkId);
      d.touch('bms', r?.bmId);
      d.touch('socials', r?.socialId);
      d.label = `${r ? rkShort(r) : ''}: запуск завершено`;
    }),
    removeRun: act('removeRun', 1, (d, id) => {
      const run = must(d, 'runs', id);
      const r = d.get('rks', run.rkId);
      d.del('runs', id);
      d.touch('rks', run.rkId);
      d.touch('bms', r?.bmId);
      d.touch('socials', r?.socialId);
      d.label = `${r ? rkShort(r) : ''}: запуск видалено`;
    }),
    setFinance: act('setFinance', 4, (d, rkId, date, metric, amountCents) => setFinanceIn(d, rkId, date, metric, amountCents)),
    setBalance: act('setBalance', 3, (d, rkId, date, cents) => setFinanceIn(d, rkId, date, 'balance', cents)),
    setTopup: act('setTopup', 3, (d, rkId, date, cents) => setFinanceIn(d, rkId, date, 'topup', cents)),
    setSpend: act('setSpend', 3, (d, rkId, date, cents) => setFinanceIn(d, rkId, date, 'spend', cents)),
    // «The balance is not known from this day on.» Earlier records stay: what
    // the balance was on past days is history, and deleting them one by one
    // (or all) would rewrite it.
    clearBalance: act('clearBalance', 2, (d, rkId, date) => {
      const r = must(d, 'rks', rkId);
      const day = typeof date === 'string' ? date : d.today;
      if (!isDate(day)) fail('INVALID_DATE', 'Дата некоректна.');
      const rows = d
        .all('finance')
        .filter((f) => f.rkId === rkId && f.metric === 'balance' && f.date <= day)
        .sort((p, q) => (p.date < q.date ? -1 : p.date > q.date ? 1 : 0));
      const last = rows[rows.length - 1];
      if (!last || last.amountCents === null) return; // nothing is known on that day already
      const existing = last.date === day ? last : null;
      const before = existing ? rows[rows.length - 2] : last;
      d.touch('rks', rkId);
      // With no sum before that day there is nothing to hide: the day's record just goes.
      if (!before || before.amountCents === null) d.del('finance', existing.id);
      else d.put('finance', { id: existing?.id ?? newId('fin'), rkId, date: day, metric: 'balance', amountCents: null });
      d.label = `${rkShort(r)}: баланс очищено`;
    }),

    /* ---- purchases */
    setPurchase: act('setPurchase', 2, (d, target, fields = {}) => {
      const name = targetName(d, target);
      const f = purchaseFields(d, fields);
      const p = purchaseOf(d.state(), target.kind, target.id);
      touchTarget(d, target);
      if (p) {
        const next = { ...p, ...f };
        if (JSON.stringify(next) === JSON.stringify(p)) return p.id;
        d.put('purchases', next);
        if (p.items.length > 1) for (const it of p.items) touchTarget(d, it);
        d.label = p.items.length > 1 ? `Партію (${p.items.length}) змінено` : `${name}: покупку змінено`;
        return p.id;
      }
      const id = newId('pur');
      d.put('purchases', { id, ...BLANK_PURCHASE, ...f, items: [{ kind: target.kind, id: target.id }], createdAt: d.nowIso });
      d.label = `${name}: покупку записано`;
      return id;
    }),
    clearPurchase: act('clearPurchase', 1, (d, target) => {
      const name = targetName(d, target);
      const p = purchaseOf(d.state(), target.kind, target.id);
      if (!p) return;
      removeItemFromPurchases(d, target.kind, target.id);
      touchTarget(d, target);
      for (const it of p.items) touchTarget(d, it);
      d.label = p.items.length > 1 ? `${name} вийшов із партії` : `${name}: покупку прибрано`;
    }),
    removeFromBatch: act('removeFromBatch', 1, (d, target) => {
      const name = targetName(d, target);
      const p = purchaseOf(d.state(), target.kind, target.id);
      if (!p) return;
      removeItemFromPurchases(d, target.kind, target.id);
      for (const it of p.items) touchTarget(d, it);
      d.label = `${name} вийшов із партії`;
    }),
    createBatch: act('createBatch', 2, (d, targets, fields = {}) => {
      if (!Array.isArray(targets)) fail('INVALID_VALUE', 'Партія — це список цілей { kind, id }.');
      const uniq = [];
      for (const t of targets || []) if (!uniq.some((u) => u.kind === t.kind && u.id === t.id)) uniq.push({ kind: t.kind, id: t.id });
      if (uniq.length < 2) fail('BATCH_TOO_SMALL');
      for (const t of uniq) targetName(d, t);
      const f = purchaseFields(d, fields);
      for (const t of uniq) {
        const old = purchaseOf(d.state(), t.kind, t.id);
        if (old) for (const it of old.items) touchTarget(d, it);
        removeItemFromPurchases(d, t.kind, t.id);
        touchTarget(d, t);
      }
      const id = newId('pur');
      d.put('purchases', { id, ...BLANK_PURCHASE, ...f, items: uniq, createdAt: d.nowIso });
      d.label = `Партія: ${uniq.length} елементи`;
      return id;
    }),
    updatePurchase: act('updatePurchase', 2, (d, purchaseId, fields = {}) => {
      const p = must(d, 'purchases', purchaseId);
      const f = purchaseFields(d, fields);
      const next = { ...p, ...f };
      if (JSON.stringify(next) === JSON.stringify(p)) return;
      d.put('purchases', next);
      for (const it of p.items) touchTarget(d, it);
      d.label = p.items.length > 1 ? `Партію (${p.items.length}) змінено` : 'Покупку змінено';
    }),
    addToBatch: act('addToBatch', 2, (d, purchaseId, target) => {
      const name = targetName(d, target);
      const p = must(d, 'purchases', purchaseId);
      if (p.items.some((it) => it.kind === target.kind && it.id === target.id)) return;
      const old = purchaseOf(d.state(), target.kind, target.id);
      if (old) for (const it of old.items) touchTarget(d, it);
      removeItemFromPurchases(d, target.kind, target.id);
      const fresh = d.get('purchases', purchaseId);
      d.put('purchases', { ...fresh, items: [...fresh.items, { kind: target.kind, id: target.id }] });
      for (const it of fresh.items) touchTarget(d, it);
      touchTarget(d, target);
      d.label = `${name} додано в партію`;
    }),
    ensureShop: act('ensureShop', 1, (d, name) => {
      const id = ensureShopIn(d, name);
      d.label = `Магазин ${normName(name)}`;
      return id;
    }),
    updateShop: act('updateShop', 2, (d, id, patch = {}) => {
      allowOnly(patch, ['name', 'site', 'note']);
      const sh = must(d, 'shops', id);
      const next = {};
      if (given(patch, 'name')) {
        next.name = checkName(patch.name);
        const clash = d.all('shops').find((x) => x.id !== id && foldName(x.name) === foldName(next.name));
        if (clash) fail('INVALID_VALUE', `Магазин «${clash.name}» уже є.`);
      }
      if (given(patch, 'site')) next.site = checkText(patch.site, LIMITS.site, 'Сайт');
      if (given(patch, 'note')) next.note = checkText(patch.note);
      d.patch('shops', id, next);
      d.label = `Магазин ${next.name ?? sh.name} змінено`;
    }),
    deleteShop: act('deleteShop', 1, (d, id) => {
      const sh = must(d, 'shops', id);
      if (d.all('purchases').some((p) => p.shopId === id)) fail('SHOP_IN_USE');
      d.del('shops', id);
      d.label = `Магазин ${sh.name} видалено`;
    }),
    ensureAccountType: act('ensureAccountType', 1, (d, name) => {
      const id = ensureTypeIn(d, name);
      d.label = `Тип ${normName(name)}`;
      return id;
    }),
    renameAccountType: act('renameAccountType', 2, (d, id, name) => {
      const t = must(d, 'accountTypes', id);
      const n = checkName(name);
      const clash = d.all('accountTypes').find((x) => x.id !== id && foldName(x.name) === foldName(n));
      if (clash) fail('INVALID_VALUE', `Тип «${clash.name}» уже є.`);
      if (n === t.name) return;
      d.patch('accountTypes', id, { name: n });
      d.label = `${t.name} → ${n}`;
    }),
    deleteAccountType: act('deleteAccountType', 1, (d, id) => {
      const t = must(d, 'accountTypes', id);
      if (d.all('purchases').some((p) => p.accountTypeId === id)) fail('TYPE_IN_USE');
      d.del('accountTypes', id);
      d.label = `Тип ${t.name} видалено`;
    }),
  };

  function touchTarget(d, t) {
    d.touch(t.kind === 'social' ? 'socials' : t.kind === 'bm' ? 'bms' : 'rks', t.id);
  }
  function reorder(d, table, list, ids) {
    const sorted = [...list].sort(byRank);
    const listed = ids.map((id) => sorted.find((r) => r.id === id)).filter(Boolean);
    const rest = sorted.filter((r) => !ids.includes(r.id));
    [...listed, ...rest].forEach((r, i) => {
      const rank = (i + 1) * 1000;
      if (r.sortRank !== rank) d.put(table, { ...r, sortRank: rank });
    });
  }
  function deleteRkIn(d, id) {
    const r = must(d, 'rks', id);
    d.delWhere('runs', (x) => x.rkId === id);
    d.delWhere('finance', (x) => x.rkId === id);
    d.delWhere('markEvents', (x) => x.rkId === id);
    d.delWhere('structureEvents', (x) => x.rkId === id);
    removeItemFromPurchases(d, 'rk', id);
    d.del('rks', id);
    d.touch('rks', id);
    d.touch('bms', r.bmId);
    d.touch('socials', r.socialId);
  }
  function setFinanceIn(d, rkId, date, metric, amountCents) {
    const r = must(d, 'rks', rkId);
    if (!isDate(date)) fail('INVALID_DATE', 'Дата некоректна.');
    if (!['balance', 'topup', 'spend'].includes(metric)) fail('INVALID_VALUE');
    const existing = d.all('finance').find((f) => f.rkId === rkId && f.date === date && f.metric === metric);
    const word = { balance: 'баланс', topup: 'поповнення', spend: 'витрати' }[metric];
    d.touch('rks', rkId);
    if (amountCents == null) {
      if (existing) d.del('finance', existing.id);
      d.label = `${rkShort(r)}: ${word} за ${daySay(date)} прибрано`;
      return;
    }
    checkCents(amountCents);
    if (existing && existing.amountCents === amountCents) return;
    d.put('finance', { id: existing?.id ?? newId('fin'), rkId, date, metric, amountCents });
    d.label = `${rkShort(r)}: ${word} ${fmtMoney(amountCents)}`;
  }

  /* ---- whole-state operations */
  // Key order does not matter: a record built by an action and the same record
  // read from a file compare equal.
  function canon(v) {
    if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
    if (v && typeof v === 'object') return `{${Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}`;
    return JSON.stringify(v) ?? 'null';
  }
  function replaceAll(next, type, label) {
    setState(next, { type, action: type, label, via: null, touched: allTouched(state, next) });
  }
  function allTouched(a, b) {
    const ids = (t) => [...new Set([...a[t].map((r) => r.id), ...b[t].map((r) => r.id)])];
    return { socials: ids('socials'), bms: ids('bms'), rks: ids('rks') };
  }

  const api = {
    ...actions,
    transact(label, fn, opts = {}) {
      if (draft) return fn();
      return exec('transact', opts, (d) => {
        const r = fn();
        d.label = label || d.label;
        return r;
      });
    },
    undo() {
      const e = undoStack.pop();
      if (!e) return null;
      redoStack.push(e);
      state = e.prev;
      write();
      emit({ type: 'undo', action: e.action, label: e.label, via: e.via, touched: e.touched, state: e.prev, prev: e.next });
      return e.label;
    },
    redo() {
      const e = redoStack.pop();
      if (!e) return null;
      undoStack.push(e);
      state = e.next;
      write();
      emit({ type: 'redo', action: e.action, label: e.label, via: e.via, touched: e.touched, state: e.next, prev: e.prev });
      return e.label;
    },
    canUndo: () => undoStack.length > 0,
    canRedo: () => redoStack.length > 0,
    undoLabel: () => undoStack[undoStack.length - 1]?.label ?? null,
    redoLabel: () => redoStack[redoStack.length - 1]?.label ?? null,
    getState: () => state,
    subscribe(fn) {
      subs.add(fn);
      return () => subs.delete(fn);
    },
    exportJSON() {
      return JSON.stringify({ format: FORMAT, schema: SCHEMA, exportedAt: clock().toISOString(), state }, null, 2);
    },
    parseImport(text) {
      if (typeof text !== 'string' || !text.trim()) fail('IMPORT_EMPTY');
      let obj;
      try {
        obj = JSON.parse(text);
      } catch {
        fail('IMPORT_NOT_JSON');
      }
      if (!obj || typeof obj !== 'object' || obj.format !== FORMAT || typeof obj.state !== 'object' || obj.state == null) fail('IMPORT_WRONG_FORMAT');
      if (!Number.isInteger(obj.schema) || obj.schema < 1) fail('IMPORT_WRONG_FORMAT');
      if (obj.schema > SCHEMA) fail('IMPORT_FUTURE_SCHEMA');
      const res = normalize(obj.state);
      if (!res.state) fail('IMPORT_INVALID', undefined, { details: res.problems.slice(0, 50) });
      lastMigrated = res.migrated;
      return res.state;
    },
    // A file equal to the current data changes nothing: no undo step, no
    // event; `unchanged: true` lets the UI say «Без змін».
    importJSON(text) {
      const next = api.parseImport(text);
      const migrated = lastMigrated;
      const unchanged = canon(next) === canon(state);
      if (!unchanged) replaceAll(next, 'import', 'Дані імпортовано');
      return { counts: { socials: next.socials.length, bms: next.bms.length, rks: next.rks.length, purchases: next.purchases.length }, migrated, unchanged };
    },
    loadDemo(size = 'small') {
      const next = buildDemo(size, clock());
      replaceAll(next, 'demo', size === 'big' ? 'Завантажено великі демо-дані' : size === 'reference' ? 'Завантажено еталонний набір' : 'Завантажено демо-дані');
    },
    reset() {
      if (isEmpty(state) && !undoStack.length) return;
      replaceAll(emptyState(), 'reset', 'Усе очищено');
    },
    persistStatus: () => ({ ...persist }),
    setActor(name) {
      actor = normName(name) || 'Ви';
    },
    dev: Object.freeze({
      failNext(code = 'SAVE_FAILED') {
        failNextCode = code;
      },
    }),
  };

  readStored();

  if (listenStorage && typeof window !== 'undefined' && storage === defaultStorage()) {
    // Only another tab or window of this origin can fire this event (never the
    // writer itself). A snapshot equal to ours changes nothing: no banner, and
    // the undo history stays.
    window.addEventListener('storage', (e) => {
      if (e.key !== key || (e.storageArea && e.storageArea !== storage)) return;
      if (e.newValue != null && e.newValue === lastText) return;
      const prev = state;
      let next = emptyState();
      let from = null;
      if (e.newValue) {
        try {
          const obj = JSON.parse(e.newValue);
          from = obj.writer && typeof obj.writer === 'object' ? { tab: String(obj.writer.tab ?? ''), page: String(obj.writer.page ?? '') } : null;
          if (from && from.tab === writer.tab) return;
          const res = normalize(obj.state ?? {});
          if (!res.state) return;
          next = res.state;
        } catch {
          return;
        }
      }
      lastText = e.newValue;
      if (canonical(next) === canonical(prev)) return;
      state = next;
      undoStack = [];
      redoStack = [];
      // Which page wrote is for whoever debugs (the console, `writer`); the text people read does not carry a path.
      const elsewhere = from && from.page && from.page !== writer.page ? ` (${from.page})` : '';
      if (typeof console !== 'undefined') console.info(`[store] Дані змінила інша вкладка${elsewhere}.`, from ?? { page: 'невідомо — запис без підпису (старий store.js?)' });
      emit({ type: 'external', action: 'external', label: 'Дані змінено в іншій вкладці', writer: from, touched: allTouched(prev, next), state: next, prev });
    });
  }

  return Object.freeze(api);
}

/* -------------------------------------------------------------------- demo */
// Deterministic data. Dates are relative to the moment of loading, so ages,
// warranty windows and lifetimes stay the same whenever the demo is loaded.

function buildDemo(size, now) {
  let seed = size === 'big' ? 29 : 11;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const s = { schema: SCHEMA };
  for (const t of TABLES) s[t] = [];
  const dayMs = 86400000;
  // Moments planned from half an hour ago to the end of today are squeezed,
  // in order, into the half hour before `now`: demo history never lies in the
  // future, and an action made right after loading is the newest record.
  const endOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();
  const edge = now.getTime() - 30 * 60000;
  const at = (daysAgo, hour = 10) => {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo, hour, Math.floor(rnd() * 59)).getTime();
    const t = d < edge ? d : edge + ((d - edge) / Math.max(1, endOfToday - edge)) * 29 * 60000;
    return new Date(Math.floor(t)).toISOString();
  };
  const day = (daysAgo) => localDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo));
  let n = 0;
  const id = (p) => `${p}_d${(n++).toString(36)}`;
  const by = 'Ви';

  const social = (name, { selfie = false, created = 60 } = {}) => {
    const r = { id: id('soc'), name, note: '', accessState: selfie ? 'selfie' : 'working', accessStateAt: selfie ? at(1, 9) : null, accessStateBy: selfie ? by : null, archivedAt: null, sortRank: (s.socials.length + 1) * 1000, createdAt: at(created), createdBy: by };
    s.socials.push(r);
    if (selfie) s.structureEvents.push({ id: id('ev'), kind: 'selfie_set', at: r.accessStateAt, by, via: 'panel', socialId: r.id });
    return r;
  };
  // BM IDs: 15–16 digits like Meta business IDs, from their own sequence so
  // the rest of the demo stays exactly as it was.
  let bseed = size === 'big' ? 101 : 47;
  const bmId = () => {
    bseed = (bseed * 48271) % 2147483647;
    const len = bseed % 2 ? 15 : 16;
    return String(1 + (bseed % 9)) + String(bseed).padStart(10, '0').slice(-10) + String(bseed * 7).padStart(len - 11, '0').slice(-(len - 11));
  };
  const bm = (name, soc, shareTo = [], { created = 50, externalId = bmId() } = {}) => {
    const r = { id: id('bm'), name, externalId, note: '', displaySocialId: soc.id, sortRank: (s.bms.filter((b) => b.displaySocialId === soc.id).length + 1) * 1000, createdAt: at(created), createdBy: by };
    s.bms.push(r);
    s.bmAccess.push({ bmId: r.id, socialId: soc.id, addedAt: r.createdAt, addedBy: by });
    s.structureEvents.push({ id: id('ev'), kind: 'bm_created', at: r.createdAt, by, via: 'panel', bmId: r.id, socialId: soc.id, name: bmLabel(r), rkIds: [] });
    for (const t of shareTo) {
      const a = at(created - 3);
      s.bmAccess.push({ bmId: r.id, socialId: t.id, addedAt: a, addedBy: by });
      s.structureEvents.push({ id: id('ev'), kind: 'access_added', at: a, by, via: 'panel', bmId: r.id, socialId: t.id });
    }
    return r;
  };
  const shops = {};
  const shop = (name, site = '') => (shops[name] ||= (s.shops.push({ id: id('shop'), name, site, note: '', createdAt: at(70) }), s.shops[s.shops.length - 1].id));
  const types = {};
  const type = (name) => (types[name] ||= (s.accountTypes.push({ id: id('type'), name, createdAt: at(70) }), s.accountTypes[s.accountTypes.length - 1].id));
  const purchase = (items, f) => {
    s.purchases.push({ id: id('pur'), shopId: null, priceCents: null, currency: 'USD', order: '', purchasedOn: null, warrantyDays: null, accountTypeId: null, sellerNote: '', ...f, items, createdAt: at(f.daysAgo ?? 30) });
    delete s.purchases[s.purchases.length - 1].daysAgo;
  };
  const fin = (rk, daysAgo, metric, cents) => {
    const date = day(daysAgo);
    const k = s.finance.find((f) => f.rkId === rk.id && f.date === date && f.metric === metric);
    if (k) k.amountCents += cents;
    else s.finance.push({ id: id('fin'), rkId: rk.id, date, metric, amountCents: cents });
  };
  // Cabinet names are ad-account IDs: 16 digits, no spaces, unique.
  const usedIds = new Set();
  const adId = () => {
    let v;
    do v = '1203' + String(Math.floor(rnd() * 1e12)).padStart(12, '0');
    while (usedIds.has(v));
    usedIds.add(v);
    return v;
  };
  const rankIn = (soc, b) => (s.rks.filter((r) => r.socialId === soc.id && r.bmId === (b ? b.id : null)).length + 1) * 1000;

  // One cabinet with its whole life: bought, launched, maybe banned, spend by day.
  const MARKER = ['green', 'blue', 'purple', 'orange', 'yellow'];
  const GEO = ['PL', 'DE', 'UA', 'CZ', 'RO', 'IT', 'ES'];
  // Names as people write them: one or two words, 7–16 characters with the geo.
  const OFFERS = ['Keto', 'Lucky Wheel', 'Loans', 'Date Chat', 'Smart Watch'];
  function rkLife(soc, b, name, o) {
    // o: { bought, life, launched, conflict, mark, reason, spendDaily, balance, purchase? }
    const created = o.created ?? o.bought ?? 20;
    const r = { id: id('rk'), name, externalId: o.externalId ?? '', note: '', socialId: soc.id, bmId: b ? b.id : null, mark: null, markReason: null, markText: '', markAt: null, busy: false, tags: o.tags || [], archivedAt: null, sortRank: rankIn(soc, b), createdAt: at(created, 9), createdBy: by };
    s.rks.push(r);
    const endDay = o.mark ? Math.max(0, created - o.life) : 0; // days ago when it died
    if (o.mark) {
      r.mark = o.mark;
      r.markReason = o.mark === 'disabled' ? o.reason || null : null;
      r.markText = o.markText || '';
      r.markAt = at(endDay, 15);
      s.markEvents.push({ id: id('ev'), rkId: r.id, from: null, to: o.mark, reason: r.markReason, text: r.markText, at: r.markAt, by });
    }
    if (o.ran) {
      const startAgo = Math.max(endDay, created - (o.startAfter ?? 1));
      const text = `${OFFERS[Math.floor(rnd() * OFFERS.length)]} · ${GEO[Math.floor(rnd() * GEO.length)]}`;
      const active = !o.mark || o.conflict;
      s.runs.push({ id: id('run'), rkId: r.id, text, marker: MARKER[Math.floor(rnd() * MARKER.length)], active, startedAt: at(startAgo, 11), startedBy: by, endedAt: active ? null : at(endDay, 16), endedBy: active ? null : by });
      if (o.spendTotal) {
        const days = Math.max(1, startAgo - (o.mark ? endDay : 0));
        const per = Math.floor(o.spendTotal / days);
        let left = o.spendTotal;
        for (let i = 0; i < days; i++) {
          const c = i === days - 1 ? left : per;
          left -= c;
          if (c > 0) fin(r, startAgo - i - (o.mark ? 0 : 1) < 0 ? 0 : startAgo - i - (o.mark ? 0 : 1), 'spend', c);
        }
        fin(r, startAgo, 'topup', Math.round((o.spendTotal + (o.balance ?? 0)) / 100) * 100);
      }
    }
    if (o.balance != null) fin(r, o.mark ? endDay : 0, 'balance', o.balance);
    return r;
  }

  if (size === 'reference') return finish(referenceSet());

  if (size === 'big') {
    const names = ['Соц Великий', 'Соц Оля', 'Соц Петро', 'Соц Ліна', 'Соц Тарас', 'Соц Іра'];
    const socs = names.map((nm, i) => social(nm, { selfie: i === 4 }));
    const shopNames = ['Магазин А', 'Магазин Б', 'Магазин В', 'Магазин Г'];
    const life = { 'Магазин А': [1, 7, 3500, 3], 'Магазин Б': [3, 22, 6000, 7], 'Магазин В': [10, 55, 12000, 14], 'Магазин Г': [5, 30, 8000, 10] };
    let k = 0;
    const make = (soc, b) => {
      k++;
      const sh = shopNames[Math.floor(rnd() * shopNames.length)];
      const [l0, l1, price, war] = life[sh];
      const bought = Math.round(l0 + 2 + rnd() * (l1 - l0 + 10));
      const u = rnd();
      const kind = u < 0.45 ? 'on' : u < 0.7 ? 'free' : u < 0.88 ? 'off' : 'idle';
      const lifeDays = kind === 'off' ? Math.min(bought, Math.round(l0 + rnd() * (l1 - l0))) : bought;
      const ran = kind === 'on' || kind === 'off' || rnd() < 0.3;
      const r = rkLife(soc, b, adId(), { bought, created: bought, life: lifeDays, ran, mark: kind === 'off' ? 'disabled' : kind === 'idle' ? 'inactive' : null, reason: kind === 'off' ? (rnd() < 0.7 ? 'ban' : 'restricted') : null, spendTotal: ran ? Math.round(lifeDays * (2000 + rnd() * 4000)) : 0, balance: Math.round(rnd() * 20000), conflict: kind === 'off' && rnd() < 0.1 });
      if (rnd() < 0.85) purchase([{ kind: 'rk', id: r.id }], { shopId: shop(sh), priceCents: Math.round(price * (0.85 + rnd() * 0.3)), purchasedOn: day(bought), warrantyDays: war, accountTypeId: type(['Автореги', 'Фарм', 'Кінг'][Math.floor(rnd() * 3)]), daysAgo: bought, order: 'ORD-' + (5000 + k) });
    };
    const big = socs[0];
    for (let i = 0; i < 4; i++) {
      const b = bm(i % 2 ? '' : 'Великий-' + (i + 1), big, i % 2 ? [socs[1 + i]] : []);
      for (let j = 0; j < 30; j++) make(big, b);
    }
    for (let j = 0; j < 80; j++) make(big, null);
    for (let si = 1; si < socs.length; si++) {
      for (let i = 0; i < 2; i++) {
        const b = bm(i ? '' : `${names[si].split(' ')[1]}-1`, socs[si], [socs[(si % (socs.length - 1)) + 1]].filter((x) => x !== socs[si]));
        for (let j = 0; j < 9; j++) make(socs[si], b);
      }
      for (let j = 0; j < 2; j++) make(socs[si], null);
    }
    return finish(s);
  }

  // ---- small: the prototype the owner approved, plus purchases and money.
  const olena = social('Соц Олена', { created: 90 });
  const mark = social('Соц Марк', { selfie: true, created: 80 });
  const ihor = social('Соц Ігор', { created: 70 });
  const B = {
    alpha: bm('Альфа', olena, [ihor], { created: 60, externalId: '284019553310721' }),
    beta: bm('', olena, [], { created: 58 }),
    gamma: bm('Гамма', olena, [mark], { created: 52 }),
    mark: bm('', mark, [ihor], { created: 50 }),
    side: bm('Дельта', mark, [], { created: 40 }),
    ig1: bm('', ihor, [olena], { created: 45 }),
    ig2: bm('Резерв Ігоря', ihor, [mark, olena], { created: 35 }),
  };
  const SHOP = { A: ['Магазин А', 3500, 3, [1, 7], 2500, 'Автореги', 'shop-a'], B: ['Магазин Б', 6000, 7, [3, 22], 4000, 'Фарм', 'shop-b'], C: ['Магазин В', 12000, 14, [10, 55], 6500, 'Кінг', 'shop-v'] };
  const PLAN = { alpha: 'on on on off on free on offw on idle', beta: 'on on free on idle free', gamma: 'off free on off free', mark: 'on on on free off on', side: 'free off', ig1: 'on free on off on on', ig2: 'on on idle', [olena.id]: 'free on idle', [mark.id]: 'free', [ihor.id]: 'on free' };
  const places = [...Object.entries(B).map(([k, b]) => [k, b, s.socials.find((x) => x.id === b.displaySocialId)]), [olena.id, null, olena], [mark.id, null, mark], [ihor.id, null, ihor]];
  let num = 0;
  let inWarranty = 0;
  let eurDone = false;
  const batchA = [];
  for (const [key, b, soc] of places) {
    for (const t of PLAN[key].split(' ')) {
      num++;
      const u = rnd();
      const pick = t === 'off' || t === 'offw' ? (u < 0.6 ? 'A' : u < 0.9 ? 'B' : 'C') : t === 'on' ? (u < 0.2 ? 'A' : u < 0.6 ? 'B' : 'C') : u < 0.4 ? 'A' : u < 0.75 ? 'B' : 'C';
      const sh = rnd() < 0.15 ? null : SHOP[pick];
      const bought = sh ? Math.round(sh[3][0] + 2 + rnd() * (sh[3][1] - sh[3][0])) : Math.round(4 + rnd() * 40);
      const off = t === 'off' || t === 'offw';
      // The first two banned cabinets with a purchase die inside the warranty (A3 has answers).
      const early = off && sh && t !== 'offw' && inWarranty < 2 && ++inWarranty;
      const life = early ? Math.max(1, sh[2] - 1) : off && sh ? Math.min(bought, Math.round(sh[3][0] + rnd() * (sh[3][1] - sh[3][0]))) : off ? Math.round(bought * 0.5) : bought;
      const ran = t === 'on' || t === 'offw' || off || rnd() < 0.5;
      const spendTotal = ran ? Math.round(life * (sh ? sh[4] : 3000) * (0.6 + rnd() * 0.8)) : 0;
      const r = rkLife(soc, b, adId(), { bought, created: bought, life, ran: ran && t !== 'idle' && t !== 'free' ? true : ran && t === 'free' ? false : ran, mark: off ? 'disabled' : t === 'idle' ? 'inactive' : null, reason: early ? 'ban' : off ? (rnd() < 0.8 ? 'ban' : 'restricted') : null, conflict: t === 'offw', spendTotal, balance: off ? Math.round(1000 + rnd() * 11000) : Math.round(rnd() * 20000) });
      if (sh) {
        const f = { shopId: shop(sh[0], `https://${sh[6]}.example`), priceCents: Math.round(sh[1] * (0.85 + rnd() * 0.3)), purchasedOn: day(bought), warrantyDays: sh[2], accountTypeId: type(sh[5]), order: num % 3 ? `https://${sh[6]}.example/order/${7000 + num}` : `#${7000 + num}`, daysAgo: bought };
        if (pick === 'C' && !eurDone && !off) {
          eurDone = true;
          f.currency = 'EUR';
        }
        if (pick === 'A' && batchA.length < 3 && t !== 'offw' && !early) batchA.push(r);
        else purchase([{ kind: 'rk', id: r.id }], f);
      }
    }
  }
  // An uneven batch: three cabinets for $100.00 → 33.34 + 33.33 + 33.33.
  if (batchA.length >= 2) purchase(batchA.map((r) => ({ kind: 'rk', id: r.id })), { shopId: shop('Магазин А'), priceCents: 10000, purchasedOn: day(Math.max(...batchA.map((r) => Math.round((now - Date.parse(r.createdAt)) / dayMs)))), warrantyDays: 3, accountTypeId: type('Автореги'), order: 'https://shop-a.example.com/order/A-BATCH-1', sellerNote: 'Партія з трьох кабінетів.\nПошта акаунта: farm.batch17@example.com\nІнвайт у кабінети: https://shop-a.example.com/invite/A-BATCH-1\nЗаміна протягом 3 днів, якщо бан до першого запуску.', daysAgo: 20 });
  // Purchases on a BM and on a social, and one in another currency.
  purchase([{ kind: 'bm', id: B.alpha.id }], { shopId: shop('Магазин В'), priceCents: 14000, purchasedOn: day(60), warrantyDays: 14, accountTypeId: type('Кінг'), order: '#BM-1', sellerNote: 'ID БМ: 284019553310721\nІнвайт адміна: https://business.example.com/invitation/?token=demo-4f7a91\nІнвайт діє 30 днів.\nПошта для прийняття: king.alpha@example.com', daysAgo: 60 });
  purchase([{ kind: 'bm', id: B.beta.id }], { shopId: shop('Магазин Б'), priceCents: 6500, purchasedOn: day(58), warrantyDays: 7, daysAgo: 58 });
  purchase([{ kind: 'social', id: ihor.id }], { shopId: shop('Магазин Євро'), priceCents: 4500, currency: 'EUR', purchasedOn: day(70), warrantyDays: 10, accountTypeId: type('Фарм'), sellerNote: 'Профіль: https://social.example.com/profile/ihor-demo\nПошта: ihor.demo@example.com\nКуплено в євро. Селфі-перевірку проходив продавець, документи на те саме ім\'я.', daysAgo: 70 });
  return finish(s);

  function referenceSet() {
    // Part 9 of SCENARIOS.md: every answer can be computed by hand.
    const soc = social('Соц Еталон', { created: 45 });
    const other = social('Соц Резерв', { created: 45 });
    const ref = bm('Еталон', soc, [other], { created: 40, externalId: '100200300400500' });
    const A = shop('Магазин А', 'https://shop-a.example');
    const Bs = shop('Магазин Б', 'https://shop-b.example');
    const C = shop('Магазин В', 'https://shop-v.example');
    const tA = type('Автореги');
    const tB = type('Фарм');
    const tC = type('Кінг');
    const mk = (b, name, o) => rkLife(soc, b, name, o);
    // Магазин А, партія A-1: $30 for three, bought 38 days ago, warranty 7.
    const a1 = mk(ref, 'a1', { created: 38, life: 2, ran: true, mark: 'disabled', reason: 'ban', spendTotal: 400, balance: 600 });
    const a2 = mk(ref, 'a2', { created: 38, life: 5, ran: true, mark: 'disabled', reason: 'ban', spendTotal: 1200, balance: 0 });
    const a3 = mk(ref, 'a3', { created: 38, ran: true, spendTotal: 4000, balance: 2500 });
    purchase([a1, a2, a3].map((r) => ({ kind: 'rk', id: r.id })), { shopId: A, priceCents: 3000, purchasedOn: day(38), warrantyDays: 7, accountTypeId: tA, order: 'https://shop-a.example/order/A-1', daysAgo: 38 });
    // Магазин Б, партія B-1: $100 for three (uneven: 33.34 + 33.33 + 33.33), 34 days ago, warranty 30.
    const b1 = mk(ref, 'b1', { created: 34, life: 20, ran: true, mark: 'disabled', reason: 'ban', spendTotal: 10000, balance: 3500 });
    const b2 = mk(ref, 'b2', { created: 34, ran: true, spendTotal: 16000, balance: 4000 });
    const b3 = mk(ref, 'b3', { created: 34, ran: false, balance: 5000 });
    purchase([b1, b2, b3].map((r) => ({ kind: 'rk', id: r.id })), { shopId: Bs, priceCents: 10000, purchasedOn: day(34), warrantyDays: 30, accountTypeId: tB, order: 'https://shop-b.example/order/B-1', daysAgo: 34 });
    // Магазин В: c1 in EUR, restricted (not a ban); c2 banned outside warranty.
    const c1 = mk(null, 'c1', { created: 29, life: 12, ran: true, mark: 'disabled', reason: 'restricted', spendTotal: 3000, balance: 800 });
    purchase([{ kind: 'rk', id: c1.id }], { shopId: C, priceCents: 1500, currency: 'EUR', purchasedOn: day(29), warrantyDays: 0, accountTypeId: tC, order: 'C-1', daysAgo: 29 });
    const c2 = mk(null, 'c2', { created: 25, life: 9, ran: true, mark: 'disabled', reason: 'ban', spendTotal: 4500, balance: 1200 });
    purchase([{ kind: 'rk', id: c2.id }], { shopId: C, priceCents: 2000, purchasedOn: day(25), warrantyDays: 3, accountTypeId: tC, order: 'https://shop-v.example/order/C-2', daysAgo: 25 });
    // d1: no purchase at all.
    mk(null, 'd1', { created: 15, ran: true, spendTotal: 2000, balance: 1000 });
    // A purchase on the BM itself.
    purchase([{ kind: 'bm', id: ref.id }], { shopId: Bs, priceCents: 5000, purchasedOn: day(34), warrantyDays: 7, accountTypeId: tB, order: 'BM-REF', daysAgo: 34 });
    return s;
  }

  function finish(st) {
    // The demo is built once; a validation failure here is a bug in this file.
    const res = normalize(st);
    if (!res.state) throw new Error('demo data invalid: ' + res.problems.join(' '));
    return res.state;
  }
}

/* ------------------------------------------------------- default instance */

// `?store=phone` in the page address keeps that page's data apart
// (key `soty.083.sandbox.phone`): a phone frame or a test page next to the
// sandbox then neither overwrites its data nor raises its «інша вкладка» notice.
function keyFromUrl() {
  try {
    const name = new URLSearchParams(globalThis.location?.search ?? '').get('store');
    return name && /^[a-z0-9-]{1,32}$/i.test(name) ? `${STORAGE_KEY}.${name}` : STORAGE_KEY;
  } catch {
    return STORAGE_KEY;
  }
}
export const store = createStore({ key: keyFromUrl() });
