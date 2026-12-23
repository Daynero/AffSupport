import { parse, type DefaultTreeAdapterTypes } from 'parse5';
import {
  blockChanged,
  blockLanguage,
  blockNodes,
  escapeLandingHtml,
  escapeLandingText,
  LANDING_MAX_BLOCK_CHARS,
  LANDING_MAX_BLOCKS,
  LANDING_MAX_MEDIA,
  templateHtml,
  templateText,
  type LandingBlock,
  type LandingMark,
  type LandingMedia,
  type LandingEditState
} from '@video-compressor/shared';

/**
 * Reads a landing's HTML into blocks of text and media, and writes changes back into the same file.
 *
 * The file is never printed again from a tree: `parse5` only says where things stand, and a change
 * replaces that piece of the text. Whatever nobody touched stays as it was, byte for byte.
 */

type Node = DefaultTreeAdapterTypes.Node;
type ChildNode = DefaultTreeAdapterTypes.ChildNode;
type Element = DefaultTreeAdapterTypes.Element;
type TextNode = DefaultTreeAdapterTypes.TextNode;

export interface Span {
  start: number;
  end: number;
}

/** A replacement of one piece of the file. */
export interface TextEdit extends Span {
  text: string;
}

interface MarkPlace {
  /** The start tag of a mark; the whole of an atom. */
  open: Span;
  /** The end tag; null for an atom. */
  close: Span | null;
}

export interface ParsedBlock extends LandingBlock {
  /** The words with their markup, without the spaces around them; an attribute's whole `a="b"`. */
  span: Span;
  places: Map<number, MarkPlace>;
  /** Comments among the words; they have no place in the text and go after it. */
  comments: Span[];
  /** The start tag of the element whose whole content the block is; null for a part of it. */
  host: Span | null;
}

export type MediaPlaceKind = 'src' | 'srcset' | 'poster' | 'type';

/** One attribute, `name="value"`. */
export interface AttributePlace {
  attribute: string;
  span: Span;
  value: string;
}

export interface MediaPlace extends AttributePlace {
  kind: MediaPlaceKind;
}

export interface ParsedMedia extends LandingMedia {
  tagName: string;
  /** The element's start tag, and the whole element for a player that a file takes the place of. */
  tag: Span;
  element: Span;
  places: MediaPlace[];
  /** `class`, `id`, `style`, `width`, `height`: what a player hands on to the video after it. */
  looks: AttributePlace[];
}

/** CSS written into the page: a `<style>`'s text or a `style="…"` attribute's whole `a="b"`. */
export interface InlineCss {
  span: Span;
  css: string;
  attribute: boolean;
}

export interface ParsedPage {
  page: string;
  html: string;
  /** `<base href>`, which every address on the page counts from. */
  base: string | null;
  blocks: ParsedBlock[];
  media: ParsedMedia[];
  css: InlineCss[];
  /** Addresses from the site's root, `/img/a.png`: they need another beginning in the frame. */
  rooted: (AttributePlace & { srcset: boolean })[];
  /** Addresses of the page's own stylesheets, as written. */
  stylesheets: string[];
  /** Where a first script or a last style of ours goes. */
  headStart: number;
  headEnd: number;
  /** `<html lang>`: its place, or where to write one; null for a page without `<html>`. */
  lang: { value: string | null; span: Span } | null;
  /** What the page says of its encoding: the attribute, and the encoding named in it. */
  charset: (AttributePlace & { label: string }) | null;
}

/** Numbers go on from page to page, so every id is one of a kind in the landing. */
export interface ParseCounters {
  blocks: number;
  media: number;
}

/** Turns an address on the page into a file of the landing, or null. */
export type ResolveAddress = (address: string, base: string | null) => string | null;

const INLINE = new Set(
  'a abbr b big cite del em font i ins label mark nobr q s small span strike strong sub sup time u'.split(
    ' '
  )
);
const ATOMS = new Set(['br', 'wbr', 'img', 'picture', 'svg', 'input']);
const CLOSED = new Set(
  'script style noscript template textarea iframe object embed video audio canvas svg math'.split(
    ' '
  )
);
const EMBED =
  /^\s*(?:https?:)?\/\/(?:www\.)?(?:youtube(?:-nocookie)?\.com|youtu\.be|player\.vimeo\.com)\//iu;
