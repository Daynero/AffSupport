// TEMPORARY stand-in for ../store.js while bm-core writes the real one.
// It implements the action names bm-ui proposed for CONTRACT.md, keeps undo as
// whole snapshots and saves to localStorage under its own key. ui.js loads it
// only when ../store.js is missing. Delete once store.js lands.

import { isoDate, DAY } from './dom.js';

const KEY = 'soty-083-sandbox-devstore';
const ME = 'Ви';
const now = () => new Date().toISOString();
const clone = (x) => structuredClone(x);

export const empty = () => ({
  version: 1,
  seq: 1,
  socials: [],
  bms: [],
  access: [],
  rks: [],
  runs: [],
  spends: [],
  purchases: [],
  shops: [],
  accountTypes: [],
});

export function createStore() {
  let state = load() ?? empty();
  let past = [];
  let future = [];
  const subs = new Set();
  const id = (p) => `${p}${state.seq++}`;

  function load() {
    try {
      const raw = localStorage.getItem(KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }
  function save() {
    try {
      localStorage.setItem(KEY, JSON.stringify(state));
    } catch {
      /* private window: the sandbox still works, it just forgets */
    }
  }
  function emit(change) {
    save();
    for (const f of subs) f(change);
  }
  let depth = 0;
  function commit(label, fn, ids = []) {
    if (depth) return fn(state);
    const before = clone(state);
    depth++;
    let res;
    try {
      res = fn(state);
    } catch (e) {
      state = before;
      throw e;
    } finally {
      depth--;
    }
    past.push({ label, state: before });
    if (past.length > 100) past.shift();
    future = [];
    emit({ type: 'commit', label, ids });
    return res;
  }

  const hist = (o, text) => (o.history ||= []).push({ at: now(), by: ME, text });
  const nextOrder = (list) => list.reduce((m, x) => Math.max(m, x.order ?? 0), 0) + 1;
  const req = (list, i, what) => {
    const x = list.find((y) => y.id === i);
    if (!x) throw new Error(`${what} не знайдено`);
    return x;
  };

  const api = {
    getState: () => state,
    subscribe(fn) {
      subs.add(fn);
      return () => subs.delete(fn);
    },
    canUndo: () => past.length > 0,
    canRedo: () => future.length > 0,
    undoLabel: () => past.at(-1)?.label ?? null,
    redoLabel: () => future.at(-1)?.label ?? null,
    undo() {
      const p = past.pop();
      if (!p) return null;
      future.push({ label: p.label, state: clone(state) });
      state = p.state;
      emit({ type: 'undo', label: p.label });
      return p.label;
    },
    redo() {
      const f = future.pop();
      if (!f) return null;
      past.push({ label: f.label, state: clone(state) });
      state = f.state;
      emit({ type: 'redo', label: f.label });
      return f.label;
    },
    transact: (label, fn) => commit(label, () => fn()),

    reset() {
      commit('Очищено', () => void Object.assign(state, empty()));
    },
    loadDemo() {
      commit('Демо-дані', () => void Object.assign(state, demo()));
    },
    exportJSON: () => JSON.stringify(state, null, 2),
    importJSON(text) {
      const data = JSON.parse(text);
      if (!data || !Array.isArray(data.socials) || !Array.isArray(data.rks)) throw new Error('Це не файл пісочниці 083');
      commit('Імпорт', () => void Object.assign(state, empty(), data));
    },

    // ---- socials
    createSocial(f) {
      return commit('Соц створено', (s) => {
        const x = { id: id('s'), name: f.name, note: f.note ?? null, state: 'ok', archived: false, order: nextOrder(s.socials), createdAt: now(), history: [] };
        hist(x, 'створено');
        s.socials.push(x);
        return x.id;
      });
    },
    updateSocial(sid, f) {
      commit('Соц змінено', (s) => Object.assign(req(s.socials, sid, 'Соц'), f));
    },
    setSocialState(sid, st) {
      commit(st === 'selfie' ? 'Соц на селфі' : 'Соц працює', (s) => {
        const x = req(s.socials, sid, 'Соц');
        x.state = st;
        x.stateBy = ME;
        x.stateAt = now();
        hist(x, st === 'selfie' ? 'вилетів на селфі' : 'знову працює');
      });
    },
    archiveSocial(sid) {
      commit('Соц в архіві', (s) => {
        const x = req(s.socials, sid, 'Соц');
        for (const b of s.bms.filter((b) => b.homeSocialId === sid && !b.archived)) {
          const other = s.access.filter((a) => a.bmId === b.id && a.socialId !== sid).map((a) => a.socialId);
          const live = other.filter((o) => !s.socials.find((y) => y.id === o)?.archived);
          if (live.length) {
            const to = live.find((o) => s.socials.find((y) => y.id === o)?.state !== 'selfie') ?? live[0];
            b.homeSocialId = to;
            for (const r of s.rks.filter((r) => r.bmId === b.id)) r.socialId = to;
            hist(b, `показ перенесено: ${x.name} в архіві`);
          } else {
            b.archived = true;
            for (const r of s.rks.filter((r) => r.bmId === b.id && !r.archived)) Object.assign(r, { archived: true, archivedAt: now(), archivedWith: sid });
          }
        }
        for (const r of s.rks.filter((r) => r.socialId === sid && !r.bmId && !r.archived)) Object.assign(r, { archived: true, archivedAt: now(), archivedWith: sid });
        x.archived = true;
        x.archivedAt = now();
        hist(x, 'в архіві');
      });
    },
    restoreSocial(sid) {
      commit('Соц відновлено', (s) => {
        const x = req(s.socials, sid, 'Соц');
        x.archived = false;
        for (const r of s.rks.filter((r) => r.archivedWith === sid)) Object.assign(r, { archived: false, archivedAt: null, archivedWith: null });
        for (const b of s.bms.filter((b) => b.homeSocialId === sid)) b.archived = false;
        hist(x, 'відновлено');
      });
    },
    deleteSocial(sid) {
      commit('Соц видалено', (s) => {
        const bmIds = s.bms.filter((b) => b.homeSocialId === sid).map((b) => b.id);
        const rkIds = s.rks.filter((r) => r.socialId === sid).map((r) => r.id);
        s.socials = s.socials.filter((x) => x.id !== sid);
        s.bms = s.bms.filter((b) => !bmIds.includes(b.id));
        s.access = s.access.filter((a) => a.socialId !== sid && !bmIds.includes(a.bmId));
        s.rks = s.rks.filter((r) => !rkIds.includes(r.id));
        s.runs = s.runs.filter((r) => !rkIds.includes(r.rkId));
        s.spends = s.spends.filter((r) => !rkIds.includes(r.rkId));
        dropTargets(s, (t) => (t.kind === 'social' && t.id === sid) || (t.kind === 'bm' && bmIds.includes(t.id)) || (t.kind === 'rk' && rkIds.includes(t.id)));
      });
    },

    // ---- BMs
    createBm(f) {
      return commit('БМ створено', (s) => {
        const x = { id: id('b'), name: f.name, extId: f.extId ?? null, note: f.note ?? null, homeSocialId: f.socialId, archived: false, order: nextOrder(s.bms.filter((b) => b.homeSocialId === f.socialId)), createdAt: now(), history: [] };
        hist(x, 'створено');
        s.bms.push(x);
        s.access.push({ bmId: x.id, socialId: f.socialId, at: now(), by: ME });
        for (const o of f.shareWith || []) if (o !== f.socialId) s.access.push({ bmId: x.id, socialId: o, at: now(), by: ME });
        return x.id;
      });
    },
    updateBm(bid, f) {
      commit('БМ змінено', (s) => Object.assign(req(s.bms, bid, 'БМ'), f));
    },
    reorderBm(bid, dir) {
      commit('Порядок БМ', (s) => {
        const b = req(s.bms, bid, 'БМ');
        const sib = s.bms.filter((x) => x.homeSocialId === b.homeSocialId && !x.archived).sort((a, c) => a.order - c.order);
        const i = sib.indexOf(b);
        const j = i + dir;
        if (j < 0 || j >= sib.length) return;
        [sib[i].order, sib[j].order] = [sib[j].order, sib[i].order];
      });
    },
    deleteBm(bid) {
      commit('БМ видалено', (s) => {
        for (const r of s.rks.filter((r) => r.bmId === bid)) {
          (r.placement ||= []).push({ at: now(), by: ME, from: { socialId: r.socialId, bmId: bid }, to: { socialId: r.socialId, bmId: null }, note: 'БМ видалено' });
          r.bmId = null;
        }
        s.bms = s.bms.filter((b) => b.id !== bid);
        s.access = s.access.filter((a) => a.bmId !== bid);
        dropTargets(s, (t) => t.kind === 'bm' && t.id === bid);
      });
    },
    shareBm(bid, sid) {
      commit('БМ пошарено', (s) => {
        if (s.access.some((a) => a.bmId === bid && a.socialId === sid)) return;
        s.access.push({ bmId: bid, socialId: sid, at: now(), by: ME });
        hist(req(s.bms, bid, 'БМ'), `доступ додано: ${req(s.socials, sid, 'Соц').name}`);
      });
    },
    unshareBm(bid, sid) {
      commit('Доступ прибрано', (s) => {
        const b = req(s.bms, bid, 'БМ');
        if (b.homeSocialId === sid) throw new Error('Спершу перенесіть показ в інший соц');
        s.access = s.access.filter((a) => !(a.bmId === bid && a.socialId === sid));
        hist(b, `доступ прибрано: ${req(s.socials, sid, 'Соц').name}`);
      });
    },
    setBmHome(bid, sid) {
      commit('Показ перенесено', (s) => {
        const b = req(s.bms, bid, 'БМ');
        const from = b.homeSocialId;
        if (!s.access.some((a) => a.bmId === bid && a.socialId === sid)) s.access.push({ bmId: bid, socialId: sid, at: now(), by: ME });
        b.homeSocialId = sid;
        b.order = nextOrder(s.bms.filter((x) => x.homeSocialId === sid));
        for (const r of s.rks.filter((r) => r.bmId === bid)) {
          (r.placement ||= []).push({ at: now(), by: ME, from: { socialId: from, bmId: bid }, to: { socialId: sid, bmId: bid } });
          r.socialId = sid;
        }
        hist(b, `показ: ${req(s.socials, from, 'Соц').name} → ${req(s.socials, sid, 'Соц').name}`);
      });
    },
    moveBmFull(bid, sid) {
      commit('БМ перенесено', (s) => {
        const b = req(s.bms, bid, 'БМ');
        const from = b.homeSocialId;
        s.access = s.access.filter((a) => !(a.bmId === bid && a.socialId === from));
        if (!s.access.some((a) => a.bmId === bid && a.socialId === sid)) s.access.push({ bmId: bid, socialId: sid, at: now(), by: ME });
        b.homeSocialId = sid;
        for (const r of s.rks.filter((r) => r.bmId === bid)) {
          (r.placement ||= []).push({ at: now(), by: ME, from: { socialId: from, bmId: bid }, to: { socialId: sid, bmId: bid } });
          r.socialId = sid;
        }
        hist(b, `перенесено повністю: ${req(s.socials, from, 'Соц').name} → ${req(s.socials, sid, 'Соц').name}`);
      });
    },

    // ---- RKs
    createRk(f) {
      return commit(f.count > 1 ? `Створено ${f.count} РК` : 'РК створено', (s) => {
        const ids = [];
        const n = Math.max(1, Math.min(100, f.count || 1));
        for (let i = 0; i < n; i++) {
          const name = n > 1 ? numbered(f.name, i) : f.name;
          const x = { id: id('r'), name, extId: n > 1 ? null : f.extId ?? null, note: f.note ?? null, socialId: f.socialId, bmId: f.bmId ?? null, mark: f.mark ?? null, reasonCode: f.reasonCode ?? null, reasonText: null, balance: f.balance ?? 0, tags: [], archived: false, order: nextOrder(s.rks), createdAt: now(), marks: [], placement: [] };
          s.rks.push(x);
          ids.push(x.id);
        }
        return ids;
      });
    },
    updateRk(rid, f) {
      commit('РК змінено', (s) => Object.assign(req(s.rks, rid, 'РК'), f));
    },
    setBalance(rid, v) {
      commit('Баланс змінено', (s) => (req(s.rks, rid, 'РК').balance = v));
    },
    setRkMark(rid, mark, reasonCode = null, reasonText = null) {
      commit(mark === 'off' ? 'Позначено вимкненим' : mark === 'idle' ? 'Позначено неактивним' : 'Позначку знято', (s) => {
        const r = req(s.rks, rid, 'РК');
        (r.marks ||= []).push({ at: now(), by: ME, from: r.mark ?? null, to: mark ?? null, reasonCode: mark === 'off' ? reasonCode : null, reasonText: mark === 'off' ? reasonText : null });
        Object.assign(r, { mark: mark ?? null, reasonCode: mark === 'off' ? reasonCode : null, reasonText: mark === 'off' ? reasonText : null });
      });
    },
    setRkReason(rid, reasonCode, reasonText) {
      commit('Причину змінено', (s) => {
        const r = req(s.rks, rid, 'РК');
        if (r.mark !== 'off') return;
        r.reasonCode = reasonCode ?? null;
        r.reasonText = reasonText ?? null;
        const last = [...(r.marks || [])].reverse().find((m) => m.to === 'off');
        if (last) Object.assign(last, { reasonCode: r.reasonCode, reasonText: r.reasonText });
      });
    },
    moveRk(rid, to) {
      commit('РК перенесено', (s) => {
        const r = req(s.rks, rid, 'РК');
        const from = { socialId: r.socialId, bmId: r.bmId ?? null };
        if (from.socialId === to.socialId && from.bmId === (to.bmId ?? null)) return;
        (r.placement ||= []).push({ at: now(), by: ME, from, to: { socialId: to.socialId, bmId: to.bmId ?? null } });
        r.socialId = to.socialId;
        r.bmId = to.bmId ?? null;
        r.order = nextOrder(s.rks);
      });
    },
    archiveRk(rid) {
      commit('РК в архіві', (s) => Object.assign(req(s.rks, rid, 'РК'), { archived: true, archivedAt: now() }));
    },
    restoreRk(rid) {
      commit('РК відновлено', (s) => Object.assign(req(s.rks, rid, 'РК'), { archived: false, archivedAt: null, archivedWith: null }));
    },
    deleteRk(rid) {
      commit('РК видалено', (s) => {
        s.rks = s.rks.filter((r) => r.id !== rid);
        s.runs = s.runs.filter((r) => r.rkId !== rid);
        s.spends = s.spends.filter((r) => r.rkId !== rid);
        dropTargets(s, (t) => t.kind === 'rk' && t.id === rid);
      });
    },

    // ---- runs (де запущений)
    addRun(rid, f) {
      return commit('Запуск додано', (s) => {
        const x = { id: id('u'), rkId: rid, text: f.text, marker: f.marker ?? null, active: true, startedAt: now(), endedAt: null };
        s.runs.push(x);
        return x.id;
      });
    },
    endRun(uid) {
      commit('Запуск зупинено', (s) => Object.assign(req(s.runs, uid, 'Запуск'), { active: false, endedAt: now() }));
    },
    removeRun(uid) {
      commit('Запуск прибрано', (s) => (s.runs = s.runs.filter((r) => r.id !== uid)));
    },

    // ---- spends
    addSpend(rid, f) {
      return commit('Витрати додано', (s) => {
        const x = { id: id('e'), rkId: rid, date: f.date, amount: f.amount };
        s.spends.push(x);
        return x.id;
      });
    },
    updateSpend(eid, f) {
      commit('Витрати змінено', (s) => Object.assign(req(s.spends, eid, 'Запис'), f));
    },
    removeSpend(eid) {
      commit('Витрати прибрано', (s) => (s.spends = s.spends.filter((x) => x.id !== eid)));
    },

    // ---- purchases
    setPurchase(target, f) {
      commit('Покупку записано', (s) => {
        let p = s.purchases.find((x) => x.targets.some((t) => t.kind === target.kind && t.id === target.id));
        if (!p) {
          p = { id: id('p'), targets: [target], createdAt: now() };
          s.purchases.push(p);
        }
        Object.assign(p, pick(f));
      });
    },
    clearPurchase(target) {
      commit('Покупку прибрано', (s) => dropTargets(s, (t) => t.kind === target.kind && t.id === target.id));
    },
    createBatch(targets, f) {
      return commit(`Партія: ${targets.length}`, (s) => {
        dropTargets(s, (t) => targets.some((x) => x.kind === t.kind && x.id === t.id));
        const p = { id: id('p'), targets: [...targets], createdAt: now(), ...pick(f) };
        s.purchases.push(p);
        return p.id;
      });
    },
    removeFromBatch(target) {
      commit('Прибрано з партії', (s) => dropTargets(s, (t) => t.kind === target.kind && t.id === target.id));
    },

    // ---- dictionaries
    createShop(f) {
      const ex = state.shops.find((x) => x.name.trim().toLowerCase() === f.name.trim().toLowerCase());
      if (ex) return ex.id;
      return commit('Магазин додано', (s) => {
        const x = { id: id('m'), name: f.name.trim(), site: f.site ?? null, note: f.note ?? null };
        s.shops.push(x);
        return x.id;
      });
    },
    updateShop(mid, f) {
      commit('Магазин змінено', (s) => Object.assign(req(s.shops, mid, 'Магазин'), f));
    },
    deleteShop(mid) {
      commit('Магазин видалено', (s) => {
        s.shops = s.shops.filter((x) => x.id !== mid);
        for (const p of s.purchases) if (p.shopId === mid) p.shopId = null;
      });
    },
    addAccountType(name) {
      const ex = state.accountTypes.find((x) => x.name.trim().toLowerCase() === name.trim().toLowerCase());
      if (ex) return ex.id;
      return commit('Тип додано', (s) => {
        const x = { id: id('t'), name: name.trim() };
        s.accountTypes.push(x);
        return x.id;
      });
    },
  };
  return api;
}

const PFIELDS = ['shopId', 'price', 'currency', 'url', 'date', 'orderNo', 'warrantyDays', 'typeId', 'note'];
const pick = (f) => Object.fromEntries(PFIELDS.filter((k) => k in f).map((k) => [k, f[k]]));
function dropTargets(s, pred) {
  for (const p of s.purchases) p.targets = p.targets.filter((t) => !pred(t));
  s.purchases = s.purchases.filter((p) => p.targets.length);
}
function numbered(name, i) {
  const m = /^(.*?)(\d+)$/.exec(name.trim());
  if (m) return m[1] + String(Number(m[2]) + i).padStart(m[2].length, '0');
  return `${name.trim()} ${i + 1}`;
}

// ---------------------------------------------------------------- demo data
// 3 socials, 8 BMs, ~60 RKs, 3 shops with distinct lifespans, purchases incl.
// one batch, a month of spends, bans inside and outside warranty, one conflict.
function demo() {
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const d = empty();
  let n = 1;
  const id = (p) => `${p}${n++}`;
  const T = Date.now();
  const ago = (days) => new Date(T - days * DAY).toISOString();
  const shops = [
    { id: id('m'), name: 'Магазин Арка', site: 'shop-a.example', price: 35, war: 3, life: [1, 8], daily: 25 },
    { id: id('m'), name: 'Магазин Буря', site: 'shop-b.example', price: 60, war: 7, life: [3, 24], daily: 40 },
    { id: id('m'), name: 'Магазин Вежа', site: 'shop-c.example', price: 120, war: 14, life: [10, 60], daily: 65 },
  ];
  d.shops = shops.map(({ id, name, site }) => ({ id, name, site, note: null }));
  d.accountTypes = [
    { id: id('t'), name: 'Автореги' },
    { id: id('t'), name: 'Фарм' },
    { id: id('t'), name: 'Кінг' },
  ];
  const SOC = ['Соц Олена', 'Соц Марк', 'Соц Ігор'];
  for (const [i, name] of SOC.entries()) d.socials.push({ id: id('s'), name, note: null, state: i === 1 ? 'selfie' : 'ok', stateAt: ago(1), stateBy: ME, archived: false, order: i + 1, createdAt: ago(60), history: [] });
  const [s1, s2, s3] = d.socials.map((x) => x.id);
  const BMS = [
    ['БМ Альфа', s1, [s3], 'on on on off on free on offw on idle'],
    ['БМ Бета', s1, [], 'on on free on idle free'],
    ['БМ Гамма', s1, [s2], 'off free on off free'],
    ['БМ Марк', s2, [s3], 'on on on free off on'],
    ['БМ Бічний', s2, [], 'free off'],
    ['БМ Ігор', s3, [s1], 'on free on off on on'],
    ['БМ Ігор-2', s3, [s2, s1], 'on on idle'],
    ['БМ Запас', s3, [], ''],
  ];
  const direct = { [s1]: 'free on idle', [s2]: 'free', [s3]: 'on free' };
  const slots = [];
  for (const [i, [name, home, share, plan]] of BMS.entries()) {
    const b = { id: id('b'), name, extId: String(100000000000000 + i * 7919), note: null, homeSocialId: home, archived: false, order: i + 1, createdAt: ago(50), history: [] };
    d.bms.push(b);
    d.access.push({ bmId: b.id, socialId: home, at: ago(50), by: ME });
    for (const o of share) d.access.push({ bmId: b.id, socialId: o, at: ago(30), by: ME });
    slots.push([home, b.id, plan]);
  }
  for (const [sid, plan] of Object.entries(direct)) slots.push([sid, null, plan]);
  let k = 0;
  const batch = [];
  for (const [sid, bmId, plan] of slots) {
    for (const t of plan.split(' ').filter(Boolean)) {
      k++;
      const u = rnd();
      const shopI = t.startsWith('off') ? (u < 0.6 ? 0 : u < 0.9 ? 1 : 2) : t === 'on' ? (u < 0.2 ? 0 : u < 0.6 ? 1 : 2) : u < 0.4 ? 0 : u < 0.75 ? 1 : 2;
      const sh = rnd() < 0.15 ? null : shops[shopI];
      const bought = sh ? Math.round(sh.life[0] + 2 + rnd() * (sh.life[1] - sh.life[0])) : Math.round(4 + rnd() * 40);
      const off = t.startsWith('off');
      const life = off && sh ? Math.min(bought, Math.round(sh.life[0] + rnd() * (sh.life[1] - sh.life[0]))) : bought;
      const r = { id: id('r'), name: `РК ${String(k).padStart(2, '0')}`, extId: `act_${(1e9 + k * 104729).toString()}`, note: null, socialId: sid, bmId, mark: off ? 'off' : t === 'idle' ? 'idle' : null, reasonCode: off ? (rnd() < 0.8 ? 'ban' : 'limit') : null, reasonText: null, balance: off ? Math.round(10 + rnd() * 110) : Math.round(rnd() * 200), tags: [], archived: false, order: k, createdAt: ago(bought), marks: [], placement: [] };
      if (off) r.marks.push({ at: ago(bought - life), by: ME, from: null, to: 'off', reasonCode: r.reasonCode, reasonText: null });
      if (t === 'idle') r.marks.push({ at: ago(2), by: ME, from: null, to: 'idle', reasonCode: null, reasonText: null });
      d.rks.push(r);
      if (t === 'on' || t === 'offw') d.runs.push({ id: id('u'), rkId: r.id, text: `Офер ${['Nutra', 'Gambling', 'Crypto', 'Dating'][k % 4]} · кампанія ${k}`, marker: ['green', 'blue', 'purple', 'honey'][k % 4], active: true, startedAt: ago(Math.min(bought, 6)), endedAt: null });
      const ever = t === 'on' || off || rnd() < 0.5;
      if (ever) {
        const daily = (sh ? sh.daily : 30) * (0.6 + rnd() * 0.8);
        for (let dd = Math.max(0, bought - life); dd < bought && dd < 45; dd++) if (rnd() < 0.85) d.spends.push({ id: id('e'), rkId: r.id, date: isoDate(T - dd * DAY), amount: Math.round(daily * (0.5 + rnd())) });
      }
      if (sh) {
        if (shopI === 1 && batch.length < 4 && rnd() < 0.5) batch.push({ r, bought, sh });
        else d.purchases.push({ id: id('p'), targets: [{ kind: 'rk', id: r.id }], shopId: sh.id, price: Math.round(sh.price * (0.85 + rnd() * 0.3)), currency: 'USD', url: `https://${sh.site}/order/${1000 + k}`, date: isoDate(T - bought * DAY), orderNo: String(1000 + k), warrantyDays: sh.war, typeId: d.accountTypes[k % 3].id, note: null, createdAt: ago(bought) });
      }
    }
  }
  if (batch.length) d.purchases.push({ id: id('p'), targets: batch.map((x) => ({ kind: 'rk', id: x.r.id })), shopId: shops[1].id, price: 60 * batch.length, currency: 'USD', url: 'https://shop-b.example/order/batch-77', date: isoDate(T - batch[0].bought * DAY), orderNo: 'batch-77', warrantyDays: 7, typeId: d.accountTypes[1].id, note: 'Партія з чотирьох', createdAt: ago(batch[0].bought) });
  d.purchases.push({ id: id('p'), targets: [{ kind: 'bm', id: d.bms[0].id }], shopId: shops[2].id, price: 140, currency: 'USD', url: 'https://shop-c.example/order/bm-1', date: isoDate(T - 40 * DAY), orderNo: 'bm-1', warrantyDays: 14, typeId: d.accountTypes[2].id, note: null, createdAt: ago(40) });
  d.purchases.push({ id: id('p'), targets: [{ kind: 'bm', id: d.bms[7].id }], shopId: shops[1].id, price: 65, currency: 'USD', url: null, date: isoDate(T - 9 * DAY), orderNo: null, warrantyDays: 7, typeId: null, note: 'Ще не запускали', createdAt: ago(9) });
  d.purchases.push({ id: id('p'), targets: [{ kind: 'social', id: s2 }], shopId: shops[2].id, price: 45, currency: 'EUR', url: null, date: isoDate(T - 55 * DAY), orderNo: null, warrantyDays: null, typeId: d.accountTypes[2].id, note: null, createdAt: ago(55) });
  d.seq = n;
  return d;
}
