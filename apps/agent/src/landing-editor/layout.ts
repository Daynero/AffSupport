import { parse } from 'parse5';
import type { LandingEditState, LandingSide, LandingSpot } from '@video-compressor/shared';
import type { ParsedPage } from './parse.js';
import {
  applyEdits,
  ATOMS,
  attribute,
  CLOSED,
  endTag,
  INLINE,
  isBlank,
  isComment,
  isElement,
  isText,
  spanOf,
  startTag,
  type ChildNode,
  type Document,
  type Element,
  type ParentNode,
  type Span,
  type TextEdit
} from './tree.js';

/**
 * Pictures and videos moved, added and taken away: where on a page they may stand, and what that
 * changes in its HTML. The frame and the exported page are laid out by the same words here.
 */

/** What moves as one: a picture with its `<picture>` and with the link or the frame around it. */
export interface MediaUnit extends Span {
  /** The tags of its own link: they stay behind when it goes inside another link. */
  link: readonly [Span, Span] | null;
}

/** A piece of the page something can stand beside. */
export interface PlaceSpot {
  at: number;
  end: number;
  sides: LandingSide[];
  tag: Span;
  /** The media it is, when it is one. */
  media: string | null;
  inLink: boolean;
}

/** An element with nothing in it but media; `end` is where its end tag starts. */
interface Wrapper {
  tag: Span;
  end: number;
  classes: string[];
  units: string[];
}

export interface PagePlaces {
  units: ReadonlyMap<string, MediaUnit>;
  spots: ReadonlyMap<number, PlaceSpot>;
  wrappers: readonly Wrapper[];
  /** Media among the words of a text. */
  inline: ReadonlySet<string>;
  /** Where the last thing of the page can go; null when nothing stays there. */
  tail: number | null;
}

const words = (text: string) => new Set(text.split(' '));
/** Only elements of their own kind may stand directly in these. */
const STRICT = words('ul ol dl table thead tbody tfoot tr colgroup map');
/** Something put inside these is lost, breaks them, or goes with a click on them. */
const SHUT = new Set([...CLOSED, ...ATOMS, 'button', 'label', 'select', 'dialog']);
const UNSEEN = words('script style noscript template link meta source base title');
const VOID = words('area base br col embed hr img input link meta source track wbr');
/** Hidden without its picture, one of these would take a border or a cell of the page along. */
const FIRM = words('body main section article header footer aside nav form td th fieldset');
/** What stands directly in these is a slide, and their scripts count them. */
const SLIDER =
  /(?:^|\s)(?:swiper-wrapper|slick-\S+|owl-(?:carousel|stage)|splide__list|glide__slides|keen-slider|flickity\S*)(?=\s|$)|(?:^|[\s_-])(?:slider|carousel|slides|carousel-inner)(?=\s|$)/iu;

const classesOf = (element: Element) =>
  (attribute(element, 'class') ?? '').split(/\s+/u).filter(Boolean);
const isSlider = (node: ParentNode | null) =>
  node !== null && isElement(node) && SLIDER.test(attribute(node, 'class') ?? '');
const inside = (inner: Span, outer: Span) => inner.start >= outer.start && inner.end <= outer.end;

/** The picture with everything around it that holds nothing else. */
function unitOf(element: Element, copied: ReadonlySet<number>): Element {
  let unit = element;
  const { parentNode } = element;
  if (parentNode && isElement(parentNode) && parentNode.tagName === 'picture' && endTag(parentNode))
    unit = parentNode;
  for (;;) {
    const up = unit.parentNode;
    if (!up || !isElement(up) || !INLINE.has(up.tagName) || up.tagName === 'label') return unit;
    const tag = startTag(up);
    if (!tag || !endTag(up) || copied.has(tag.start)) return unit;
    if (!up.childNodes.every(node => node === unit || isBlank(node) || isComment(node)))
      return unit;
    unit = up;
  }
}