/** Where lazy pictures keep the address their script moves into `src` later. */
export const LAZY_SOURCES = ['data-src', 'data-original', 'data-lazy-src', 'data-lazy'] as const;
const LOOKS = ['class', 'id', 'style', 'width', 'height'];
/** What a landing's own engine fills in: `{{name}}`, `{% if %}`, `{offer_name}`, `${price}`. */
const MACROS = /\{\{[\s\S]*?\}\}|\{%[\s\S]*?%\}|\$?\{[A-Za-z_][\w.:-]*\}/gu;
const SPACES = /[\t\n\f\r ]+/gu;
const EDGES = /^[\t\n\f\r ]+|[\t\n\f\r ]+$/gu;

const isElement = (node: Node): node is Element => 'tagName' in node;
const isText = (node: Node): node is TextNode => node.nodeName === '#text';
const isComment = (node: Node) => node.nodeName === '#comment';

function spanOf(node: ChildNode): Span | null {
  const at = node.sourceCodeLocation;
  if (!at) return null;
  // parse5 drops the first line break of `<pre>`, and an `&lt;` right after it loses its place.
  const parent = node.parentNode;
  if (isText(node) && parent?.nodeName === 'pre' && parent.childNodes[0] === node) {
    const tag = startTag(parent as Element);
    if (tag && tag.end < at.startOffset && at.startOffset - tag.end < 40)
      return { start: tag.end, end: at.endOffset };
  }
  return { start: at.startOffset, end: at.endOffset };
}

function startTag(element: Element): Span | null {
  const at = element.sourceCodeLocation;
  if (!at) return null;
  // Without an end tag parse5 gives the element's own place as the start tag's for void ones.
  const tag = at.startTag ?? (element.childNodes.length ? null : at);
  return tag ? { start: tag.startOffset, end: tag.endOffset } : null;
}

function endTag(element: Element): Span | null {
  const at = element.sourceCodeLocation?.endTag;
  return at ? { start: at.startOffset, end: at.endOffset } : null;
}

function attribute(element: Element, name: string): string | null {
  return element.attrs.find(one => one.name === name)?.value ?? null;
}

function attributePlace(element: Element, name: string): AttributePlace | null {
  const value = attribute(element, name);
  const at = element.sourceCodeLocation?.attrs?.[name];
  return value !== null && at
    ? { attribute: name, value, span: { start: at.startOffset, end: at.endOffset } }
    : null;
}

/** Marks and words all the way down: nothing in it starts a paragraph or a box of its own. */
function isInline(node: ChildNode): boolean {
  if (!isElement(node)) return true;
  if (ATOMS.has(node.tagName)) return true;
  return INLINE.has(node.tagName) && node.childNodes.every(isInline);
}

function hasWords(node: ChildNode): boolean {
  if (isText(node)) return node.value.trim() !== '';
  return isElement(node) && !ATOMS.has(node.tagName) && node.childNodes.some(hasWords);
}

function inPre(node: ChildNode): boolean {
  for (let up = node.parentNode; up && 'parentNode' in up; up = up.parentNode)
    if (up.nodeName === 'pre') return true;
  return false;
}

/** Spaces HTML drops at an edge; `&nbsp;` is not one of them. */
const isBlank = (node: ChildNode) => isText(node) && !/[^\t\n\f\r ]/u.test(node.value);

/**
 * Markup where only words should be. A stray end tag is no loss, since nothing was open for it,
 * except `</p>` and `</br>`, which make an element of their own.
 */
const LOST_MARKUP = /<(?:[a-z!?]|\/(?:[^a-z]|(?:p|br)[\s/>]))/iu;

interface Draft {
  source: string;
  marks: LandingMark[];
  places: Map<number, MarkPlace>;
  comments: Span[];
}

/**
 * Writes a run of nodes as text with marks, checking as it goes that each piece stands after the
 * one before it. Broken nesting makes the parser move or copy elements; such a run is refused.
 */
