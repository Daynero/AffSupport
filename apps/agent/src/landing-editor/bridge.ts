import {
  LANDING_BRIDGE_VERSION,
  LANDING_MAX_BLOCK_CHARS,
  LANDING_MAX_NEAR,
  LANDING_MAX_RECTS,
  LANDING_PHONE_TO,
  LANDING_SIZE_MARGINS,
  LANDING_SIZE_RULES,
  LANDING_WIDE_FROM
} from '@video-compressor/shared';
import { LAZY_CLASS, PLAYER, PLAYER_STYLE, STANDS } from './css.js';
import { LAYOUT_CSS } from './layout.js';
import { LAZY_SOURCES } from './parse.js';

/**
 * The script that runs inside the preview frame, next to the landing's own scripts.
 *
 * It is not trusted by anybody: the landing can read it, call it and forge its messages. It holds
 * no secret but the channel, which only tells one load of the frame from another. The page checks
 * every message as data (`readFrameMessage`). Written as plain ES2020 text: it is served, not built.
 */
export const LANDING_BRIDGE_SOURCE = String.raw`(() => {
  'use strict';
  const V = ${LANDING_BRIDGE_VERSION};

  // The policy closes this way out too, but not every browser knows that word of it.
  for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection'])
    try { Object.defineProperty(window, name, { value: undefined }); } catch {}

  // Storage and cookies throw in an isolated frame; many landings die on that. A stand-in in memory.
  const storage = () => {
    const kept = new Map();
    return {
      getItem: key => (kept.has(String(key)) ? kept.get(String(key)) : null),
      setItem: (key, value) => void kept.set(String(key), String(value)),
      removeItem: key => void kept.delete(String(key)),
      clear: () => kept.clear(),
      key: index => [...kept.keys()][index] ?? null,
      get length() { return kept.size; }
    };
  };
  for (const name of ['localStorage', 'sessionStorage']) {
    try { void window[name]; } catch {
      try { Object.defineProperty(window, name, { value: storage(), configurable: true }); } catch {}
    }
  }
  try { void document.cookie; } catch {
    let jar = '';
    try {
      Object.defineProperty(document, 'cookie', {
        configurable: true,
        get: () => jar,
        set: text => { jar = String(text).split(';')[0]; }
      });
    } catch {}
  }

  const channel = new URLSearchParams(location.search).get('soty-channel') || '';
  const host = window.parent;
  if (!channel || host === window) return;
  const post = host.postMessage.bind(host);
  const send = message => post({ ...message, v: V, channel }, '*');

  const style = document.createElement('style');
  const sizes = document.createElement('style');
  style.textContent = [
    '.soty-outline [data-soty-id]:not([data-soty-hidden]){outline:1px dashed rgb(120 120 130 / .55);outline-offset:3px}',
    '${LAYOUT_CSS}',
    '.soty-outline [data-soty-media]:not([data-soty-empty]){outline:1px dashed rgb(120 120 130 / .55);outline-offset:3px}',
    '[data-soty-id]:hover{cursor:text}',
    '[data-soty-id][contenteditable]{outline:2px solid rgb(99 102 241)!important;outline-offset:3px}',
    'soty-hit{display:inline;border-radius:3px;box-decoration-break:clone;-webkit-box-decoration-break:clone}',
    '.soty-hl-person soty-hit[data-h=person]{background:rgb(168 85 247 / .3)}',
    '.soty-hl-product soty-hit[data-h=product]{background:rgb(20 184 166 / .3)}',
    '.soty-hl-price soty-hit[data-h=price],.soty-hl-oldPrice soty-hit[data-h=oldPrice]{background:rgb(234 179 8 / .35)}',
    '.soty-hl-own soty-hit[data-h=own]{background:rgb(236 72 153 / .3)}',
    '.soty-moves [data-soty-media]{cursor:grab}',
    '.soty-carrying,.soty-carrying *{cursor:grabbing!important;user-select:none!important;-webkit-user-select:none!important}',
    '[data-soty-carried]{opacity:.4!important}',
    'soty-line,soty-ghost{position:fixed;z-index:2147483647;top:0;left:0;margin:0;pointer-events:none}',
    'soty-line{border-radius:2px;background:rgb(99 102 241);box-shadow:0 0 0 1px rgb(255 255 255 / .8);transition:opacity .15s}',
    'soty-ghost{overflow:hidden;width:120px;height:80px;border-radius:8px;background:rgb(99 102 241 / .35) center/cover;box-shadow:0 4px 16px rgb(0 0 0 / .3);opacity:.9}',
    '@media (prefers-reduced-motion:reduce){soty-line{transition:none}}',
    '::view-transition{pointer-events:none!important}',
    '::view-transition-old(root),::view-transition-new(root){animation-duration:.22s!important}',
    '@media (prefers-reduced-motion:reduce){::view-transition-old(root),::view-transition-new(root){animation:none!important}}'
  ].join('\n');

  const blocks = new Map();
  const media = new Map();
  const shown = new Map();
  let editing = null;
  let applying = false;

  const find = (attribute, id) => document.querySelector('[' + attribute + '="' + id + '"]');
  /** Without a doctype the root is as wide as its own style says, not as the screen. */
  const screenWidth = () =>
    document.compatMode === 'BackCompat' ? innerWidth : document.documentElement.clientWidth;

  /** The landing's own nodes for the marks of a block, kept so its handlers keep working. */
  const nodesOf = id => {
    let entry = blocks.get(id);
    if (entry && entry.root.isConnected) return entry;
    const root = find('data-soty-id', id);
    if (!root) return null;
    const marks = new Map();
    for (const node of root.querySelectorAll('[data-soty-m]'))
      if (node.closest('[data-soty-id]') === root) marks.set(node.getAttribute('data-soty-m'), node);
    entry = { root, marks };
    blocks.set(id, entry);
    return entry;
  };

  const build = (parent, pieces, marks) => {
    const nodes = [];
    for (const piece of pieces) {
      if (typeof piece.t === 'string') {
        if (piece.h) {
          const hit = document.createElement('soty-hit');
          hit.dataset.h = piece.h;
          hit.textContent = piece.t;
          nodes.push(hit);
        } else nodes.push(document.createTextNode(piece.t));
      } else {
        const node = marks.get(String(piece.m ?? piece.a));
        if (!node) continue;
        if (piece.c) build(node, piece.c, marks);
        nodes.push(node);
      }
    }
    parent.replaceChildren(...nodes);
  };

  const draw = id => {
    const pieces = shown.get(id);
    const entry = pieces && nodesOf(id);
    if (!entry || editing === entry.root) return;
    build(entry.root, pieces, entry.marks);
    entry.text = entry.root.textContent;
  };

  /** Reads an edited block back as words with marks. */
  const escape = text => text.replace(/[\\<{]/g, '\\$&');
  const read = root => {
    const seen = new Set();
    const walk = parent => {
      let text = '';
      for (const node of parent.childNodes) {
        if (node.nodeType === 3) text += escape(node.data);
        else if (node.nodeType === 1) {
          const n = node.getAttribute('data-soty-m');
          if (n && !seen.has(n)) {
            seen.add(n);
            text += node.hasAttribute('data-soty-atom') ? '<' + n + '/>' : '<' + n + '>' + walk(node) + '</' + n + '>';
          } else if (node.localName !== 'br') text += walk(node);
          else text += ' ';
        }
      }
      return text;
    };
    return walk(root).replace(/[\s\u00a0]+/g, match => (match.includes('\u00a0') ? '\u00a0' : ' ')).trim();
  };

  const original = new WeakMap();
  const LAZY = [...${JSON.stringify(LAZY_SOURCES)}, 'data-srcset'];
  const KEEP = ['src', 'srcset', 'poster', 'style', 'controls', 'loop', 'autoplay', 'muted', 'data-soty-empty', ...LAZY];
  const remember = node => {
    if (!original.has(node)) original.set(node, KEEP.map(name => [name, node.getAttribute(name)]));
  };
  const restore = node => {
    for (const [name, value] of original.get(node) || [])
      if (value === null) node.removeAttribute(name);
      else node.setAttribute(name, value);
  };
  const backgrounds = new Map();
  const readBackgrounds = () => {
    let list = {};
    try { list = JSON.parse(document.querySelector('script[data-soty-backgrounds]').textContent); } catch {}
    const byAddress = new Map(Object.entries(list));
    if (!byAddress.size) return;
    for (const node of document.querySelectorAll('body, body *')) {
      const image = getComputedStyle(node).backgroundImage;
      if (!image || image === 'none') continue;
      for (const [, , address] of image.matchAll(/url\((["']?)(.*?)\1\)/g)) {
        let path = '';
        try { path = decodeURIComponent(new URL(address, document.baseURI).pathname).normalize('NFC').toLowerCase(); } catch { continue; }
        const id = byAddress.get(path);
        if (!id) continue;
        if (!backgrounds.has(id)) backgrounds.set(id, new Set());
        backgrounds.get(id).add(node);
        if (!node.hasAttribute('data-soty-media') && !node.hasAttribute('data-soty-bg'))
          node.setAttribute('data-soty-bg', id);
      }
    }
  };

  const swap = (id, change) => {
    for (const node of backgrounds.get(id) || []) {
      remember(node);
      if (change) node.style.setProperty('background-image', 'url("' + change.url + '")', 'important');
      else restore(node);
    }
    const node = find('data-soty-media', id);
    if (!node) return;
    if (!node.hasAttribute('data-soty-stand')) natives.set(id, node);
    const native = natives.get(id);
    if (!native) return;
    const embed = native.localName === 'iframe';
    if (change && (embed || isVideo(change) !== (native.localName === 'video'))) {
      const next = embed && isVideo(change) ? playerFor(native, change) : standIn(native, change);
      next.setAttribute('data-soty-stand', '');
      trade(node === native ? outer(native) : node, next);
      if (next.localName === 'video') wake(next);
      return;
    }
    if (node !== native) trade(node, outer(native));
    if (embed) return;
    remember(native);
    restore(native);
    const sources = native.localName === 'img'
      ? native.closest('picture')?.querySelectorAll('source') ?? []
      : native.querySelectorAll('source');
    for (const source of sources) {
      remember(source);
      restore(source);
      if (change) for (const name of ['src', 'srcset', ...LAZY]) source.removeAttribute(name);
    }
    if (change) {
      for (const name of ['srcset', 'data-soty-empty', ...LAZY]) native.removeAttribute(name);
      native.setAttribute('src', change.url);
      if (native.localName === 'video') {
        if (change.poster) native.setAttribute('poster', change.poster);
        else native.removeAttribute('poster');
      }
    }
    if (native.localName === 'video') native.load();
  };

  /** The landing's own elements by their id: one of another kind may stand where they were. */
  const natives = new Map();
  const isVideo = change =>
    change.kind ? change.kind === 'video' : /\.(?:mp4|webm|mov|m4v)$/i.test(change.url);
  const outer = node => (node.localName === 'img' && node.closest('picture')) || node;
  /** A block keeps its own nodes: the next time it is drawn it has to have the new one. */
  const trade = (node, next) => {
    for (const { marks } of blocks.values())
      for (const [n, one] of marks) if (one === node) marks.set(n, next);
    node.replaceWith(next);
  };
  /** A video that was put somewhere else in the page stands still until it is told to go on. */
  const wake = video => {
    if (video.muted && video.autoplay) video.play().catch(() => {});
  };
  const named = (native, next) => {
    for (const from of [outer(native), native])
      for (const { name, value } of [...from.attributes])
        if (/^data-soty-(?!empty|carried)/.test(name)) next.setAttribute(name, value);
  };
  const playerFor = (native, change) => {
    const next = document.createElement('video');
    next.controls = true;
    next.playsInline = true;
    next.src = change.url;
    if (change.poster) next.poster = change.poster;
    for (const name of ['id', 'width', 'height'])
      if (native.hasAttribute(name)) next.setAttribute(name, native.getAttribute(name));
    if (!native.hasAttribute('width')) next.setAttribute('width', '300');
    next.className = (native.className + ' ${PLAYER}').trim();
    next.style.cssText = (native.getAttribute('style') || '') + ';${PLAYER_STYLE}';
    named(native, next);
    return next;
  };
  const STANDS = { img: '${STANDS.image}', video: '${STANDS.video}', iframe: '${STANDS.embed}' };
  /** A video in place of a picture, or a picture in place of anything that moves. */
  const standIn = (native, change) => {
    const video = isVideo(change);
    const next = document.createElement(video ? 'video' : 'img');
    for (const name of ['id', 'style'])
      if (native.hasAttribute(name)) next.setAttribute(name, native.getAttribute(name));
    const classes = [...native.classList].filter(one => !${LAZY_CLASS}.test(one));
    if (!native.hasAttribute('data-soty-empty')) classes.push(STANDS[native.localName]);
    if (classes.length) next.className = classes.join(' ');
    named(native, next);
    if (video) {
      for (const name of ['autoplay', 'muted', 'loop', 'playsinline']) next.setAttribute(name, '');
      // The word alone does not silence one made by a script, and with sound it may not start.
      next.muted = true;
      if (change.poster) next.poster = change.poster;
    } else next.alt = '';
    next.src = change.url;
    return next;
  };

  /** As laid out: a picture that grows on its way into view is drawn smaller for a while. */
  const ownWidth = (node, box) =>
    Math.abs(box.width - node.offsetWidth) < 1 ? box.width : node.offsetWidth || box.width;
  /** The height that goes with it: a turned picture is drawn in a box of other proportions. */
  const ownHeight = (node, box) => {
    const wide = Math.abs(box.width - node.offsetWidth) < 1;
    if (wide && Math.abs(box.height - node.offsetHeight) < 1) return box.height;
    return node.offsetHeight || (box.width > 0 ? box.height * ownWidth(node, box) / box.width : 0);
  };

  const drawn = (node, mediaId) => {
    const box = node.getBoundingClientRect();
    const css = getComputedStyle(node);
    return {
      id: mediaId, x: box.x, y: box.y, w: box.width, h: box.height,
      visible: box.width > 0 && box.height > 0 && css.visibility !== 'hidden' &&
        box.bottom > 0 && box.right > 0 && box.top < innerHeight && box.left < innerWidth
    };
  };

  /** The link here, and what to show it by: a form by its button, a map's area by its picture. */
  const linkAt = at => {
    const link = at?.closest('[data-soty-link]');
    if (!link) return null;
    let box = link;
    if (link.localName === 'form') box = at.closest('button,[type=submit],[type=image]');
    if (link.localName === 'area') {
      const map = link.closest('map');
      box = [...document.images].find(one => map && one.useMap === '#' + map.name) || link;
    }
    return box && { id: link.getAttribute('data-soty-link'), box };
  };
  let linked = null;
  let linkTimer = 0;
  let lastLink = 'null';
  const tellLink = () => {
    if (linked && !linked.box.isConnected) linked = null;
    const rect = linked && drawn(linked.box, linked.id);
    const text = JSON.stringify(rect);
    if (text === lastLink) return;
    lastLink = text;
    send({ type: 'link', rect });
  };
  /** A pointer on its way across the page is over many links and means none of them. */
  const point = next => {
    clearTimeout(linkTimer);
    linkTimer = setTimeout(() => { linked = next; tellLink(); }, 120);
  };

  let last = '';
  let queued = false;
  const rects = () => {
    queued = false;
    tellLink();
    tellScroll(false);
    tellRest();
    if (carry) aim();
    const list = [];
    for (const node of document.querySelectorAll('[data-soty-media],[data-soty-bg]')) {
      const one = drawn(node, node.getAttribute('data-soty-media') || node.getAttribute('data-soty-bg'));
      if (!one.visible || list.length >= ${LANDING_MAX_RECTS}) continue;
      if (node.hasAttribute('data-soty-media')) one.own = ownWidth(node, { width: one.w });
      list.push(one);
    }
    const text = JSON.stringify(list);
    if (text === last) return;
    last = text;
    send({ type: 'rects', rects: list });
  };
  const queue = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(rects);
  };

  /** An important word in the page's own style attribute would win over any rule of ours. */
  const strict = new Map();
  const loosen = css => {
    for (const [node, style] of strict) {
      if (css.includes('"' + node.getAttribute('data-soty-media') + '"')) continue;
      node.setAttribute('style', style);
      strict.delete(node);
    }
    for (const node of document.querySelectorAll('[data-soty-media][style*="important" i]')) {
      if (!css.includes('"' + node.getAttribute('data-soty-media') + '"')) continue;
      const style = node.getAttribute('style');
      strict.set(node, style);
      node.setAttribute('style', style.replace(/!\s*important/gi, ''));
    }
  };

  /**
   * Only the unseen twin is measured, and there nothing ever comes into view: a picture that
   * waits for that is fetched at once, or its box would be empty.
   */
  let fetched = null;
  const fetchAll = () => {
    const waits = [];
    for (const node of document.querySelectorAll('img[data-soty-media]')) {
      const late = LAZY.map(name => (name === 'data-srcset' ? '' : node.getAttribute(name) || ''))
        .find(address => /[./]/.test(address));
      if (node.loading !== 'lazy' && !late) continue;
      node.loading = 'eager';
      if (late) {
        node.removeAttribute('srcset');
        node.src = late;
      }
      waits.push(node.decode().catch(() => {}));
    }
    return Promise.race([Promise.all(waits), new Promise(resolve => setTimeout(resolve, 2000))]);
  };

  const RULES = ${JSON.stringify(LANDING_SIZE_RULES)};
  const MARGINS = ${JSON.stringify(LANDING_SIZE_MARGINS)};
  /** What the size would be with the rules of scaleCss: the picture stands in them until put back. */
  const tryOn = (node, style, w, h, a) => {
    const rules = (RULES + MARGINS[a]).replaceAll('{w}', w + 'px').replaceAll('{h}', h + 'px');
    node.setAttribute('style', (style || '') + ';' + rules.replaceAll(';', '!important;'));
    return node.getBoundingClientRect();
  };
  /**
   * The part of the screen where nothing cuts the picture. One that waits aside of what cuts it (the
   * next slide) has the room of its own slide: it will be seen when that one comes.
   */
  const bandOf = (node, own = node.getBoundingClientRect()) => {
    const band = { left: -scrollX, right: screenWidth() - scrollX, top: -Infinity, bottom: Infinity };
    let hung = getComputedStyle(node).position;
    let slide = null;
    let aside = false;
    for (let up = node.parentElement; up && up !== document.body && up !== document.documentElement; up = up.parentElement) {
      const css = getComputedStyle(up);
      if (css.display === 'inline' || css.display === 'contents') continue;
      // A picture hung on something further up is not cut by what lies between.
      if (css.transform === 'none' && (hung === 'fixed' || (hung === 'absolute' && css.position === 'static'))) continue;
      hung = css.position;
      const box = up.getBoundingClientRect();
      const all = /paint|strict|content/.test(css.contain) || css.clipPath !== 'none';
      if (aside) {
        // Its own slide is the narrower of the two already.
      } else if ((all || css.overflowX !== 'visible') && slide && (own.left < box.left - 1 || own.right > box.right + 1) && slide.width <= box.width + 1) {
        aside = true;
        band.left = slide.left;
        band.right = slide.right;
      } else if (all || css.overflowX !== 'visible') {
        band.left = Math.max(band.left, box.left + up.clientLeft);
        band.right = Math.min(band.right, box.right - parseFloat(css.borderRightWidth));
      }
      if (all || css.overflowY !== 'visible') {
        band.top = Math.max(band.top, box.top + up.clientTop);
        band.bottom = Math.min(band.bottom, box.bottom - parseFloat(css.borderBottomWidth));
      }
      if (box.left <= own.left + 1 && box.right >= own.right - 1) slide = box;
    }
    return Object.assign(band, { aside });
  };
  /** The room on both sides in the first box around that is wider than the picture; null: none is. */
  const sidesOf = (node, box) => {
    for (let up = node.parentElement; up; up = up.parentElement) {
      const css = getComputedStyle(up);
      if (css.display === 'inline' || css.display === 'contents') continue;
      const around = up.getBoundingClientRect();
      const left = box.left - around.left - up.clientLeft - parseFloat(css.paddingLeft);
      const right = around.right - box.right - parseFloat(css.borderRightWidth) - parseFloat(css.paddingRight);
      if (left + right > 1) return { left, right, first: up === blockOf(node) };
    }
    return null;
  };
  const blockOf = node => {
    let up = node.parentElement;
    while (up && /^(?:inline|contents)$/.test(getComputedStyle(up).display)) up = up.parentElement;
    return up;
  };
  const beside = (one, box) => Math.min(one.bottom, box.bottom) - Math.max(one.top, box.top) > 2;
  const covers = (one, box) => beside(one, box) && Math.min(one.right, box.right) - Math.max(one.left, box.left) > 1;
  /** Something else stands on the picture's own line. */
  const inCompany = (node, box) => {
    const block = blockOf(node);
    for (let inner = node; inner && inner !== block; inner = inner.parentElement)
      for (const other of inner.parentElement.childNodes) {
        if (other === inner || (other.nodeType === 3 && !other.data.trim())) continue;
        if (other.nodeType !== 1 && other.nodeType !== 3) continue;
        const range = document.createRange();
        range.selectNode(other);
        for (const one of other.nodeType === 1 ? [other.getBoundingClientRect()] : range.getClientRects())
          if (one.width > 0 && beside(one, box)) return true;
      }
    return false;
  };

  /**
   * How a picture may change on this screen: what stays in place, and how wide it gets before it
   * is cut, lies over something, or squeezes what stands next to it. Tried on, not worked out:
   * a foreign page has more ways to lay a picture out than there are rules to write.
   */
  const middle = one => one.left + one.width / 2;
  const near = (one, other) => Math.abs(one - other) < 1.5;
  const putBack = (node, style) => {
    if (style === null) node.removeAttribute('style');
    else node.setAttribute('style', style);
  };
  const shutsWith = (node, now, box) => {
    const cut = bandOf(node, box);
    if (now.left < cut.left - 1 || now.right > cut.right + 1) return true;
    for (let inner = node; inner.parentElement && inner !== document.body; inner = inner.parentElement)
      for (const other of inner.parentElement.children)
        if (other !== inner && other.getBoundingClientRect().width > 1) {
          const picture = other.matches('[data-soty-media]') ? other : other.querySelector('[data-soty-media]');
          if (covers((picture || other).getBoundingClientRect(), now)) return true;
        }
    return false;
  };
  /** What a card of its own list holds: a picture that may be changed as well. */
  const pictured = one => one.matches('[data-soty-media]') || Boolean(one.querySelector('[data-soty-media]'));
  /** What of the picture stays in place as it changes: the \`a\` of its box. */
  const keepsOf = (node, w, h, box) => {
    const style = node.getAttribute('style');
    let a = 0;
    const sides = sidesOf(node, box);
    const even = !sides || Math.abs(sides.left - sides.right) <= 2;
    // One that fills its place alone in it keeps the place: a slide stays the size of a slide.
    const fills = !sides || !sides.first;
    if (getComputedStyle(node).float === 'none' && (fills || !inCompany(node, box))) {
      const block = blockOf(node);
      const wide = block.getBoundingClientRect().width;
      const cards = [];
      for (let up = block; up && up !== document.body && up !== document.documentElement; up = up.parentElement)
        cards.push([up, up.getBoundingClientRect().width]);
      const small = tryOn(node, style, w / 2, h / 2, 0);
      // A column as wide as its picture goes with it; margins told in its per cents shut it, and
      // that is seen where the column cuts, or has something beside it.
      const goes = Math.abs(block.getBoundingClientRect().width - wide) > 1 &&
        (near(middle(small), middle(box)) || near(small.left, box.left) || near(small.right, box.right));
      // Of cards one under another as wide as their pictures, several shut would come onto one line.
      const listed = goes && cards.some(([card, was]) =>
        Math.abs(card.getBoundingClientRect().width - was) > 1 &&
        [...card.parentElement.children].some(other => other !== card && pictured(other)));
      if (listed || (goes && shutsWith(node, tryOn(node, style, w / 2, h / 2, 1), box))) a = 0;
      else if (near(middle(small), middle(box))) a = 1;
      else if (even) a = 1;
      else if (near(small.right, box.right)) a = 2;
      if (a) {
        const now = tryOn(node, style, w / 2, h / 2, a);
        if (!(a === 1 ? near(middle(now), middle(box)) : near(now.right, box.right))) a = 0;
      }
    }
    putBack(node, style);
    return a;
  };
  /** The other pictures of its line that a person may make larger too: there is room for them all. */
  const matesOf = (one, all, band) =>
    all.filter(
      other =>
        other !== one && other.w * 3 > one.w && beside(other.box, one.box) &&
        (other.box.left >= one.box.right - 1 || other.box.right <= one.box.left + 1) &&
        other.box.left >= band.left - 1 && other.box.right <= band.right + 1
    ).slice(0, 8);
  /** First alone, then with its line: there each other one grows as much, to its own end at most. */
  const roomOf = (picture, all, together, until, late) => {
    const { node, w, h, box, a } = picture;
    const style = node.getAttribute('style');
    const drawn = w > 0 ? box.width / w : 1;
    const band = bandOf(node, box);
    const line = together ? matesOf(picture, all, band) : [];
    if (together && !line.length) return picture.alone;
    const mates = line.map(one => ({ ...one, style: one.node.getAttribute('style') }));
    const left = box.left - band.left;
    const right = band.right - box.right;
    const free = a === 1 ? 2 * Math.min(left, right) : left + right;
    let most = together ? picture.alone : Math.min(3 * w, w + Math.max(0, free) / drawn);
    // No time to try: as far as nothing cuts it.
    if (performance.now() > late || (together && most < w * 1.01)) return most;
    let good = w;
    // In the middle by the page's own rules: it stops where they no longer keep it there.
    // A little smaller: at half of itself it may let the next one onto its line.
    const less = Math.max(w / 2, w - Math.max(8, w * .04));
    const central = a === 0 && near(middle(tryOn(node, style, less, h * less / w, 0)), middle(box));
    putBack(node, style);
    {
      const others = [];
      for (let inner = node; inner.parentElement && inner !== document.body; inner = inner.parentElement) {
        // What stands beside the picture's own card may move as far as the card itself.
        const around = inner === node ? band : bandOf(inner, box);
        for (const other of inner.parentElement.children) {
          if (other === inner || others.length > 300) continue;
          const one = other.getBoundingClientRect();
          if (one.width <= 1 || one.height <= 1 || covers(one, box)) continue;
          others.push([other, one, beside(one, box), one.top >= band.top - 1 && one.bottom <= band.bottom + 1, around]);
        }
      }
      const page = document.documentElement.scrollWidth;
      const fits = width => {
        for (const one of mates) {
          const grown = Math.min(one.w * width / w, one.alone || one.w);
          tryOn(one.node, one.style, grown, one.h * grown / one.w, one.a);
        }
        const now = tryOn(node, style, width, h * width / w, a);
        if (Math.abs(ownWidth(node, now) - width) > 1) return false;
        // What cuts it may itself grow with it; a slide that does is cut by the carousel.
        const cut = bandOf(node, box);
        if (band.aside) Object.assign(cut, { left: band.left, right: band.right });
        if (now.left < Math.min(cut.left, box.left) - 1 || now.right > Math.max(cut.right, box.right) + 1) return false;
        if (now.top < cut.top - 1 && box.top >= band.top - 1) return false;
        if (now.bottom > cut.bottom + 1 && now.bottom - cut.bottom > box.bottom - band.bottom + 1) return false;
        if ((a === 1 || (central && !mates.length)) && !near(middle(now), middle(box))) return false;
        if (document.documentElement.scrollWidth > page + 1) return false;
        if (mates.some(one => covers(one.node.getBoundingClientRect(), now))) return false;
        return others.every(([other, was, next, whole, around]) => {
          const one = other.getBoundingClientRect();
          // Nor may the words under it be pushed out of a card of a set height.
          return !covers(one, now) && !(whole && one.bottom > cut.bottom + 1) &&
            (!next || (one.width >= was.width * .6 && one.right <= Math.max(around.right, was.right) + 1 && one.left >= Math.min(around.left, was.left) - 1));
        });
      };
      // A frame that is as wide as its picture widens with it, and only a trial tells.
      if (!together && most < w * 1.25 && fits(w * 1.25)) {
        good = w * 1.25;
        most = 3 * w;
      }
      // Of one line all come to the same: what the one before found needs but a look.
      const told = Math.max(0, ...line.map(one => one.shared || 0)) * w;
      if (most > w * 1.01 && most > good && fits(most)) good = most;
      else if (most > good) {
        let bad = most;
        if (told > good && told < most && fits(told)) {
          good = told;
          if (!fits(Math.min(most, told + w * .02))) bad = good;
        }
        const step = performance.now() > until ? .15 : .01;
        while (bad - good > w * step) {
          const next = (good + bad) / 2;
          if (fits(next)) good = next;
          else bad = next;
        }
      }
    }
    putBack(node, style);
    for (const one of mates) putBack(one.node, one.style);
    return good;
  };
  /**
   * One that has not come into view yet stands aside of its place, unseen. In the unseen twin it
   * may stand there at once. Not a window hung in the middle: its place is made by the same words.
   */
  const settle = node => {
    for (let up = node; up && up !== document.body; up = up.parentElement) {
      const css = getComputedStyle(up);
      if (css.opacity !== '0' || css.transform === 'none' || /absolute|fixed/.test(css.position)) continue;
      up.style.setProperty('transition', 'none', 'important');
      up.style.setProperty('animation', 'none', 'important');
      up.style.setProperty('transform', 'none', 'important');
    }
  };

  /** On a page of hundreds of pictures the later ones are tried on roughly, the last not at all. */
  const TRY_MS = 1500;
  const LATE_MS = 3000;
  const BREATH_MS = 12;
  const measure = async () => {
    await (fetched ||= fetchAll());
    const css = sizes.textContent;
    // A page's own transition would keep every size at what it was before.
    sizes.textContent = '[data-soty-media]{transition:none!important}';
    const started = performance.now();
    const nodes = [...document.querySelectorAll('[data-soty-media]')];
    nodes.forEach(settle);
    let breath = started;
    const pause = async () => {
      if (performance.now() - breath < BREATH_MS) return;
      await new Promise(resolve => setTimeout(resolve));
      breath = performance.now();
    };
    const known = new Set();
    const pictures = [];
    const boxes = [];
    for (const node of nodes) {
      const id = node.getAttribute('data-soty-media');
      const box = node.getBoundingClientRect();
      const w = ownWidth(node, box);
      const h = ownHeight(node, box);
      const one = { id, w, h, x: box.x + scrollX + box.width / 2 };
      boxes.push(one);
      if (!(w > 1 && h > 1)) continue;
      pictures.push({ node, w, h, box, a: keepsOf(node, w, h, box), one, first: !known.has(id) });
      known.add(id);
      await pause();
    }
    for (const together of [false, true])
      for (const picture of pictures) {
        if (!picture.first) continue;
        const { one, w, a } = picture;
        const room = roomOf(picture, pictures, together, started + TRY_MS, started + LATE_MS);
        if (together) picture.shared = room / w;
        else picture.alone = room;
        Object.assign(one, { m: Math.floor(room * 10) / 10, a });
        await pause();
      }
    sizes.textContent = css;
    send({ type: 'measured', width: screenWidth(), boxes });
  };

  /** Seen where the page is scrolled to, not where it stands in it. */
  const isPinned = node => {
    const css = getComputedStyle(node);
    if (css.position === 'fixed') return true;
    if (css.position !== 'sticky') return false;
    const { top, bottom } = node.getBoundingClientRect();
    return Math.abs(top - parseFloat(css.top)) < 1 || Math.abs(innerHeight - bottom - parseFloat(css.bottom)) < 1;
  };
  const isInPinned = node => {
    let up = node;
    while (up && !isPinned(up)) up = up.parentElement;
    return Boolean(up);
  };
  /** Till then the pieces are on their way, and are not seen where they stand. */
  let travels = 0;
  let going = [];
  const shiftOf = node => new DOMMatrixReadOnly(getComputedStyle(node).transform).m42;
  /** Where it stands on the screen, also while it is still on its way there. */
  const topOf = node => {
    const { top } = node.getBoundingClientRect();
    const one = performance.now() < travels && going.find(({ node: up }) => up.contains(node));
    return one ? top - shiftOf(one.node) + one.rest : top;
  };
  const nearBy = node => node && { at: Number(node.getAttribute('data-soty-at')), top: topOf(node) };
  let stood = null;
  /** The piece nearest to the top of what is seen that is no picture and goes with the page. */
  const standing = () => {
    let found = null;
    let least = Infinity;
    for (const node of document.querySelectorAll('[data-soty-at]')) {
      const box = node.getBoundingClientRect();
      const away = Math.abs(box.top);
      if (away >= least || box.height <= 1) continue;
      if (node.closest('[data-soty-put],[data-soty-media]') || node.querySelector('[data-soty-media]')) continue;
      if (isInPinned(node)) continue;
      least = away;
      found = node;
    }
    stood = { node: found, y: scrollY };
    return nearBy(found);
  };
  /** That piece is put back where it was seen, whatever has changed above it. */
  const hold = near => {
    const node = near && find('data-soty-at', near.at);
    if (node?.getClientRects().length) scrollBy({ top: topOf(node) - near.top, behavior: 'instant' });
  };
  /**
   * The words next to the picture that was let go, while it is seen. By words further up it would
   * be elsewhere: a picture between them may have had no height yet. Those above it come first,
   * since it may itself have none in the next page.
   */
  let dropped = null;
  const byDropped = () => {
    const put = dropped && putOf(dropped);
    const box = put?.getBoundingClientRect();
    if (!box || box.bottom <= 0 || box.top >= innerHeight) return null;
    for (const step of ['previousSibling', 'nextSibling']) {
      let one = nextTo(put, step);
      while (one?.nodeType === 1 && !one.getClientRects().length) one = nextTo(one, step);
      if (one?.nodeType === 1 && one.matches('[data-soty-at]:not([data-soty-media])') &&
          !one.querySelector('[data-soty-media]')) return nearBy(one);
    }
    return null;
  };
  /** Told with every step of a scroll, so all the pieces are looked through once a window. */
  const known = () => {
    const { node, y } = stood ?? {};
    const same = node?.hasAttribute('data-soty-at') && node.getClientRects().length && Math.abs(scrollY - y) < innerHeight;
    return byDropped() || (same ? nearBy(node) : standing());
  };
  let lastY = -1;
  let restTimer = 0;
  let lastNear = '';
  /** Also when nothing was scrolled: what loads or moves above changes what the number means. */
  const tellNear = () => {
    const near = byDropped() || standing();
    const text = JSON.stringify(near);
    if (!near || text === lastNear) return;
    lastNear = text;
    send({ type: 'scrolled', y: Math.max(0, scrollY), asked: false, near });
  };
  const tellRest = () => {
    restTimer ||= setTimeout(() => {
      restTimer = 0;
      if (performance.now() < travels) tellRest();
      else tellNear();
    }, 80);
  };
  const tellScroll = asked => {
    const y = Math.max(0, scrollY);
    if (!asked && y === lastY) return;
    lastY = y;
    // Never the number alone: a page opened anew right now would go by it, and be elsewhere.
    const near = asked ? null : known();
    send({ type: 'scrolled', y, asked, ...(near && { near }) });
    lastNear = near ? JSON.stringify(near) : '';
  };
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  /**
   * A page opened anew over the old one: scrolled as that was, and shown once it looks the same.
   * By a piece that was seen, when it is known: pictures above that load late have no height yet.
   */
  const settleAt = async (y, near) => {
    const go = () => {
      scrollTo({ top: y, behavior: 'instant' });
      hold(near);
    };
    go();
    if (document.readyState !== 'complete')
      await Promise.race([new Promise(resolve => addEventListener('load', resolve, { once: true })), wait(1500)]);
    go();
    // One that loads late has no height yet, and lets others in after it.
    const until = performance.now() + 600;
    for (let left = 600; left > 0; left = until - performance.now()) {
      const late = [...document.images].filter(one => {
        const { top, bottom } = one.getBoundingClientRect();
        return !one.complete && bottom >= -innerHeight && top <= 2 * innerHeight;
      });
      for (const one of late) one.loading = 'eager';
      const seen = [...document.images].filter(one => drawn(one, '').visible);
      await Promise.race([Promise.all([...late, ...seen].map(one => one.decode().catch(() => {}))), wait(left)]);
      go();
      if (!late.length) break;
    }
    requestAnimationFrame(() => requestAnimationFrame(() => tellScroll(true)));
  };

  /** What may be carried and where to, as Soty said; \`placed\`: what stands by another already. */
  const sidesAt = new Map();
  let movable = new Set();
  let placed = new Map();
  let free = { free: [], phone: [] };
  /** Over the page on a screen like this one. */
  const isFree = id =>
    (innerWidth >= ${LANDING_WIDE_FROM} ? free.free : innerWidth < ${LANDING_PHONE_TO} ? free.phone : []).includes(id);
  const putOf = id => find('data-soty-put', id);
  /** A picture with the link or the \`<picture>\` it is the only thing in. */
  const unitOf = id => {
    const put = putOf(id);
    if (put) return put;
    let unit = find('data-soty-media', id);
    while (unit && !unit.hasAttribute('data-soty-at')) {
      const up = unit.parentElement;
      if (!up || !/^(?:a|picture)$/.test(up.localName) || up.textContent.trim()) break;
      unit = up;
    }
    return unit;
  };
  /** Those that stand at this side of this piece already, in their order. */
  const queueAt = (to, but) =>
    [...placed].filter(([id, one]) => id !== but && one.at === to.at && one.side === to.side)
      .map(([id]) => putOf(id)).filter(Boolean);
  const nextTo = (node, step) => {
    let one = node[step];
    while (one && ((one.nodeType === 3 && !one.data.trim()) || one.nodeType === 8)) one = one[step];
    return one;
  };
  /** Everything the unit can be put next to. */
  const targets = unit => {
    const list = [];
    for (const node of document.querySelectorAll('[data-soty-at],[data-soty-put]')) {
      if (unit && unit.contains(node)) continue;
      if (isFree(node.getAttribute('data-soty-media'))) continue;
      const put = node.getAttribute('data-soty-put');
      const to = put && placed.get(put);
      const at = put ? to?.at : Number(node.getAttribute('data-soty-at'));
      let sides = put ? to && [to.side] : sidesAt.get(at);
      if (!sides) continue;
      if (unit && !put)
        sides = sides.filter(side =>
          !(side === 'before' && nextTo(node, 'previousSibling') === unit) &&
          !(side === 'after' && nextTo(node, 'nextSibling') === unit));
      const box = node.getBoundingClientRect();
      if (sides.length && box.width > 1 && box.height > 1) list.push({ node, at, sides, box });
    }
    return list;
  };
  const isIn = (box, x, y) => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
  /** The line of a place, on the screen. */
  const lineAt = (to, id) => {
    const last = queueAt(to, id).pop();
    const node = last || find('data-soty-at', to.at);
    if (!node) return null;
    const box = node.getBoundingClientRect();
    const late = last || to.side === 'after' || to.side === 'right';
    return to.side === 'left' || to.side === 'right'
      ? { x: (late ? box.right : box.left) - 2, y: box.top, w: 4, h: box.height }
      : { x: box.left, y: (late ? box.bottom : box.top) - 2, w: box.width, h: 4 };
  };
  /**
   * The side of this piece meant by the hand; null: its line would not be seen. \`beside\`: left or
   * right of it, however far from its edge the hand is.
   */
  const sideOf = ({ node, at, sides, box }, id, x, y, beside) => {
    const edge = Math.min(box.width / 4, 160);
    const across = x < box.left + edge ? 'left' : x > box.right - edge ? 'right' : null;
    const along = y < box.top + box.height / 2 ? ['before', 'after'] : ['after', 'before'];
    const nearer = x < box.left + box.width / 2 ? ['left', 'right'] : ['right', 'left'];
    const meant = (beside ? nearer : [across, ...along]).filter(one => sides.includes(one));
    const side = (meant.length || beside ? meant : sides).find(one => {
      const place = lineAt({ at, side: one }, id);
      if (!place) return false;
      // Beside a piece it stands at the middle of it, and that may be far from this end.
      const from = place.w < place.h ? place.y + place.h / 2 : place.y;
      return from + 4 > 0 && from < innerHeight;
    });
    // In or by a header that goes along with the page is far from where it is seen.
    return side && !(scrollY > 0 && isInPinned(node)) ? { at, side } : null;
  };
  const nearest = (list, id, x, y, beside) => {
    let found = null;
    let least = [Infinity, Infinity];
    for (const one of list) {
      const { box } = one;
      if (box.bottom < 0 || box.top > innerHeight) continue;
      const away = Math.max(box.top - y, y - box.bottom, 0) * 2 + Math.max(box.left - x, x - box.right, 0);
      const area = box.width * box.height;
      if (away > least[0] || (away === least[0] && area >= least[1])) continue;
      const to = sideOf(one, id, x, y, beside);
      if (!to) continue;
      found = to;
      least = [away, area];
    }
    return found;
  };
  /** A long paragraph may fill the window, both its ends out of sight: beside it there is a place. */
  const under = (unit, id, x, y) => {
    if (isIn(unit.getBoundingClientRect(), x, y)) return null;
    const list = targets(unit);
    return nearest(list, id, x, y, false) || nearest(list, id, x, y, true);
  };

  const line = document.createElement('soty-line');
  const ghost = document.createElement('soty-ghost');
  let carry = null;
  const drawLine = () => {
    const place = (carry.place = carry.to && lineAt(carry.to, carry.id));
    line.style.opacity = place ? '1' : '0';
    if (!place) return;
    line.style.width = place.w + 'px';
    line.style.height = place.h + 'px';
    line.style.transform = 'translate(' + place.x + 'px,' + place.y + 'px)';
  };
  const words = to => {
    const node = to && (find('data-soty-at', to.at) || queueAt(to).pop());
    return node ? (node.innerText ?? node.textContent).replace(/\s+/g, ' ').trim().slice(0, ${LANDING_MAX_NEAR}) : '';
  };
  const setSpot = (to, first) => {
    const same = carry.to?.at === to?.at && carry.to?.side === to?.side;
    carry.to = to;
    drawLine();
    if (first || !same) send({ type: 'spot', id: carry.id, to, near: words(to) });
  };
  /** Where a thing over the page may go: what lies past these edges is not seen. */
  const roomFor = (node, w, h) => {
    const room = { left: 0, top: 0, right: screenWidth(), bottom: document.documentElement.scrollHeight };
    let holds = false;
    for (let up = node.parentElement; up && up !== document.body && up !== document.documentElement; up = up.parentElement) {
      const css = getComputedStyle(up);
      holds ||= css.position !== 'static' || css.transform !== 'none';
      if (!holds || (css.overflowX === 'visible' && css.overflowY === 'visible')) continue;
      const box = pageBox(up);
      room.left = Math.max(room.left, box.left);
      room.top = Math.max(room.top, box.top);
      room.right = Math.min(room.right, box.left + box.width);
      room.bottom = Math.min(room.bottom, box.top + box.height);
    }
    const within = (value, from, to) => Math.max(from, Math.min(value, to));
    return (x, y) => ({ x: within(x, room.left, room.right - w), y: within(y, room.top, room.bottom - h) });
  };
  const pageBox = node => {
    const { left, top, width, height } = node.getBoundingClientRect();
    return { left: left + scrollX, top: top + scrollY, width, height };
  };
  /** Put down over the page, and held there until Soty has written it into the sizes. */
  let held = null;
  const unhold = () => {
    held?.style.removeProperty('translate');
    held = null;
  };
  /** Its point in the flow and its place now, both on the page. */
  const lift = node => {
    unhold();
    const box = pageBox(node);
    node.style.setProperty('translate', 'none', 'important');
    const base = pageBox(node);
    node.style.removeProperty('translate');
    return { node, box, base, within: roomFor(node, box.width, box.height) };
  };
  const floatTo = (x, y) => {
    const { node, base, within } = carry.free;
    const at = (carry.free.at = within(x, y));
    node.style.setProperty('translate', at.x - base.left + 'px ' + (at.y - base.top) + 'px', 'important');
  };
  const tellFree = (id, { box, base, at }) =>
    send({ type: 'free', id, x: ((at.x - base.left) / box.width) * 100, y: at.y - base.top });
  /** Asked for by its button: how far from its point in the flow it has to be to stay as it is. */
  const floatNow = (id, css) => {
    const node = find('data-soty-media', id);
    if (!node) return;
    const before = sizes.textContent;
    const was = pageBox(node);
    sizes.textContent = css;
    loosen(css);
    const base = pageBox(node);
    const at = roomFor(node, base.width, base.height)(was.left, was.top);
    sizes.textContent = before;
    loosen(before);
    if (base.width > 0) tellFree(id, { box: base, base, at });
  };
  const aim = () => {
    if (carry.free) {
      if (carry.keys) return;
      const { box, from } = carry.free;
      return floatTo(box.left + carry.x + scrollX - from.x, box.top + carry.y + scrollY - from.y);
    }
    if (carry.keys) return drawLine();
    ghost.style.transform = 'translate(' + (carry.x + 14) + 'px,' + (carry.y + 14) + 'px)';
    setSpot(under(carry.unit, carry.id, carry.x, carry.y));
  };
  /** The page may move under the line by itself, and no event says so: a menu folds, a banner opens. */
  const follow = () => {
    const { place, to, id } = carry;
    const now = place && lineAt(to, id);
    if (now && ['x', 'y', 'w', 'h'].some(one => now[one] !== place[one])) aim();
  };
  const EDGE = 72;
  const creep = () => {
    if (!carry) return;
    const { y, keys } = carry;
    const was = scrollY;
    const past = keys ? 0 : y < EDGE ? y - EDGE : y > innerHeight - EDGE ? y - innerHeight + EDGE : 0;
    if (past) scrollBy({ top: Math.max(-24, Math.min(24, past / 4)), behavior: 'instant' });
    // A page that was scrolled says so, and is aimed at then.
    if (!queued && scrollY === was) follow();
    carry.timer = requestAnimationFrame(creep);
  };
  const take = (id, keys, x = 0, y = 0) => {
    const unit = movable.has(id) && unitOf(id);
    if (!unit) return false;
    flush();
    stop(true);
    getSelection()?.removeAllRanges();
    if (isFree(id)) {
      const node = find('data-soty-media', id);
      carry = { id, unit, keys, x, y, to: null, free: { ...lift(node), from: { x: x + scrollX, y: y + scrollY } } };
      document.documentElement.classList.add('soty-carrying');
      if (!keys) creep();
      send({ type: 'spot', id, to: null, near: '' });
      return true;
    }
    carry = { id, unit, keys, x, y, to: null };
    unit.setAttribute('data-soty-carried', '');
    document.documentElement.classList.add('soty-carrying');
    document.documentElement.append(line);
    line.style.opacity = '0';
    if (!keys) {
      const node = find('data-soty-media', id);
      const picture = node.currentSrc && node.localName === 'img' ? node.currentSrc : node.poster;
      ghost.style.backgroundImage = picture ? 'url("' + picture.replace(/["\\\n]/g, '\\$&') + '")' : '';
      document.documentElement.append(ghost);
    }
    setSpot(null, true);
    creep();
    return true;
  };
  /**
   * Where the line was that it was let go at: its place on the screen, whatever closes up above.
   * Beside a piece it is the middle that stands there: a paragraph made narrower grows.
   */
  let landed = null;
  const letGo = drop => {
    if (!carry) return;
    const { id, unit, to, timer, free: over } = carry;
    carry = null;
    cancelAnimationFrame(timer);
    unit.removeAttribute('data-soty-carried');
    document.documentElement.classList.remove('soty-carrying');
    line.remove();
    ghost.remove();
    if (over?.at) {
      held = over.node;
      if (drop) {
        tellFree(id, over);
        // Not taken: it does not stand there.
        setTimeout(() => { if (held === over.node && !carry) unhold(); }, 1500);
      } else unhold();
    }
    const spot = drop && to && lineAt(to, id);
    const beside = spot && spot.w < spot.h;
    landed = spot && { id, beside, y: beside ? spot.y + spot.h / 2 : spot.y + 2 };
    if (drop && to) send({ type: 'move', id, to });
    send({ type: 'spot', id: null, to: null, near: '' });
  };

  /** The places one after another down the page: what ends here comes before what begins next. */
  const stopsFor = unit => {
    const stops = [];
    const open = [];
    const close = one => {
      const next = nextTo(one.node, 'nextSibling');
      const told = next?.nodeType === 1 && sidesAt.get(Number(next.getAttribute('data-soty-at') ?? -1))?.includes('before');
      if (one.sides.includes('after') && !told) stops.push({ ...one, side: 'after' });
    };
    for (const one of targets(unit)) {
      while (open.length && !open[open.length - 1].node.contains(one.node)) close(open.pop());
      if (one.sides.includes('before')) stops.push({ ...one, side: 'before' });
      open.push(one);
    }
    while (open.length) close(open.pop());
    return stops;
  };
  const NUDGE = 8;
  const step = (id, key) => {
    if (key === 'cancel') return letGo(false);
    if (key === 'drop') return letGo(true);
    if (!carry && !take(id, true)) return;
    if (carry.free) {
      const { box, at = { x: box.left, y: box.top }, node } = carry.free;
      const [x, y] = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] }[key];
      floatTo(at.x + x * NUDGE, at.y + y * NUDGE);
      const seen = node.getBoundingClientRect();
      if (seen.top < 0 || seen.bottom > innerHeight) scrollBy({ top: y * NUDGE, behavior: 'instant' });
      return;
    }
    const { unit, to } = carry;
    const stops = stopsFor(unit);
    let at = to ? stops.findIndex(one => one.at === to.at && (one.side === to.side || /left|right/.test(to.side))) : -1;
    // Not on its way yet: from where it stands.
    const passed = stops.filter(({ node, side }) => {
      const where = node.compareDocumentPosition(unit);
      return where & 4 && !(side === 'after' && where & 16);
    }).length;
    let next = null;
    if (key === 'up' || key === 'down') {
      at = at < 0 ? (key === 'down' ? passed : passed - 1) : at + (key === 'down' ? 1 : -1);
      next = stops[at] && { at: stops[at].at, side: stops[at].side };
    } else {
      const here = at < 0 ? [stops[passed], stops[passed - 1]].find(one => one && sidesAt.get(one.at)?.includes(key)) : stops[at];
      const back = to && /left|right/.test(to.side) && to.side !== key;
      if (here && back) next = { at: here.at, side: here.side };
      else if (here && sidesAt.get(here.at)?.includes(key)) next = { at: here.at, side: key };
    }
    if (!next) return;
    setSpot(next);
    const box = line.getBoundingClientRect();
    if (box.top < EDGE || box.bottom > innerHeight - EDGE)
      scrollBy({ top: box.top + box.height / 2 - innerHeight / 2, behavior: calm() ? 'instant' : 'smooth' });
  };

  /** The place across the page that is nearest to the middle of what is seen. */
  const middleOf = () => {
    let found = null;
    let least = Infinity;
    for (const { node, at, sides, box } of targets(null)) {
      if (node.hasAttribute('data-soty-put') || node.parentElement?.closest('[data-soty-id]')) continue;
      for (const side of ['before', 'after']) {
        if (!sides.includes(side)) continue;
        const y = side === 'before' ? box.top : box.bottom;
        const away = Math.abs(y - innerHeight / 2) + Math.max(0, 1 - box.width / innerWidth) * 200;
        if (away >= least) continue;
        least = away;
        found = { at, side };
      }
    }
    return found;
  };

  const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  /** Everything in sight travels to where the change puts it. */
  const travel = work => {
    const before = new Map();
    if (!calm())
      for (const node of document.querySelectorAll('[data-soty-at],[data-soty-put],[data-soty-media]')) {
        const box = node.getBoundingClientRect();
        if (box.width > 0 && box.bottom > -innerHeight && box.top < 2 * innerHeight) before.set(node, box);
      }
    work();
    travels = performance.now() + 260;
    const gone = [];
    for (const [node, was] of before) {
      if (gone.length > 80) break;
      if (!node.isConnected || gone.some(one => one.node.contains(node))) continue;
      const box = node.getBoundingClientRect();
      const [x, y] = [was.left - box.left, was.top - box.top];
      if (Math.abs(x) < 1 && Math.abs(y) < 1) continue;
      const { transform } = getComputedStyle(node);
      gone.push({ node, rest: new DOMMatrixReadOnly(transform).m42 });
      const rest = transform === 'none' ? '' : ' ' + transform;
      const run = node.animate(
        [{ transform: 'translate(' + x + 'px,' + y + 'px)' + rest }, { transform: transform }],
        { duration: 220, easing: 'cubic-bezier(.22,1,.36,1)' }
      );
      // These say nothing to the page when they end, and the buttons would stay where they were.
      run.finished.then(queue, queue);
    }
    going = gone;
  };
  /** Its own marks stay in the words it is taken from: they are read and written by them. */
  const leave = unit => {
    const root = unit.closest('[data-soty-id]');
    const marks = root && nodesOf(root.getAttribute('data-soty-id'))?.marks;
    const hollow = node => {
      const n = node.getAttribute('data-soty-m');
      const inner = [...node.children].flatMap(hollow);
      if (n === null) return inner;
      const left = document.createElement('soty-gone');
      left.setAttribute('data-soty-m', n);
      if (node.hasAttribute('data-soty-atom')) {
        left.setAttribute('data-soty-atom', '');
        left.style.setProperty('display', 'none', 'important');
      } else left.style.display = 'contents';
      left.append(...inner);
      marks?.set(n, left);
      node.removeAttribute('data-soty-m');
      node.removeAttribute('data-soty-atom');
      return [left];
    };
    unit.replaceWith(...(unit.localName === 'media-put' ? [] : hollow(unit)));
    for (const node of [unit, ...unit.querySelectorAll('[data-soty-at]')]) node.removeAttribute('data-soty-at');
  };
  const place = (id, to) => {
    const unit = unitOf(id);
    const last = queueAt(to, id).pop();
    const by = find('data-soty-at', to.at);
    placed.delete(id);
    placed.set(id, to);
    if (!unit || (!by && !last) || (by && unit.contains(by))) return;
    const row = unit.parentElement;
    leave(unit);
    let put = unit;
    if (unit.localName !== 'media-put') {
      put = document.createElement('media-put');
      put.className = 'media-put-' + id.replace(/^m/, '');
      put.setAttribute('data-soty-put', id);
      put.append(unit);
    }
    // Nothing is beside it any more.
    if (row?.localName === 'media-row' && row.children.length === 1) row.replaceWith(...row.childNodes);
    if (!by) last.after(put);
    else {
      const held = by.parentElement;
      let seat = held?.localName === 'media-put' && !held.hasAttribute('data-soty-put') ? held : by;
      let beam = seat.parentElement?.localName === 'media-row' ? seat.parentElement : null;
      if (!beam && (to.side === 'left' || to.side === 'right')) {
        beam = document.createElement('media-row');
        seat.replaceWith(beam);
        if (/^(?:a|picture|img|video|iframe)$/.test(seat.localName)) {
          const own = document.createElement('media-put');
          own.append(seat);
          seat = own;
        }
        beam.append(seat);
      }
      if (to.side === 'left') seat.before(put);
      else if (to.side === 'right') beam.append(put);
      else if (to.side === 'before') (beam || seat).before(put);
      else (last || beam || seat).after(put);
    }
    for (const video of put.querySelectorAll('video')) wake(video);
  };

  const stop = keep => {
    const root = editing;
    if (!root) return;
    editing = null;
    root.removeAttribute('contenteditable');
    const id = root.getAttribute('data-soty-id');
    const text = read(root);
    if (keep && text.length <= ${LANDING_MAX_BLOCK_CHARS}) send({ type: 'edit', blockId: id, text });
    // Nothing is taken, but the page still has to know that the typing is over.
    else send({ type: 'focus', blockId: null, mediaId: null });
    draw(id);
    queue();
  };

  // Capture phase, first script of the page: links, buttons and the landing's handlers stay quiet.
  const target = event => (event.target instanceof Element ? event.target : null);
  /** The page may let a press through its picture, to the link around it: here it is the picture's. */
  const pictureAt = (at, x, y, which) => {
    const own = at.closest(which);
    if (own) return own;
    const through = [...at.querySelectorAll(which)].filter(node => {
      const { left, right, top, bottom } = node.getBoundingClientRect();
      return x >= left && x < right && y >= top && y < bottom &&
        getComputedStyle(node).pointerEvents === 'none' &&
        node.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) !== false;
    });
    return through.pop() || null;
  };
  addEventListener('click', event => {
    let at = target(event);
    if (!event.isTrusted || !at) return;
    if (hushed) {
      hushed = false;
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    flush();
    // A held change redraws the words: the click then lands on what stands there now.
    if (!at.isConnected) at = document.elementFromPoint(event.clientX, event.clientY);
    if (!at) return;
    const link = event.metaKey || event.ctrlKey ? linkAt(at) : null;
    if (link) {
      event.preventDefault();
      event.stopImmediatePropagation();
      stop(true);
      send({ type: 'go', linkId: link.id });
      return;
    }
    const root = at.closest('[data-soty-id]');
    if (editing && root === editing) { event.preventDefault(); event.stopImmediatePropagation(); return; }
    if (at.closest('a,area,button,[type=submit],label')) event.preventDefault();
    const picture = pictureAt(at, event.clientX, event.clientY, '[data-soty-media],[data-soty-bg]');
    if (picture && (!root || root.contains(picture))) {
      event.preventDefault();
      event.stopImmediatePropagation();
      stop(true);
      send({ type: 'focus', blockId: null, mediaId: picture.getAttribute('data-soty-media') || picture.getAttribute('data-soty-bg') });
      return;
    }
    if (!root || root.localName === 'title') { stop(true); send({ type: 'focus', blockId: null, mediaId: null }); return; }
    event.preventDefault();
    event.stopImmediatePropagation();
    stop(true);
    const id = root.getAttribute('data-soty-id');
    nodesOf(id);
    editing = root;
    root.setAttribute('contenteditable', 'true');
    root.focus({ preventScroll: true });
    const range = document.caretRangeFromPoint?.(event.clientX, event.clientY);
    if (range && root.contains(range.startContainer)) {
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    }
    send({ type: 'focus', blockId: id, mediaId: null });
  }, true);
  /** A picture is carried by itself with a mouse; under a finger it scrolls the page as before. */
  const FAR = 6;
  let press = null;
  /** The press ended a move, and is no click. */
  let hushed = false;
  /** Every press ends here, however it ended: what is carried never stays in the air. */
  const endPress = drop => {
    if (!press) return;
    press = null;
    letGo(drop);
    send({ type: 'hold', on: false });
  };
  addEventListener('pointerdown', event => {
    // The end of the last one was never told: it stands where its line was.
    endPress(true);
    hushed = false;
    if (!event.isTrusted || event.button !== 0 || event.pointerType === 'touch' || event.ctrlKey || event.metaKey) return;
    const at = target(event);
    const node = at && pictureAt(at, event.clientX, event.clientY, '[data-soty-media]');
    const id = node?.getAttribute('data-soty-media');
    if (!id || !movable.has(id)) return;
    // A carousel would turn under the hand, and wait for ever for the end of its own swipe.
    event.stopImmediatePropagation();
    press = { id, x: event.clientX, y: event.clientY, pointer: event.pointerId };
    send({ type: 'hold', on: true });
  }, true);
  addEventListener('pointermove', event => {
    if (!event.isTrusted || press?.pointer !== event.pointerId) return;
    event.stopImmediatePropagation();
    // Let go where the page could not hear it.
    if (!(event.buttons & 1)) return endPress(true);
    const { clientX: x, clientY: y } = event;
    if (!carry) {
      if (Math.hypot(x - press.x, y - press.y) < FAR) return;
      // From where it was pressed: a quick hand is far from there already.
      if (!take(press.id, false, press.x, press.y)) return endPress(false);
      hushed = true;
      try { document.documentElement.setPointerCapture(event.pointerId); } catch {}
    }
    carry.x = x;
    carry.y = y;
    aim();
  }, true);
  for (const [name, drop] of [['pointerup', true], ['pointercancel', false]])
    addEventListener(name, event => {
      if (!event.isTrusted || press?.pointer !== event.pointerId) return;
      event.stopImmediatePropagation();
      endPress(drop);
    }, true);
  // It comes after the end of a press; without one the end will not be heard any more.
  addEventListener('lostpointercapture', event => {
    if (carry && event.isTrusted && press?.pointer === event.pointerId) endPress(true);
  }, true);
  // Carried by the handle, which holds the pointer: a free one here means that it lost it.
  for (const name of ['pointermove', 'pointerup'])
    addEventListener(name, event => {
      if (carry && !carry.keys && !press && event.isTrusted && !(event.buttons & 1)) letGo(true);
    }, true);
  for (const name of ['mousedown', 'mousemove', 'mouseup'])
    addEventListener(name, event => {
      if (!event.isTrusted || (!press && !(hushed && carry))) return;
      // The words being typed keep the focus till it is known what the press is: taking it ends them.
      if (name === 'mousedown' && editing) event.preventDefault();
      event.stopImmediatePropagation();
    }, true);
  addEventListener('selectstart', event => { if (press) event.preventDefault(); }, true);
  // The browser's own carrying of a picture would look like a file brought from outside.
  addEventListener('dragstart', event => { if (movable.size) event.preventDefault(); }, true);
  addEventListener('pointerover', event => point(linkAt(target(event))), true);
  // A finger lifted from a link has not gone away from it.
  addEventListener('pointerout', event => { if (!event.relatedTarget && event.pointerType !== 'touch') point(null); }, true);
  addEventListener('focusin', event => point(linkAt(target(event))), true);
  addEventListener('focusout', () => point(null), true);
  addEventListener('submit', event => event.preventDefault(), true);
  addEventListener('focusout', event => { if (editing && event.target === editing) stop(true); }, true);
  addEventListener('keydown', event => {
    if (carry && event.isTrusted) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.key === 'Escape') { endPress(false); letGo(false); }
      return;
    }
    if (!editing || !event.isTrusted) return;
    event.stopImmediatePropagation();
    if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); stop(true); }
    if (event.key === 'Escape') { event.preventDefault(); stop(false); }
  }, true);
  addEventListener('beforeinput', event => {
    // A longer text would not be taken, so typing ends where taking does.
    const more = event.dataTransfer?.getData('text/plain') ?? event.data ?? '';
    if (editing && event.inputType.startsWith('insert') &&
        editing.textContent.length + more.length > ${LANDING_MAX_BLOCK_CHARS} &&
        getSelection().isCollapsed) {
      event.preventDefault();
      return;
    }
    if (editing && /^(?:format|insertParagraph|insertLineBreak|insertFrom)/.test(event.inputType)) {
      event.preventDefault();
      const text = event.dataTransfer?.getData('text/plain') ?? event.data;
      if (text && event.inputType.startsWith('insertFrom'))
        document.execCommand('insertText', false, text.replace(/\s+/g, ' '));
    }
  }, true);

  // The landing may rewrite itself. Put the texts back, but give up on a block it keeps fighting for.
  const tries = new Map();
  const watch = new MutationObserver(() => {
    if (applying) return;
    queue();
    for (const [id, entry] of blocks) {
      if (!shown.has(id) || editing === entry.root) continue;
      const root = entry.root.isConnected ? entry.root : null;
      if (root && root.textContent === entry.text) continue;
      const count = (tries.get(id) || 0) + 1;
      tries.set(id, count);
      if (count > 20) { shown.delete(id); continue; }
      requestAnimationFrame(() => quietly(() => draw(id)));
    }
  });
  const quietly = work => {
    applying = true;
    try { work(); } finally { watch.takeRecords(); applying = false; }
  };

  /** Another language or other marks dissolve into place. What comes next never waits for that. */
  let pending = null;
  const flush = () => {
    const work = pending;
    pending = null;
    work?.();
  };
  const dissolve = work => {
    try {
      if (document.startViewTransition && !document.hidden &&
          !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        pending = work;
        document.startViewTransition(flush).ready.catch(() => {});
        return;
      }
    } catch {}
    pending = null;
    work();
  };
  let language = null;

  const modes = ['person', 'product', 'price', 'oldPrice', 'own'];
  addEventListener('message', event => {
    const message = event.data;
    if (event.source !== host || !message || message.v !== V || message.channel !== channel) return;
    event.stopImmediatePropagation();
    flush();
    const render = () => quietly(() => {
      document.documentElement.lang = message.language;
      if (!message.places) sizes.textContent = message.css;
      unhold();
      for (const [id, pieces] of Object.entries(message.blocks)) { shown.set(id, pieces); draw(id); }
      for (const [id, change] of Object.entries(message.media)) swap(id, change);
      loosen(message.css);
      queue();
    });
    const lay = () => quietly(() => travel(() => {
      const near = standing();
      sizes.textContent = message.css;
      for (const [id, to] of Object.entries(message.places)) place(id, to);
      const put = landed && putOf(landed.id);
      if (put?.getClientRects().length) {
        const { top, height } = put.getBoundingClientRect();
        // By a line at the very foot of the window it would be out of sight: some of it is shown.
        const seen = innerHeight - Math.min(height, 48);
        const y = Math.min(landed.y - (landed.beside ? height / 2 : 0), seen);
        scrollBy({ top: top - y, behavior: 'instant' });
      } else hold(near);
      dropped = put && !isInPinned(put) ? landed.id : null;
      landed = null;
      lastY = Math.max(0, scrollY);
      tellNear();
      queue();
    }));
    if (message.type === 'render') {
      const other = language !== null && language !== message.language;
      language = message.language;
      if (other || (message.turn && !held)) dissolve(render);
      else render();
      if (message.places) lay();
    } else if (message.type === 'mode') {
      const mark = () => {
        const list = document.documentElement.classList;
        list.toggle('soty-outline', Boolean(message.outline));
        for (const mode of modes) list.toggle('soty-hl-' + mode, message.highlight.includes(mode));
      };
      if (language === null) mark();
      else dissolve(mark);
    } else if (message.type === 'scrollTo') {
      const node = find('data-soty-id', message.id) || find('data-soty-media', message.id) || find('data-soty-bg', message.id);
      node?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    } else if (message.type === 'measure') measure();
    else if (message.type === 'spots') {
      sidesAt.clear();
      for (const { at, sides } of message.spots) sidesAt.set(at, sides);
      movable = new Set(message.media);
      placed = new Map(Object.entries(message.placed));
      free = message.free;
      document.documentElement.classList.toggle('soty-moves', movable.size > 0);
    } else if (message.type === 'drag') {
      if (message.phase !== 'move') return letGo(message.phase === 'drop');
      if (carry && carry.id !== message.id) letGo(false);
      if (!carry && !take(message.id, false, message.x, message.y)) return;
      carry.x = message.x;
      carry.y = message.y;
      aim();
    } else if (message.type === 'step') step(message.id, message.key);
    else if (message.type === 'free') quietly(() => floatNow(message.id, message.css));
    else if (message.type === 'middle') send({ type: 'middle', to: middleOf() });
    else if (message.type === 'scroll') settleAt(message.y, message.near);
  }, true);

  const start = () => {
    document.head.append(style, sizes);
    readBackgrounds();
    addEventListener('scroll', queue, { capture: true, passive: true });
    addEventListener('resize', queue);
    // The load of a picture never reaches the window.
    document.addEventListener('load', queue, true);
    document.addEventListener('loadedmetadata', queue, true);
    addEventListener('load', queue);
    // A page's own transition brings a picture to its new size long after the rule is there.
    for (const end of ['transitionend', 'transitioncancel', 'animationend']) document.addEventListener(end, queue, true);
    new ResizeObserver(queue).observe(document.documentElement);
    watch.observe(document.body, { childList: true, subtree: true, characterData: true });
    send({ type: 'ready' });
    queue();
  };
  if (document.readyState === 'loading') addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
`;