export function readPlaces(
  html: string,
  document: Document,
  media: readonly { id: string; tag: Span }[],
  texts: readonly Span[],
  copied: ReadonlySet<number>
): PagePlaces {
  const byTag = new Map(media.map(({ id, tag }) => [tag.start, id]));
  const units = new Map<string, MediaUnit>();
  const owners = new Map<Element, string>();
  const findUnits = (parent: ParentNode, link: Element | null) => {
    for (const element of parent.childNodes) {
      if (!isElement(element)) continue;
      const id = byTag.get(startTag(element)?.start ?? -1);
      // A video nobody closed holds the rest of the page.
      if (id && !units.has(id) && (element.tagName === 'img' || endTag(element))) {
        const unit = unitOf(element, copied);
        const span = spanOf(unit)!;
        const open = link && spanOf(link)!.start >= span.start ? startTag(link) : null;
        units.set(id, { ...span, link: open ? [open, endTag(link!)!] : null });
        owners.set(unit, id);
      }
      findUnits(element, element.tagName === 'a' ? element : link);
    }
  };
  findUnits(document, null);

  const inline = new Set(
    [...units].filter(([, unit]) => texts.some(text => inside(unit, text))).map(([id]) => id)
  );
  const wrappers: Wrapper[] = [];
  /** The media in it, or null when it has anything else. */
  const holds = (element: Element): string[] | null => {
    const found: string[] = [];
    let only = true;
    for (const node of element.childNodes) {
      if (isBlank(node) || isComment(node)) continue;
      const id = isElement(node) ? owners.get(node) : undefined;
      if (id) found.push(id);
      else if (isElement(node) && !UNSEEN.has(node.tagName)) {
        const more = SHUT.has(node.tagName) ? null : holds(node);
        if (more) found.push(...more);
        else only = false;
      } else if (isText(node)) only = false;
    }
    if (!only || !found.length) return null;
    const tag = startTag(element);
    const close = endTag(element);
    const named = element.attrs.some(({ name }) => /^(?:id|name|style|data-.*)$/u.test(name));
    if (tag && close && !named && !FIRM.has(element.tagName) && !copied.has(tag.start))
      if (!isSlider(element) && !isSlider(element.parentNode))
        wrappers.push({ tag, end: close.start, classes: classesOf(element), units: found });
    return found;
  };

  const spots: { spot: PlaceSpot; element: Element }[] = [];
  /** Blocks stand one after another, and so do the elements asked about. */
  let next = 0;
  const inText = (span: Span) => {
    while (next < texts.length && texts[next]!.end <= span.start) next += 1;
    return next < texts.length && inside(span, texts[next]!);
  };
  const findSpots = (parent: Element, inLink: boolean) => {
    const open = !STRICT.has(parent.tagName) && !isSlider(parent);
    const seen = parent.childNodes.filter(
      node => !isBlank(node) && !isComment(node) && !(isElement(node) && UNSEEN.has(node.tagName))
    );
    for (const [index, element] of seen.entries()) {
      const span = spanOf(element);
      if (!isElement(element)) continue;
      // A `<tbody>` nobody wrote has no place in the file, and what is in it has.
      if (!span) {
        findSpots(element, inLink);
        continue;
      }
      if (inText(span)) continue;
      const tag = startTag(element);
      const own = owners.get(element) ?? null;
      // One inside another at the same place: the outer one speaks for both.
      const twin =
        !own &&
        seen.length === 1 &&
        INLINE.has(element.tagName) &&
        spots.at(-1)?.element === parent;
      if (open && tag && (own || endTag(element)) && !twin && !copied.has(tag.start)) {
        const before = seen[index - 1];
        const closed =
          !before || !isElement(before) || VOID.has(before.tagName) || Boolean(endTag(before));
        spots.push({
          element,
          spot: {
            at: tag.start,
            end: span.end,
            sides: closed ? ['before', 'after', 'left', 'right'] : ['after'],
            tag,
            media: own,
            inLink
          }
        });
      }
      if (!own && !SHUT.has(element.tagName)) findSpots(element, inLink || element.tagName === 'a');
    }
  };
  let tail: number | null = null;
  const page = document.childNodes.find(node => node.nodeName === 'html') as Element | undefined;
  const body = page?.childNodes.find(node => node.nodeName === 'body') as Element | undefined;
  if (page && body) {
    holds(body);
    findSpots(body, false);
    const end = endTag(body) ?? endTag(page);
    tail = trySpots(html, document, body, spots, end?.start ?? html.length);
  }
  return {
    units,
    wrappers,
    inline,
    tail,
    spots: new Map(spots.filter(one => one.spot.sides.length).map(({ spot }) => [spot.at, spot]))
  };
}

/** As the page tells of them to Soty. */
export const landingSpots = (page: string, { spots }: PagePlaces): LandingSpot[] =>
  [...spots.values()].map(({ at, sides }) => ({ page, at, sides }));

