// map.js — the bubble map for 083: socials → BMs → cabinets as nested soft bubbles.
// Physics, drawing and gestures come from the approved prototype (prototype/index.html)
// unchanged; what is new is that the map mirrors the store instead of owning data.
// After every store change the map reconciles its bubbles with the snapshot.
// API: CONTRACT.md, section 7.

import { sel, StoreError, RK_STATES, MARK_REASONS } from './store.js';

const TAU = Math.PI * 2;
const HOLD = 260; // ms: touch hold that grabs a bubble (US4-1)
const HOLD_SLOP = 8; // px a finger may tremble during the hold
const MOUSE_SLOP = 4; // px a mouse moves to grab at once
const NARROW = 700; // px: socials stack one under another below this width
const MEMBRANE_POINTS = { social: 80, bm: 52, rk: 20, ghost: 40 };
const IDLE_AFTER = 4000; // ms without input before the ambient wobble settles and the loop sleeps

/* ------------------------------------------------------------------ colour */
// Every colour comes from the token layer (tokens.css) through CSS custom
// properties on the host. Shades for gradients are derived by mixing them.

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const clampMid = (v, a, b) => (a > b ? (a + b) / 2 : clamp(v, a, b));
function parseColor(str) {
  if (!str) return null;
  let m = /^#([0-9a-f]{3,8})$/i.exec(str.trim());
  if (m) {
    let h = m[1];
    if (h.length <= 4) h = [...h].map((c) => c + c).join('');
    return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16), a: h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1 };
  }
  m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)$/i.exec(str.trim());
  if (m) return { r: +m[1], g: +m[2], b: +m[3], a: m[4] == null ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : +m[4] };
  m = /^color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+%?))?\s*\)$/i.exec(str.trim());
  if (m) return { r: +m[1] * 255, g: +m[2] * 255, b: +m[3] * 255, a: m[4] == null ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : +m[4] };
  return null;
}
const cssMade = new WeakMap(); // colour object -> Map(alpha in 1/1000 -> string)
function css(c, a = 1) {
  let m = cssMade.get(c);
  if (!m) cssMade.set(c, (m = new Map()));
  const k = Math.round(a * 1000);
  let v = m.get(k);
  if (v === undefined) {
    v = `rgba(${Math.round(c.r)},${Math.round(c.g)},${Math.round(c.b)},${+(a * (c.a ?? 1)).toFixed(3)})`;
    if (m.size > 1200) m.clear();
    m.set(k, v);
  }
  return v;
}
const mix = (a, b, t) => ({ r: a.r + (b.r - a.r) * t, g: a.g + (b.g - a.g) * t, b: a.b + (b.b - a.b) * t, a: 1 });
function toHsl({ r, g, b }) {
  r /= 255;
  g /= 255;
  b /= 255;
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  const l = (mx + mn) / 2;
  if (mx === mn) return { h: 0, s: 0, l };
  const d = mx - mn;
  const s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
  const h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: h / 6, s, l };
}
function fromHsl({ h, s, l }) {
  const f = (p, q, t) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  if (!s) return { r: l * 255, g: l * 255, b: l * 255, a: 1 };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return { r: f(p, q, h + 1 / 3) * 255, g: f(p, q, h) * 255, b: f(p, q, h - 1 / 3) * 255, a: 1 };
}
const tone = (c, dl, ds = 0) => {
  const x = toHsl(c);
  return fromHsl({ h: x.h, s: clamp(x.s + ds, 0, 1), l: clamp(x.l + dl, 0, 1) });
};
const lum = (c) => (0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b) / 255;

// Fallbacks are the dark-theme values of tokens.css, for a page that forgot to load it.
const TOKENS = {
  honey: ['--color-primary-solid', '#ffb51b'],
  honeyText: ['--color-primary-text', '#ffcf52'],
  honeyOn: ['--color-primary-on-solid', '#2d1a05'],
  violet: ['--color-secondary-solid', '#9b7aee'],
  violetText: ['--color-secondary-text', '#bca7f7'],
  violetOn: ['--color-secondary-on-solid', '#17102b'],
  ok: ['--color-success-solid', '#56d597'],
  okOn: ['--color-success-on-solid', '#06251a'],
  err: ['--color-error-solid', '#f4776a'],
  errOn: ['--color-error-on-solid', '#2d0c08'],
  warn: ['--color-warning-solid', '#f2c14e'],
  info: ['--color-info-solid', '#6ba5ee'],
  ink: ['--color-text', '#f6f2f8'],
  mut: ['--color-text-muted', '#b8adbe'],
  bg: ['--color-bg', '#120f17'],
  sf: ['--color-surface', '#1c1725'],
  sub: ['--color-surface-subtle', '#171220'],
  sf2: ['--color-surface-muted', '#241d2f'],
  sf3: ['--color-surface-raised', '#2b2338'],
  bd: ['--color-border', '#382f43'],
  bd2: ['--color-border-strong', '#51435e'],
  focus: ['--color-focus-ring', '#bca7f7'],
  white: ['--color-white', '#ffffff'],
  black: ['--color-black', '#000000'],
};

function readPalette(host) {
  const probe = document.createElement('span');
  probe.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;visibility:hidden';
  host.appendChild(probe);
  const t = {};
  for (const [k, [name, fb]] of Object.entries(TOKENS)) {
    probe.style.color = '';
    probe.style.color = `var(${name}, ${fb})`;
    t[k] = parseColor(getComputedStyle(probe).color) || parseColor(fb);
  }
  probe.remove();
  const dark = lum(t.bg) < 0.45;
  const P = { ...t, dark };
  // Cabinet states (fill light → dark, rim), as in the prototype.
  P.rk = {
    running: [tone(t.ok, 0.21, 0.18), tone(t.ok, -0.22, 0.06), css(t.white, 0.35)].map((c) => (typeof c === 'string' ? c : css(c))),
    free: [css(mix(t.sf3, t.ink, 0.12)), css(t.sub), css(mix(t.ink, t.mut, 0.5))],
    disabled: [css(tone(t.err, 0.12), 0.62), css(tone(t.err, -0.43, -0.22), 0.75), css(t.err)],
    inactive: [css(mix(t.sf3, t.ink, 0.06)), css(t.sf2), css(mix(t.mut, t.bd2, 0.5))],
    archived: [css(t.sf2, 0.8), css(t.sub, 0.8), css(t.mut, 0.7)],
  };
  P.icon = { running: css(t.okOn, 0.88), disabled: css(tone(t.err, 0.2)), inactive: css(mix(t.ink, t.mut, 0.5)), archived: css(t.mut) };
  P.burst = { running: css(t.ok), free: css(mix(t.ink, t.mut, 0.5)), disabled: css(t.err), inactive: css(t.mut), archived: css(t.mut) };
  P.tones = {
    secondary: [css(tone(t.violet, 0.15, 0.2)), css(tone(t.violet, -0.15, -0.05)), css(t.violetOn)],
    success: [css(tone(t.ok, 0.21, 0.18)), css(tone(t.ok, -0.22, 0.06)), css(t.okOn)],
    primary: [css(tone(t.honey, 0.22)), css(tone(t.honey, -0.08)), css(t.honeyOn)],
    error: [css(tone(t.err, 0.12)), css(tone(t.err, -0.25, -0.2)), css(t.errOn)],
    muted: [css(t.sf3), css(t.sf2), css(t.ink)],
    none: [css(t.sf3), css(t.sf), css(t.ink)],
  };
  P.bm = [css(mix(t.sf3, t.violet, 0.12)), css(mix(t.sf2, t.violet, 0.04)), css(t.sf)];
  P.soc = dark
    ? [css(mix(t.violet, t.bg, 0.3), 0.42), css(mix(t.violet, t.bg, 0.78), 0.55), css(mix(t.violet, t.bg, 0.86), 0.72)]
    : [css(mix(t.violet, t.bg, 0.7), 0.5), css(mix(t.violet, t.bg, 0.86), 0.5), css(mix(t.violet, t.bg, 0.92), 0.6)];
  P.socSelfie = dark
    ? [css(mix(t.err, t.bg, 0.62), 0.42), css(mix(t.err, t.bg, 0.84), 0.6), css(mix(t.err, t.bg, 0.9), 0.75)]
    : [css(mix(t.err, t.bg, 0.8), 0.5), css(mix(t.err, t.bg, 0.9), 0.5), css(mix(t.err, t.bg, 0.94), 0.6)];
  P.outline = css(dark ? t.sub : t.bg, 0.82);
  P.chip = { violet: css(tone(t.violet, 0.15)), honey: css(mix(t.honey, t.mut, 0.3)), ok: css(tone(t.ok, dark ? 0.15 : -0.15)), err: css(tone(t.err, dark ? 0.1 : -0.12)) };
  P.ghostLabel = css(dark ? tone(t.honey, 0.3) : tone(t.honey, -0.3));
  P.ghostKeyHot = css(tone(t.honey, 0.22));
  P.socSelfieInk = css(dark ? tone(t.err, 0.25) : tone(t.err, -0.2));
  P.violetLight = css(tone(t.violet, 0.15, 0.2));
  return P;
}

/* -------------------------------------------------------------------- node */

class Node {
  constructor(kind, key, id) {
    this.kind = kind;
    this.key = key;
    this.id = id;
    this.N = MEMBRANE_POINTS[kind];
    this.kids = [];
    this.parent = null;
    this.x = 0;
    this.y = 0;
    this.vx = 0;
    this.vy = 0;
    this.r = 20;
    this.tr = 20;
    this.sc = 1;
    this.sv = 0;
    this.a = 0;
    this.hid = false;
    this.d = new Float32Array(this.N);
    this.v = new Float32Array(this.N);
    this.tp = new Float32Array(this.N);
    this.tn = new Float32Array(this.N);
    this.live = true; // the membrane moves or was touched; false = exactly at rest
    this.dm = 0; // largest |displacement| of the membrane, px
    this.dmin = 0; // deepest dent, px (negative)
    this.cosN = Math.cos(Math.PI / this.N); // the blob of an undisturbed membrane is a circle of r·cosN
    this.sx = NaN; // where its sprite was drawn last frame, device px
    this.sy = NaN;
    this.data = null; // the record from the current snapshot
    this.origin = null;
    this.seek = null;
    this.seekNext = null;
    this.pendingDrop = null;
    this.tnShow = 0;
    this.st = 'free';
    this.conflict = false;
    this.dim = false;
    this.lit = 0; // 0..1, eased: part of a lit BM bond
    this.metric = null;
  }
}
const add = (p, c) => {
  c.parent = p;
  p.kids.push(c);
};
const rem = (c) => {
  const p = c.parent;
  if (p) p.kids.splice(p.kids.indexOf(c), 1);
  c.parent = null;
};
const anc = (a, b) => {
  for (let x = b; x; x = x.parent) if (x === a) return true;
  return false;
};
const socOf = (nd) => {
  while (nd && nd.kind !== 'social') nd = nd.parent;
  return nd;
};
const draggable = (nd) => nd.kind === 'rk' || nd.kind === 'bm';
const canEnter = (c, k) => !k.hid && (c.kind === 'rk' ? k.kind === 'social' || k.kind === 'bm' : c.kind === 'bm' ? k.kind === 'social' : false);
const isFinal = (c, p) => (c.kind === 'rk' ? p.kind === 'bm' || p.kind === 'social' : p.kind === 'social');
const adiff = (a, b) => {
  let d = (a - b) % TAU;
  if (d > Math.PI) d -= TAU;
  if (d < -Math.PI) d += TAU;
  return d;
};

/* --------------------------------------------------------------------- map */

