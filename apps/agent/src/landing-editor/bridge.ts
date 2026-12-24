import {
  LANDING_BRIDGE_VERSION,
  LANDING_MAX_BLOCK_CHARS,
  LANDING_MAX_RECTS,
  LANDING_SIZE_MARGINS,
  LANDING_SIZE_RULES
} from '@video-compressor/shared';
import { PLAYER, PLAYER_STYLE } from './css.js';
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
    '.soty-outline [data-soty-media]{outline:1px dashed rgb(120 120 130 / .55);outline-offset:3px}',
    '[data-soty-id]:hover{cursor:text}',
    '[data-soty-id][contenteditable]{outline:2px solid rgb(99 102 241)!important;outline-offset:3px}',
    'soty-hit{display:inline;border-radius:3px;box-decoration-break:clone;-webkit-box-decoration-break:clone}',
    '.soty-hl-person soty-hit[data-h=person]{background:rgb(168 85 247 / .3)}',
    '.soty-hl-product soty-hit[data-h=product]{background:rgb(20 184 166 / .3)}',
    '.soty-hl-price soty-hit[data-h=price],.soty-hl-oldPrice soty-hit[data-h=oldPrice]{background:rgb(234 179 8 / .35)}',
    '.soty-hl-own soty-hit[data-h=own]{background:rgb(236 72 153 / .3)}',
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
  const KEEP = ['src', 'srcset', 'poster', 'style', 'controls', 'loop', 'autoplay', 'muted', ...LAZY];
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
    if (node.localName === 'iframe' || node.hasAttribute('data-soty-stand')) {
      swapEmbed(id, node, change);
      return;
    }
    remember(node);
    restore(node);
    const sources = node.localName === 'img'
      ? node.closest('picture')?.querySelectorAll('source') ?? []
      : node.querySelectorAll('source');
    for (const source of sources) {
      remember(source);
      restore(source);
      if (change) for (const name of ['src', 'srcset', ...LAZY]) source.removeAttribute(name);
    }
    if (change) {
      for (const name of ['srcset', ...LAZY]) node.removeAttribute(name);
      node.setAttribute('src', change.url);
      if (node.localName === 'video') {
        if (change.poster) node.setAttribute('poster', change.poster);
        else node.removeAttribute('poster');
      }
    }
    if (node.localName === 'video') node.load();
  };

  const players = new Map();
  const swapEmbed = (id, node, change) => {
    if (node.localName === 'iframe') players.set(id, node);
    let next = players.get(id);
    if (change) {
      next = document.createElement('video');
      next.controls = true;
      next.playsInline = true;
      next.src = change.url;
      if (change.poster) next.poster = change.poster;
      const player = players.get(id);
      for (const name of ['id', 'width', 'height'])
        if (player.hasAttribute(name)) next.setAttribute(name, player.getAttribute(name));
      if (!player.hasAttribute('width')) next.setAttribute('width', '300');
      next.className = (player.className + ' ${PLAYER}').trim();
      next.style.cssText = (player.getAttribute('style') || '') + ';${PLAYER_STYLE}';
      next.setAttribute('data-soty-media', id);
      next.setAttribute('data-soty-stand', '');
    }
    if (next && next !== node) node.replaceWith(next);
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
  addEventListener('click', event => {
    let at = target(event);
    if (!event.isTrusted || !at) return;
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
    const picture = at.closest('[data-soty-media],[data-soty-bg]');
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
  addEventListener('pointerover', event => point(linkAt(target(event))), true);
  // A finger lifted from a link has not gone away from it.
  addEventListener('pointerout', event => { if (!event.relatedTarget && event.pointerType !== 'touch') point(null); }, true);
  addEventListener('focusin', event => point(linkAt(target(event))), true);
  addEventListener('focusout', () => point(null), true);
  addEventListener('submit', event => event.preventDefault(), true);
  addEventListener('focusout', event => { if (editing && event.target === editing) stop(true); }, true);
  addEventListener('keydown', event => {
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
      sizes.textContent = message.css;
      for (const [id, pieces] of Object.entries(message.blocks)) { shown.set(id, pieces); draw(id); }
      for (const [id, change] of Object.entries(message.media)) swap(id, change);
      loosen(message.css);
      queue();
    });
    if (message.type === 'render') {
      const other = language !== null && language !== message.language;
      language = message.language;
      if (other) dissolve(render);
      else render();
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
  }, true);

  const start = () => {
    document.head.append(style, sizes);
    readBackgrounds();
    addEventListener('scroll', queue, { capture: true, passive: true });
    addEventListener('resize', queue);
    // The load of a picture never reaches the window.
    document.addEventListener('load', queue, true);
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