const MARK = 'data-soty-try';
const mark = (name: string) => `<media-put ${MARK}="${name}"></media-put>`;
/** Rounds of reading the page again; a page as broken as that is left with what is certain. */
const MAX_ROUNDS = 12;
const PATIENT_ROUNDS = 8;

interface Tried {
  /** The first element whose own content is not the same now. */
  moved: ParentNode | null;
  /** The spots after that: nothing is known of them yet. */
  unseen: number[];
  /** Index of a spot → the parts that did not land beside it. */
  bad: Map<number, ReadonlySet<'before' | 'row' | 'after'>>;
  tail: boolean;
}

/**
 * Leaves the spots their true sides: an end tag nobody wrote, or a `<b>` left open, puts what comes
 * next somewhere else than it seems. So something empty is put everywhere at once and the page read
 * again, as the browser will read it. Gives back where the last thing of the page may go.
 */
function trySpots(
  html: string,
  document: Document,
  body: Element,
  spots: { spot: PlaceSpot; element: Element }[],
  end: number
): number | null {
  let tail: number | null = end;
  const drop = (index: number, parts: ReadonlySet<string>) => {
    const { spot } = spots[index]!;
    spot.sides = spot.sides.filter(
      side => !parts.has(side === 'left' || side === 'right' ? 'row' : side)
    );
  };
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    const { moved, bad, unseen, tail: held } = tryOnce(html, document, body, spots, tail);
    if (!moved && !bad.size && held) return tail;
    if (!held) tail = null;
    // One wrong place may have spoiled every one after it: those get another try without it.
    const [first] = bad;
    if (moved && first && round < PATIENT_ROUNDS) drop(...first);
    else for (const [index, parts] of bad) drop(index, parts);
    if (!moved || first) continue;
    // All the pieces are found, and something is there after them.
    if (!unseen.length && tail !== null) {
      tail = null;
      continue;
    }
    // What did it stands at the first piece not found: an empty tag that opens a lost `<b>` again.
    const all = new Set(['before', 'row', 'after']);
    const [next] = unseen;
    if (next === undefined) {
      for (const [index, { element }] of spots.entries())
        if (element.parentNode === moved) drop(index, all);
    } else if (round < PATIENT_ROUNDS)
      drop(next, spots[next]!.spot.sides.includes('before') ? new Set(['before', 'row']) : all);
    else for (const index of unseen) drop(index, all);
  }
  for (const { spot } of spots) spot.sides = [];
  return null;
}

function tryOnce(
  html: string,
  document: Document,
  body: Element,
  spots: readonly { spot: PlaceSpot; element: Element }[],
  tail: number | null
): Tried {
  const starts: TextEdit[] = [];
  const ends: TextEdit[] = [];
  const at = new Map<Element, number>();
  for (const [index, { spot, element }] of spots.entries()) {
    const has = (side: LandingSide) => spot.sides.includes(side);
    const row = has('left');
    at.set(element, index);
    const start =
      (has('before') ? mark(`before ${index}`) : '') +
      (row ? `<media-row ${MARK}="row ${index}">${mark(`left ${index}`)}` : '');
    const end =
      (row ? `${mark(`right ${index}`)}</media-row>` : '') +
      (has('after') ? mark(`after ${index}`) : '');
    starts.push({ start: spot.at, end: spot.at, text: start });
    ends.push({ start: spot.end, end: spot.end, text: end });
  }
  if (tail !== null) ends.push({ start: tail, end: tail, text: mark('tail') });
  const tried = parse(applyEdits(html.replace(/^\uFEFF/u, ' '), [...ends, ...starts]));

  const bad: Tried['bad'] = new Map();
  let moved: ParentNode | null = null;
  let held = tail === null;
  const markOf = (node: ChildNode) => (isElement(node) ? attribute(node, MARK) : null);
  /** The children without ours, and ours among them by name; one that took something in is none. */
  const flat = (parent: ParentNode): (ChildNode | string)[] =>
    parent.childNodes.flatMap(node => {
      const name = markOf(node);
      if (name === null) return isBlank(node) ? [] : [node];
      const taken = flat(node as Element);
      if (name.startsWith('row')) return [name, ...taken, `/${name}`];
      return taken.length ? taken : [name];
    });
  const same = (a: ChildNode, b: ChildNode) =>
    a.nodeName === b.nodeName &&
    (isText(a) && isText(b)
      ? a.value === b.value
      : !isElement(a) || !isElement(b) || a.attrs.length === b.attrs.length);
  const compare = (before: ParentNode, after: ParentNode) => {
    const own = before.childNodes.filter(node => !isBlank(node));
    const now = flat(after);
    if (before === body) held ||= now.includes('tail');
    let index = 0;
    for (const [place, node] of now.entries()) {
      if (typeof node === 'string') continue;
      const was = own[index];
      index += 1;
      if (!was || !same(was, node)) {
        moved ??= before;
        return;
      }
      if (!isElement(was) || !isElement(node)) continue;
      const spot = at.get(was);
      if (spot !== undefined) {
        const beside = new Set<string>();
        for (const step of [-1, 1])
          for (let i = place + step; ; i += step) {
            const one = now[i];
            if (typeof one !== 'string' || one.split(' ')[1] !== String(spot)) break;
            beside.add(one);
          }
        landed.set(spot, beside);
      }
      compare(was, node);
    }
    if (index !== own.length) moved ??= before;
  };
  const landed = new Map<number, ReadonlySet<string>>();
  compare(document, tried);
  const unseen: number[] = [];
  for (const [index, { spot }] of spots.entries()) {
    const beside = landed.get(index);
    if (!beside) {
      if (spot.sides.length) unseen.push(index);
      continue;
    }
    const parts = new Set<'before' | 'row' | 'after'>();
    if (spot.sides.includes('before') && !beside.has(`before ${index}`)) parts.add('before');
    if (spot.sides.includes('after') && !beside.has(`after ${index}`)) parts.add('after');
    const row = [`row ${index}`, `left ${index}`, `right ${index}`, `/row ${index}`];
    if (spot.sides.includes('left') && !row.every(name => beside.has(name))) parts.add('row');
    if (parts.size) bad.set(index, parts);
  }
  return { moved, bad, unseen, tail: held || moved !== null };
}