export function createMap(host, store, { autoHeight = true } = {}) {
  if (!host) throw new Error('createMap: host element is required');
  if (getComputedStyle(host).position === 'static') host.style.position = 'relative';

  const cv = document.createElement('canvas');
  cv.className = 'map-canvas';
  cv.tabIndex = 0;
  cv.setAttribute('role', 'application');
  cv.setAttribute('aria-roledescription', 'карта');
  cv.setAttribute('aria-label', 'Карта акаунтів. Стрілки — вибір, M — перенести, C — скопіювати ID.');
  cv.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:pan-y;-webkit-user-select:none;user-select:none;-webkit-touch-callout:none;outline:none';
  const hidden = 'position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0';
  const live = document.createElement('div');
  live.setAttribute('aria-live', 'polite');
  live.setAttribute('role', 'status');
  live.style.cssText = hidden;
  const summary = document.createElement('p');
  summary.id = 'map-summary-' + Math.random().toString(36).slice(2, 8);
  summary.style.cssText = hidden;
  cv.setAttribute('aria-describedby', summary.id);
  host.append(cv, live, summary);
  let ctx = cv.getContext('2d'); // swapped for a moment while a sprite is painted

  /* ---- state */
  let state = store.getState();
  let P = readPalette(host);
  let FONT = getComputedStyle(host).fontFamily || 'Inter, system-ui, sans-serif';
  const rmQuery = matchMedia('(prefers-reduced-motion: reduce)');
  let RM = rmQuery.matches;
  let S = 1;
  let W = 0;
  let H = 0;
  let DPR = 1;
  let narrow = false;
  let mode = 'state';
  let metricFn = null;
  let groupFn = null;
  let MAXM = 1;
  let filter = { match: null, showGhosts: true, showArchive: false };
  let highlight = null; // Set of ids
  let selected = null; // { kind, id }
  let hold = null;
  let drag = null;
  let hov = null;
  let ptr = { x: 0, y: 0, in: false };
  let parts = [];
  let ripples = [];
  let T = 0;
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const anchors = new Map();
  // Space a panel or a sheet covers on the host's edges. It lies over the
  // map: the layout does not move for it (owner, 09.12). Only the centre of
  // a zoom step, zoomTo() and the keyboard's «bring into view» count it.
  let inset = { top: 0, right: 0, bottom: 0, left: 0 };
  const area = () => ({ x: 0, y: 0, w: W, h: H });
  const root = { kind: 'root', key: 'root', kids: [], x: 0, y: 0, r: 1e6, parent: null };
  const nodes = [];
  const byKey = new Map();
  const listeners = new Map();
  // `anchor`: a world point pinned to a screen point while the scale eases
  // (zoom around the cursor). `target`: a bubble the camera follows (zoomTo).
  const cam = { x: 0, y: 0, k: 1, tx: 0, ty: 0, tk: 1, target: null, anchor: null };
  let focusNode = null;
  let kbMove = null; // { node, targets, i }
  let raf = 0;
  let sleeping = true;
  let lastActive = performance.now();
  let calm = 0;
  let frames = [];
  // Opt-in frame breakdown for measuring (map.profile(true)); off costs nothing.
  let prof = null;
  let pairs = 0; // collision pairs examined this frame
  let destroyed = false;
  let relayoutAt = 0;
  const pointers = new Map();
  let pinch = null;
  let pan = null;
  let lastTap = { key: null, t: 0 };

  const emit = (type, data) => {
    for (const fn of listeners.get(type) || []) {
      try {
        fn(data);
      } catch (e) {
        console.error('[map] listener failed', e);
      }
    }
  };
  const visibleSocials = () => root.kids.filter((k) => !k.hid);
  const FS = () => clamp(S, 0.92, 1.45) / Math.max(1, cam.k * 0.7);
  // The type size follows the scale and the zoom, so during any camera or
  // layout move it differs every frame. Measuring each label at each size
  // was most of a frame (measureText: 626 of 984 ms of script while a panel
  // opened). A width is not simply proportional to the size (a system face
  // tracks small sizes wider), but it is smooth: measure at a few reference
  // sizes, once, and interpolate between the two nearest.
  const REF = [5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 16, 18, 20, 22, 24, 28, 32, 40, 48, 64, 96, 128];
  let fontW = 500;
  let fontPx = 10;
  // What tw() measures with: a weight and a size on screen, css px.
  const measureAs = (w, px) => {
    fontW = w;
    fontPx = px;
  };
  // Rims, rings and dashes are in world px and grow with the zoom. Past 2.5×
  // they stop: closer than that a 1.6 px rim would be a band (27 px at 17×).
  const thinAt = (ck) => (ck > 2.5 ? 2.5 / ck : 1);
  let TH = 1; // thinAt(cam.k), set for each frame
  // Type grows with the zoom up to here, then keeps its size on screen.
  const zoomType = () => Math.min(cam.k, 1 / 0.7);
  const ss = (v, a, b) => {
    const t = clamp((v - a) / (b - a), 0, 1);
    return t * t * (3 - 2 * t);
  };
  const widths = new Map();
  let mctx = null;
  let mW = 0; // weight·1000 + size the measuring context is set to
  // Width per 1 px of size, at one reference size.
  function emWidth(text, size) {
    const key = fontW + '|' + size + '|' + text;
    let w = widths.get(key);
    if (w === undefined) {
      if (!mctx) mctx = document.createElement('canvas').getContext('2d');
      if (mW !== fontW * 1000 + size) {
        mctx.font = `${fontW} ${size}px ${FONT}`;
        mW = fontW * 1000 + size;
      }
      w = mctx.measureText(text).width / size;
      if (widths.size > 20000) widths.clear();
      widths.set(key, w);
    }
    return w;
  }
  function tw(text) {
    const px = fontPx;
    const last = REF.length - 1;
    if (px <= REF[0]) return emWidth(text, REF[0]) * px;
    if (px >= REF[last]) return emWidth(text, REF[last]) * px;
    let i = 1;
    while (REF[i] < px) i++;
    const a = REF[i - 1];
    const b = REF[i];
    const wa = emWidth(text, a);
    return (wa + ((emWidth(text, b) - wa) * (px - a)) / (b - a)) * px;
  }

  /* ---- node bookkeeping */
  function mk(kind, key, id, parent) {
    const nd = new Node(kind, key, id);
    add(parent, nd);
    nodes.push(nd);
    byKey.set(key, nd);
    return nd;
  }
  function drop(nd) {
    for (const k of [...nd.kids]) {
      rem(k);
      add(nd.parent || root, k);
    }
    rem(nd);
    dropOwn(nd);
    nodes.splice(nodes.indexOf(nd), 1);
    byKey.delete(nd.key);
    if (focusNode === nd) focusNode = null;
    if (hov === nd) hov = null;
    if (drag === nd) drag = null;
    if (hold?.nd === nd) hold = null;
  }
  const keyFor = {
    social: (id) => 'soc:' + id,
    bm: (id) => 'bm:' + id,
    rk: (id) => 'rk:' + id,
    ghost: (bmId, socialId) => `g:${bmId}:${socialId}`,
  };
  const nodeOf = (t) => {
    if (!t) return null;
    if (t.kind === 'ghost') return byKey.get(keyFor.ghost(t.bmId, t.socialId)) || null;
    const k = t.kind === 'social' ? keyFor.social(t.id) : t.kind === 'bm' ? keyFor.bm(t.id) : t.kind === 'rk' ? keyFor.rk(t.id) : null;
    return (k && byKey.get(k)) || null;
  };
  const targetOf = (nd) => (nd ? (nd.kind === 'ghost' ? { kind: 'bm', id: nd.data.bmId, ghostOf: nd.data.socialId } : { kind: nd.kind, id: nd.id }) : null);
  const bmNodeOfGhost = (g) => byKey.get(keyFor.bm(g.data.bmId));
  const ghostsOf = (bmNode) => nodes.filter((g) => g.kind === 'ghost' && g.data.bmId === bmNode.id);
  const down = (socNode) => socNode?.data?.accessState === 'selfie';
  // What a bubble is called on the map: a BM by its name, else the short ID.
  const shown = (nd) => (nd.kind === 'bm' ? sel.bmShort(nd.data) : nd.kind === 'ghost' ? sel.bmShort(bmNodeOfGhost(nd)?.data) : nd.kind === 'rk' ? sel.rkShort(nd.data) : nd.data?.name ?? '');

  /* ---- reconcile: make the bubbles match the snapshot */
  function desiredTree(s) {
    const want = new Map(); // key -> { kind, id, parentKey, data, hid }
    for (const soc of s.socials) want.set(keyFor.social(soc.id), { kind: 'social', id: soc.id, parentKey: 'root', data: soc, hid: !!soc.archivedAt && !filter.showArchive });
    for (const b of s.bms) {
      const soc = want.get(keyFor.social(b.displaySocialId));
      want.set(keyFor.bm(b.id), { kind: 'bm', id: b.id, parentKey: keyFor.social(b.displaySocialId), data: b, hid: !soc || soc.hid });
    }
    for (const r of s.rks) {
      const pk = r.bmId ? keyFor.bm(r.bmId) : keyFor.social(r.socialId);
      const parent = want.get(pk);
      want.set(keyFor.rk(r.id), { kind: 'rk', id: r.id, parentKey: pk, data: r, hid: !parent || parent.hid || (!!r.archivedAt && !filter.showArchive) });
    }
    for (const a of s.bmAccess) {
      const b = want.get(keyFor.bm(a.bmId));
      if (!b || b.data.displaySocialId === a.socialId) continue;
      const soc = want.get(keyFor.social(a.socialId));
      want.set(keyFor.ghost(a.bmId, a.socialId), { kind: 'ghost', id: a.bmId + ':' + a.socialId, parentKey: keyFor.social(a.socialId), data: a, hid: !filter.showGhosts || !soc || soc.hid || b.hid });
    }
    return want;
  }

  function reconcile(change) {
    state = store.getState();
    infoV++; // what bubbles say up close is read again
    restFrames = 0;
    const want = desiredTree(state);
    const bulk = !change || ['import', 'demo', 'reset', 'external', 'init'].includes(change.type);
    if (bulk) textRush = true; // a whole new map: its labels are painted at once
    const fresh = [];
    // 1. create, in tree order so parents exist first
    for (const [key, w] of want) {
      let nd = byKey.get(key);
      if (!nd) {
        const parent = w.parentKey === 'root' ? root : byKey.get(w.parentKey);
        nd = mk(w.kind, key, w.id, parent || root);
        fresh.push(nd);
      }
      nd.data = w.data;
    }
    // 2. move to the desired parent
    let animated = 0;
    for (const [key, w] of want) {
      const nd = byKey.get(key);
      const parent = w.parentKey === 'root' ? root : byKey.get(w.parentKey);
      if (!parent) continue;
      if (nd.pendingDrop) {
        // The decision is a store change that touches this bubble. Whatever it
        // was, the bubble then follows the snapshot: a BM given a reserve
        // access goes back home, its key copy stays where it was dropped.
        const decided = !!change && !['filter', 'init'].includes(change.type) && (change.touched?.[nd.kind === 'bm' ? 'bms' : 'rks'] || []).includes(nd.id);
        if (!decided && w.parentKey === nd.pendingDrop.fromKey) continue; // still waiting for the decision
        nd.pendingDrop = null;
      }
      if (nd === drag) continue;
      if (nd.parent === parent) {
        if (nd.seek && nd.seek !== parent) {
          nd.seek = null;
          nd.origin = null;
        }
        continue;
      }
      if (nd.seek === parent) continue;
      if (bulk || RM || fresh.includes(nd) || nd.hid || animated > 24) {
        place(nd, parent);
      } else {
        nd.origin = nd.parent;
        nd.seek = parent;
        nd.seekMode = 'sync';
        animated++;
      }
    }
    // 3. remove what is gone
    for (const nd of [...nodes]) {
      if (want.has(nd.key)) continue;
      if (!bulk && !nd.hid && nd.a > 0.2 && !RM) burst(nd.x, nd.y, nd.kind === 'ghost' ? css(P.honeyText) : nd.kind === 'rk' ? P.burst[nd.st] : P.violetLight, nd.kind === 'rk' ? 5 : 7, 0.8);
      drop(nd);
    }
    // 4. hidden flags, derived state, positions of new bubbles
    for (const [key, w] of want) byKey.get(key).hid = w.hid;
    refreshDerived();
    if (bulk) {
      seedPositions(true);
    } else {
      for (const nd of fresh) {
        const p = nd.parent;
        if (p === root) {
          const A = area();
          nd.x = A.x + A.w / 2;
          nd.y = A.y + A.h / 2;
        } else {
          const a = rnd() * TAU;
          const dd = rnd() * (p.r || 40) * 0.3;
          nd.x = p.x + Math.cos(a) * dd;
          nd.y = p.y + Math.sin(a) * dd + (nd.kind === 'ghost' ? (p.r || 40) * 0.25 : 0);
          const b = nd.kind === 'ghost' && bmNodeOfGhost(nd);
          if (b && b.parent === p && b.seek) {
            // the BM was dropped here and is on its way home: the copy grows in its place
            nd.x = b.x;
            nd.y = b.y;
          }
        }
        nd.r = nd.tr = targetR(nd);
        nd.sc = 0.3;
        nd.sv = 0.1;
        nd.a = nd.hid ? 0 : 0.4;
      }
    }
    if (focusNode && !byKey.has(focusNode.key)) focusNode = null;
    if (cam.target && (!byKey.has(cam.target.key) || cam.target.hid)) zoomTo(cam.target.hid ? targetOf(cam.target) : null);
    relayout();
    // Other data is another map: it opens whole, at once.
    if (change && (change.type === 'import' || change.type === 'demo' || change.type === 'reset')) {
      cam.target = null;
      cam.anchor = null;
      cam.k = cam.tk = 1;
      cam.x = cam.tx = W / 2;
      cam.y = cam.ty = H / 2;
      emitPath();
    }
    updateSummary();
    wakeLoop();
  }
  function place(nd, parent) {
    rem(nd);
    add(parent, nd);
    nd.seek = null;
    nd.origin = null;
    const a = rnd() * TAU;
    const d = rnd() * (parent.r || 40) * 0.3;
    const dx = parent.x + Math.cos(a) * d - nd.x;
    const dy = parent.y + Math.sin(a) * d - nd.y;
    move(nd, dx, dy);
    nd.sc = 0.6;
    nd.sv = 0.08;
  }
  function refreshDerived() {
    MAXM = 1;
    for (const nd of nodes) {
      if (nd.kind !== 'rk') continue;
      const r = nd.data;
      nd.st = sel.stateOf(state, r);
      nd.conflict = sel.hasConflict(state, r);
      nd.metric = mode === 'analytics' && metricFn ? safeMetric(r) : null;
      if (nd.metric && !nd.hid) MAXM = Math.max(MAXM, nd.metric.v);
    }
    for (const nd of nodes) {
      nd.dim = dimmed(nd);
      nd.group = mode === 'analytics' && groupFn && (nd.kind === 'bm' || nd.kind === 'social') && !nd.hid ? safeGroup(nd) : null;
    }
  }
  function safeGroup(nd) {
    try {
      const g = groupFn({ kind: nd.kind, id: nd.id });
      return typeof g === 'string' && g ? g : null;
    } catch (e) {
      console.error('[map] group failed', e);
      return null;
    }
  }
  function safeMetric(r) {
    try {
      const m = metricFn(r);
      return m && Number.isFinite(m.v) && m.v >= 0 ? m : null;
    } catch (e) {
      console.error('[map] metric failed', e);
      return null;
    }
  }
  function dimmed(nd) {
    if (nd.kind === 'rk') {
      if (filter.match) {
        try {
          if (!filter.match(nd.data)) return true;
        } catch {}
      }
      if (mode === 'analytics' && !nd.metric) return true;
      if (highlight && !highlight.has(nd.id) && !(nd.parent && highlight.has(nd.parent.id)) && !highlight.has(nd.data.socialId)) return true;
      return false;
    }
    if (highlight && (nd.kind === 'bm' || nd.kind === 'social')) {
      if (highlight.has(nd.id)) return false;
      return !nd.kids.some((k) => highlight.has(k.id) || k.kids?.some((x) => highlight.has(x.id)));
    }
    return false;
  }
  function updateSummary() {
    const socs = state.socials.filter((s) => !s.archivedAt);
    let on = 0;
    let off = 0;
    let rks = 0;
    for (const r of state.rks) {
      const st = sel.stateOf(state, r);
      if (st === 'archived') continue;
      rks++;
      if (st === 'running') on++;
      if (st === 'disabled') off++;
    }
    summary.textContent = socs.length ? `На карті ${socs.length} соц., ${state.bms.filter((b) => socs.some((s) => s.id === b.displaySocialId)).length} БМ, ${rks} РК: ${on} запущено, ${off} вимкнено.` : 'Карта порожня.';
  }

  /* ---- sizes and layout */
  // Radius a bubble wants at scale `sc`. With `live`, containers sum their
  // children's current animated radii instead (so growth eases in).
  function radiusAt(nd, sc, live) {
    const kr = (k) => (live ? k.tr : radiusAt(k, sc, false));
    if (nd.kind === 'rk') {
      if (mode !== 'analytics') return (narrow ? 12.5 : 13) * sc;
      const m = nd.metric;
      return (m ? 6 + 17 * Math.sqrt(m.v / MAXM) : 6) * sc;
    }
    if (nd.kind === 'ghost') return 30 * sc;
    let s = 0;
    const g = Math.min(1, sc); // gaps shrink with dense maps, never grow past the prototype's
    if (nd.kind === 'bm') {
      for (const k of nd.kids) if (!k.hid) s += (kr(k) + 3.5 * g) ** 2;
      return Math.max(36 * sc, Math.sqrt(s) * 1.38 + 22 * sc);
    }
    if (nd.kind === 'social') {
      for (const k of nd.kids) if (!k.hid) s += (kr(k) + 8 * g) ** 2;
      // room for the title: its type never shrinks below 0.92, so on dense maps it needs more than 50·sc
      return Math.sqrt(s) * 1.2 + Math.max(50 * sc, 30 * Math.min(1.5, sc) + 27 * clamp(sc, 0.92, 1.45) - 10);
    }
    return 20;
  }
  function targetR(nd) {
    const r = radiusAt(nd, S, true);
    if (nd.kind !== 'social') return r;
    const a = anchors.get(nd.key);
    return Math.max(a ? a.r : 0, r);
  }
  const naturalAtUnit = (nd) => radiusAt(nd, 1, false);
  // Socials fill the window: rows of bubbles, each social's share of a row is
  // proportional to its content, and S scales every bubble to fit (FR-019а).
  function relayout() {
    relayoutAt = T;
    const socs = visibleSocials();
    anchors.clear();
    if (!socs.length || !W) return;
    const A = area();
    const nr = socs.map((s) => Math.max(110, naturalAtUnit(s)));
    if (narrow) {
      const R = A.w * 0.46;
      let y = A.y + 12;
      socs.forEach((s, i) => {
        // an empty social needs room only for its title and the hint
        const empty = !s.kids.some((k) => !k.hid);
        const r = empty ? R * 0.6 : Math.max(R * 0.55, Math.min(R, R * Math.sqrt(nr[i] / Math.max(...nr)) * 1.25));
        y += r;
        anchors.set(s.key, { x: A.x + A.w / 2, y, r });
        y += r + 22;
      });
      const want = Math.max(y + 10 + inset.bottom, 0);
      if (autoHeight && Math.abs(host.clientHeight - want) > 2) host.style.height = want + 'px';
      computeFit();
      return;
    }
    if (autoHeight && host.style.height) host.style.height = '';
    let best = null;
    for (let c = 1; c <= socs.length; c++) {
      const rows = [];
      for (let i = 0; i < socs.length; i += c) rows.push(socs.slice(i, i + c).map((s, j) => ({ s, nr: nr[i + j] })));
      const rowMax = rows.map((row) => Math.max(...row.map((x) => x.nr)));
      const sumMax = rowMax.reduce((a, b) => a + b, 0);
      let k = Infinity;
      const place = [];
      let y = A.y;
      rows.forEach((row, j) => {
        const rowH = (A.h * rowMax[j]) / sumMax;
        const sumNr = row.reduce((a, x) => a + x.nr, 0);
        const rowW = A.w * (row.length / c);
        let x = A.x + (A.w - rowW) / 2;
        row.forEach((it, i) => {
          const w = (rowW * it.nr) / sumNr;
          const stagger = row.length > 1 ? (i % 2 ? 0.03 : -0.03) * rowH : 0;
          // neighbours in a row and in the next row keep the gap socials push for
          const r = Math.max(8, Math.min(w * 0.465, w * 0.5 - 13, rows.length === 1 ? rowH * 0.42 : rowH * 0.5 - 13 - Math.abs(stagger)));
          k = Math.min(k, r / it.nr);
          place.push({ key: it.s.key, x: x + w / 2, y: y + rowH / 2 + stagger, r });
          x += w;
        });
        y += rowH;
      });
      if (!best || k > best.k * 1.03) best = { k, place };
    }
    for (const p of best.place) anchors.set(p.key, p);
    computeFit();
    spreadAnchors(socs, A);
  }
  // At the readable floor (S_MIN) some socials can be larger than their
  // slots. Grow those anchors to the real size and push them apart with the
  // same gap and edge the physics uses, so every social can rest exactly on
  // its anchor instead of being jostled off it.
  function spreadAnchors(socs, A) {
    const list = socs.map((s) => anchors.get(s.key)).filter(Boolean);
    let grown = false;
    socs.forEach((s) => {
      const a = anchors.get(s.key);
      const r = a && radiusAt(s, fitK, false);
      if (a && r > a.r + 0.5) {
        a.r = r;
        grown = true;
      }
    });
    if (!grown) return;
    for (let it = 0; it < 400; it++) {
      let moved = 0;
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          const a = list[i];
          const b = list[j];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const dist = Math.hypot(dx, dy) || 0.01;
          const ov = a.r + b.r + ROOT_GAP + 1 - dist;
          if (ov <= 0) continue;
          a.x -= (dx / dist) * ov * 0.5;
          a.y -= (dy / dist) * ov * 0.5;
          b.x += (dx / dist) * ov * 0.5;
          b.y += (dy / dist) * ov * 0.5;
          moved += ov;
        }
      }
      for (const a of list) {
        a.x = clampMid(a.x, A.x + a.r + 4, A.x + A.w - a.r - 4);
        a.y = clampMid(a.y, A.y + a.r + 4, A.y + A.h - a.r - 4);
      }
      if (moved < 0.05) break;
    }
  }
  // The largest scale at which every social fits its anchor. Gaps between
  // bubbles do not scale, so the radius is not proportional to the scale:
  // search for it instead of dividing.
  const S_MIN = 0.25; // below this the labels outgrow the bubbles
  const ROOT_GAP = 24; // between socials
  const S_MAX = 2.4;
  let fitK = 1;
  function computeFit() {
    let k = S_MAX;
    for (const s of visibleSocials()) {
      const a = anchors.get(s.key);
      if (!a || radiusAt(s, k, false) <= a.r) continue;
      let lo = S_MIN;
      let hi = k;
      for (let i = 0; i < 18; i++) {
        const mid = (lo + hi) / 2;
        if (radiusAt(s, mid, false) <= a.r) lo = mid;
        else hi = mid;
      }
      k = lo;
    }
    fitK = clamp(k, S_MIN, S_MAX);
  }
  const fitS = () => fitK;
  function seedPositions(all) {
    relayout();
    S = fitS();
    for (const s of root.kids) {
      const A = area();
      const a = anchors.get(s.key) || { x: A.x + A.w / 2, y: A.y + A.h / 2, r: 120 };
      if (all || !s.x) {
        s.x = a.x;
        s.y = a.y;
        s.r = a.r;
      }
      for (const b of s.kids) {
        const ang = rnd() * TAU;
        const d = rnd() * s.r * 0.45;
        b.x = s.x + Math.cos(ang) * d;
        b.y = s.y + Math.sin(ang) * d;
        for (const r of b.kids) {
          const a2 = rnd() * TAU;
          const d2 = rnd() * 15;
          r.x = b.x + Math.cos(a2) * d2;
          r.y = b.y + Math.sin(a2) * d2;
        }
      }
    }
    for (const nd of nodes) {
      nd.r = nd.tr = targetR(nd);
      nd.a = nd.hid ? 0 : 1;
      nd.seek = null;
      nd.origin = null;
    }
    const steps = nodes.length > 200 ? 160 : 260;
    for (let i = 0; i < steps; i++) physics(0, true);
    for (const nd of nodes) {
      nd.d.fill(0);
      nd.v.fill(0);
      nd.dm = 0;
      nd.dmin = 0;
      nd.sc = 1;
      nd.sv = 0;
      nd.vx = nd.vy = 0;
    }
  }
  function resize() {
    const dpr = Math.min(2, devicePixelRatio || 1);
    if (dpr !== DPR) dropSprites(); // painted for another pixel density
    DPR = dpr;
    const w = host.clientWidth;
    const h = host.clientHeight;
    const wasNarrow = narrow;
    narrow = w < NARROW;
    if (w === W && h === H && wasNarrow === narrow) return;
    // the view keeps its place relative to the map: the overview stays the overview
    const fx = W ? w / W : 1;
    const fy = H ? h / H : 1;
    cam.x = w / 2 + (W ? cam.x - W / 2 : 0) * fx;
    cam.tx = w / 2 + (W ? cam.tx - W / 2 : 0) * fx;
    cam.y = h / 2 + (H ? cam.y - H / 2 : 0) * fy;
    cam.ty = h / 2 + (H ? cam.ty - H / 2 : 0) * fy;
    cam.anchor = null;
    W = w;
    H = h;
    cv.width = Math.max(1, Math.round(W * DPR));
    cv.height = Math.max(1, Math.round(H * DPR));
    relayout();
    clampCam(true);
    syncTouch();
    wakeLoop();
  }

  /* ---- soft membranes (prototype) */
  function shape(P0, ang, amt, cr, neg) {
    const w = Math.min(1.6, Math.max(0.32, (cr / P0.r) * 2.6));
    P0.live = true;
    for (let i = 0; i < P0.N; i++) {
      const da = Math.abs(adiff((i / P0.N) * TAU, ang));
      if (da > w) continue;
      const g = 0.5 + 0.5 * Math.cos((Math.PI * da) / w);
      const t = amt * g * g * (3 - 2 * g);
      if (neg) {
        if (-t < P0.tn[i]) P0.tn[i] = -t;
      } else if (t > P0.tp[i]) P0.tp[i] = t;
    }
  }
  function kick(P0, ang, amt, w) {
    if (!P0.v) return;
    P0.live = true;
    for (let i = 0; i < P0.N; i++) {
      const da = adiff((i / P0.N) * TAU, ang);
      P0.v[i] += amt * Math.exp((-da * da) / (2 * w * w));
    }
  }
  function membrane(nd, ambient) {
    const N = nd.N;
    const d = nd.d;
    const v = nd.v;
    const soft = nd.kind !== 'rk';
    const K = soft ? 0.045 : 0.11;
    const C = soft ? 0.3 : 0.26;
    const D = RM ? 0.5 : soft ? 0.075 : 0.1;
    if (ambient && !RM && soft && !nd.hid && rnd() < 0.06) {
      v[(rnd() * N) | 0] += (rnd() - 0.5) * 0.35;
      nd.live = true;
    }
    // Nothing pressed it and it has stopped: every term below is zero.
    if (!nd.live) return 0;
    let e = 0;
    for (let i = 0; i < N; i++) {
      const l = d[(i + N - 1) % N] + d[(i + 1) % N] - 2 * d[i];
      v[i] += -K * d[i] + C * l - D * v[i];
    }
    let dm = 0;
    let dmin = 0;
    let vm = 0;
    let ch = 0; // how far the outline went this frame (a pressed one stands still while its spring and the press balance)
    for (let i = 0; i < N; i++) {
      const was = d[i];
      d[i] += v[i];
      const tg = nd.tp[i] + nd.tn[i];
      if (tg > 0.3 && d[i] < tg) {
        d[i] += (tg - d[i]) * 0.22;
        v[i] *= 0.6;
      } else if (tg < -0.3 && d[i] > tg) {
        d[i] += (tg - d[i]) * 0.22;
        v[i] *= 0.6;
      }
      nd.tp[i] = 0;
      nd.tn[i] = 0;
      const av = Math.abs(v[i]);
      if (av > vm) vm = av;
      if (d[i] < dmin) dmin = d[i];
      const ad = Math.abs(d[i]);
      if (ad > dm) dm = ad;
      // Energy is how far the outline went. A pressed membrane stands still
      // while its spring pulls (v is not zero): that is rest, not motion.
      const dc = Math.abs(d[i] - was);
      e += dc;
      if (dc > ch) ch = dc;
    }
    nd.dm = dm;
    nd.dmin = dmin;
    nd.calmN = ch < 0.002 ? (nd.calmN || 0) + 1 : 0; // frames its outline has stood still
    if (dm < 2e-4 && vm < 2e-4) {
      d.fill(0);
      v.fill(0);
      nd.dm = 0;
      nd.dmin = 0;
      nd.live = false;
    }
    return e;
  }
  function burst(x, y, col, k, sp) {
    if (RM) return;
    for (let i = 0; i < k; i++) {
      const a = rnd() * TAU;
      const s = (sp || 1) * (0.8 + rnd() * 2.2);
      parts.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s - 0.6, l: 1, r: 1.2 + rnd() * 2.2, col, g: 0.05 });
    }
    ripples.push({ x, y, r: 3, l: 1, col, w: 1.5 });
  }

  // c leaves its parent through the membrane: a «bulk».
  function pop(c) {
    const Pn = c.parent;
    const ang = Math.atan2(c.y - Pn.y, c.x - Pn.x);
    rem(c);
    add(Pn.parent, c);
    kick(Pn, ang, -4.2, 0.55);
    c.sv += 0.16;
    burst(Pn.x + Math.cos(ang) * Pn.r, Pn.y + Math.sin(ang) * Pn.r, c.kind === 'rk' ? P.burst[c.st] : P.violetLight, 7, 0.9);
  }
  // Target swallows c.
  function absorb(c, Tn) {
    const ang = Math.atan2(c.y - Tn.y, c.x - Tn.x);
    rem(c);
    add(Tn, c);
    kick(Tn, ang, 3.4, 0.75);
    Tn.sv += 0.025;
    c.sv -= 0.12;
    ripples.push({ x: Tn.x + Math.cos(ang) * Tn.r * 0.9, y: Tn.y + Math.sin(ang) * Tn.r * 0.9, r: 5, l: 1, col: css(P.honey), w: 2 });
    if (!RM) for (let i = 0; i < 4; i++) parts.push({ x: c.x + rnd() * 8 - 4, y: c.y + rnd() * 8 - 4, vx: (Tn.x - c.x) * 0.01 + rnd() - 0.5, vy: -0.4 - rnd() * 0.6, l: 0.8, r: 1 + rnd() * 1.5, col: css(P.white, 0.7), g: -0.01 });
  }
  function interact(c, only) {
    const Pn = c.parent;
    if (Pn.kind !== 'root') {
      const dx = c.x - Pn.x;
      const dy = c.y - Pn.y;
      const dist = Math.hypot(dx, dy);
      const over = dist + c.r - Pn.r + 4;
      if (over > 0) {
        const ang = Math.atan2(dy, dx);
        shape(Pn, ang, over + c.r * 0.45, c.r, false);
        if (over > (c.kind === 'rk' ? c.r * 1.5 + 16 : c.r * 0.55 + 24)) pop(c);
      }
    } else {
      const A = area();
      move(c, clamp(c.x, A.x + c.r, A.x + A.w - c.r) - c.x, clamp(c.y, A.y + c.r, A.y + A.h - c.r) - c.y);
    }
    for (const k of c.parent.kids) {
      if (k === c || !canEnter(c, k) || (only && k !== only)) continue;
      const dx = c.x - k.x;
      const dy = c.y - k.y;
      const dist = Math.hypot(dx, dy);
      const pen = c.r + k.r - dist;
      if (pen > 0) {
        shape(k, Math.atan2(dy, dx), Math.min(pen * 0.95, c.r * 2.2), c.r * 1.1, true);
        if (pen > (c.kind === 'rk' ? c.r * 1.6 : Math.min(c.r, k.r) * 1.15)) {
          absorb(c, k);
          break;
        }
      }
    }
  }

  /* ---- step (prototype) */
  function move(nd, dx, dy) {
    nd.x += dx;
    nd.y += dy;
    for (const k of nd.kids) move(k, dx, dy);
  }
  const moving = (x) => x === drag || !!x.seek;
  const travelling = (soc) => {
    const a = anchors.get(soc.key);
    return !!a && Math.hypot(soc.x - a.x, soc.y - a.y) > Math.max(10, soc.r * 0.12);
  };
  function stepKids(Pn) {
    const ks = Pn.kids.filter((k) => !k.hid);
    const gy = Pn.kind === 'root' ? 0 : Pn.r * (Pn.kind === 'social' ? 0.04 : 0.14);
    for (const k of ks) {
      if (k === drag || k.seek) continue;
      if (Pn.kind === 'root') {
        const a = anchors.get(k.key);
        if (a) {
          k.vx += (a.x - k.x) * 0.045;
          k.vy += (a.y - k.y) * 0.045;
        }
      } else {
        const g = Pn.kind === 'social' ? 0.0014 : 0.0018;
        k.vx += (Pn.x - k.x) * g;
        k.vy += (Pn.y + gy - k.y) * g;
        const dx = k.x - Pn.x;
        const dy = k.y - Pn.y;
        const dist = Math.hypot(dx, dy) || 1;
        const max = Pn.r - k.r - (Pn.kind === 'social' ? 10 : 5) * Math.min(1, S);
        if (Pn.kind === 'social') {
          // Keep clear of the social's title and chips (and of a BM's own name
          // above it). Sizes are those of the overview: zoomed in, type is
          // smaller against the bubble, so the same room holds it — and the
          // layout never depends on the camera.
          const f = clamp(S, 0.92, 1.45);
          // header = title + chips + a gap; a BM also needs its own name clear of the chips
          let header = 30 * Math.min(1.5, S) + 30 * f;
          if (k.kind === 'bm') header += k.labelOut1 ? 16 * f : Math.max(0, 7 * f - 16 * Math.min(1.4, S));
          const top = Pn.y - Pn.r * Pn.sc + header + k.r;
          const half = (Pn.headerHalfW || Pn.r * 0.55) + (k.labelHalfW || k.r);
          if (k.y < top && Math.abs(k.x - Pn.x) < half) {
            move(k, 0, (top - k.y) * 0.35);
            if (k.vy < 0) k.vy = 0;
          }
        }
        if (dist > max) {
          const f = (dist - max) * 0.35;
          move(k, (-dx / dist) * f, (-dy / dist) * f);
          k.vx *= 0.75;
          k.vy *= 0.75;
          shape(Pn, Math.atan2(dy, dx), (dist - max) * 0.5 + 1, k.r, false);
        }
      }
    }
    const gap = Pn.kind === 'root' ? ROOT_GAP : (Pn.kind === 'social' ? 9 : 3) * Math.min(1, S);
    for (let it = 0; it < 3; it++) {
      let hitAny = false;
      for (let i = 0; i < ks.length; i++) {
        const a = ks[i];
        for (let j = i + 1; j < ks.length; j++) {
          const b = ks[j];
          pairs++;
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const rr = a.r + b.r + gap;
          if (Math.abs(dx) > rr || Math.abs(dy) > rr) continue;
          if ((moving(a) && canEnter(a, b) && !(a.seek && a.seekNext !== b)) || (moving(b) && canEnter(b, a) && !(b.seek && b.seekNext !== a))) continue;
          // Socials on their way to a new place (resize, panel, new social) pass
          // through each other; pushing would jam them in the wrong order.
          if (Pn.kind === 'root' && (travelling(a) || travelling(b))) continue;
          const dist = Math.hypot(dx, dy) || 0.01;
          const ov = rr - dist;
          if (ov > 0) {
            hitAny = true;
            const nx = dx / dist;
            const ny = dy / dist;
            const fa = moving(a) ? 0 : moving(b) ? 1 : 0.5;
            const fb = 1 - fa;
            move(a, -nx * ov * fa * 0.45, -ny * ov * fa * 0.45);
            move(b, nx * ov * fb * 0.45, ny * ov * fb * 0.45);
            a.vx -= nx * ov * fa * 0.04;
            a.vy -= ny * ov * fa * 0.04;
            b.vx += nx * ov * fb * 0.04;
            b.vy += ny * ov * fb * 0.04;
            if (it === 0 && Pn.kind !== 'root') {
              const ang = Math.atan2(dy, dx);
              const sq = Math.min(ov, 8) * 0.7;
              shape(a, ang, sq, b.r, true);
              shape(b, ang + Math.PI, sq, a.r, true);
            }
          }
        }
      }
      if (!hitAny) break; // nothing moved in this pass: the next would find the same
    }
    let e = 0;
    for (const k of ks) {
      if (k === drag || k.seek) continue;
      k.vx *= 0.8;
      k.vy *= 0.8;
      move(k, k.vx, k.vy);
      e += Math.abs(k.vx) + Math.abs(k.vy);
    }
    if (Pn.kind === 'root') {
      // a social never leaves the free area: neighbours may push, the edge holds
      const A = area();
      for (const k of ks) {
        if (k === drag || k.seek) continue;
        const R = k.r * Math.max(1, k.sc) + 3;
        const nx = clampMid(k.x, A.x + R, A.x + A.w - R);
        const ny = narrow ? k.y : clampMid(k.y, A.y + R, A.y + A.h - R);
        if (nx !== k.x || ny !== k.y) {
          move(k, nx - k.x, ny - k.y);
          k.vx *= 0.5;
          k.vy *= 0.5;
        }
      }
    }
    return e;
  }
  function walk(Pn) {
    let e = stepKids(Pn);
    for (const k of Pn.kids) if (k.kind === 'social' || k.kind === 'bm') e += walk(k);
    return e;
  }
  function seekStep(c) {
    const Sx = c.seek;
    let tx;
    let ty;
    let next = null;
    if (c.parent === Sx) {
      c.seek = null;
      c.seekNext = null;
      c.origin = null;
      return;
    }
    if (anc(c.parent, Sx)) {
      next = Sx;
      while (next.parent !== c.parent) next = next.parent;
      tx = next.x;
      ty = next.y;
    } else {
      const Pn = c.parent;
      const a = Math.atan2(Sx.y - Pn.y, Sx.x - Pn.x);
      tx = Pn.x + Math.cos(a) * (Pn.r + c.r * 4);
      ty = Pn.y + Math.sin(a) * (Pn.r + c.r * 4);
    }
    c.seekNext = next;
    // Time scaled by 2/3 against the prototype (owner, 09.12): stiffness x2.25,
    // damping x1.5, so the same damping ratio and the same character.
    c.vx = (c.vx + (tx - c.x) * 0.0225) * 0.81;
    c.vy = (c.vy + (ty - c.y) * 0.0225) * 0.81;
    const sp = Math.hypot(c.vx, c.vy);
    const cap = c.kind === 'rk' ? 10.5 : 7.5;
    if (sp > cap) {
      c.vx *= cap / sp;
      c.vy *= cap / sp;
    }
    move(c, c.vx, c.vy);
    interact(c, next);
  }
  // A finger near a membrane gently pulls it, like jelly.
  function touchMembrane() {
    if (!ptr.in || drag) return;
    for (const nd of nodes) {
      if (nd.kind === 'rk' || nd.hid || nd.a < 0.3) continue;
      const dx = ptr.x - nd.x;
      const dy = ptr.y - nd.y;
      const d = Math.hypot(dx, dy);
      const e = d - nd.r;
      if (e > -26 && e < 18) {
        const f = 1 - Math.abs(e + 4) / 30;
        if (f > 0) shape(nd, Math.atan2(dy, dx), f * (e < 0 ? 2.4 : 3.2), 14, false);
      }
    }
  }
  // A BM with reserve copies, its copies, their threads and their socials:
  // lit together when the BM or any copy is hovered or selected, or when an
  // RK is dragged into the BM (then the person sees where its access comes from).
  function family() {
    let b = null;
    if (drag) {
      if (drag.kind === 'rk' && drag.parent?.kind === 'bm' && drag.parent !== drag.origin) b = drag.parent;
    } else if (hov && (hov.kind === 'bm' || hov.kind === 'ghost')) b = hov.kind === 'bm' ? hov : bmNodeOfGhost(hov);
    else if (selected && selected.kind === 'bm') b = byKey.get(keyFor.bm(selected.id));
    if (!b || b.hid) return null;
    const gs = ghostsOf(b).filter((g) => !g.hid);
    if (!gs.length || !filter.showGhosts) return null;
    const out = new Set([b, ...gs, ...b.kids]);
    const home = socOf(b);
    if (home) out.add(home);
    for (const g of gs) out.add(g.parent);
    if (drag) out.add(drag);
    return out;
  }
  let fam = null;
  function physics(t, warm) {
    fam = family();
    let busy = warm || !!drag; // something pushes the bubbles this frame
    if (W && !warm) {
      const f = fitS();
      if (Math.abs(f - S) > 0.004) {
        S += (f - S) * (RM ? 1 : 0.09);
        busy = true;
      }
    }
    for (const nd of nodes) nd.tr = targetR(nd);
    const hk = hold && !drag && draggable(hold.nd) ? Math.min(1, (t - hold.t0) / HOLD) : 0;
    let e = 0;
    for (const nd of nodes) {
      const dr = (nd.tr - nd.r) * (warm ? 1 : 0.15);
      nd.r += dr;
      e += Math.abs(dr);
      if (dr > 0.003 || dr < -0.003) busy = true;
      const tgt = nd === drag ? 1.12 : hold && nd === hold.nd && draggable(nd) ? 1 - 0.05 + 0.17 * hk : nd === hov && nd.kind === 'rk' ? 1.1 : nd === hov && (nd.kind === 'bm' || nd.kind === 'ghost') ? 1.03 : 1;
      nd.sv += (tgt - nd.sc) * 0.14;
      nd.sv *= 0.8;
      nd.sc += nd.sv;
      if (nd.sv > 2e-4 || nd.sv < -2e-4) busy = true; // a bubble that grows pushes its neighbours
      e += Math.abs(nd.sv) * 20;
      const inFam = fam && fam.has(nd);
      const ta = nd.hid ? 0 : nd.dim ? 0.28 : fam && !inFam ? 0.6 : 1;
      const da = (ta - nd.a) * (warm ? 1 : 0.12);
      nd.a += da;
      e += Math.abs(da) * 20;
      const dl = ((inFam ? 1 : 0) - nd.lit) * (warm || RM ? 1 : 0.15);
      nd.lit += dl;
      e += Math.abs(dl) * 20;
    }
    if (!warm && hold && !drag && t - hold.t0 >= HOLD) startDrag();
    if (drag) {
      const tx = ptr.x - drag.ox;
      const ty = ptr.y - drag.oy;
      drag.vx = (drag.vx + (tx - drag.x) * 0.16) * 0.66;
      drag.vy = (drag.vy + (ty - drag.y) * 0.16) * 0.66;
      move(drag, drag.vx, drag.vy);
      interact(drag);
      e += 10;
    }
    let sig = 0;
    for (const a of anchors.values()) sig += a.x * 3 + a.y * 7 + a.r * 13;
    if (sig !== anchorSig) {
      anchorSig = sig;
      busy = true;
    }
    if (!busy) {
      for (const nd of nodes) {
        if (nd.seek) {
          busy = true;
          break;
        }
      }
    }
    if (busy) restFrames = 0;
    // Gravity against collisions is the costly part (17 000 pairs a frame on
    // the big demo). When nothing has moved for half a second and nothing
    // pushes, it would only repeat itself: the bubbles rest until a push.
    if (restFrames < REST_AFTER) {
      walk(root);
      if (restFrames === REST_AFTER - 1) keepDents();
    } else pressDents();
    for (const nd of nodes) {
      if (nd.seek && !nd.hid) {
        seekStep(nd);
        e += 10;
      } else if (nd.seek && nd.hid) place(nd, nd.seek);
    }
    if (warm) return e;
    touchMembrane();
    return e;
  }

  // Bubbles press dents into each other where they touch, and the dents are
  // set by the collisions, every frame. While the bubbles rest the collisions
  // are not run: the dents of the last frame that ran them are kept and
  // pressed again, so a resting map looks as it did.
  function keepDents() {
    for (const nd of nodes) {
      const tp = nd.tp;
      const tn = nd.tn;
      let any = false;
      for (let i = 0; i < tp.length; i++) {
        if (tp[i] !== 0 || tn[i] !== 0) {
          any = true;
          break;
        }
      }
      nd.kept = any;
      if (!any) continue;
      if (!nd.kp) {
        nd.kp = new Float32Array(tp.length);
        nd.kn = new Float32Array(tp.length);
      }
      nd.kp.set(tp);
      nd.kn.set(tn);
    }
  }
  function pressDents() {
    for (const nd of nodes) {
      if (!nd.kept) continue;
      nd.tp.set(nd.kp);
      nd.tn.set(nd.kn);
      nd.live = true;
    }
  }
  let restFrames = 0; // frames in a row in which no bubble moved
  let anchorSig = 0;
  let lastFar = 0;
  const REST_AFTER = 30;
  const REST_MOVE = 0.02; // px a frame: 1 px a second, nobody sees it
  // Energy = how much actually moved this frame. Velocities alone never reach
  // zero: gravity keeps pressing bubbles against each other at rest.
  function step(t) {
    T = t;
    const ambient = !RM && (ptr.in || t - lastActive < IDLE_AFTER);
    for (const nd of nodes) {
      nd.px = nd.x;
      nd.py = nd.y;
    }
    let e = physics(t, false);
    let far = 0; // the longest way one bubble went this frame
    for (const nd of nodes) {
      if (nd.hid) continue;
      const m = Math.abs(nd.x - nd.px) + Math.abs(nd.y - nd.py);
      e += m;
      if (m > far) far = m;
    }
    lastFar = far;
    restFrames = far < REST_MOVE ? restFrames + 1 : 0;
    let em = 0;
    for (const nd of nodes) em += membrane(nd, ambient);
    e += em * 0.05;
    for (const p of parts) {
      p.x += p.vx;
      p.y += p.vy;
      p.vx *= 0.95;
      p.vy = p.vy * 0.95 + p.g;
      p.l -= 0.022;
    }
    parts = parts.filter((p) => p.l > 0);
    for (const r of ripples) {
      r.r += 1.6;
      r.l -= 0.028;
    }
    ripples = ripples.filter((r) => r.l > 0);
    // camera
    if (cam.target) {
      const A = viewArea();
      const fr = frameOf(cam.target, A);
      const want = clamp((Math.min(A.w, A.h) * 0.38) / Math.max(20, fr.r * fr.sc), 1, kMax());
      if (Math.abs(want - cam.tk) / cam.tk > 0.06) cam.tk = want;
      cam.tx = cam.target.x - (A.x + A.w / 2 - W / 2) / cam.tk;
      cam.ty = cam.target.y - (A.y + A.h / 2 - H / 2) / cam.tk;
    }
    // exponential ease-out: 90 % in ~0.3 s; a zoom step under the cursor a little brisker
    const ease = RM ? 1 : cam.anchor ? 0.2 : 0.12;
    const dk = (cam.tk - cam.k) * ease;
    cam.k += dk;
    if (cam.anchor) {
      // the world point under the cursor stays under the cursor at every frame
      const a = cam.anchor;
      const b = bounds();
      cam.x = cam.tx = clampMid(a.wx - (a.sx - W / 2) / cam.k, b.x0, b.x1);
      cam.y = cam.ty = clampMid(a.wy - (a.sy - H / 2) / cam.k, b.y0, b.y1);
      if (Math.abs(cam.tk - cam.k) < 0.0005 * cam.tk) {
        cam.k = cam.tk;
        cam.anchor = null;
      }
    } else {
      cam.x += (cam.tx - cam.x) * ease;
      cam.y += (cam.ty - cam.y) * ease;
    }
    e += Math.abs(dk) * 50 + Math.abs(cam.tx - cam.x) + Math.abs(cam.ty - cam.y);
    if (T - relayoutAt > 500) relayout();
    e += parts.length + ripples.length;
    if (hold || drag || pinch || pan || kbMove) e += 10;
    return e;
  }

  /* ---- draw (prototype) */
  const gradCache = new Map();
  // `stops` may be a function: called only when the gradient is not cached yet.
  function radial(key, x0, y0, r0, x1, y1, r1, stops) {
    let g = gradCache.get(key);
    if (!g) {
      g = ctx.createRadialGradient(x0, y0, r0, x1, y1, r1);
      for (const [o, c] of typeof stops === 'function' ? stops() : stops) g.addColorStop(o, c);
      if (gradCache.size > 3000) gradCache.clear();
      gradCache.set(key, g);
    }
    return g;
  }
  function linear(key, x0, y0, x1, y1, stops) {
    let g = gradCache.get(key);
    if (!g) {
      g = ctx.createLinearGradient(x0, y0, x1, y1);
      for (const [o, c] of stops()) g.addColorStop(o, c);
      if (gradCache.size > 3000) gradCache.clear();
      gradCache.set(key, g);
    }
    return g;
  }
  // Unit circle points per membrane size, and scratch space for one outline.
  const UNIT = {};
  for (const n of new Set(Object.values(MEMBRANE_POINTS))) {
    const c = new Float32Array(n);
    const sn = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      c[i] = Math.cos((i / n) * TAU);
      sn[i] = Math.sin((i / n) * TAU);
    }
    UNIT[n] = { c, s: sn };
  }
  const BX = new Float32Array(128);
  const BY = new Float32Array(128);
  // Blob path around (0,0): the caller translates to the bubble's centre.
  // Stretch along the way it moves (an RK, a BM).
  const stretch = (nd, R) => {
    if (nd.kind === 'social' || nd.kind === 'ghost') return 0;
    const sp = Math.hypot(nd.vx, nd.vy);
    return nd.kind === 'rk' ? Math.min(sp * 0.12, R * 0.22) : Math.min(sp * 0.25, R * 0.06);
  };
  // An undisturbed, unhurried bubble: its outline is a circle to within a
  // tenth of a device pixel.
  const round = (nd, R) => nd.dm < 0.03 / cam.k && stretch(nd, R) < 0.03 / cam.k;
  function blob(nd, extra) {
    const N = nd.N;
    const R = nd.r * nd.sc;
    const st = stretch(nd, R);
    ctx.beginPath();
    if (nd.dm < 0.03 / cam.k && st < 0.03 / cam.k) {
      // 80 curves of an undisturbed membrane trace this circle
      ctx.arc(0, 0, (R + (extra || 0)) * nd.cosN, 0, TAU);
      return;
    }
    const va = st ? Math.atan2(nd.vy, nd.vx) : 0;
    const u = UNIT[N];
    const px = BX;
    const py = BY;
    const d = nd.d;
    const base = R + (extra || 0);
    for (let i = 0; i < N; i++) {
      const rr = base + d[i] + (st ? st * Math.cos(2 * ((i / N) * TAU - va)) : 0);
      px[i] = u.c[i] * rr;
      py[i] = u.s[i] * rr;
    }
    ctx.moveTo((px[N - 1] + px[0]) / 2, (py[N - 1] + py[0]) / 2);
    for (let i = 0; i < N; i++) {
      const j = (i + 1) % N;
      ctx.quadraticCurveTo(px[i], py[i], (px[i] + px[j]) / 2, (py[i] + py[j]) / 2);
    }
    ctx.closePath();
  }
  const q = (R) => Math.round(R * 2) / 2;
  function shade(R, a, lift) {
    const rr = q(R * (1.05 + lift * 0.02));
    ctx.save();
    ctx.translate(0, R * 0.62 + lift * 0.45);
    ctx.scale(1, 0.42);
    ctx.fillStyle = radial(`sh${rr}:${a}`, 0, 0, 0, 0, 0, rr, () => [[0, css(P.black, a)], [1, css(P.black, 0)]]);
    ctx.beginPath();
    ctx.arc(0, 0, rr, 0, TAU);
    ctx.fill();
    ctx.restore();
  }
  // The highlight. With `nd`, it is kept inside the bubble's outline, and the
  // caller's current path must be that outline (blob(nd) just before): filling
  // the path with the gradient paints what clipping to it and filling a
  // rectangle did, without building the outline a second time.
  function spec(Rraw, a, size, nd) {
    const R = q(Rraw);
    ctx.fillStyle = radial(`sp${R}:${a}:${size}`, -R * 0.34, -R * 0.42, 0, -R * 0.34, -R * 0.42, R * (size || 0.62), () => [[0, css(P.white, a)], [0.45, css(P.white, a * 0.35)], [1, css(P.white, 0)]]);
    let dented = false;
    if (nd) {
      ctx.fill();
      dented = nd.dmin < -(R * 0.14 - 2); // a dent deep enough to reach the arc below
      if (dented) {
        ctx.save();
        ctx.clip();
      }
    } else {
      ctx.beginPath();
      ctx.arc(0, 0, R * 0.92, 0, TAU);
      ctx.fill();
    }
    ctx.strokeStyle = css(P.white, a * 0.22);
    ctx.lineWidth = 1.2 * TH;
    ctx.beginPath();
    ctx.arc(0, 0, R * 0.86, Math.PI * 0.15, Math.PI * 0.85);
    ctx.stroke();
    if (dented) ctx.restore();
  }
  // A BM's name on the map: whole if it fits, else without the «БМ» prefix
  // (the bubble already says it is a BM), else cut with «…».
  // The whole name if it fits; otherwise without the kind prefix (the bubble
  // already says what it is), cut to fit.
  const BM_PREFIX = /^(бм|bm)[\s\-_.:#№]+/iu;
  const SOC_PREFIX = /^(соц|soc)[\s\-_.:#№]+/iu;
  function mapName(name, maxW, prefix = BM_PREFIX) {
    if (tw(name) <= maxW) return name;
    const bare = name.replace(prefix, '');
    return fitText(bare || name, maxW);
  }
  function fitText(text, maxW) {
    if (tw(text) <= maxW) return text;
    let lo = 0;
    let hi = text.length;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (tw(text.slice(0, mid) + '…') <= maxW) lo = mid;
      else hi = mid - 1;
    }
    return lo ? text.slice(0, lo) + '…' : '…';
  }
  // The longest tail of an ID that fits: «…0123721».
  function fitTail(text, maxW) {
    if (tw(text) <= maxW) return text;
    let lo = 0;
    let hi = text.length;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (tw('…' + text.slice(-mid)) <= maxW) lo = mid;
      else hi = mid - 1;
    }
    return lo ? '…' + text.slice(-lo) : '…';
  }
  // Fitting gives the same words until the words, the type or the room (in
  // type sizes) change: a label remembers its last answer in its slot.
  function fitIn(slot, text, maxW, tail) {
    const r = Math.floor((maxW / fontPx) * 6);
    const px = Math.round(fontPx);
    if (slot.ft === text && slot.fr === r && slot.fp === px && slot.fw === fontW) return slot.fo;
    slot.ft = text;
    slot.fr = r;
    slot.fp = px;
    slot.fw = fontW;
    const room = (r / 6) * fontPx; // rounded down: never wider than given
    return (slot.fo = tail ? fitTail(text, room) : fitText(text, room));
  }
  // Centre a text block of width w at x, but keep it inside the visible
  // canvas. A bubble whose centre is off screen keeps its text with it:
  // otherwise the titles of several such bubbles pile up at the edge.
  function keepIn(x, w) {
    const pad = 4 / cam.k;
    const left = cam.x - W / 2 / cam.k + pad;
    const right = cam.x + W / 2 / cam.k - pad;
    if (x < left || x > right) return x;
    return clampMid(x, left + w / 2, right - w / 2);
  }
  function keyIconAt(c, x, y, s, col, minW) {
    c.strokeStyle = col;
    c.lineWidth = Math.max(minW, s * 0.22);
    c.lineCap = 'round';
    c.beginPath();
    c.arc(x - s * 0.45, y, s * 0.38, 0, TAU);
    c.moveTo(x - s * 0.07, y);
    c.lineTo(x + s * 0.85, y);
    c.moveTo(x + s * 0.55, y);
    c.lineTo(x + s * 0.55, y + s * 0.32);
    c.moveTo(x + s * 0.82, y);
    c.lineTo(x + s * 0.82, y + s * 0.26);
    c.stroke();
    c.lineCap = 'butt';
  }
  function keyIcon(x, y, s, col) {
    ctx.save();
    keyIconAt(ctx, x, y, s, col, 1.3 / cam.k);
    ctx.restore();
  }
  // «Copy»: two sheets, the back one showing its top and left edge.
  function copyIconAt(c, x, y, s, col) {
    c.strokeStyle = col;
    c.lineWidth = Math.max(1.2, s * 0.26);
    c.lineJoin = 'round';
    c.lineCap = 'round';
    c.beginPath();
    c.roundRect(x - s * 0.35, y - s * 0.35, s * 1.25, s * 1.25, s * 0.28);
    c.moveTo(x + s * 0.3, y - s * 0.9);
    c.arcTo(x - s * 0.9, y - s * 0.9, x - s * 0.9, y + s * 0.3, s * 0.28);
    c.lineTo(x - s * 0.9, y + s * 0.3);
    c.stroke();
    c.lineCap = 'butt';
  }
  function tickIconAt(c, x, y, s, col) {
    c.strokeStyle = col;
    c.lineWidth = Math.max(1.4, s * 0.32);
    c.lineJoin = 'round';
    c.lineCap = 'round';
    c.beginPath();
    c.moveTo(x - s * 0.8, y + s * 0.05);
    c.lineTo(x - s * 0.2, y + s * 0.62);
    c.lineTo(x + s * 0.85, y - s * 0.6);
    c.stroke();
    c.lineCap = 'butt';
  }

  /* ---- labels as bitmaps */
  // A label looks the same while the camera or the scale moves, but its size
  // is new every frame, and stroking glyphs at a new size costs ~0.1 ms a
  // label: 160 labels were most of a frame. So a label is painted once into
  // a small canvas and stamped. While its size changes the stamp is resized;
  // it is painted again when the size settles or has drifted far, a few
  // labels per frame.
  const tsprites = new Map();
  let tspritePx = 0;
  // A sprite's picture: painted off screen on the CPU and handed over as a
  // bitmap. A canvas of its own per sprite costs about 1 ms to create and use
  // for the first time (12 new labels in a frame: 12 ms, p95 77; as bitmaps
  // 2 ms, p95 3).
  function bitmapOf(w, h, paint) {
    if (typeof OffscreenCanvas === 'function') {
      const oc = new OffscreenCanvas(w, h);
      const c = oc.getContext('2d', { willReadFrequently: true });
      if (c) {
        paint(c);
        return oc.transferToImageBitmap ? oc.transferToImageBitmap() : oc;
      }
    }
    const c2 = document.createElement('canvas');
    c2.width = w;
    c2.height = h;
    paint(c2.getContext('2d', { willReadFrequently: true }));
    return c2;
  }
  // Painting labels may take this much of a frame, ms: what the frame has to
  // spare, between TEXT_MS and TEXT_MAX. A map shown for the first time (or
  // with new data) paints all of its labels in a few long frames instead of
  // letting them arrive one by one for a second.
  const TEXT_MS = 3;
  const TEXT_MAX = 8;
  const TEXT_RUSH = 36;
  const FRAME_MS = 11; // what a frame may cost with labels painted
  let textRush = true;
  let textSpent = 0; // this frame, ms
  let bareCost = 0; // the last frame without its labels' painting, ms
  let camMoving = false; // the scale is on its way to a target: stamps are resized until it stops
  let textBudget = 0;
  let textDue = false; // a label waits for its turn: one more frame is due
  // A row is a list of pieces drawn left to right. { t, c }: words in a
  // colour. `dot`, `key`, `copy`, `tick` (a colour each) put a mark before
  // the words. `u` is the size of one nominal px: marks and gaps grow with
  // the type.
  const leadOf = (p, u) => (p.dot ? 9 * u : p.key ? 10.2 * u + (p.t ? 4 * u : 0) : p.copy || p.tick ? 10 * u + (p.t ? 4 * u : 0) : 0);
  // Width of a row, css px, in the type set by measureAs().
  function rowW(list, u, gap) {
    let w = (list.length - 1) * gap * u;
    for (const p of list) w += leadOf(p, u) + (p.t ? tw(p.t) : 0);
    return w;
  }
  function rowSprite(key, sig, list, weight, px, halo, u, gap) {
    const t0 = performance.now();
    if (!mctx) mctx = document.createElement('canvas').getContext('2d');
    mctx.font = `${weight} ${px}px ${FONT}`;
    mW = 0;
    let w = (list.length - 1) * gap * u;
    const ws = [];
    for (const p of list) {
      const x = p.t ? mctx.measureText(p.t).width : 0;
      ws.push(x);
      w += leadOf(p, u) + x;
    }
    const pad = Math.ceil(halo / 2) + 2;
    const cw = Math.ceil((w + pad * 2) * DPR);
    const ch = Math.ceil((px * 1.5 + pad * 2) * DPR);
    const pic = bitmapOf(cw, ch, (c) => {
      c.setTransform(DPR, 0, 0, DPR, pad * DPR, ch / 2);
      c.font = `${weight} ${px}px ${FONT}`;
      c.textBaseline = 'middle';
      c.textAlign = 'left';
      c.lineJoin = 'round';
      let x = 0;
      for (let i = 0; i < list.length; i++) {
        const piece = list[i];
        if (piece.dot) {
          c.fillStyle = piece.dot;
          c.beginPath();
          c.arc(x + 3 * u, 0, 3 * u, 0, TAU);
          c.fill();
        } else if (piece.key) keyIconAt(c, x + 6 * u * 0.83, 0, 6 * u, piece.key, 1.3);
        else if (piece.copy) copyIconAt(c, x + 5 * u, 0, 4.4 * u, piece.copy);
        else if (piece.tick) tickIconAt(c, x + 5 * u, 0, 4.4 * u, piece.tick);
        x += leadOf(piece, u);
        if (piece.t) {
          if (halo) {
            c.lineJoin = 'round';
            c.lineWidth = halo;
            c.strokeStyle = P.outline;
            c.strokeText(piece.t, x, 0);
          }
          c.fillStyle = piece.c || css(P.mut);
          c.fillText(piece.t, x, 0);
        }
        x += ws[i] + gap * u;
      }
    });
    const sp = { cv: pic, w: cw, h: ch, px, sig, used: frameNo, bytes: cw * ch * 4, dead: false };
    tsprites.set(key, sp);
    tspritePx += sp.bytes;
    if (tsprites.size > 3000 || tspritePx > 24e6) {
      for (const [k2, v] of tsprites) {
        if (v.used >= frameNo - 30) continue;
        tspritePx -= v.bytes;
        tsprites.delete(k2);
        retire(v);
      }
    }
    const dt = performance.now() - t0;
    textBudget -= dt;
    textSpent += dt;
    if (prof) {
      prof.text += dt;
      prof.paints++;
    }
    return sp;
  }
  // Stamp a row centred at (wx, wy), world px. `px` and `halo`: its type and
  // outline on screen, css px; `base`: the nominal size of that type (marks
  // are drawn for it). `slot` is what the label remembers between frames;
  // `sig` names everything that changes its look except the size.
  function stampRow(slot, sig, list, weight, px, halo, base, gap, wx, wy, alpha) {
    if (alpha <= 0.01) return;
    // Half-pixel steps of type: the browser sets up a face once per size
    // (2–10 ms each), so the fewer sizes, the fewer such frames.
    const q = Math.max(3, Math.round(px * 2) / 2);
    if (slot.sp && slot.sp.dead) slot.sp = null; // its picture was dropped while it was off screen
    let sp = slot.sig === sig ? slot.sp : null;
    if (!sp || sp.px !== q) {
      const hq = Math.round(halo * 4) / 4;
      const key = sig + '@' + q + '@' + hq;
      const hit = tsprites.get(key);
      if (hit) sp = hit;
      else {
        const far = !sp || q > sp.px * (camMoving ? 1.7 : 1.3) || q < sp.px * (camMoving ? 0.45 : 0.7);
        if (textBudget > 0 && (far || slot.q === q)) sp = rowSprite(key, sig, list, weight, q, hq, q / base, gap);
        else {
          // not its turn: the old stamp serves, resized (or with the old words) for a frame or two
          textDue = true;
          sp = sp || slot.sp;
        }
      }
    }
    slot.q = q;
    if (!sp) return;
    slot.sp = sp;
    slot.sig = sp.sig;
    sp.used = frameNo;
    toDev();
    const k = cam.k;
    const X = DPR * (W / 2 + (wx - cam.x) * k);
    const Y = DPR * (H / 2 + (wy - cam.y) * k);
    ctx.globalAlpha = alpha;
    if (sp.px === q) ctx.drawImage(sp.cv, Math.round(X - sp.w / 2), Math.round(Y - sp.h / 2));
    else {
      const r = px / sp.px;
      ctx.drawImage(sp.cv, X - (sp.w * r) / 2, Y - (sp.h * r) / 2, sp.w * r, sp.h * r);
    }
  }
  // A sprite leaves the cache: its picture's memory is given back now, not at the next GC.
  function retire(sp) {
    sp.dead = true;
    if (sp.cv && sp.cv.close) sp.cv.close();
  }
  const ONE = [{ t: '', c: '' }];
  const one = (t, c) => {
    ONE[0].t = t;
    ONE[0].c = c;
    return ONE;
  };
  const KEY1 = [{ key: '' }];
  const slotOf = (nd, name) => {
    const T = nd.ts || (nd.ts = {});
    return T[name] || (T[name] = {});
  };
  // A row of counters with marks, centred at wx and kept on screen. Returns its width, css px.
  function chips(slot, list, wx, wy, alpha) {
    const F = FS() * cam.k;
    measureAs(500, 10.5 * F);
    const w = rowW(list, F, 8);
    let sig = 'c';
    for (const piece of list) sig += '|' + (piece.dot || piece.key || '') + '~' + (piece.c || '') + '~' + piece.t;
    stampRow(slot, sig, list, 500, 10.5 * F, 3.5 * zoomType(), 10.5, 8, keepIn(wx, w / cam.k), wy, alpha);
    return w;
  }

  /* ---- what a bubble says up close */
  // The closer levels of detail read the same selectors as the panel. The
  // facts are worked out when a bubble first needs them and kept until the
  // data or the period changes.
  let infoV = 1;
  let period = null; // { from, to } for «spend»; null — all time
  const NO_INFO = Object.freeze({});
  function money(cents) {
    const v = cents / 100;
    const whole = Number.isInteger(v);
    return '$' + v.toLocaleString('uk-UA', { maximumFractionDigits: whole ? 0 : 2, minimumFractionDigits: whole ? 0 : 2 });
  }
  function spendOf(rks) {
    const rg = period ? { from: period.from ?? undefined, to: period.to ?? undefined } : {};
    let sum = null;
    for (const r of rks) {
      const v = sel.sumFinance(state, r.id, 'spend', rg);
      if (v != null) sum = (sum ?? 0) + v;
    }
    return sum == null ? '' : 'Витрати ' + money(sum);
  }
  function infoOf(nd) {
    if (nd.infoV === infoV) return nd.info;
    nd.infoV = infoV;
    nd.info = NO_INFO;
    try {
      if (nd.kind === 'rk') {
        const r = nd.data;
        const runs = sel.activeRuns(state, r.id);
        const bal = sel.balanceOf(state, r.id);
        const life = sel.lifeOf(state, r.id);
        const w = sel.warrantyOf(state, r.id);
        const why = r.mark === 'disabled' && r.markReason ? MARK_REASONS[r.markReason] : '';
        const st = RK_STATES[nd.st] || '';
        nd.info = {
          run: runs.length ? (runs[0].text || '') + (runs.length > 1 ? ` +${runs.length - 1}` : '') : '',
          bal: bal == null ? '' : money(bal),
          balL: bal == null ? '' : 'Баланс ' + money(bal),
          spendL: spendOf([r]),
          st,
          why,
          age: life ? `живе ${life.days} д` : '',
          war: w ? (w.left >= 0 ? `гарантія ${w.left} д` : 'гарантія минула') : '',
        };
      } else if (nd.kind === 'bm') {
        const b = nd.data;
        const acc = sel.accessOf(state, b.id).filter((x) => !x.display && !x.archived);
        nd.info = {
          id: b.externalId || '',
          soc: sel.social(state, b.displaySocialId)?.name ?? '',
          reserve: acc.map((x) => sel.social(state, x.socialId)?.name).filter(Boolean),
          spendL: spendOf(sel.rksIn(state, { socialId: b.displaySocialId, bmId: b.id }, { archived: true })),
        };
      } else if (nd.kind === 'social') {
        nd.info = { spendL: spendOf(sel.allRksOfSocial(state, nd.id, { archived: true })) };
      }
    } catch (e) {
      console.error('[map] detail failed', e);
    }
    return nd.info;
  }
  // Places on the canvas that copy an ID when clicked (canvas px).
  let hot = [];
  let copied = null; // { key, until }: the mark is a tick for a moment
  function hotZone(wx, wy, w, h, text, kind, id) {
    const sx = W / 2 + (wx - cam.x) * cam.k;
    const sy = H / 2 + (wy - cam.y) * cam.k;
    hot.push({ x0: sx - w / 2 - 5, y0: sy - h / 2 - 3, x1: sx + w / 2 + 5, y1: sy + h / 2 + 3, text, kind, id });
  }
  function hotAt(sx, sy) {
    for (let i = hot.length - 1; i >= 0; i--) {
      const h = hot[i];
      if (sx >= h.x0 && sx <= h.x1 && sy >= h.y0 && sy <= h.y1) return h;
    }
    return null;
  }
  const justCopied = (kind, id) => !!copied && copied.key === kind + ':' + id && performance.now() < copied.until;
  function copyId(h) {
    const done = (ok) => {
      if (destroyed) return;
      if (ok) {
        copied = { key: h.kind + ':' + h.id, until: performance.now() + 1400 };
        setTimeout(wakeLoop, 1450);
        wakeLoop();
      }
      emit('copy', { text: h.text, kind: h.kind, id: h.id, ok });
    };
    // for a page without the clipboard API (not https, an old browser)
    const legacy = () => {
      const ta = document.createElement('textarea');
      ta.value = h.text;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      let ok = false;
      try {
        ok = document.execCommand('copy');
      } catch {}
      ta.remove();
      cv.focus({ preventScroll: true });
      return ok;
    };
    try {
      if (navigator.clipboard?.writeText) {
        // The browser may leave the answer hanging (a permission question
        // nobody sees): after a second the old way is tried and the person
        // is told how it went, once.
        let told = false;
        const tell = (ok) => {
          if (told) return;
          told = true;
          done(ok);
        };
        const late = setTimeout(() => tell(legacy()), 1000);
        navigator.clipboard.writeText(h.text).then(
          () => {
            clearTimeout(late);
            tell(true);
          },
          () => {
            clearTimeout(late);
            tell(legacy());
          },
        );
        return;
      }
    } catch {}
    done(legacy());
  }
  const copyTarget = (nd) => {
    if (!nd) return null;
    if (nd.kind === 'rk') return { text: nd.data.name, kind: 'rk', id: nd.id };
    const b = nd.kind === 'ghost' ? bmNodeOfGhost(nd) : nd.kind === 'bm' ? nd : null;
    return b && b.data.externalId ? { text: b.data.externalId, kind: 'bm', id: b.id } : null;
  };
  // Whose ID the C key copies: the bubble the person points at or went to
  // with the keys, whichever was later; else the selected one.
  let navAt = 0; // when the keys last moved the focus
  let hovAt = 0; // when the pointer last moved over a bubble
  function copyWho() {
    const byKeys = copyTarget(focusNode);
    const byPtr = copyTarget(hov);
    return (navAt >= hovAt ? byKeys || byPtr : byPtr || byKeys) || copyTarget(nodeOf(selected));
  }
  // ⌘C / Ctrl+C with text selected on the page copies that text, as always.
  const textPicked = (e) => (e.metaKey || e.ctrlKey) && !!String((typeof getSelection === 'function' && getSelection()) || '');

  /* ---- RK sprites */
  // An RK at rest looks like every other RK of its state and size: it is
  // painted once into a small canvas and stamped. About 35 canvas calls per
  // RK per frame become one.
  const sprites = new Map();
  let spritePx = 0;
  let frameNo = 0;
  let spriteK = 1; // the camera scale sprites are painted for
  let devMode = false; // the main context is in device pixels, for stamping
  function toDev() {
    if (devMode) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    devMode = true;
  }
  function worldT() {
    if (!devMode) return;
    ctx.globalAlpha = 1;
    const k = cam.k;
    ctx.setTransform(DPR * k, 0, 0, DPR * k, DPR * (W / 2 - cam.x * k), DPR * (H / 2 - cam.y * k));
    devMode = false;
  }
  // What is on screen, in world px (set at the start of a frame).
  let vx0 = 0;
  let vx1 = 0;
  let vy0 = 0;
  let vy1 = 0;
  const seen = (x, y, r) => x + r > vx0 && x - r < vx1 && y + r > vy0 && y - r < vy1;
  const LOOK = { st: '', an: false, c0: '', c1: '', rim: '', txt: null, tc: null };
  function rkLook(nd, R) {
    const L = LOOK;
    L.st = nd.st;
    L.an = mode === 'analytics';
    L.txt = null;
    L.tc = null;
    if (L.an) {
      const m = nd.metric;
      const c = m ? P.tones[m.tone] || P.tones.secondary : P.tones.none;
      L.c0 = c[0];
      L.c1 = c[1];
      L.rim = m ? css(P.white, 0.25) : css(P.bd);
      if (m && m.label && R * cam.k > 10.5) {
        L.txt = m.label;
        L.tc = c[2];
      }
    } else {
      const c = P.rk[L.st] || P.rk.free;
      L.c0 = c[0];
      L.c1 = c[1];
      L.rim = c[2];
    }
    return L;
  }
  // The state mark of an RK at (x, y); `s` is its half size.
  function rkIcon(st, x, y, s, ck) {
    if (st === 'running') {
      ctx.fillStyle = P.icon.running;
      ctx.beginPath();
      ctx.moveTo(x - s * 0.5, y - s * 0.72);
      ctx.quadraticCurveTo(x - s * 0.62, y, x - s * 0.5, y + s * 0.72);
      ctx.lineTo(x + s * 0.82, y);
      ctx.closePath();
      ctx.fill();
    } else if (st === 'disabled') {
      ctx.strokeStyle = P.icon.disabled;
      ctx.lineWidth = Math.max(1.6 / ck, s * 0.325);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(x - s * 0.62, y - s * 0.62);
      ctx.lineTo(x + s * 0.62, y + s * 0.62);
      ctx.stroke();
      ctx.lineCap = 'butt';
    } else if (st === 'inactive') {
      ctx.fillStyle = P.icon.inactive;
      const w = s * 0.36;
      ctx.beginPath();
      ctx.roundRect(x - s * 0.6, y - s * 0.62, w, s * 1.24, w / 2);
      ctx.roundRect(x + s * 0.24, y - s * 0.62, w, s * 1.24, w / 2);
      ctx.fill();
    } else if (st === 'archived') {
      ctx.strokeStyle = P.icon.archived;
      ctx.lineWidth = Math.max(1.2 / ck, s * 0.225);
      ctx.strokeRect(x - s * 0.6, y - s * 0.3, s * 1.2, s * 0.8);
      ctx.beginPath();
      ctx.moveTo(x - s * 0.7, y - s * 0.5);
      ctx.lineTo(x + s * 0.7, y - s * 0.5);
      ctx.stroke();
    }
  }
  // Where the state mark sits: alone it fills the middle; with the digits
  // under it, it is smaller and higher.
  const ICON_ALONE = 0.4; // half size, in radii
  const ICON_OVER = 0.26;
  const ICON_OVER_Y = -0.42;
  // The body of an RK around (0,0): shadow, fill, rim, highlight and, by
  // `iconMode`, its state mark (0 — alone, 1 — over the digits, 2 — none: the
  // caller draws it). `outline()` leaves the bubble's outline as the current
  // path; `ck` is the camera scale it is painted for.
  function paintRk(R, L, lift, iconMode, ck, outline) {
    const st = L.st;
    const an = L.an;
    const th = thinAt(ck);
    shade(R, lift ? 0.45 : 0.32, lift);
    outline();
    const Rq = q(R);
    ctx.fillStyle = radial(`rk${L.c0}${L.c1}${Rq}`, -Rq * 0.35, -Rq * 0.45, Rq * 0.05, 0, 0, Rq * 1.15, () => [[0, L.c0], [1, L.c1]]);
    ctx.fill();
    if (!an && (st === 'inactive' || st === 'archived')) {
      ctx.setLineDash(st === 'archived' ? [2 * th, 3 * th] : [3 * th, 2.5 * th]);
      ctx.lineWidth = 1.6 * th;
      ctx.strokeStyle = L.rim;
      ctx.stroke();
      ctx.setLineDash([]);
    } else {
      ctx.lineWidth = (st === 'running' || an ? 1 : 1.6) * th;
      ctx.strokeStyle = L.rim;
      ctx.stroke();
    }
    spec(R, st === 'running' || an ? 0.55 : 0.32, 0.62, null);
    if (an) return;
    if (iconMode === 0) rkIcon(st, 0, 0, R * ICON_ALONE, ck);
    else if (iconMode === 1) rkIcon(st, 0, R * ICON_OVER_Y, R * ICON_OVER, ck);
  }
  const SPRITE_MAX_R = 96; // device px; closer than that few RKs are on screen and they are drawn directly
  function rkSprite(L, R, iconMode) {
    const sdev = DPR * spriteK;
    const Rk = Math.round(R * sdev * 2) / 2; // device px, in half-pixel steps
    if (Rk > SPRITE_MAX_R || Rk < 1) return null;
    const key = `${L.an ? L.c0 + L.c1 + L.rim : L.st}|${iconMode}|${Rk}|${sdev.toFixed(3)}`;
    let sp = sprites.get(key);
    if (!sp) {
      const half = Math.ceil(Rk * 1.1) + 3; // the shadow reaches 1.06 R below the centre
      const main = ctx;
      const t0 = prof ? performance.now() : 0;
      const pic = bitmapOf(half * 2, half * 2, (c) => {
        ctx = c; // the painting functions draw on `ctx`
        try {
          const Rw = Rk / sdev;
          ctx.setTransform(sdev, 0, 0, sdev, half, half);
          paintRk(Rw, L, 0, iconMode, spriteK, () => {
            ctx.beginPath();
            ctx.arc(0, 0, Rw * RK_COS, 0, TAU);
          });
        } finally {
          ctx = main;
        }
      });
      sp = { cv: pic, half, dev: sdev, used: frameNo, px: half * half * 4 };
      if (prof) {
        prof.rk++;
        prof.rkMs += performance.now() - t0;
      }
      sprites.set(key, sp);
      spritePx += sp.px;
      if (sprites.size > 160 || spritePx > 6e6) {
        const keep = spritePx > 6e6 ? frameNo - 1 : frameNo - 20;
        for (const [k2, v] of sprites) {
          if (v.used >= keep) continue;
          spritePx -= v.px;
          sprites.delete(k2);
          retire(v);
        }
      }
    }
    sp.used = frameNo;
    return sp;
  }
  const RK_COS = Math.cos(Math.PI / MEMBRANE_POINTS.rk);
  function dropSprites() {
    textRush = true;
    for (const n2 of owns) dropOwn(n2);
    for (const v of sprites.values()) retire(v);
    for (const v of tsprites.values()) retire(v);
    sprites.clear();
    spritePx = 0;
    tsprites.clear();
    tspritePx = 0;
  }
  // An RK pressed by its neighbours has an outline of its own and cannot
  // share a sprite. While that outline stands still its picture is kept all
  // the same: on the big demo 100–190 of 300 RKs rest pressed, and drawing
  // them as vectors was half of a frame. It is painted within the labels'
  // allowance; until its turn the bubble is drawn as before.
  const owns = new Set();
  let ownPx = 0;
  function dropOwn(nd) {
    const o = nd.own;
    if (!o) return;
    ownPx -= o.px;
    retire(o);
    nd.own = null;
    owns.delete(nd);
  }
  function ownSprite(nd, L, R, iconMode) {
    const sdev = DPR * spriteK;
    const Rk = R * sdev;
    if (Rk > SPRITE_MAX_R || Rk < 1) return null;
    const look = L.an ? L.c0 + L.c1 + L.rim : L.st;
    const d = nd.d;
    const tol = 0.05 / cam.k; // a tenth of a device pixel
    // What its speed adds to the outline: a second harmonic along its way.
    const st = stretch(nd, R);
    const va2 = st ? 2 * Math.atan2(nd.vy, nd.vx) : 0;
    const sx = st * Math.cos(va2);
    const sy = st * Math.sin(va2);
    const o = nd.own;
    if (o && !o.dead && o.look === look && o.mode === iconMode && Math.abs(o.R - R) < 0.02 / cam.k && Math.abs(o.sx - sx) + Math.abs(o.sy - sy) < tol) {
      // The same picture while the outline has not moved. Physics may be
      // awake for another bubble (one grows under the pointer): those it
      // does not reach keep their pictures.
      const d0 = o.d;
      let same = true;
      for (let i = 0; i < d.length; i++) {
        if (Math.abs(d[i] - d0[i]) > tol) {
          same = false;
          break;
        }
      }
      if (same) {
        o.used = frameNo;
        if (o.dev === sdev) return o;
        if (textBudget <= 0) {
          // the right shape at another scale: resized until its turn
          textDue = true;
          return o;
        }
      }
    }
    // A new picture only for an outline that stands: for six frames, and not stretched by its speed.
    if (nd.live && (nd.calmN || 0) < 6) return null;
    if (restFrames < REST_AFTER && st >= 0.03 / cam.k) return null;
    if (textBudget <= 0) {
      textDue = true;
      return null;
    }
    const t0 = performance.now();
    const half = Math.ceil((R * 1.1 + nd.dm) * sdev) + 3;
    const main = ctx;
    const pic = bitmapOf(half * 2, half * 2, (c) => {
      ctx = c; // the painting functions draw on `ctx`
      try {
        ctx.setTransform(sdev, 0, 0, sdev, half, half);
        paintRk(R, L, 0, iconMode, spriteK, () => blob(nd));
      } finally {
        ctx = main;
      }
    });
    dropOwn(nd);
    const sp = { cv: pic, half, dev: sdev, used: frameNo, px: half * half * 4, dead: false, look, mode: iconMode, R, sx, sy, d: Float32Array.from(d) };
    nd.own = sp;
    owns.add(nd);
    ownPx += sp.px;
    if (ownPx > 16e6) {
      for (const n2 of owns) if (n2.own.used < frameNo - 30) dropOwn(n2);
    }
    const dt = performance.now() - t0;
    textBudget -= dt;
    textSpent += dt;
    if (prof) {
      prof.rk++;
      prof.rkMs += dt;
    }
    return sp;
  }
  // Stamp a sprite at a bubble's place. Standing still it sits on whole
  // device pixels (crisp, as the vector drawing is); moving, it glides.
  function stamp(nd, sp) {
    toDev();
    const k = cam.k;
    const X = DPR * (W / 2 + (nd.x - cam.x) * k);
    const Y = DPR * (H / 2 + (nd.y - cam.y) * k);
    ctx.globalAlpha = nd.a;
    const ratio = (DPR * k) / sp.dev;
    if (Math.abs(ratio - 1) < 0.005) {
      const d = Math.abs(X - nd.sx) + Math.abs(Y - nd.sy);
      nd.still = d < 0.02 ? (nd.still || 0) + 1 : d > 0.06 ? 0 : nd.still || 0;
      const snap = nd.still > 8;
      ctx.drawImage(sp.cv, snap ? Math.round(X - sp.half) : X - sp.half, snap ? Math.round(Y - sp.half) : Y - sp.half);
    } else {
      // the camera is on its way to another scale: the sprite is resized for these few frames
      const h = sp.half * ratio;
      nd.still = 0;
      ctx.drawImage(sp.cv, X - h, Y - h, 2 * h, 2 * h);
    }
    nd.sx = X;
    nd.sy = Y;
  }
  // Room for a line of type `f` whose middle is `y` from the centre of a circle of radius Rk.
  const chord = (Rk, y, f) => 2 * Math.sqrt(Math.max(0, Rk * Rk - (Math.abs(y) + 0.62 * f) ** 2)) - 0.14 * Rk - 2;
  // Words for a line inside an RK: whole if they fit, cut if not, '' if there is no room.
  function putRk(nd, name, t, weight, f, x, y, col, alpha) {
    if (!t) return;
    stampRow(slotOf(nd, name), 'r' + weight + col + t, one(t, col), weight, f, 0, 10, 0, nd.x + x / cam.k, nd.y + y / cam.k, alpha);
  }
  // The digits an RK is known by: its short ID without the dots.
  function digitsOf(nd) {
    if (nd.sidV !== infoV) {
      nd.sidV = infoV;
      nd.sid = sel.rkShort(nd.data, state).replace(/^…/, '');
    }
    return nd.sid;
  }
  // An RK says more the larger it is on screen. A level is shown only when
  // every line of it fits the circle in whole words and in readable type
  // (10 px and more); until then the level before it stays. One size of
  // type per level, the same on every RK of that size.
  //   0  the circle with its state mark
  //   1  the digits of its ID (from about 23 px across)
  //   2  the mark above the digits (from about 30 px)
  //   3  mark, digits, where it runs, balance
  //   4  state in words and its reason, the whole ID with «copy», where it
  //      runs, balance, spend for the period, warranty, age
  // A change of level takes a moment and happens in time, not in size: what
  // goes fades out, then what comes fades in, and the digits and the mark
  // glide to their new places. At rest nothing is half shown.
  const LOD_RATE = 0.14; // of a change per frame
  const RK_TYPE_MIN = 10; // css px
  const RK_STAY = 1.04; // a level that is shown keeps its place until the bubble is this much too small
  const lerp = (a0, b0, t) => a0 + (b0 - a0) * t;
  // The longest beginning of `text`, in whole words, that fits `room`; '' when not even its first word does.
  function wholeWords(slot, text, weight, f, room) {
    const r = Math.floor(room);
    if (slot.wt === text && slot.wr === r && slot.wf === f && slot.ww === weight) return slot.wo;
    slot.wt = text;
    slot.wr = r;
    slot.wf = f;
    slot.ww = weight;
    measureAs(weight, f);
    let out = '';
    if (tw(text) <= r) out = text;
    else {
      const words = text.split(/\s+/);
      for (let n = words.length - 1; n >= 1 && !out; n--) {
        const t = words.slice(0, n).join(' ').replace(/[\s·,;:|/+–—-]+$/u, '');
        if (t && tw(t + '…') <= r) out = t + '…';
      }
    }
    return (slot.wo = out);
  }
  // Digits take the room of their widest («888»): bubbles of one size then
  // show or hide their digits together, whatever the digits are.
  const digitsW = (f, t) => (/^\d+$/.test(t) ? t.length * measured(600, f, '8') : measured(600, f, t));
  // Room for a line of digits: no descenders, so less height than words need.
  const chordDigits = (Rk, y, f) => 2 * Math.sqrt(Math.max(0, Rk * Rk - (Math.abs(y) + 0.4 * f) ** 2)) - 0.1 * Rk - 2;
  // Level 3: where each line goes, and whether all of them fit. `stay`
  // widens the circle a little for a level already shown. Every line gets
  // its place even when the level does not fit: it may be fading out.
  function rkMiddle(nd, Rk, info, hasIcon, stay) {
    const m = nd.lm || (nd.lm = { key: '' });
    const key = Math.round(Rk * 4) + '|' + infoV + '|' + (hasIcon ? 1 : 0) + stay;
    if (m.key === key) return m;
    m.key = key;
    const n = (info.run ? 1 : 0) + (info.bal ? 1 : 0);
    m.none = !n; // nothing to add to the digits
    const Rc = Rk * stay;
    const f = clamp(0.2 * Rk, RK_TYPE_MIN, 11.5);
    const fId = 13;
    const s = hasIcon ? 4 : 0; // half the mark
    const hI = hasIcon ? 2 * s + 4 : 0;
    const hId = fId * 1.18;
    const pitch = f * 1.3;
    const top = -(hI + hId + n * pitch) / 2;
    m.f = f;
    m.fId = fId;
    m.s = s;
    m.yIcon = top + s + 1;
    m.yId = top + hI + hId / 2;
    m.run = '';
    m.bal = '';
    let ok = !!n;
    if (hasIcon && chord(Rc, m.yIcon, 2 * s) < 2 * s) ok = false;
    if (digitsW(fId, digitsOf(nd)) > chordDigits(Rc, m.yId, fId)) ok = false;
    let y = top + hI + hId + pitch / 2;
    if (info.run) {
      m.yRun = y;
      m.run = wholeWords(slotOf(nd, 'u'), info.run, 500, f, chord(Rc, y, f));
      if (!m.run) ok = false;
      y += pitch;
    }
    if (info.bal) {
      m.yBal = y;
      m.bal = info.bal;
      if (measured(500, f, info.bal) > chord(Rc, y, f)) ok = false;
    }
    m.ok = ok;
    return m;
  }
  // Level 4, the same way. Its lines: [slot name, words, y].
  const FULL_TAIL = [
    ['B', 'balL'],
    ['s', 'spendL'],
    ['w', 'war'],
    ['a', 'age'],
  ];
  function rkFull(nd, Rk, info, hasIcon, stay) {
    const m = nd.lf || (nd.lf = { key: '', rows: [] });
    const key = Math.round(Rk * 4) + '|' + infoV + '|' + (hasIcon ? 1 : 0) + stay;
    if (m.key === key) return m;
    m.key = key;
    m.rows.length = 0;
    const Rc = Rk * stay;
    const f = clamp(0.135 * Rk, RK_TYPE_MIN, 13);
    const fId = f + 1;
    const pitch = f * 1.32;
    let n = 1 + (info.st ? 1 : 0) + (info.why ? 1 : 0) + (info.run ? 1 : 0);
    for (const [, field] of FULL_TAIL) if (info[field]) n++;
    let y = -((n - 1) / 2) * pitch;
    const s = f * 0.42; // half the mark beside the state's words
    let ok = true;
    m.f = f;
    m.fId = fId;
    m.s = s;
    m.yState = y;
    m.xIcon = 0;
    m.xState = 0;
    if (info.st) {
      const lead = hasIcon ? 2 * s + 0.5 * f : 0;
      const w = measured(500, f, info.st);
      if (lead + w > chord(Rc, y, f)) ok = false;
      m.xIcon = -(lead + w) / 2 + s;
      m.xState = lead / 2;
      y += pitch;
    }
    if (info.why) {
      if (measured(500, f, info.why) > chord(Rc, y, f)) ok = false;
      m.rows.push(['y', info.why, y]);
      y += pitch;
    }
    m.yId = y;
    m.wId = measured(600, fId, nd.data.name) + (14 * fId) / 11;
    if (m.wId > chord(Rc, y, fId)) ok = false;
    y += pitch;
    if (info.run) {
      const t = wholeWords(slotOf(nd, 'U'), info.run, 500, f, chord(Rc, y, f));
      if (!t) ok = false;
      else m.rows.push(['U', t, y]);
      y += pitch;
    }
    for (const [name, field] of FULL_TAIL) {
      const t = info[field];
      if (!t) continue;
      if (measured(500, f, t) > chord(Rc, y, f)) ok = false;
      m.rows.push([name, t, y]);
      y += pitch;
    }
    m.ok = ok;
    return m;
  }
  // One step of a level's change towards 0 or 1.
  const toward = (v, on, snap) => (snap ? (on ? 1 : 0) : on ? Math.min(1, v + LOD_RATE) : Math.max(0, v - LOD_RATE));
  // A part of a BM's or a social's label that is either shown or not: its
  // way between the two takes a moment. Returns 0..1.
  function fade(nd, name, on, snap) {
    const Q = nd.q || (nd.q = {});
    const v = (Q[name] = toward(Q[name] || 0, on, snap));
    if (v > 0 && v < 1) textDue = true;
    return v;
  }
  const shownQ = (nd, name) => !!nd.q && nd.q[name] > 0;
  // Was this bubble's label drawn a frame ago? If not, it appears as it is, without a show.
  function fresh(nd) {
    const snap = RM || nd.lodF !== frameNo - 1;
    nd.lodF = frameNo;
    return snap;
  }
  function drawRk(nd) {
    const R = nd.r * nd.sc;
    if (R < 0.5 || nd.a < 0.02) return;
    if (!seen(nd.x, nd.y, R * 1.1 + 22)) return;
    const L = rkLook(nd, R);
    const st = L.st;
    const an = L.an;
    const k = cam.k;
    const Rk = R * k;
    const lift = nd === drag ? 16 : nd.seek ? 10 : nd === hov ? 3 : 0;
    const isSel = selected && selected.kind === 'rk' && selected.id === nd.id;
    const hl = highlight && highlight.has(nd.id);
    const hasIcon = !an && st !== 'free';
    // ---- which level fits
    const was = nd.lvl || 0;
    let lvl = 0;
    let info = null;
    let mid = null;
    let full = null;
    const yA = 0.04 * Rk;
    const fA = clamp(0.74 * Rk, RK_TYPE_MIN, 13); // three of the widest digits fit from the minimal type on
    const yB = hasIcon ? 0.26 * Rk : yA;
    const fB = hasIcon ? Math.min(0.66 * Rk, 13) : fA;
    if (!an && Rk > 9) {
      const digits = digitsOf(nd);
      // One digit more than usual (two IDs of the social end alike) needs a
      // larger bubble; until then the usual three, so that neighbours of one
      // size all show their digits.
      const three = digits.length > 3 && /^\d+$/.test(digits) ? digits.slice(-3) : '';
      const stay = (n) => (was >= n ? RK_STAY : 1);
      const fitA = (t) => digitsW(fA, t) <= chordDigits(Rk * stay(1), yA, fA);
      const fitB = (t) => digitsW(fB, t) <= chordDigits(Rk * stay(2), yB, fB);
      let shown = fitA(digits) ? digits : three && fitA(three) ? three : '';
      if (shown) lvl = 1;
      if (lvl && !hasIcon) lvl = 2;
      else if (lvl && fB * stay(2) >= RK_TYPE_MIN) {
        const t = fitB(digits) ? digits : three && fitB(three) ? three : '';
        if (t) {
          lvl = 2;
          shown = t;
        }
      }
      if (lvl) nd.dg = shown;
      if (lvl === 2 && Rk * stay(3) >= 21) {
        info = infoOf(nd);
        mid = rkMiddle(nd, Rk, info, hasIcon, stay(3));
        if (mid.ok) lvl = 3;
        if (Rk * stay(4) >= 52) {
          full = rkFull(nd, Rk, info, hasIcon, stay(4));
          if (full.ok) lvl = 4;
        }
      }
    }
    nd.lvl = lvl;
    // ---- the change, in time
    const snap = fresh(nd); // it was not on screen a frame ago: no show
    const qA = (nd.qA = toward(nd.qA || 0, lvl >= 1, snap));
    const qB = (nd.qB = toward(nd.qB || 0, lvl >= 2, snap));
    const q2 = (nd.q2 = toward(nd.q2 || 0, lvl >= 3 && !!mid && mid.ok, snap));
    const q3 = (nd.q3 = toward(nd.q3 || 0, lvl >= 4, snap));
    if ((qA > 0 && qA < 1) || (qB > 0 && qB < 1) || (q2 > 0 && q2 < 1) || (q3 > 0 && q3 < 1)) textDue = true;
    if (q2 > 0 && !mid && !an) {
      info = infoOf(nd);
      mid = rkMiddle(nd, Rk, info, hasIcon, RK_STAY);
    }
    if (q3 > 0 && !full && !an) {
      info = info || infoOf(nd);
      full = rkFull(nd, Rk, info, hasIcon, RK_STAY);
    }
    const eB = ss(qB, 0, 1);
    const e2 = mid && !mid.none ? ss(q2, 0, 1) : 0;
    const e3 = full ? ss(q3, 0, 1) : 0;
    const alone = 1 - ss(qA, 0, 0.55); // the mark alone in the middle
    const aIcon = hasIcon ? Math.max(alone, ss(qB, 0.35, 1)) : 0;
    // the mark is part of the sprite while it stands in one of its two usual places
    const iconMode = !hasIcon ? 2 : qA === 0 ? 0 : qA === 1 && qB === 1 && q2 === 0 && q3 === 0 ? 1 : 2;
    const vecIcon = iconMode === 2 && aIcon > 0.01;
    const steady = !lift && Math.abs(nd.sc - 1) < 0.004;
    const sp = !steady ? null : round(nd, R) ? rkSprite(L, R, iconMode) : ownSprite(nd, L, R, iconMode);
    if (sp) stamp(nd, sp);
    if (!sp || vecIcon || isSel || hl || nd.conflict) {
      worldT();
      ctx.save();
      ctx.translate(nd.x, nd.y);
      ctx.globalAlpha = nd.a;
      if (!sp) {
        if (prof) prof.vec++;
        paintRk(R, L, lift, iconMode, k, () => blob(nd));
      }
      if (vecIcon) {
        if (prof) prof.icons++;
        // where it appears when it was gone: at once above the digits
        const up = alone > 0.01 ? eB : 1;
        let ix = 0;
        let iy = lerp(0, ICON_OVER_Y * Rk, up);
        let ih = lerp(ICON_ALONE * Rk, ICON_OVER * Rk, up);
        if (e2 > 0) {
          iy = lerp(iy, mid.yIcon, e2);
          ih = lerp(ih, mid.s, e2);
        }
        if (e3 > 0) {
          ix = full.xIcon * e3;
          iy = lerp(iy, full.yState, e3);
          ih = lerp(ih, full.s, e3);
        }
        ctx.globalAlpha = nd.a * aIcon;
        rkIcon(st, ix / k, iy / k, ih / k, k);
        ctx.globalAlpha = nd.a;
      }
      if (!an && nd.conflict) {
        blob(nd, 3.5 * TH);
        ctx.lineWidth = 1.8 * TH;
        ctx.strokeStyle = css(P.warn);
        ctx.stroke();
      }
      if (isSel) {
        blob(nd, 5 * TH);
        ctx.lineWidth = 2 * TH;
        ctx.strokeStyle = css(P.violetText, 0.95);
        ctx.stroke();
      }
      if (hl) {
        blob(nd, 4 * TH);
        ctx.lineWidth = 2 * TH;
        ctx.strokeStyle = css(P.honey);
        ctx.stroke();
      }
      ctx.restore();
    }
    const a = nd.a;
    if (an) {
      if (L.txt) {
        // The value whole and readable, or the colour and the size alone.
        const f = clamp(0.3 * Rk, RK_TYPE_MIN, 15);
        const on = measured(600, f, L.txt) <= Rk * (nd.q && nd.q.v > 0 ? 1.84 : 1.76);
        const al = a * ss(fade(nd, 'v', on, snap), 0, 1);
        if (al > 0.01) putRk(nd, 'm', L.txt, 600, f, 0, 0.5 * k, L.tc, al);
      }
      return;
    }
    if (qA <= 0) return;
    const col = st === 'running' ? P.icon.running : css(P.ink);
    // the digits: in the middle, under the mark, then the first line of level 3
    const out3 = 1 - ss(q3, 0, 0.5);
    const aDigits = a * ss(qA, 0.45, 1) * out3;
    if (aDigits > 0.01) {
      let yd = lerp(yA, yB, eB);
      let fd = lerp(fA, fB, eB);
      if (e2 > 0) {
        yd = lerp(yd, mid.yId, e2);
        fd = lerp(fd, mid.fId, e2);
      }
      if (e3 > 0) yd = lerp(yd, full.yId, e3);
      putRk(nd, 'i', q2 > 0.5 ? digitsOf(nd) : nd.dg || digitsOf(nd), 600, fd, 0, yd, col, aDigits);
    }
    // level 3: where it runs, balance
    const aMid = q2 > 0 && mid ? a * ss(q2, 0.45, 1) * out3 * 0.92 : 0;
    if (aMid > 0.01) {
      if (mid.run) putRk(nd, 'u', mid.run, 500, mid.f, 0, mid.yRun, col, aMid);
      if (mid.bal) putRk(nd, 'b', mid.bal, 500, mid.f, 0, mid.yBal, col, aMid);
    }
    // level 4
    const in3 = q3 > 0 && full ? ss(q3, 0.5, 1) : 0;
    if (in3 <= 0.01) return;
    const aFull = a * in3 * 0.92;
    if (info.st) putRk(nd, 'st', info.st, 500, full.f, full.xState, full.yState, col, aFull);
    for (const row of full.rows) putRk(nd, row[0], row[1], 500, full.f, 0, row[2], col, aFull);
    const done = justCopied('rk', nd.id);
    const name = nd.data.name;
    stampRow(slotOf(nd, 'f'), 'f' + (done ? 'v' : 'c') + col + name, [{ t: name, c: col }, done ? { tick: col } : { copy: col }], 600, full.fId, 0, 11, 3, nd.x, nd.y + full.yId / k, a * in3);
    if (in3 > 0.6) hotZone(nd.x, nd.y + full.yId / k, full.wId, full.fId * 1.5, name, 'rk', nd.id);
  }
  const measured = (weight, f, text) => {
    measureAs(weight, f);
    return tw(text);
  };
  function drawBm(nd) {
    if (nd.hid && nd.a < 0.02) return;
    const R = nd.r * nd.sc;
    if (!seen(nd.x, nd.y, R * 1.1 + 34)) return;
    const mv = moving(nd);
    worldT();
    ctx.save();
    ctx.translate(nd.x, nd.y);
    ctx.globalAlpha = nd.a;
    shade(R, mv ? 0.4 : 0.26, mv ? 14 : 0);
    blob(nd);
    const Rq = q(R);
    ctx.fillStyle = radial(`bm${Rq}`, -Rq * 0.2, -Rq * 0.55, Rq * 0.1, 0, 0, Rq * 1.12, () => [[0, P.bm[0]], [0.7, P.bm[1]], [1, P.bm[2]]]);
    ctx.fill();
    ctx.lineWidth = 1.4 * TH;
    ctx.strokeStyle = linear(`bl${Rq}`, 0, -Rq, 0, Rq, () => [[0, css(P.violetText, 0.5)], [1, css(P.bd2, 0.55)]]);
    ctx.stroke();
    spec(R, 0.09, 0.9, nd);
    const tgt = drag && drag.kind === 'rk' && drag.parent === nd && drag.origin !== nd;
    const kbTgt = kbMove && kbMove.targets[kbMove.i] === nd;
    const press = nd.tnShow > 1.5 && ((drag && drag.kind === 'rk') || rkOnItsWay);
    const sel1 = selected && selected.kind === 'bm' && selected.id === nd.id;
    const honey = tgt || press || kbTgt || (highlight && highlight.has(nd.id));
    const L = honey || sel1 ? 1 : nd.lit;
    if (L > 0.02) {
      blob(nd, 1);
      ctx.globalAlpha = nd.a * L;
      ctx.lineWidth = 2.2 * TH;
      ctx.strokeStyle = honey ? css(P.honey) : css(P.violetText);
      ctx.shadowColor = honey ? css(P.honey, 0.55) : css(P.violet, 0.55);
      ctx.shadowBlur = 16;
      ctx.stroke();
      ctx.shadowBlur = 0;
    }
    ctx.restore();
  }
  // A BM says more the larger it is on screen:
  //   small    its name (or the last three digits of its ID)
  //   larger   + RK counters by state, the reserve key
  //   close    + the whole ID with «copy», its social and the reserve
  //            socials, spend for the period — line by line, as the room
  //            above its RKs allows
  function bmLabel(nd) {
    if (nd.hid && nd.a < 0.02) return;
    const R = nd.r * nd.sc;
    if (!seen(nd.x, nd.y, R + 70)) return;
    const k = cam.k;
    const f = FS(); // world px per nominal px of type
    const F = f * k; // the same on screen
    const Z = zoomType();
    const Rk = R * k;
    const d = 2 * Rk;
    let total = 0;
    let on = 0;
    let off = 0;
    for (const c of nd.kids) {
      if (c.hid) continue;
      total++;
      if (c.st === 'running') on++;
      else if (c.st === 'disabled') off++;
    }
    const gs = ghostsOf(nd);
    const s = socOf(nd);
    const a = nd.a;
    const snap = fresh(nd);
    const tMid = ss(fade(nd, 'm', d >= (shownQ(nd, 'm') ? 60 : 66), snap), 0, 1);
    const top = nd.y - R;
    const y = top + 16 * Math.min(1.4, S) * (f / clamp(S, 0.92, 1.45));
    const keyW = gs.length ? 20 * F * tMid : 0;
    measureAs(600, 12.5 * F);
    const inside = Rk * 1.5 - keyW;
    const full = sel.bmShort(nd.data, state);
    const bare = full.replace(BM_PREFIX, '') || full;
    // A bubble too small for a readable name gets it above, outside the rim.
    const outside = tw(full) > inside && tw(bare) > inside;
    // the same question at the overview's sizes, for the layout
    const in1 = R * 1.5 - (gs.length ? 20 * clamp(S, 0.92, 1.45) * ss(2 * R, 56, 72) : 0);
    nd.labelOut1 = tw(full) / Z > in1 && tw(bare) / Z > in1;
    const ly = outside ? top - 9 * f : y;
    // above the bubble the name goes without the prefix: shorter, so neighbours do not collide
    const name = outside ? fitIn(slotOf(nd, 'n'), bare, Math.max(Rk * 2.4, tw('Великий') * 1.6) - keyW) : tw(full) <= inside ? full : fitIn(slotOf(nd, 'n'), bare, inside);
    const nameW = tw(name);
    const nw = nameW + keyW;
    nd.labelHalfW = Math.max(R, nw / 2 / Z);
    const cx = keepIn(nd.x, nw / k) - keyW / 2 / k; // the middle of the name
    stampRow(slotOf(nd, 'n'), 'n|' + name, one(name, css(P.ink)), 600, 12.5 * F, 4 * Z, 12.5, 0, cx, ly, a);
    if (keyW > 0.5) {
      KEY1[0].key = css(P.honeyText);
      stampRow(slotOf(nd, 'k'), 'k|' + KEY1[0].key, KEY1, 600, 12.5 * F, 0, 12.5, 0, cx + (nameW / 2 + 9 * F) / k, ly, a * tMid);
    }
    const grp = mode === 'analytics' ? nd.group : null;
    if (grp) chips(slotOf(nd, 'c'), [{ t: grp, c: css(P.ink), dot: css(P.honey) }], nd.x, outside ? top + 6 * f : y + 14 * f, a);
    else if (tMid > 0) {
      const list = [{ t: total + ' РК', c: css(P.mut) }];
      if (on) list.push({ t: String(on), dot: css(P.ok), c: P.chip.ok });
      if (off) list.push({ t: String(off), dot: css(P.err), c: P.chip.err });
      chips(slotOf(nd, 'c'), list, nd.x, y + 14 * f, a * tMid);
    }
    if (s && down(s)) {
      const via = gs.find((g) => !down(g.parent));
      measureAs(500, 10.5 * F);
      const fit = (opts) => opts.find((t) => tw(t) + 9 * F <= Rk * 2.2) ?? fitText(opts.at(-1), Rk * 2.2 - 9 * F);
      chips(slotOf(nd, 'v'), [via ? { t: fit(['доступ через ' + via.parent.data.name, 'через ' + via.parent.data.name, via.parent.data.name]), c: css(P.honeyText), dot: css(P.honey) } : { t: fit(['немає доступу', 'без доступу']), c: P.chip.err, dot: css(P.err) }], nd.x, nd.y + R - 14 * f, a);
    }
    // The closest level: the whole ID, its socials, spend. Each line is
    // shown whole or not at all, and only when there is room for it above
    // the topmost RK.
    const anyClose = shownQ(nd, 'i') || shownQ(nd, 'o') || shownQ(nd, 'p');
    const close = !grp && !outside && d >= (anyClose ? 205 : 215);
    if (!close && !anyClose) return;
    const info = infoOf(nd);
    let kidTop = nd.y + R;
    for (const c of nd.kids) if (!c.hid) kidTop = Math.min(kidTop, c.y - c.r * c.sc);
    const band = (kidTop - top) * k; // free room above the topmost RK, on screen
    const lineH = 15 * F;
    let dep = (y - top) * k + 14 * F + lineH; // the first line under the counters, px below the top
    // room across the bubble at that depth
    const across = (dp) => 2 * Math.sqrt(Math.max(0, 2 * Rk * (dp + 7 * F) - (dp + 7 * F) ** 2)) - 18;
    const room = (name) => close && band >= dep + (shownQ(nd, name) ? 8 : 12);
    if (info.id) {
      measureAs(600, 11 * F);
      const w = tw(info.id) + 14 * F;
      const al = a * ss(fade(nd, 'i', room('i') && w <= across(dep), snap), 0, 1);
      if (al > 0.01) {
        const done = justCopied('bm', nd.id);
        const mark = css(P.mut);
        stampRow(slotOf(nd, 'di'), 'd' + (done ? 'v' : 'c') + info.id, [{ t: info.id, c: css(P.ink) }, done ? { tick: mark } : { copy: mark }], 600, 11 * F, 3.5 * Z, 11, 3, nd.x, top + dep / k, al);
        if (al > 0.6) hotZone(nd.x, top + dep / k, w, 16 * F, info.id, 'bm', nd.id);
      }
      dep += lineH;
    }
    if (info.soc) {
      measureAs(500, 10.5 * F);
      const list = bmSocials(nd, info, across(dep), F);
      const al = a * ss(fade(nd, 'o', room('o') && !!list, snap), 0, 1);
      if (list) nd.socRow = list;
      if (al > 0.01 && nd.socRow) chips(slotOf(nd, 'dl'), nd.socRow, nd.x, top + dep / k, al);
      dep += lineH;
    }
    if (info.spendL) {
      measureAs(500, 10.5 * F);
      const al = a * ss(fade(nd, 'p', room('p') && tw(info.spendL) <= across(dep), snap), 0, 1);
      if (al > 0.01) chips(slotOf(nd, 'dp'), [{ t: info.spendL, c: css(P.mut) }], nd.x, top + dep / k, al);
    }
  }
  // A BM's social and its reserve socials in one line: whole names, as many
  // as fit — all of them, else the first and how many more, else their
  // number, else the social alone. null — not even that fits. The type is
  // set by the caller (measureAs).
  function bmSocials(nd, info, room, F) {
    const key = infoV + '|' + Math.floor(room) + '|' + Math.round(F * 100);
    if (nd.socKey === key) return nd.socFit;
    nd.socKey = key;
    const mut = css(P.mut);
    const honey = css(P.honeyText);
    const soc = { t: info.soc, c: mut };
    const names = info.reserve;
    const tries = names.length
      ? [names.join(', '), names.length > 1 ? `${names[0]} +${names.length - 1}` : '', String(names.length)].filter(Boolean).map((t) => [soc, { key: honey, t, c: honey }])
      : [[soc, { t: 'без резерву', c: mut }]];
    tries.push([soc]);
    return (nd.socFit = tries.find((list) => rowW(list, F, 8) <= room) || null);
  }
  let dragLine = 0; // 0..1, eased in while the target differs from the origin
  function drawDragLine() {
    const on = drag && drag.origin && drag.parent !== drag.origin && drag.from;
    dragLine += ((on ? 1 : 0) - dragLine) * (RM ? 1 : 0.2);
    if (!drag || !drag.from || dragLine < 0.02) return;
    const o = drag.origin;
    const sx = o.x + drag.from.dx;
    const sy = o.y + drag.from.dy;
    const dx = drag.x - sx;
    const dy = drag.y - sy;
    const d = Math.hypot(dx, dy);
    const R = drag.r * drag.sc;
    if (d < R + 12) return;
    const ux = dx / d;
    const uy = dy / d;
    const ex = drag.x - ux * (R + 4);
    const ey = drag.y - uy * (R + 4);
    const mx = (sx + ex) / 2 - uy * d * 0.1;
    const my = (sy + ey) / 2 + ux * d * 0.1;
    ctx.save();
    ctx.globalAlpha = dragLine;
    // the empty place it came from
    ctx.beginPath();
    ctx.arc(sx, sy, R, 0, TAU);
    ctx.setLineDash([3 * TH, 4 * TH]);
    ctx.lineWidth = 1.2 * TH;
    ctx.strokeStyle = css(P.honey, 0.55);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(sx + ux * R, sy + uy * R);
    ctx.quadraticCurveTo(mx, my, ex, ey);
    ctx.setLineDash([6 * TH, 5 * TH]);
    ctx.lineDashOffset = RM ? 0 : (-T / 40) * TH;
    ctx.lineWidth = 2 * TH;
    ctx.strokeStyle = css(P.honey, 0.85);
    ctx.shadowColor = css(P.honey, 0.5);
    ctx.shadowBlur = 6;
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.shadowBlur = 0;
    // arrow head along the curve's last tangent
    const ax = ex - mx;
    const ay = ey - my;
    const al = Math.hypot(ax, ay) || 1;
    const hx = ax / al;
    const hy = ay / al;
    const h = 8;
    ctx.beginPath();
    ctx.moveTo(ex, ey);
    ctx.lineTo(ex - hx * h - hy * h * 0.6, ey - hy * h + hx * h * 0.6);
    ctx.lineTo(ex - hx * h + hy * h * 0.6, ey - hy * h - hx * h * 0.6);
    ctx.closePath();
    ctx.fillStyle = css(P.honey, 0.9);
    ctx.fill();
    ctx.restore();
  }
  function drawThreads() {
    if (!filter.showGhosts) return;
    for (const g of nodes) {
      if (g.kind !== 'ghost' || g.hid || g.a < 0.05) continue;
      const b = bmNodeOfGhost(g);
      if (!b || b.hid) continue;
      const dx = g.x - b.x;
      const dy = g.y - b.y;
      const d = Math.hypot(dx, dy);
      if (d < b.r + g.r + 6) continue;
      const ux = dx / d;
      const uy = dy / d;
      const BR = b.r * b.sc;
      const GR = g.r * g.sc;
      const sx = b.x + ux * BR;
      const sy = b.y + uy * BR;
      const ex = g.x - ux * (GR + 2);
      const ey = g.y - uy * (GR + 2);
      const mx = (sx + ex) / 2 - uy * d * 0.12;
      const my = (sy + ey) / 2 + ux * d * 0.12;
      const act = down(socOf(b)) && !down(g.parent);
      const L = Math.max(act ? 1 : 0, g.lit);
      const hl = L > 0.05;
      ctx.globalAlpha = Math.max(Math.min(b.a, g.a), L);
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.quadraticCurveTo(mx, my, ex, ey);
      ctx.setLineDash([5 * TH, 6 * TH]);
      ctx.lineDashOffset = RM ? 0 : (-T / (act ? 30 : 70)) * TH;
      ctx.lineWidth = (1.2 + 0.9 * L) * TH;
      ctx.strokeStyle = css(P.honey, 0.13 + 0.77 * L);
      if (hl) {
        ctx.shadowColor = css(P.honey, 0.6 * L);
        ctx.shadowBlur = 8 * L;
      }
      ctx.stroke();
      ctx.shadowBlur = 0;
      ctx.setLineDash([]);
      ctx.lineDashOffset = 0;
      ctx.fillStyle = css(P.honeyText, 0.3 + 0.65 * L);
      ctx.beginPath();
      ctx.arc(sx, sy, 2.2, 0, TAU);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }
  function drawGhost(g) {
    if (g.hid && g.a < 0.02) return;
    const b = bmNodeOfGhost(g);
    if (!b) return;
    const R = g.r * g.sc;
    if (!seen(g.x, g.y, R + 24)) return;
    const act = down(socOf(b)) && !down(g.parent);
    const dn = down(g.parent);
    const L = Math.max(act ? 1 : 0, g.lit);
    const f = FS();
    worldT();
    ctx.save();
    ctx.translate(g.x, g.y);
    ctx.globalAlpha = g.a * (dn ? 0.55 : 1);
    blob(g);
    const Rq = q(R);
    ctx.fillStyle = radial(`gh${Rq}:${act}`, 0, -Rq * 0.4, Rq * 0.1, 0, 0, Rq * 1.05, () => [[0, css(P.honey, act ? 0.2 : 0.09)], [1, css(P.honey, act ? 0.08 : 0.02)]]);
    ctx.fill();
    ctx.setLineDash(act ? [] : [4 * TH, 4 * TH]);
    ctx.lineWidth = ((act ? 2 : 1.3) + 0.8 * g.lit) * TH;
    ctx.strokeStyle = act ? css(P.honeyText, 0.6 + 0.35 * L) : css(P.honey, 0.6 + 0.35 * L);
    if (act) {
      ctx.shadowColor = css(P.honey, 0.7);
      ctx.shadowBlur = 14;
    }
    ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.setLineDash([]);
    if (R * cam.k < 16) {
      // too small for words: the key alone says «shared BM»
      keyIcon(-R * 0.08, 0, Math.min(5.5 * f, R * 0.42), act ? P.ghostKeyHot : css(P.honeyText));
      ctx.restore();
      return;
    }
    keyIcon(-1, -R * 0.3, 5.5 * f, act ? P.ghostKeyHot : css(P.honeyText));
    ctx.restore();
    const F = f * cam.k;
    measureAs(600, 10.5 * F);
    const name = mapName(sel.bmShort(b.data, state), R * cam.k * 1.8);
    stampRow(slotOf(g, 'n'), 'g|' + name, one(name, P.ghostLabel), 600, 10.5 * F, 3 * zoomType(), 10.5, 0, g.x, g.y + R * 0.18, g.a * (dn ? 0.55 : 1));
  }
  function drawSoc(nd) {
    if (nd.hid && nd.a < 0.02) return;
    const R = nd.r * nd.sc;
    if (!seen(nd.x, nd.y, R + 50)) return;
    const dn = down(nd);
    const archived = !!nd.data.archivedAt;
    const isSel = selected && selected.kind === 'social' && selected.id === nd.id;
    worldT();
    ctx.save();
    ctx.translate(nd.x, nd.y);
    ctx.globalAlpha = nd.a * (archived ? 0.55 : 1);
    ctx.fillStyle = radial(`sg${q(R)}:${dn}`, 0, 0, R * 0.92, 0, 0, R + 46, () => [[0, dn ? css(P.err, 0.12) : css(P.violet, 0.16)], [1, css(P.violet, 0)]]);
    ctx.beginPath();
    ctx.arc(0, 0, R + 46, 0, TAU);
    ctx.fill();
    blob(nd);
    const c = dn ? P.socSelfie : P.soc;
    ctx.fillStyle = radial(`sf${q(R)}:${dn}`, -R * 0.25, -R * 0.6, R * 0.05, 0, 0, R * 1.05, () => [[0, c[0]], [0.65, c[1]], [1, c[2]]]);
    ctx.fill();
    if (dn || archived) ctx.setLineDash(archived ? [3 * TH, 5 * TH] : [8 * TH, 6 * TH]);
    ctx.lineWidth = (isSel ? 2.4 : 1.5) * TH;
    ctx.strokeStyle = isSel
      ? dn
        ? P.socSelfieInk
        : P.violetLight
      : linear(`sl${q(R)}:${dn}`, 0, -R, 0, R, () =>
          dn
            ? [[0, css(P.err, 0.85)], [1, css(P.err, 0.3)]]
            : [[0, css(tone(P.violet, 0.2, 0.2), 0.75)], [1, css(mix(P.violet, P.bg, 0.25), 0.35)]],
        );
    ctx.stroke();
    ctx.setLineDash([]);
    const dropHere = drag && drag.parent === nd && drag.origin !== nd;
    if (dropHere || nd.lit > 0.02) {
      ctx.globalAlpha = nd.a * (dropHere ? 1 : 0.45 * nd.lit);
      ctx.lineWidth = (dropHere ? 2.4 : 2) * TH;
      ctx.strokeStyle = dropHere ? css(P.honey) : css(P.violetText);
      ctx.shadowColor = dropHere ? css(P.honey, 0.5) : css(P.violet, 0.5);
      ctx.shadowBlur = 14;
      ctx.stroke();
      ctx.shadowBlur = 0;
      ctx.globalAlpha = nd.a * (archived ? 0.55 : 1);
    }
    spec(R, 0.06, 1.1, nd);
    ctx.restore();
    // labels
    let bmN = 0;
    let ghostN = 0;
    let rks = 0;
    for (const k of nd.kids) {
      if (k.kind === 'ghost') ghostN++;
      if (k.hid) continue;
      if (k.kind === 'rk') rks++;
      else if (k.kind === 'bm') {
        bmN++;
        for (const x of k.kids) if (!x.hid) rks++;
      }
    }
    // Small: the name and the counters. Close: + spend for the period.
    const k = cam.k;
    const f = FS();
    const F = f * k;
    const y = nd.y - R + 30 * Math.min(1.5, S) * (f / clamp(S, 0.92, 1.45));
    const al = nd.a * (archived ? 0.7 : 1);
    measureAs(600, 17 * F);
    const title = mapName(nd.data.name, R * k * 1.3, SOC_PREFIX);
    const titleW = tw(title);
    const ink = dn ? P.socSelfieInk : css(P.ink);
    stampRow(slotOf(nd, 't'), 't|' + ink + title, one(title, ink), 600, 17 * F, 0, 17, 0, keepIn(nd.x, titleW / k), y, al);
    const list = [];
    if (mode === 'analytics' && nd.group) list.push({ t: nd.group, c: css(P.ink), dot: css(P.honey) });
    if (archived) list.push({ t: 'в архіві', c: css(P.mut) });
    if (dn) list.push({ t: 'на селфі', dot: css(P.err), c: P.chip.err });
    list.push({ t: rks + ' РК', c: P.chip.violet }, { t: bmN + ' БМ', c: P.chip.violet });
    if (ghostN && filter.showGhosts) list.push({ t: String(ghostN), key: css(P.honeyText), c: P.chip.honey });
    const chipsW = chips(slotOf(nd, 'c'), list, nd.x, y + 19 * f, al);
    nd.headerHalfW = Math.max(titleW, chipsW) / 2 / zoomType(); // at the overview's sizes, for the layout
    let under = y + 19 * f;
    // The third line shows from this zoom on. By then the type has stopped
    // growing, so three lines take less of the bubble than two did on the
    // overview: nothing inside has to move for it.
    const tx = ss(fade(nd, 'x', cam.k >= (shownQ(nd, 'x') ? 1.6 : 1.75), fresh(nd)), 0, 1);
    if (tx > 0) {
      const info = infoOf(nd);
      if (info.spendL) {
        chips(slotOf(nd, 'x'), [{ t: info.spendL, c: css(P.mut) }], nd.x, y + 34 * f, al * tx);
        under += 15 * f * tx;
      }
    }
    if (!nd.kids.some((c2) => !c2.hid)) emptyHint(nd, R, under, al);
    else if (!bmN && rks >= 40) chips(slotOf(nd, 'h'), [{ t: 'Створіть БМ, щоб розкласти РК', c: css(P.mut) }], nd.x, nd.y + R - 18 * f, al);
  }
  // The hint inside an empty social: centred, below the chips, and only in a
  // form that fits the circle's width at its height.
  const EMPTY_LINES = [['Додайте БМ або РК'], ['Додайте БМ', 'або РК'], ['Порожньо']];
  function emptyHint(nd, R, chipsY, al) {
    const k = cam.k;
    const f = FS();
    const F = f * k;
    measureAs(500, 12 * F);
    const lh = 15 * f;
    const top = Math.max(nd.y + 8 * f - lh / 2, chipsY + 13 * f);
    const room = (yy) => {
      const dy = Math.abs(yy - nd.y) + 7 * f; // the far edge of the line
      return dy >= R ? 0 : (2 * Math.sqrt(R * R - dy * dy) - 14 * f) * k;
    };
    const fits = (lines) => {
      if (top + lines.length * lh > nd.y + R - 6 * f) return false;
      return lines.every((t, i) => tw(t) <= room(top + lh / 2 + i * lh));
    };
    const lines = EMPTY_LINES.find(fits);
    if (!lines) return;
    const col = css(P.mut);
    lines.forEach((t, i) => stampRow(slotOf(nd, 'e' + i), 'e|' + t, one(t, col), 500, 12 * F, 0, 12, 0, nd.x, top + lh / 2 + i * lh, al));
  }
  function ring(nd, gap, color, width, dash) {
    const R = nd.r * nd.sc + gap;
    ctx.save();
    ctx.translate(nd.x, nd.y);
    if (dash) ctx.setLineDash(dash);
    ctx.beginPath();
    ctx.arc(0, 0, R, 0, TAU);
    ctx.lineWidth = width / cam.k;
    ctx.strokeStyle = color;
    ctx.stroke();
    ctx.restore();
  }
  let rkOnItsWay = false;
  function draw() {
    frameNo++;
    devMode = false;
    hot.length = 0;
    TH = thinAt(cam.k);
    camMoving = Math.abs(cam.tk - cam.k) > 0.004 * cam.tk;
    textBudget = textRush ? TEXT_RUSH : clamp(FRAME_MS - bareCost, TEXT_MS, TEXT_MAX);
    textSpent = 0;
    textDue = false;
    ctx.globalAlpha = 1;
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const k = cam.k;
    ctx.setTransform(DPR * k, 0, 0, DPR * k, DPR * (W / 2 - cam.x * k), DPR * (H / 2 - cam.y * k));
    vx0 = cam.x - W / 2 / k;
    vx1 = cam.x + W / 2 / k;
    vy0 = cam.y - H / 2 / k;
    vy1 = cam.y + H / 2 / k;
    // Sprites are painted for the scale the camera rests at. On the way in
    // they are painted for where it will stop; on the way out the larger ones
    // serve until it stops.
    if (Math.abs(cam.tk - cam.k) < 0.004 * cam.tk || cam.tk > spriteK) spriteK = cam.tk;
    rkOnItsWay = false;
    for (const x of nodes) {
      if (x.seek && x.kind === 'rk') {
        rkOnItsWay = true;
        break;
      }
    }
    for (const b of nodes) {
      if (b.kind !== 'bm') continue;
      let m = 0;
      for (const v of b.d) if (-v > m) m = -v;
      b.tnShow = m;
    }
    for (const s of root.kids) drawSoc(s);
    worldT();
    drawThreads();
    drawDragLine();
    for (const g of nodes) if (g.kind === 'ghost') drawGhost(g);
    const bmL = nodes.filter((x) => x.kind === 'bm' && !(x.hid && x.a < 0.02));
    for (const b of bmL) if (!moving(b)) drawBm(b);
    for (const r of nodes) if (r.kind === 'rk' && !moving(r) && !(r.parent?.kind === 'bm' && moving(r.parent))) drawRk(r);
    worldT();
    for (const b of bmL) if (!moving(b)) bmLabel(b);
    for (const m of nodes) {
      if (!moving(m) || m.hid) continue;
      if (m.kind === 'bm') {
        drawBm(m);
        for (const r of m.kids) drawRk(r);
        worldT();
        bmLabel(m);
      } else if (m.kind === 'rk') drawRk(m);
    }
    worldT();
    for (const r of ripples) {
      ctx.globalAlpha = r.l * 0.6;
      ctx.beginPath();
      ctx.arc(r.x, r.y, r.r, 0, TAU);
      ctx.lineWidth = r.w;
      ctx.strokeStyle = r.col;
      ctx.stroke();
    }
    for (const p of parts) {
      ctx.globalAlpha = Math.max(0, p.l);
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r * (0.5 + p.l * 0.5), 0, TAU);
      ctx.fillStyle = p.col;
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    if (hold && !drag && draggable(hold.nd)) {
      const kk = Math.min(1, (performance.now() - hold.t0) / HOLD);
      const nd = hold.nd;
      const R = nd.r * nd.sc + 6 * TH;
      ctx.beginPath();
      ctx.arc(nd.x, nd.y, R, 0, TAU);
      ctx.lineWidth = 2.5 * TH;
      ctx.strokeStyle = css(P.honey, 0.15);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(nd.x, nd.y, R, -Math.PI / 2, -Math.PI / 2 + kk * TAU);
      ctx.strokeStyle = css(P.honey);
      ctx.lineCap = 'round';
      ctx.shadowColor = css(P.honey, 0.7);
      ctx.shadowBlur = 10;
      ctx.stroke();
      ctx.shadowBlur = 0;
      ctx.lineCap = 'butt';
    }
    if (kbMove) {
      ring(kbMove.node, 7, css(P.honey), 2.5, [5, 4]);
      const t = kbMove.targets[kbMove.i];
      if (t && t.kind === 'social') ring(t, 4, css(P.honey), 2.5);
    }
    if (focusNode && document.activeElement === cv && !focusNode.hid) ring(focusNode, focusNode.kind === 'rk' ? 7 : 5, css(P.focus), 2, [4, 3]);
  }

  /* ---- loop and sleep */
  // The loop sleeps when nothing moves; any input, store change or API call wakes it.
  let lastE = 0;
  let fpsT = performance.now();
  let fpsN = 0;
  let fps = 0;
  function frame(t) {
    raf = 0;
    if (destroyed) return;
    fpsN++;
    if (t - fpsT >= 1000) {
      fps = Math.round((fpsN * 1000) / (t - fpsT));
      fpsN = 0;
      fpsT = t;
    }
    const t0 = performance.now();
    pairs = 0;
    const e = step(t);
    lastE = e;
    emitView();
    syncTouch();
    const t1 = performance.now();
    draw();
    const t2 = performance.now();
    bareCost = t2 - t0 - textSpent;
    if (!textDue) textRush = false; // every label on screen has its picture
    frames.push(t2 - t0);
    if (prof) {
      prof.rows.push({ step: t1 - t0, draw: t2 - t1, text: prof.text, paints: prof.paints, vec: prof.vec, rk: prof.rk, rkMs: prof.rkMs, icons: prof.icons, saves: prof.saves, far: lastFar, rest: restFrames, pairs, nodes: nodes.length, live: nodes.filter((n) => !n.hid || n.a > 0.02).length });
      if (prof.rows.length > 600) prof.rows.shift();
      prof.text = 0;
      prof.paints = 0;
      prof.vec = 0;
      prof.rk = 0;
      prof.rkMs = 0;
      prof.icons = 0;
      prof.saves = 0;
    }
    if (frames.length > 60) frames.shift();
    const ambient = !RM && (ptr.in || t - lastActive < IDLE_AFTER);
    // ~0.01 px per bubble per frame is below what the eye can see
    calm = e < 0.3 + nodes.length * 0.01 && !ambient ? calm + 1 : 0;
    if (calm > 45 && !textDue) {
      sleeping = true;
      fps = 0;
      return;
    }
    raf = requestAnimationFrame(frame);
  }
  function wakeLoop() {
    lastActive = performance.now();
    calm = 0;
    if (destroyed || raf) return;
    if (sleeping) {
      fpsT = performance.now();
      fpsN = 0;
    }
    sleeping = false;
    raf = requestAnimationFrame(frame);
  }

  /* ---- pointer */
  const toWorld = (sx, sy) => ({ x: (sx - W / 2) / cam.k + cam.x, y: (sy - H / 2) / cam.k + cam.y });
  function hit(x, y) {
    for (const kind of ['rk', 'bm', 'ghost', 'social']) {
      for (const nd of nodes) {
        if (nd.kind !== kind || nd.hid || nd.a < 0.2) continue;
        if (Math.hypot(x - nd.x, y - nd.y) < nd.r * nd.sc + (kind === 'rk' ? 5 / cam.k : 2)) return nd;
      }
    }
    return null;
  }
  function pos(e) {
    const b = cv.getBoundingClientRect();
    const sx = e.clientX - b.left;
    const sy = e.clientY - b.top;
    return { ...toWorld(sx, sy), sx, sy, in: true };
  }
  let lastId = null;
  function onDown(e) {
    wakeLoop();
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2 && e.pointerType === 'touch') {
      // pinch
      hold = null;
      if (drag) cancelDrag();
      pan = null;
      const [a, b] = [...pointers.values()];
      const m = mid(a, b);
      freeCam();
      pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, k: cam.k, ...toWorld(m.sx, m.sy) };
      return;
    }
    lastId = e.pointerId;
    // a press takes the keys to the map (a real click does it by itself; a scripted one does not)
    if (document.activeElement !== cv) cv.focus({ preventScroll: true });
    const p = pos(e);
    ptr = p;
    const nd = hit(p.x, p.y);
    // Dragging the map: the mouse by anything that is not itself draggable
    // (the background, a social's body); a finger by anything, until the hold
    // grabs a bubble. A phone column at 1:1 scrolls with the page instead.
    const mouse = e.pointerType === 'mouse';
    const canPan = mouse ? !(nd && draggable(nd) && !nd.pendingDrop) : !pageScrolls();
    pan = canPan ? { id: e.pointerId, sx: p.sx, sy: p.sy, cx: cam.x, cy: cam.y, slop: mouse ? 3 : HOLD_SLOP, on: false } : null;
    if (!nd) {
      hold = { nd: null, t0: performance.now(), x0: p.x, y0: p.y, sx: p.sx, sy: p.sy, type: e.pointerType };
      return;
    }
    if (nd.pendingDrop) return;
    hold = { nd, t0: performance.now(), x0: p.x, y0: p.y, sx: p.sx, sy: p.sy, type: e.pointerType, hot: hotAt(p.sx, p.sy) };
    const ang = Math.atan2(p.y - nd.y, p.x - nd.x);
    kick(nd, ang, nd.kind === 'rk' ? -1.6 : -2.2, 0.7);
    nd.sv -= 0.04;
    if (nd.kind === 'bm' || nd.kind === 'ghost') ripples.push({ x: p.x, y: p.y, r: 2, l: 0.7, col: css(P.white, 0.5), w: 1 });
  }
  function onMove(e) {
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch && pointers.size >= 2) {
      // fingers on glass: the scale and the place follow them directly, no easing
      const [a, b] = [...pointers.values()];
      const m = mid(a, b);
      const k = clamp((pinch.k * Math.hypot(a.x - b.x, a.y - b.y)) / pinch.d, kMin(), kMax());
      cam.k = cam.tk = k;
      cam.x = cam.tx = pinch.x - (m.sx - W / 2) / k;
      cam.y = cam.ty = pinch.y - (m.sy - H / 2) / k;
      clampCam(true);
      wakeLoop();
      return;
    }
    const p = pos(e);
    ptr = p;
    if (e.pointerType === 'mouse' || drag || hold) wakeLoop();
    if (pan && !drag && e.pointerId === pan.id) {
      if (!pan.on && Math.hypot(p.sx - pan.sx, p.sy - pan.sy) > pan.slop) {
        pan.on = true;
        hold = null;
        freeCam();
        pan.cx = cam.x;
        pan.cy = cam.y;
        pan.sx = p.sx;
        pan.sy = p.sy;
        cv.style.cursor = 'grabbing';
        try {
          cv.setPointerCapture(e.pointerId);
        } catch {}
        if (hov) {
          hov = null;
          emit('hover', null);
        }
      }
      if (pan.on) {
        cam.x = cam.tx = pan.cx - (p.sx - pan.sx) / cam.k;
        cam.y = cam.ty = pan.cy - (p.sy - pan.sy) / cam.k;
        clampCam(true);
        wakeLoop();
        return;
      }
    }
    if (hold && !drag) {
      const d = Math.hypot(p.sx - hold.sx, p.sy - hold.sy);
      if (hold.nd && hold.type === 'mouse' && d > MOUSE_SLOP && draggable(hold.nd)) startDrag();
      else if (d > HOLD_SLOP) hold = null;
    }
    if (e.pointerType === 'mouse' && !drag) {
      const nd = hit(p.x, p.y);
      if (nd !== hov) hov = nd;
      if (nd) hovAt = performance.now();
      // a hand everywhere the press drags something: a bubble or the whole map
      cv.style.cursor = hotAt(p.sx, p.sy) || (nd && nd.kind !== 'social' && !draggable(nd)) ? 'pointer' : 'grab';
      emit('hover', nd ? { target: nd.kind === 'ghost' ? { kind: 'ghost', bmId: nd.data.bmId, socialId: nd.data.socialId } : { kind: nd.kind, id: nd.id }, clientX: e.clientX, clientY: e.clientY } : null);
    }
  }
  function onLeave() {
    ptr.in = false;
    if (hov) {
      hov = null;
      emit('hover', null);
    }
  }
  function startDrag() {
    const nd = hold.nd;
    if (!nd || !draggable(nd) || nd.pendingDrop) {
      hold = null;
      return;
    }
    drag = nd;
    pan = null;
    nd.seek = null;
    nd.origin = nd.parent;
    // where it was taken, relative to its container (which may drift)
    nd.from = { dx: nd.x - nd.parent.x, dy: nd.y - nd.parent.y };
    dragLine = 0;
    nd.ox = hold.x0 - nd.x;
    nd.oy = hold.y0 - nd.y;
    nd.vx = nd.vy = 0;
    hold = null;
    hov = null;
    emit('hover', null);
    try {
      cv.setPointerCapture(lastId);
    } catch {}
    if (navigator.vibrate) {
      try {
        navigator.vibrate(6);
      } catch {}
    }
    cv.style.cursor = 'grabbing';
    announce(`${describeShort(nd)} захоплено. Відпустіть над ціллю або натисніть Escape.`);
  }
  function cancelDrag() {
    if (!drag) return;
    const c = drag;
    drag = null;
    cv.style.cursor = 'grab';
    returnHome(c);
    announce('Перенесення скасовано.');
  }
  function onUp(e) {
    pointers.delete(e.pointerId);
    if (pinch) {
      if (pointers.size < 2) pinch = null;
      return;
    }
    if (pan) {
      const was = pan.on;
      pan = null;
      if (was) {
        cv.style.cursor = 'grab';
        return;
      }
    }
    if (drag) {
      const c = drag;
      drag = null;
      cv.style.cursor = 'grab';
      // pressed hard enough into a target when released → it swallows the bubble
      let best = null;
      let bp = 0;
      for (const k of c.parent.kids) {
        if (k === c || !canEnter(c, k)) continue;
        const pen = c.r + k.r - Math.hypot(c.x - k.x, c.y - k.y);
        const need = Math.min(c.r, k.r) * 0.45;
        if (pen > need && pen / need > bp) {
          bp = pen / need;
          best = k;
        }
      }
      if (best) absorb(c, best);
      if (isFinal(c, c.parent) && c.parent !== c.origin) decideDrop(c, c.parent, 'drag');
      else if (isFinal(c, c.parent)) c.origin = null;
      else returnHome(c);
      return;
    }
    if (hold) {
      const h = hold;
      const nd = h.nd;
      hold = null;
      // a click on «copy» copies; it selects nothing
      if (h.hot) return copyId(h.hot);
      const now = performance.now();
      const dbl = lastTap.key === (nd ? nd.key : 'empty') && now - lastTap.t < 320;
      lastTap = { key: dbl ? null : nd ? nd.key : 'empty', t: now };
      // A double click on an empty place (the background or a social's body)
      // comes twice as close, right there. A click never moves the camera.
      if (dbl && (!nd || nd.kind === 'social')) return zoomAt(cam.tk * 2, h.sx, h.sy);
      if (!nd) {
        emit('select', null);
        return;
      }
      focusNode = nd;
      const t = targetOf(nd);
      selected = t.kind === 'bm' ? { kind: 'bm', id: t.id } : t;
      nd.sv += 0.08;
      emit('select', t);
    }
  }
  function onCancel(e) {
    pointers.delete(e.pointerId);
    pinch = null;
    pan = null;
    hold = null;
    if (drag) cancelDrag();
  }
  // The wheel, a two-finger scroll and a trackpad pinch (it arrives as a wheel
  // with ctrlKey) all zoom around the cursor.
  function onWheel(e) {
    const pinchKey = e.ctrlKey || e.metaKey;
    if (pageScrolls() && !pinchKey) return; // a phone column at 1:1 scrolls with the page
    e.preventDefault();
    const p = pos(e);
    const dy = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1);
    zoomAt(cam.tk * Math.exp(-clamp(dy, -240, 240) * (e.ctrlKey ? 0.01 : 0.0022)), p.sx, p.sy);
  }

  /* ---- drops */
  const stateParentKey = (nd) => {
    const d = nd.data;
    if (nd.kind === 'rk') return d.bmId ? keyFor.bm(d.bmId) : keyFor.social(d.socialId);
    if (nd.kind === 'bm') return keyFor.social(d.displaySocialId);
    return null;
  };
  function returnHome(c) {
    c.pendingDrop = null;
    const home = byKey.get(stateParentKey(c));
    if (!home) return;
    if (c.parent === home) {
      c.seek = null;
      c.origin = null;
      return;
    }
    if (RM) place(c, home);
    else {
      c.seek = home;
      c.seekMode = 'return';
    }
    wakeLoop();
  }
  // `to` is the container node the bubble went into (a BM or a social).
  function decideDrop(c, to, via) {
    const toSoc = socOf(to);
    const d = c.data;
    if (c.kind === 'rk') {
      const target = { socialId: toSoc.id, bmId: to.kind === 'bm' ? to.id : null };
      if (target.socialId === d.socialId && target.bmId === (d.bmId || null)) {
        c.origin = null;
        return;
      }
      if (target.socialId === d.socialId) return commit(c, () => store.moveRk(c.id, target, { via }));
      c.pendingDrop = { fromKey: stateParentKey(c), to: target };
      announce(`Перенести ${describeShort(c)} в інший соц? Потрібне підтвердження.`);
      return emit('dropRequest', { kind: 'rk', id: c.id, from: { socialId: d.socialId, bmId: d.bmId || null }, to: target, crossSocial: true, targetHasAccess: true, via });
    }
    if (c.kind === 'bm') {
      if (toSoc.id === d.displaySocialId) {
        c.origin = null;
        return;
      }
      const has = state.bmAccess.some((a) => a.bmId === c.id && a.socialId === toSoc.id);
      c.pendingDrop = { fromKey: stateParentKey(c), to: { socialId: toSoc.id, bmId: null } };
      announce(`${describeShort(c)} над ${toSoc.data.name}. Оберіть дію.`);
      return emit('dropRequest', { kind: 'bm', id: c.id, from: { socialId: d.displaySocialId, bmId: null }, to: { socialId: toSoc.id, bmId: null }, crossSocial: true, targetHasAccess: has, via });
    }
  }
  function commit(c, fn) {
    c.origin = null;
    try {
      fn();
      const home = byKey.get(stateParentKey(c));
      if (home) announce(`${describeShort(c)} перенесено: ${home.kind === 'social' ? home.data.name + ', прямо в соц' : kindName('bm', shown(home)) + ', ' + socOf(home)?.data?.name}.`);
    } catch (error) {
      returnHome(c);
      if (!(error instanceof StoreError)) console.error(error);
      announce(error.message || 'Не вдалось перенести.');
      emit('error', { error, retry: fn });
    }
  }

  /* ---- camera */
  // The person moves it: drag to pan, wheel or pinch to zoom, + − 0 and
  // Shift+arrows from the keyboard. A click never does (owner, 09.12).
  // From a little wider than the whole map to one RK about a quarter of the
  // screen's height; a dense map, whose RKs are small, lets you come closer.
  const kMin = () => (narrow ? 1 : 0.8);
  // The closest view: one RK about a quarter of the screen across, but
  // between 170 and 200 px: its fullest level of detail can always be
  // reached, and there is nothing more to see beyond it.
  const kMax = () => {
    const rk = 2 * (narrow ? 12.5 : 13) * Math.max(0.05, fitK); // an RK across at ×1, px
    return clamp(clamp(Math.min(H, innerHeight || H) / 4, 170, 200) / rk, 2, 32);
  };
  // A phone column at 1:1 is a page: one finger and the wheel scroll it.
  const pageScrolls = () => narrow && cam.tk <= 1.02;
  const mid = (a, b) => {
    const r = cv.getBoundingClientRect();
    return { sx: (a.x + b.x) / 2 - r.left, sy: (a.y + b.y) / 2 - r.top };
  };
  // The map never leaves the screen: the middle of the canvas stays over it.
  function bounds() {
    let x0 = W / 2;
    let x1 = W / 2;
    let y0 = H / 2;
    let y1 = H / 2;
    for (const a of anchors.values()) {
      if (a.x - a.r < x0) x0 = a.x - a.r;
      if (a.x + a.r > x1) x1 = a.x + a.r;
      if (a.y - a.r < y0) y0 = a.y - a.r;
      if (a.y + a.r > y1) y1 = a.y + a.r;
    }
    return { x0, y0, x1, y1 };
  }
  function clampCam(hard) {
    const b = bounds();
    cam.tk = clamp(cam.tk, kMin(), kMax());
    cam.tx = clampMid(cam.tx, b.x0, b.x1);
    cam.ty = clampMid(cam.ty, b.y0, b.y1);
    if (hard) {
      cam.k = clamp(cam.k, kMin(), kMax());
      cam.x = clampMid(cam.x, b.x0, b.x1);
      cam.y = clampMid(cam.y, b.y0, b.y1);
    }
  }
  // The person took the camera: it stops following a bubble.
  function freeCam() {
    cam.anchor = null;
    if (!cam.target) return;
    cam.target = null;
    emitPath();
  }
  // Scale to k1, keeping what is under the screen point (sx, sy) under it.
  function zoomAt(k1, sx, sy) {
    freeCam();
    const w = toWorld(sx, sy);
    cam.tk = clamp(k1, kMin(), kMax());
    cam.anchor = { wx: w.x, wy: w.y, sx, sy };
    cam.tx = w.x - (sx - W / 2) / cam.tk;
    cam.ty = w.y - (sy - H / 2) / cam.tk;
    clampCam();
    if (RM) {
      cam.k = cam.tk;
      cam.x = cam.tx;
      cam.y = cam.ty;
      cam.anchor = null;
    }
    wakeLoop();
  }
  // The part of the canvas a panel or a sheet leaves free (canvas px). With
  // `precise`, also what the page has scrolled away (a tall phone column).
  function viewRect(precise) {
    let y0 = narrow ? 0 : inset.top;
    let y1 = H - (narrow ? 0 : inset.bottom);
    if (precise && narrow) {
      const b = cv.getBoundingClientRect();
      y0 = Math.max(0, -b.top) + inset.top;
      y1 = Math.min(H, innerHeight - b.top) - inset.bottom;
    }
    const x0 = clamp(inset.left, 0, Math.max(0, W - 160));
    const x1 = Math.max(x0 + 160, W - inset.right);
    if (y1 - y0 < 160) y1 = y0 + 160;
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }
  const viewArea = () => viewRect(false);
  const ZOOM_STEP = 1.5;
  function zoomStep(f) {
    const A = viewRect(true);
    zoomAt(cam.tk * f, A.x + A.w / 2, A.y + A.h / 2);
  }
  function overview() {
    cam.anchor = null;
    cam.target = null;
    cam.tk = 1;
    cam.tx = W / 2;
    cam.ty = H / 2;
    if (RM) {
      cam.k = 1;
      cam.x = cam.tx;
      cam.y = cam.ty;
    }
    emitPath();
    wakeLoop();
  }
  function panBy(dx, dy) {
    freeCam();
    cam.tx += dx / cam.tk;
    cam.ty += dy / cam.tk;
    clampCam();
    wakeLoop();
  }
  // Keyboard focus is never off screen or under a panel: the smallest pan that shows it.
  function reveal(nd) {
    if (pageScrolls() || !W) return;
    const A = viewRect(true);
    const k = cam.tk;
    const m = 14;
    const rr = nd.r * nd.sc * k;
    const sx = (nd.x - cam.tx) * k + W / 2;
    const sy = (nd.y - cam.ty) * k + H / 2;
    const shift = (c, lo, hi) => (2 * rr + 2 * m >= hi - lo ? c - (lo + hi) / 2 : c - rr < lo + m ? c - rr - lo - m : c + rr > hi - m ? c + rr - hi + m : 0);
    const dx = shift(sx, A.x, A.x + A.w);
    const dy = shift(sy, A.y, A.y + A.h);
    if (dx || dy) panBy(dx, dy);
  }
  let viewKey = '';
  const isOverview = () => !cam.target && Math.abs(cam.tk - 1) < 0.005 && Math.abs(cam.tx - W / 2) < 0.5 && Math.abs(cam.ty - H / 2) < 0.5;
  const viewNow = () => ({ scale: +cam.tk.toFixed(3), x: Math.round(cam.tx - W / 2), y: Math.round(cam.ty - H / 2), atMin: cam.tk <= kMin() + 1e-3, atMax: cam.tk >= kMax() - 1e-3, isOverview: isOverview() });
  function emitView() {
    const v = viewNow();
    const key = `${v.scale}|${v.x}|${v.y}|${v.atMin}|${v.atMax}|${v.isOverview}`;
    if (key === viewKey) return;
    viewKey = key;
    emit('view', v);
  }
  let touchMode = '';
  function syncTouch() {
    const v = pageScrolls() ? 'pan-y' : 'none';
    if (v === touchMode) return;
    touchMode = v;
    cv.style.touchAction = v;
  }
  // What the camera sizes itself by: a social; for a BM or an RK their
  // social, or the BM when the social is already too big to zoom into.
  function frameOf(nd, A) {
    if (nd.kind === 'social') return nd;
    const soc = socOf(nd);
    if (!soc) return nd;
    const k = (Math.min(A.w, A.h) * 0.38) / Math.max(20, soc.r * soc.sc);
    if (k >= 1.3) return soc;
    if (nd.kind === 'bm') return nd;
    return nd.parent && nd.parent.kind === 'bm' ? nd.parent : soc;
  }
  // A phone column scrolls with the page: bring the bubble into view above the sheet.
  let marker = null;
  function scrollToNode(nd) {
    if (!marker) {
      marker = document.createElement('div');
      marker.setAttribute('aria-hidden', 'true');
      marker.style.cssText = 'position:absolute;pointer-events:none;visibility:hidden;left:0;width:1px';
      host.appendChild(marker);
    }
    const R = nd.r * nd.sc;
    marker.style.top = nd.y - R + 'px';
    marker.style.height = 2 * R + 'px';
    marker.style.scrollMarginBottom = inset.bottom + 'px';
    marker.scrollIntoView({ block: 'center', behavior: RM ? 'auto' : 'smooth' });
  }
  // «Show on the map»: an explicit request, never a click. The camera frames
  // the bubble in the free part and follows it until the person moves the view.
  function zoomTo(t, opts) {
    if (opts && typeof opts === 'object') setInsets({ right: +opts.insetRight || 0, bottom: +opts.insetBottom || 0 });
    let nd = t ? nodeOf(t) : null;
    // A bubble the filter hides is not on the map: the nearest one that is, or the whole map.
    while (nd && nd.hid) nd = nd.parent && nd.parent !== root ? nd.parent : null;
    if (!nd) return overview();
    if (pageScrolls()) {
      cam.target = null;
      scrollToNode(nd.kind !== 'rk' ? nd : nd.parent && nd.parent !== root ? nd.parent : nd);
      emitPath();
      return;
    }
    cam.anchor = null;
    cam.target = nd;
    emitPath();
    wakeLoop();
  }
  function setInsets(next = {}) {
    const v = (x) => (Number.isFinite(x) && x > 0 ? x : 0);
    const n = { top: v(next.top ?? inset.top), right: v(next.right ?? inset.right), bottom: v(next.bottom ?? inset.bottom), left: v(next.left ?? inset.left) };
    if (n.top === inset.top && n.right === inset.right && n.bottom === inset.bottom && n.left === inset.left) return;
    const tall = narrow && n.bottom !== inset.bottom;
    inset = n;
    if (tall) relayout(); // a phone column grows by the sheet's height so its end can scroll above it
    wakeLoop();
  }
  function emitPath() {
    const out = [];
    for (let x = cam.target; x && x !== root; x = x.parent) out.unshift({ kind: x.kind, id: x.id, name: shown(x) });
    emit('path', out);
  }

  /* ---- keyboard and screen reader */
  function announce(text) {
    live.textContent = '';
    // a fresh text node makes screen readers repeat identical messages
    setTimeout(() => (live.textContent = text), 20);
  }
  // «БМ Альфа», not «БМ БМ Альфа»: names often carry the kind already.
  const KIND_PREFIX = { bm: /^(бм|bm)(?!\p{L})/iu, rk: /^(рк|rk)(?!\p{L})/iu };
  const kindName = (kind, name = '') => (KIND_PREFIX[kind].test(name) ? name : `${kind === 'bm' ? 'БМ' : 'РК'} ${name}`);
  function describeShort(nd) {
    if (nd.kind === 'rk') return kindName('rk', nd.data.name);
    if (nd.kind === 'bm' || nd.kind === 'ghost') return kindName('bm', shown(nd));
    return nd.data.name;
  }
  function describe(nd) {
    if (nd.kind === 'rk') {
      const r = nd.data;
      const bm = r.bmId ? sel.bm(state, r.bmId) : null;
      const soc = sel.social(state, r.socialId);
      const stt = (RK_STATES[nd.st] || '').toLowerCase();
      const why = r.mark === 'disabled' && r.markReason ? ` (${MARK_REASONS[r.markReason]})` : '';
      return `${kindName('rk', r.name)}, ${stt}${why}${nd.conflict ? ', але має запуск' : ''}, ${bm ? kindName('bm', sel.bmShort(bm)) : 'без БМ'}, ${soc?.name ?? ''}`;
    }
    if (nd.kind === 'bm') {
      const sum = sel.bmSummary(state, nd.id);
      const acc = sel.accessOf(state, nd.id).filter((a) => !a.display && !a.archived);
      const reach = sel.reachOf(state, nd.id);
      return `${kindName('bm', shown(nd))}, ${sum.total} РК, ${sum.running} запущено, ${sum.disabled} вимкнено, ${acc.length ? 'резерв: ' + acc.map((a) => sel.social(state, a.socialId)?.name).join(', ') : 'без резерву'}${reach.status === 'via' ? ', доступ через ' + sel.social(state, reach.viaSocialId)?.name : reach.status === 'none' ? ', немає доступу' : ''}`;
    }
    if (nd.kind === 'ghost') {
      const b = bmNodeOfGhost(nd);
      return `${kindName('bm', shown(nd))}, резерв, ${b ? socOf(b)?.data?.name : ''}. Enter — відкрити.`;
    }
    const sum = sel.socialSummary(state, nd.id);
    return `${nd.data.name}, соц${down(nd) ? ', на селфі' : ''}${nd.data.archivedAt ? ', в архіві' : ''}, ${sum.bms} БМ, ${sum.rks} РК, ${sum.running} запущено${sum.sharedIn ? ', резерв ' + sum.sharedIn : ''}`;
  }
  function setFocus(nd, { speak = true, show = true } = {}) {
    focusNode = nd;
    if (show) navAt = performance.now();
    if (nd && show) reveal(nd);
    if (nd && speak) announce(describe(nd));
    emit('focus', nd ? targetOf(nd) : null);
    wakeLoop();
  }
  const siblings = (nd) => (nd.parent || root).kids.filter((k) => !k.hid);
  function nearestInDirection(nd, dx, dy) {
    let best = null;
    let bs = Infinity;
    for (const k of siblings(nd)) {
      if (k === nd) continue;
      const vx = k.x - nd.x;
      const vy = k.y - nd.y;
      const d = Math.hypot(vx, vy) || 1;
      const cos = (vx * dx + vy * dy) / d;
      if (cos < 0.3) continue;
      const score = d * (2 - cos);
      if (score < bs) {
        bs = score;
        best = k;
      }
    }
    return best;
  }
  const firstChild = (nd) => {
    const ks = nd.kids.filter((k) => !k.hid);
    if (!ks.length) return null;
    return ks.reduce((a, b) => (b.y - b.r < a.y - a.r - 4 || (Math.abs(b.y - a.y) < 4 && b.x < a.x) ? b : a));
  };
  function moveTargets(nd) {
    const out = [];
    const mySoc = socOf(nd);
    const socs = [mySoc, ...visibleSocials().filter((s) => s !== mySoc)];
    for (const s of socs) {
      if (!s || s.hid) continue;
      if (nd.kind === 'rk') {
        if (nd.parent !== s) out.push(s);
        for (const b of s.kids) if (b.kind === 'bm' && !b.hid && b !== nd.parent) out.push(b);
      } else if (s !== mySoc) out.push(s);
    }
    return out;
  }
  function targetName(t) {
    if (t.kind === 'social') return `${t.data.name}, прямо в соц`;
    return `${kindName('bm', shown(t))}, ${socOf(t)?.data?.name}`;
  }
  function startKeyboardMove(nd) {
    if (!nd) return;
    if (nd.kind === 'ghost') return announce('Резерв не переносять. Оберіть сам БМ.');
    if (nd.kind === 'social') return announce('Соц не переносять. Оберіть БМ або РК.');
    if (nd.pendingDrop) return announce('Чекає підтвердження.');
    const targets = moveTargets(nd);
    if (!targets.length) return announce('Немає куди перенести.');
    kbMove = { node: nd, targets, i: 0 };
    focusNode = nd;
    announce(`${describeShort(nd)} захоплено. Стрілки — обрати ціль, Enter — перенести, Escape — скасувати. Ціль: ${targetName(targets[0])}.`);
    wakeLoop();
  }
  function onKey(e) {
    const k = e.key;
    const arrows = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] };
    // the view: + − 0 (also with ⌘/Ctrl), Shift+arrows pan by 15 % of the screen
    if (!e.altKey && !kbMove && !drag) {
      const c = e.code;
      const zoom = k === '+' || k === '=' || c === 'NumpadAdd' ? ZOOM_STEP : k === '-' || k === '_' || c === 'NumpadSubtract' ? 1 / ZOOM_STEP : 0;
      if (zoom) {
        e.preventDefault();
        return zoomStep(zoom);
      }
      if (k === '0' || c === 'Numpad0') {
        e.preventDefault();
        return overview();
      }
      if (e.shiftKey && !e.ctrlKey && !e.metaKey && arrows[k]) {
        e.preventDefault();
        const A = viewRect(true);
        return panBy(arrows[k][0] * A.w * 0.15, arrows[k][1] * A.h * 0.15);
      }
    }
    // C (also ⌘C / Ctrl+C): the ID of the bubble pointed at, in focus or selected
    if (e.code === 'KeyC' && !e.altKey && !e.shiftKey && !kbMove && !drag && !textPicked(e)) {
      const t = copyWho();
      if (t) {
        e.preventDefault();
        return copyId(t);
      }
    }
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    if (kbMove) {
      if (k === 'ArrowRight' || k === 'ArrowDown' || k === 'ArrowLeft' || k === 'ArrowUp') {
        e.preventDefault();
        const step = k === 'ArrowRight' || k === 'ArrowDown' ? 1 : -1;
        kbMove.i = (kbMove.i + step + kbMove.targets.length) % kbMove.targets.length;
        announce(`Ціль: ${targetName(kbMove.targets[kbMove.i])}.`);
        wakeLoop();
      } else if (k === 'Enter' || k === ' ') {
        e.preventDefault();
        const { node, targets, i } = kbMove;
        kbMove = null;
        decideDrop(node, targets[i], 'keyboard');
      } else if (k === 'Escape') {
        e.preventDefault();
        kbMove = null;
        announce('Перенесення скасовано.');
        wakeLoop();
      }
      return;
    }
    if (k === 'Escape' && drag) {
      e.preventDefault();
      return cancelDrag();
    }
    let nd = focusNode && byKey.has(focusNode.key) && !focusNode.hid ? focusNode : null;
    if (!nd && (arrows[k] || k === 'Enter' || k === ' ')) {
      e.preventDefault();
      const first = cam.target ? firstChild(cam.target) : firstChild(root);
      if (first) setFocus(first);
      return;
    }
    if (!nd) return;
    if (arrows[k]) {
      e.preventDefault();
      const next = nearestInDirection(nd, ...arrows[k]);
      if (next) setFocus(next);
      return;
    }
    if (k === 'Enter') {
      e.preventDefault();
      if ((nd.kind === 'social' || nd.kind === 'bm') && nd.kids.some((x) => !x.hid)) {
        setFocus(firstChild(nd));
      } else {
        const t = targetOf(nd);
        selected = t.kind === 'bm' ? { kind: 'bm', id: t.id } : t;
        emit('select', t);
      }
      return;
    }
    if (k === ' ') {
      e.preventDefault();
      const t = targetOf(nd);
      selected = t.kind === 'bm' ? { kind: 'bm', id: t.id } : t;
      emit('select', t);
      return;
    }
    if (k === 'Escape') {
      if (selected) {
        selected = null;
        emit('select', null);
        return;
      }
      const up = nd.parent;
      if (up && up !== root) {
        e.preventDefault();
        setFocus(up);
      }
      return;
    }
    if (k === 'm' || k === 'M' || k === 'ь' || k === 'Ь') {
      e.preventDefault();
      startKeyboardMove(nd);
    }
  }

  /* ---- listeners */
  const off = [];
  const on = (el, type, fn, opts) => {
    el.addEventListener(type, fn, opts);
    off.push(() => el.removeEventListener(type, fn, opts));
  };
  on(cv, 'pointerdown', onDown);
  on(cv, 'pointermove', onMove);
  on(cv, 'pointerup', onUp);
  on(cv, 'pointercancel', onCancel);
  on(cv, 'lostpointercapture', () => {
    if (drag) cancelDrag();
  });
  on(cv, 'pointerleave', onLeave);
  on(cv, 'pointerenter', () => {
    ptr.in = true;
    wakeLoop();
  });
  on(cv, 'wheel', onWheel, { passive: false });
  on(cv, 'touchmove', (e) => {
    if (drag || pinch || (pan && pan.on)) e.preventDefault();
  }, { passive: false });
  on(cv, 'contextmenu', (e) => {
    if (hold || drag) e.preventDefault();
  });
  on(cv, 'keydown', onKey);
  // C with the pointer over the map works before any click into it
  on(document, 'keydown', (e) => {
    if (e.defaultPrevented || e.target === cv || !ptr.in || e.code !== 'KeyC' || e.altKey || e.shiftKey || kbMove || drag || textPicked(e)) return;
    const el = e.target;
    if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName || ''))) return;
    const t = copyTarget(hov) || copyTarget(nodeOf(selected));
    if (!t) return;
    e.preventDefault();
    copyId(t);
  });
  on(cv, 'focus', () => {
    if (!focusNode) {
      // focus may come from a click: it must not move the camera
      const first = firstChild(cam.target || root);
      if (first) setFocus(first, { show: false });
    } else wakeLoop();
  });
  on(cv, 'blur', () => {
    kbMove = null;
    wakeLoop();
  });
  on(window, 'blur', () => {
    hold = null;
    if (drag) cancelDrag();
  });
  on(document, 'visibilitychange', () => {
    if (document.hidden && drag) cancelDrag();
  });
  const onRm = () => {
    RM = rmQuery.matches;
    wakeLoop();
  };
  rmQuery.addEventListener('change', onRm);
  off.push(() => rmQuery.removeEventListener('change', onRm));
  const themeQuery = matchMedia('(prefers-color-scheme: dark)');
  const retheme = () => {
    P = readPalette(host);
    FONT = getComputedStyle(host).fontFamily || FONT;
    gradCache.clear();
    dropSprites();
    widths.clear();
    mW = 0;
    wakeLoop();
  };
  themeQuery.addEventListener('change', retheme);
  off.push(() => themeQuery.removeEventListener('change', retheme));
  const mo = new MutationObserver(retheme);
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class'] });
  off.push(() => mo.disconnect());
  const ro = new ResizeObserver(() => resize());
  ro.observe(host);
  off.push(() => ro.disconnect());
  if (document.fonts?.ready) {
    document.fonts.ready.then(() => {
      if (destroyed) return;
      widths.clear(); // measured with a fallback face until now
      mW = 0;
      wakeLoop();
    });
  }
  const unsub = store.subscribe((change) => {
    if (change.type === 'persist') return;
    reconcile(change);
  });
  off.push(unsub);

  /* ---- boot */
  resize();
  reconcile({ type: 'init' });
  wakeLoop();

  /* ---- api */
  const api = {
    setMode(m, { metric, group } = {}) {
      mode = m === 'analytics' ? 'analytics' : 'state';
      metricFn = mode === 'analytics' ? metric || null : null;
      groupFn = mode === 'analytics' ? group || null : null;
      refreshDerived();
      for (const nd of nodes) if (nd.kind === 'rk') nd.sv += 0.05;
      relayout();
      wakeLoop();
    },
    setFilter(f = {}) {
      const before = { ...filter };
      if ('match' in f) filter.match = f.match || null;
      if ('showGhosts' in f) filter.showGhosts = f.showGhosts !== false;
      if ('showArchive' in f) filter.showArchive = !!f.showArchive;
      if (before.showGhosts !== filter.showGhosts || before.showArchive !== filter.showArchive) reconcile({ type: 'filter' });
      else {
        refreshDerived();
        wakeLoop();
      }
    },
    // The days «spend» on the closest level of detail is summed over:
    // { from, to } as dates (either may be null); null — all time.
    setPeriod(next) {
      const v = next && (next.from || next.to) ? { from: next.from || null, to: next.to || null } : null;
      if ((v?.from ?? null) === (period?.from ?? null) && (v?.to ?? null) === (period?.to ?? null)) return;
      period = v;
      infoV++;
      wakeLoop();
    },
    highlight(ids) {
      highlight = ids && ids.length ? new Set(ids) : null;
      refreshDerived();
      wakeLoop();
    },
    select(t) {
      selected = t ? { kind: t.kind, id: t.id } : null;
      const nd = nodeOf(selected);
      if (nd) nd.sv += 0.08;
      wakeLoop();
    },
    focus(t) {
      const nd = nodeOf(t);
      if (!nd) return;
      cv.focus({ preventScroll: true });
      setFocus(nd);
    },
    // The view. The person moves it (drag, wheel, pinch, + − 0, Shift+arrows);
    // these are the same moves for buttons. A click never moves the camera.
    zoomIn() {
      zoomStep(ZOOM_STEP);
    },
    zoomOut() {
      zoomStep(1 / ZOOM_STEP);
    },
    // `at`: a point on the page (clientX/clientY) that stays in place; default — the middle of the free part.
    zoomBy(factor, at) {
      if (!(factor > 0)) return;
      if (!at) return zoomStep(factor);
      const b = cv.getBoundingClientRect();
      zoomAt(cam.tk * factor, at.x - b.left, at.y - b.top);
    },
    overview,
    // «Show on the map» for one bubble (an explicit request, not a click).
    zoomTo,
    getView() {
      return { scale: cam.tk, x: cam.tx - W / 2, y: cam.ty - H / 2 };
    },
    setView(v) {
      if (!v) return;
      cam.target = null;
      cam.anchor = null;
      cam.tk = cam.k = +v.scale > 0 ? +v.scale : 1;
      cam.tx = cam.x = W / 2 + (+v.x || 0);
      cam.ty = cam.y = H / 2 + (+v.y || 0);
      clampCam(true);
      wakeLoop();
    },
    // What a panel or a sheet covers on each edge, px ({ right: 380 }; zeros
    // when it closes). It lies over the map: nothing is laid out again. The
    // middle of a zoom step, zoomTo and keyboard focus use the free part.
    setInsets,
    // Re-measure the host now (ResizeObserver does it anyway, a frame later).
    resize() {
      resize();
      wakeLoop();
    },
    startKeyboardMove(t) {
      const nd = nodeOf(t);
      if (!nd) return;
      cv.focus({ preventScroll: true });
      startKeyboardMove(nd);
    },
    revert(id) {
      const nd = byKey.get(keyFor.rk(id)) || byKey.get(keyFor.bm(id));
      if (nd) returnHome(nd);
    },
    // Where a bubble is on the page (client px), for tests and for anchoring popovers.
    locate(t) {
      const nd = nodeOf(t);
      if (!nd || nd.hid) return null;
      const b = cv.getBoundingClientRect();
      return { x: b.left + (nd.x - cam.x) * cam.k + W / 2, y: b.top + (nd.y - cam.y) * cam.k + H / 2, r: nd.r * nd.sc * cam.k, parent: nd.parent && nd.parent !== root ? targetOf(nd.parent) : null, moving: moving(nd) || !!nd.pendingDrop };
    },
    // Measuring only: per-frame step/draw/text ms, ctx.save calls, collision
    // pairs. profile(true) starts, profile() returns the rows, profile(false) stops.
    profile(on) {
      if (on === true) {
        prof = { rows: [], text: 0, paints: 0, vec: 0, rk: 0, rkMs: 0, icons: 0, saves: 0 };
        for (const m of ['fillText', 'measureText', 'strokeText']) {
          const orig = CanvasRenderingContext2D.prototype[m];
          ctx[m] = function (...a) {
            const t = performance.now();
            const r = orig.apply(this, a);
            prof.text += performance.now() - t;
            return r;
          };
        }
        const save = CanvasRenderingContext2D.prototype.save;
        ctx.save = function () {
          prof.saves++;
          return save.call(this);
        };
        wakeLoop();
        return [];
      }
      const rows = prof ? prof.rows.slice() : [];
      if (on === false) {
        for (const m of ['fillText', 'measureText', 'strokeText', 'save']) delete ctx[m];
        prof = null;
      }
      return rows;
    },
    stats() {
      const avg = frames.length ? frames.reduce((a, b) => a + b, 0) / frames.length : 0;
      const layout = visibleSocials().map((n) => {
        const a = anchors.get(n.key);
        return { id: n.id, x: Math.round(n.x), y: Math.round(n.y), r: Math.round(n.r), anchor: a ? { x: Math.round(a.x), y: Math.round(a.y), r: Math.round(a.r) } : null };
      });
      return { fps, frameMs: +avg.toFixed(2), worstMs: +Math.max(0, ...frames).toFixed(2), nodes: nodes.length, sleeping, energy: +lastE.toFixed(3), scale: +S.toFixed(3), zoom: +cam.k.toFixed(2), size: { w: W, h: H, narrow }, inset: { ...inset }, layout };
    },
    on(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
      return () => listeners.get(type)?.delete(fn);
    },
    destroy() {
      destroyed = true;
      if (raf) cancelAnimationFrame(raf);
      for (const f of off) f();
      cv.remove();
      live.remove();
      summary.remove();
      if (autoHeight) host.style.height = '';
      if (globalThis.__map === api) delete globalThis.__map;
    },
  };
  globalThis.__map = api;
  return api;
}
