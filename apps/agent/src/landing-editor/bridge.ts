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
  /** The part of the screen where nothing cuts the picture. */
  const bandOf = node => {
    const band = { left: -scrollX, right: screenWidth() - scrollX, top: -Infinity, bottom: Infinity };
    const absolute = getComputedStyle(node).position;
    for (let up = node.parentElement; up && up !== document.body && up !== document.documentElement; up = up.parentElement) {
      const css = getComputedStyle(up);
      if (css.display === 'inline' || css.display === 'contents') continue;
      // A picture hung on something further up is not cut by what lies between.
      if (absolute === 'absolute' && css.position === 'static' && css.transform === 'none') continue;
      const box = up.getBoundingClientRect();
      const all = /paint|strict|content/.test(css.contain) || css.clipPath !== 'none';
      if (all || css.overflowX !== 'visible') {
        band.left = Math.max(band.left, box.left + up.clientLeft);
        band.right = Math.min(band.right, box.right - parseFloat(css.borderRightWidth));
      }
      if (all || css.overflowY !== 'visible') {
        band.top = Math.max(band.top, box.top + up.clientTop);
        band.bottom = Math.min(band.bottom, box.bottom - parseFloat(css.borderBottomWidth));
      }
    }
    return band;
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
  const roomOf = (node, w, h, box, until) => {
    const style = node.getAttribute('style');
    const drawn = w > 0 ? box.width / w : 1;
    const band = bandOf(node);
    const middle = one => one.left + one.width / 2;
    const near = (one, other) => Math.abs(one - other) < 1.5;
    let a = 0;
    const sides = sidesOf(node, box);
    const even = !sides || Math.abs(sides.left - sides.right) <= 2;
    // One that fills its place alone in it keeps the place: a slide stays the size of a slide.
    const fills = !sides || !sides.first;
    if (getComputedStyle(node).float === 'none' && (fills || !inCompany(node, box))) {
      const small = tryOn(node, style, w / 2, h / 2, 0);
      if (near(middle(small), middle(box))) a = 1;
      else if (even) a = 1;
      else if (near(small.right, box.right)) a = 2;
      if (a) {
        const now = tryOn(node, style, w / 2, h / 2, a);
        if (!(a === 1 ? near(middle(now), middle(box)) : near(now.right, box.right))) a = 0;
      }
    }
    const left = box.left - band.left;
    const right = band.right - box.right;
    const free = a === 1 ? 2 * Math.min(left, right) : left + right;
    const most = Math.min(3 * w, w + Math.max(0, free) / drawn);
    let good = w;
    if (most > w * 1.01) {
      node.setAttribute('style', style || '');
      const others = [];
      for (let inner = node; inner.parentElement && inner !== document.body; inner = inner.parentElement)
        for (const other of inner.parentElement.children) {
          if (other === inner || others.length > 300) continue;
          const one = other.getBoundingClientRect();
          if (one.width > 1 && one.height > 1 && !covers(one, box)) others.push([other, one, beside(one, box)]);
        }
      const page = document.documentElement.scrollWidth;
      const fits = width => {
        const now = tryOn(node, style, width, h * width / w, a);
        if (Math.abs(now.width - width * drawn) > 1) return false;
        if (now.left < Math.min(band.left, box.left) - 1 || now.right > Math.max(band.right, box.right) + 1) return false;
        const cut = bandOf(node);
        if (now.top < cut.top - 1 && box.top >= band.top - 1) return false;
        if (now.bottom > cut.bottom + 1 && now.bottom - cut.bottom > box.bottom - band.bottom + 1) return false;
        if (a === 1 && !near(middle(now), middle(box))) return false;
        if (document.documentElement.scrollWidth > page + 1) return false;
        return others.every(([other, was, next]) => {
          const one = other.getBoundingClientRect();
          return !covers(one, now) &&
            (!next || (one.width >= was.width * .6 && one.right <= Math.max(band.right, was.right) + 1 && one.left >= Math.min(band.left, was.left) - 1));
        });
      };
      if (performance.now() > until || fits(most)) good = most;
      else {
        let bad = most;
        while (bad - good > w * .01) {
          const next = (good + bad) / 2;
          if (fits(next)) good = next;
          else bad = next;
        }
      }
    }
    if (style === null) node.removeAttribute('style');
    else node.setAttribute('style', style);
    return { m: Math.floor(good * 10) / 10, a };
  };

  /** On a page of hundreds of pictures the last ones are told their room without trying it on. */
  const TRY_MS = 1500;
  const BREATH_MS = 12;
  const measure = async () => {
    await (fetched ||= fetchAll());
    const css = sizes.textContent;
    // A page's own transition would keep every size at what it was before.
    sizes.textContent = '[data-soty-media]{transition:none!important}';
    const until = performance.now() + TRY_MS;
    const known = new Set();
    const boxes = [];
    let breath = performance.now();
    for (const node of document.querySelectorAll('[data-soty-media]')) {
      const id = node.getAttribute('data-soty-media');
      const box = node.getBoundingClientRect();
      const w = ownWidth(node, box);
      const h = box.width > 0 ? box.height * w / box.width : 0;
      const one = { id, w, h, x: box.x + scrollX + box.width / 2 };
      if (w > 1 && h > 1 && !known.has(id)) {
        known.add(id);
        Object.assign(one, roomOf(node, w, h, box, until));
      }
      boxes.push(one);
      if (performance.now() - breath < BREATH_MS) continue;
      await new Promise(resolve => setTimeout(resolve));
      breath = performance.now();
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