/** Who stands where on this page now. A place the page does not have leaves its media at home. */
export interface Arrangement {
  /** Media of the landing that are not where they were. */
  away: ReadonlySet<string>;
  queues: ReadonlyMap<number, Record<LandingSide, string[]>>;
  /** Added ones whose place is not on the page any more: they go last. */
  last: readonly string[];
}

export function arrange({ page, places }: ParsedPage, state: LandingEditState): Arrangement {
  const away = new Set<string>();
  const queues = new Map<number, Record<LandingSide, string[]>>();
  const last: string[] = [];
  const ends = [...places.spots].filter(([, { sides }]) => sides.includes('after'));
  /** Where a page that cannot be added to at its end takes what has lost its place. */
  const end = places.tail === null ? ends.at(-1)?.[0] : undefined;
  for (const id of new Set([...Object.keys(state.places), ...Object.keys(state.added)])) {
    const { to: asked, gone } = state.places[id] ?? {};
    const added = state.added[id];
    if (added ? added.page !== page || gone : !places.units.has(id)) continue;
    if (gone) {
      away.add(id);
      continue;
    }
    const stands = asked && places.spots.get(asked.at)?.sides.includes(asked.side);
    if (!stands && added && places.tail !== null) last.push(id);
    const to = stands
      ? asked
      : added && end !== undefined
        ? { at: end, side: 'after' as const }
        : null;
    if (!to) continue;
    if (!added) away.add(id);
    const queue = queues.get(to.at) ?? { before: [], after: [], left: [], right: [] };
    queue[to.side].push(id);
    queues.set(to.at, queue);
  }
  return { away, queues, last };
}

/** `media-put-1` for the landing's own, `media-put-n1` for an added one: both may be on a page. */
export const mediaClass = (prefix: 'media-put' | 'media-scale', id: string) =>
  `${prefix}-${id.replace(/^m/u, '')}`;

/**
 * Tags of our own: a `<div>` would end the paragraph it is put in, and the landing's rules for
 * `div` would find it.
 */
export const LAYOUT_CSS =
  'media-put{display:block}' +
  'media-row{display:flex;align-items:center;justify-content:center;gap:16px}' +
  'media-row>media-put{flex:0 1 auto;min-width:0;max-width:50%}' +
  'media-row>:not(media-put){flex:1 1 0;min-width:33%}' +
  '[data-media-empty]{display:none!important}';