function draftRun(html: string, nodes: readonly ChildNode[], within: Span): Draft | null {
  const marks: LandingMark[] = [];
  const places = new Map<number, MarkPlace>();
  const comments: Span[] = [];
  let at = within.start;
  const step = (span: Span | null): span is Span => {
    if (!span || span.start < at || span.end > within.end || span.end < span.start) return false;
    // A tag the parser moved or dropped stands between the pieces and would go with the rewrite.
    if (LOST_MARKUP.test(html.slice(at, span.start))) return false;
    at = span.end;
    return true;
  };
  const write = (list: readonly ChildNode[]): string | null => {
    let text = '';
    for (const node of list) {
      const whole = spanOf(node);
      if (isText(node)) {
        if (!step(whole)) return null;
        // Words the parser gathered from several places have markup between them.
        const inTitle = node.parentNode?.nodeName === 'title';
        if (!inTitle && LOST_MARKUP.test(html.slice(whole.start, whole.end))) return null;
        text += escapeLandingText(node.value);
      } else if (isElement(node)) {
        const n = marks.length + 1;
        if (ATOMS.has(node.tagName)) {
          if (!step(whole)) return null;
          marks.push({ n, tag: node.tagName, atom: true });
          places.set(n, { open: whole, close: null });
          text += `<${n}/>`;
          continue;
        }
        const open = startTag(node);
        if (!step(open)) return null;
        marks.push({ n, tag: node.tagName, atom: false });
        const inside = write(node.childNodes);
        if (inside === null) return null;
        const close = endTag(node);
        // An unclosed mark would swallow whatever is written after it.
        if (!step(close)) return null;
        places.set(n, { open, close });
        text += `<${n}>${inside}</${n}>`;
      } else {
        if (!step(whole)) return null;
        comments.push(whole);
      }
    }
    return text;
  };
  const source = write(nodes);
  if (source === null || LOST_MARKUP.test(html.slice(at, within.end))) return null;
  // Only the spaces HTML itself drops: `&nbsp;` at an edge is a part of the text, and `<pre>`
  // shows every line break it has.
  const text = inPre(nodes[0]!) ? source : source.replace(SPACES, ' ');
  return { source: text.replace(EDGES, ''), marks, places, comments };
}

const TEXT_ATTRIBUTES: Record<string, (element: Element) => boolean> = {
  alt: element => element.tagName === 'img',
  placeholder: element => element.tagName === 'input' || element.tagName === 'textarea',
  value: element =>
    element.tagName === 'input' &&
    ['submit', 'button', 'reset'].includes((attribute(element, 'type') ?? '').toLowerCase()),
  content: element =>
    element.tagName === 'meta' && (attribute(element, 'name') ?? '').toLowerCase() === 'description'
};