export interface LayoutSources {
  state: LandingEditState;
  /** The element of an added field; null for one with nothing to show. */
  field: (id: string) => string | null;
  /** Classes that draw a background picture: such an element is not empty without its media. */
  painted: ReadonlySet<string>;
  /** The frame's copy: texts keep their marks for the media that left them, out of sight. */
  frame?: boolean;
}

/**
 * `inner` are the changes inside tags. Three lists that never mix, or a picture beside the one that
 * is moved would be written twice: what changes in a moved piece goes with it, the piece is cut out,
 * and everything put at one point of the file is one insertion there.
 */
export function layoutEdits(
  parsed: ParsedPage,
  inner: readonly TextEdit[],
  { state, field, painted, frame }: LayoutSources
): { inner: readonly TextEdit[]; puts: TextEdit[] } {
  const { html, places, blocks, headEnd } = parsed;
  const { away, queues, last } = arrange(parsed, state);
  if (!away.size && !queues.size && !last.length) return { inner, puts: [] };

  const units = [...away].map(id => places.units.get(id)!);
  /** Text added at the very edge of a piece is not a part of it. */
  const within = (edit: TextEdit, unit: Span) =>
    edit.start === edit.end ? edit.start > unit.start && edit.end < unit.end : inside(edit, unit);
  const rest = inner.filter(edit => !units.some(unit => within(edit, unit)));

  const put = (id: string, inLink: boolean): string => {
    const unit = state.added[id] ? undefined : places.units.get(id)!;
    const cut = (inLink && unit?.link) || [];
    const markup = unit
      ? applyEdits(
          html,
          [...cut.map(tag => ({ ...tag, text: '' })), ...inner.filter(edit => within(edit, unit))],
          unit
        )
      : field(id);
    if (markup === null) return '';
    const name = frame ? ` data-soty-put="${id}"` : '';
    return `<media-put class="${mediaClass('media-put', id)}"${name}>${markup}</media-put>`;
  };
  const starts = new Map<number, string>();
  const ends = new Map<number, string>();
  for (const [at, queue] of queues) {
    const spot = places.spots.get(at)!;
    const [before, after, left, right] = (['before', 'after', 'left', 'right'] as const).map(side =>
      queue[side].map(id => put(id, spot.inLink)).join('')
    ) as [string, string, string, string];
    // Beside a picture that is not there itself nothing stands in a row.
    const row = Boolean(left || right) && !(spot.media && away.has(spot.media));
    const [open, close] = spot.media ? ['<media-put>', '</media-put>'] : ['', ''];
    const start = before + (row ? `<media-row>${left}${open}` : left);
    const end = (row ? `${close}${right}</media-row>` : right) + after;
    if (start) starts.set(at, start);
    if (end) ends.set(spot.end, end);
  }
  const { tail } = places;
  const added = last.map(id => put(id, false)).join('');
  if (tail !== null && added) ends.set(tail, (ends.get(tail) ?? '') + added);
  const puts = [...new Set([...ends.keys(), ...starts.keys()])].map(at => ({
    start: at,
    end: at,
    text: (ends.get(at) ?? '') + (starts.get(at) ?? '')
  }));

  const cuts = units.flatMap((unit): TextEdit[] => {
    const block = blocks.find(one => !one.attribute && inside(unit, one.span));
    if (!block) return [{ start: unit.start, end: unit.end, text: '' }];
    // Mark by mark: words a person typed inside the picture's own link stay in the text.
    return [...block.places].flatMap(([n, { open, close }]) => {
      if (!inside(open, unit)) return [];
      const name = `soty-gone data-soty-m="${n}"`;
      const [first, second] = !frame
        ? ['', '']
        : close
          ? [`<${name} style="display:contents">`, '</soty-gone>']
          : [`<${name} data-soty-atom style="display:none!important"></soty-gone>`, ''];
      return [{ ...open, text: first! }, ...(close ? [{ ...close, text: second! }] : [])];
    });
  });
  const emptied = places.wrappers
    .filter(
      ({ tag, end, classes, units: held }) =>
        held.every(id => away.has(id)) &&
        !classes.some(name => painted.has(name)) &&
        !puts.some(({ start }) => start >= tag.end && start <= end)
    )
    .map(({ tag }) => ({ start: tag.end - 1, end: tag.end, text: ' data-media-empty>' }));
  const style = { start: headEnd, end: headEnd, text: `<style>${LAYOUT_CSS}</style>` };
  return {
    inner: [...rest, ...cuts, ...emptied, ...(puts.length || emptied.length ? [style] : [])],
    puts
  };
}