const ADDRESSES = new Set(['src', 'href', 'poster', 'data', 'background', 'xlink:href']);
const FILE_ADDRESS =
  /^\/[^\s]*\.(?:png|jpe?g|gif|webp|avif|svg|mp4|webm|mov|m4v|mp3|css|js|json|html?)(?:[?#]\S*)?$/iu;

function rootedPlaces(element: Element): ParsedPage['rooted'] {
  const found: ParsedPage['rooted'] = [];
  for (const { name, prefix, value } of element.attrs) {
    const written = prefix ? `${prefix}:${name}` : name;
    const srcset = name === 'srcset' || name === 'data-srcset' || name === 'imagesrcset';
    const rooted = srcset
      ? /(?:^|,)\s*\/(?!\/)/u.test(value)
      : ADDRESSES.has(written)
        ? /^\s*\/(?!\/)/u.test(value)
        : name.startsWith('data-') && FILE_ADDRESS.test(value) && !value.startsWith('//');
    const at = rooted ? element.sourceCodeLocation?.attrs?.[written] : undefined;
    if (at)
      found.push({
        attribute: written,
        value,
        srcset,
        span: { start: at.startOffset, end: at.endOffset }
      });
  }
  return found;
}

function findBase(node: DefaultTreeAdapterTypes.ParentNode): string | null {
  for (const child of node.childNodes)
    if (isElement(child)) {
      const href = child.tagName === 'base' ? attribute(child, 'href') : null;
      const found = href ?? findBase(child);
      if (found !== null) return found;
    }
  return null;
}

export function parsePage(
  page: string,
  html: string,
  resolve: ResolveAddress,
  counters: ParseCounters = { blocks: 0, media: 0 }
): ParsedPage {
  // A byte order mark is not a part of the page; a space keeps every place where it was.
  const document = parse(html.replace(/^\uFEFF/u, ' '), { sourceCodeLocationInfo: true });
  const base = findBase(document);
  const drafts: Omit<ParsedBlock, 'id' | 'page'>[] = [];
  const media: ParsedMedia[] = [];
  const css: InlineCss[] = [];
  const rooted: ParsedPage['rooted'] = [];
  const stylesheets: string[] = [];
  let headStart = -1;
  let headEnd = -1;
  let lang: ParsedPage['lang'] = null;
  let charset: ParsedPage['charset'] = null;
  // Broken nesting makes copies of `<b>` and `<a>` that all name one place in the file.
  const seen = new Set<number>();
  const copied = new Set<number>();

  const addBlock = (draft: Omit<ParsedBlock, 'id' | 'page'>): boolean => {
    if (draft.source.length > LANDING_MAX_BLOCK_CHARS) return false;
    const words = draft.source
      .replace(/\\([\\<{])/gu, '$1')
      .replace(MACROS, '')
      .replace(/<\/?\d+\/?>/gu, '');
    if (/[\p{L}\p{N}]/u.test(words)) drafts.push(draft);
    return true;
  };

  const addMedia = (
    element: Element,
    kind: LandingMedia['kind'],
    main: string | null,
    places: MediaPlace[]
  ) => {
    const tag = startTag(element);
    const whole = spanOf(element);
    if (!tag || !whole || counters.media >= LANDING_MAX_MEDIA) return;
    counters.media += 1;
    media.push({
      id: `m${counters.media}`,
      kind,
      page,
      file: main ? resolve(main, base) : null,
      sprite: false,
      tagName: element.tagName,
      tag,
      element: whole,
      places,
      looks: LOOKS.flatMap(name => attributePlace(element, name) ?? [])
    });
  };

  const place = (element: Element, name: string, kind: MediaPlaceKind): MediaPlace[] => {
    const found = attributePlace(element, name);
    return found ? [{ ...found, kind }] : [];
  };
  const sourcesOf = (element: Element | null) =>
    (element?.childNodes ?? []).filter(isElement).filter(one => one.tagName === 'source');

  const readMedia = (element: Element, picture: Element | null) => {
    const files = (from: Element) =>
      ['src', ...LAZY_SOURCES].flatMap(name => place(from, name, 'src'));
    const sets = (from: Element) =>
      ['srcset', 'data-srcset'].flatMap(name => place(from, name, 'srcset'));
    // A lazy picture keeps the real address in `data-src` and a stub in `src`.
    const main = (places: readonly MediaPlace[]) =>
      (places.find(one => one.attribute !== 'src') ?? places[0])?.value ?? null;
    if (element.tagName === 'img') {
      const own = files(element);
      const places = [
        ...own,
        ...sets(element),
        ...sourcesOf(picture).flatMap(one => [...sets(one), ...place(one, 'type', 'type')])
      ];
      const first = places
        .find(one => one.kind === 'srcset')
        ?.value.trim()
        .split(/[\s,]+/u)[0];
      if (places.length) addMedia(element, 'image', main(own) ?? first ?? null, places);
    } else if (element.tagName === 'video') {
      const own = files(element);
      const sources = sourcesOf(element);
      addMedia(element, 'video', main(own) ?? main(sources.slice(0, 1).flatMap(files)), [
        ...own,
        ...sources.flatMap(one => [...files(one), ...place(one, 'type', 'type')]),
        ...place(element, 'poster', 'poster')
      ]);
    } else if (element.tagName === 'iframe') {
      const address = main(files(element));
      if (address && EMBED.test(address)) addMedia(element, 'embed', null, []);
    }
  };

  const readElement = (element: Element, picture: Element | null) => {
    for (const [name, applies] of Object.entries(TEXT_ATTRIBUTES)) {
      const found = applies(element) ? attributePlace(element, name) : null;
      if (found)
        addBlock({
          source: escapeLandingText(found.value.replace(SPACES, ' ').trim()),
          marks: [],
          attribute: name,
          span: found.span,
          places: new Map(),
          comments: [],
          host: null
        });
    }
    const style = attributePlace(element, 'style');
    if (style?.value) css.push({ span: style.span, css: style.value, attribute: true });
    rooted.push(...rootedPlaces(element));
    readMedia(element, picture);
    if (element.tagName === 'link' && /\bstylesheet\b/iu.test(attribute(element, 'rel') ?? ''))
      stylesheets.push(attribute(element, 'href') ?? '');
    if (element.tagName === 'meta' && !charset) {
      const type = /^content-type$/iu.test(attribute(element, 'http-equiv') ?? '');
      const found =
        attributePlace(element, 'charset') ?? (type && attributePlace(element, 'content'));
      const label = found && /(?:^|charset\s*=)\s*([\w-]+)\s*(?:;|$)/iu.exec(found.value)?.[1];
      if (found && label) charset = { ...found, label: label.toLowerCase() };
    }
  };

  /** Finds the blocks of one run; `host` is the element whose whole content the run is. */
  const readRun = (run: readonly ChildNode[], host: Element | null): void => {
    if (!run.some(hasWords)) return;
    const words = run.filter(node => !isBlank(node) && !isComment(node));
    const [only] = words;
    if (words.length === 1 && isElement(only!) && !ATOMS.has(only.tagName))
      return readRun(only.childNodes, only);
    const nodes = run.slice(run.indexOf(only!), run.indexOf(words[words.length - 1]!) + 1);
    const first = spanOf(nodes[0]!);
    const last = spanOf(nodes[nodes.length - 1]!);
    if (first && last && last.end > first.start) {
      const draft = draftRun(html, nodes, { start: first.start, end: last.end });
      const outside = html.slice(first.start, last.end);
      const start = first.start + /^[\t\n\f\r ]*/u.exec(outside)![0].length;
      const end = last.end - /[\t\n\f\r ]*$/u.exec(outside)![0].length;
      const tag = host && startTag(host);
      // The tag must stand right before the words: a copy made by the parser names another place.
      const own =
        tag &&
        !copied.has(tag.start) &&
        tag.end <= start &&
        /^(?:\s|<!--[\s\S]*?-->)*$/u.test(html.slice(tag.end, start));
      if (draft && addBlock({ ...draft, span: { start, end }, host: own ? tag : null })) return;
    }
    // Too long or too broken to be one text: every piece that stands by itself still can be.
    if (words.length === 1) return;
    for (const node of words) {
      if (isText(node)) readRun([node], null);
      else if (isElement(node) && !ATOMS.has(node.tagName)) readRun(node.childNodes, node);
    }
  };

  const readRuns = (parent: Element) => {
    let run: ChildNode[] = [];
    const whole = parent.childNodes.every(isInline);
    const flush = () => {
      readRun(run, whole ? parent : null);
      run = [];
    };
    for (const child of parent.childNodes) {
      if (isInline(child)) run.push(child);
      else flush();
    }
    flush();
  };

  const visit = (element: Element, picture: Element | null, texts: boolean) => {
    const { tagName } = element;
    const tag = startTag(element);
    if (tag && !seen.has(tag.start)) {
      seen.add(tag.start);
      readElement(element, picture);
      if (tagName === 'html') {
        const at = tag.start + '<html'.length;
        const found = attributePlace(element, 'lang');
        lang = found ?? { value: null, span: { start: at, end: at } };
        headStart = Math.max(headStart, tag.end);
      }
      if (tagName === 'head') headStart = tag.end;
    }
    if (tagName === 'head') headEnd = endTag(element)?.start ?? -1;
    if (tagName === 'style') {
      const [text] = element.childNodes;
      const span = text && isText(text) ? spanOf(text) : null;
      if (span) css.push({ span, css: html.slice(span.start, span.end), attribute: false });
    }
    if (CLOSED.has(tagName)) {
      for (const child of element.childNodes) if (isElement(child)) readRooted(child);
      return;
    }
    // Inside a run the words are already taken; its pictures and attributes are still to be read.
    if (texts) readRuns(element);
    for (const child of element.childNodes)
      if (isElement(child))
        visit(child, tagName === 'picture' ? element : null, texts && !isInline(child));
  };
  const readRooted = (element: Element) => {
    rooted.push(...rootedPlaces(element));
    for (const child of element.childNodes) if (isElement(child)) readRooted(child);
  };
  const findCopies = (element: Element) => {
    const at = element.sourceCodeLocation?.startOffset;
    if (at !== undefined) (seen.has(at) ? copied : seen).add(at);
    for (const child of element.childNodes) if (isElement(child)) findCopies(child);
  };
  for (const child of document.childNodes) if (isElement(child)) findCopies(child);
  seen.clear();
  for (const child of document.childNodes) if (isElement(child)) visit(child, null, true);

  if (headStart < 0) headStart = documentStart(html);
  if (headEnd < headStart) headEnd = headStart;
  const blocks: ParsedBlock[] = [];
  let taken = 0;
  drafts.sort((a, b) => a.span.start - b.span.start || b.span.end - a.span.end);
  for (const draft of drafts) {
    if (counters.blocks >= LANDING_MAX_BLOCKS) break;
    if (!draft.attribute) {
      if (draft.span.start < taken) continue;
      taken = draft.span.end;
    }
    counters.blocks += 1;
    blocks.push({ id: `b${counters.blocks}`, page, ...draft });
  }
  return {
    page,
    html,
    base,
    blocks,
    media,
    css,
    rooted,
    stylesheets,
    headStart,
    headEnd,
    lang,
    charset
  };
}

/** After the doctype, for a page that never wrote its `<html>`. */
function documentStart(html: string): number {
  return /^\uFEFF?(?:\s|<!--[\s\S]*?-->|<!doctype[^>]*>)*/iu.exec(html)?.[0].length ?? 0;
}

/**
 * Applies replacements in the order they stand. One that falls inside a piece already replaced goes
 * with that piece; one that adds text at its edge stays.
 */
export function applyEdits(text: string, edits: readonly TextEdit[], within?: Span): string {
  const { start, end } = within ?? { start: 0, end: text.length };
  let result = '';
  let at = start;
  const ordered = edits
    .filter(edit => edit.start >= start && edit.end <= end)
    .sort((a, b) => a.start - b.start || a.end - b.end);
  for (const edit of ordered) {
    if (edit.start < at) continue;
    result += text.slice(at, edit.start) + edit.text;
    at = edit.end;
  }
  return result + text.slice(at, end);
}

export function attributeText(name: string, value: string): string {
  return `${name}="${escapeLandingHtml(value)}"`;
}

/**
 * The page with a person's texts in this language. `inner` are the changes inside tags (pictures,
 * styles, classes): those standing inside a rewritten block go into the block's own markup.
 */
export function writePage(
  parsed: ParsedPage,
  state: LandingEditState,
  language: string,
  inner: readonly TextEdit[]
): string {
  const { html } = parsed;
  const attributes: TextEdit[] = [];
  const texts: TextEdit[] = [];
  const changed = parsed.blocks.filter(block => blockChanged(state, block, language));
  for (const block of changed)
    if (block.attribute) {
      const words = blockLanguage(state, block, language);
      const value = templateText(blockNodes(state, block, language), state.entities, words);
      attributes.push({ ...block.span, text: attributeText(block.attribute, value) });
    }
  const small = [...inner, ...attributes];
  for (const block of changed) {
    if (block.attribute) continue;
    const markup = new Map<number, { open: string; close: string }>();
    for (const [n, { open, close }] of block.places)
      markup.set(n, {
        open: applyEdits(html, small, open),
        close: close ? html.slice(close.start, close.end) : ''
      });
    const words = blockLanguage(state, block, language);
    const text = templateHtml(blockNodes(state, block, language), state.entities, words, markup);
    const comments = block.comments.map(({ start, end }) => html.slice(start, end)).join('');
    texts.push({ ...block.span, text: text + comments });
  }
  const within = (edit: TextEdit, text: TextEdit) =>
    edit.start === edit.end
      ? edit.start > text.start && edit.end < text.end
      : edit.start >= text.start && edit.end <= text.end;
  const outside = small.filter(edit => !texts.some(text => within(edit, text)));
  return applyEdits(html, [...texts, ...outside]);
}
