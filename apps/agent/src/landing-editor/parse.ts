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
  /** The end tag; null for an atom or for a tag the landing never closed. */
  close: Span | null;
}

export interface ParsedBlock extends LandingBlock {
  /** The words with their markup, without the spaces around them; an attribute's whole `a="b"`. */
  span: Span;
  places: Map<number, MarkPlace>;
  /** The start tag of the element whose whole content the block is; null for a part of it. */
  host: Span | null;
}

export type MediaPlaceKind = 'src' | 'srcset' | 'poster' | 'embed';

export interface MediaPlace {
  attribute: string;
  kind: MediaPlaceKind;
  /** The whole attribute, `src="…"`. */
  span: Span;
  value: string;
}

export interface ParsedMedia extends LandingMedia {
  /** The element's start tag, and the whole element for a player that a file takes the place of. */
  tag: Span;
  element: Span;
  places: MediaPlace[];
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
  blocks: ParsedBlock[];
  media: ParsedMedia[];
  css: InlineCss[];
  /** Where a first script or a last style of ours goes. */
  headStart: number;
  headEnd: number;
  /** The value of `<html lang>`, when the page has one. */
  language: string | null;
}

/** Numbers go on from page to page, so every id is one of a kind in the landing. */
export interface ParseCounters {
  blocks: number;
  media: number;
}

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
  /^(?:https?:)?\/\/(?:www\.)?(?:youtube(?:-nocookie)?\.com|youtu\.be|player\.vimeo\.com)\//iu;

const isElement = (node: Node): node is Element => 'tagName' in node;
const isText = (node: Node): node is TextNode => node.nodeName === '#text';

function spanOf(node: ChildNode): Span | null {
  const at = node.sourceCodeLocation;
  return at ? { start: at.startOffset, end: at.endOffset } : null;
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

function attributeSpan(element: Element, name: string): Span | null {
  const at = element.sourceCodeLocation?.attrs?.[name];
  return at ? { start: at.startOffset, end: at.endOffset } : null;
}

export function attribute(element: Element, name: string): string | null {
  return element.attrs.find(one => one.name === name)?.value ?? null;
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

const isBlank = (node: ChildNode) => isText(node) && node.value.trim() === '';

interface Draft {
  source: string;
  marks: LandingMark[];
  places: Map<number, MarkPlace>;
}

/**
 * Writes a run of nodes as text with marks, checking as it goes that each piece stands after the
 * one before it. Broken nesting makes the parser move or copy elements; such a run is left alone.
 */
function draftRun(nodes: readonly ChildNode[], within: Span): Draft | null {
  const marks: LandingMark[] = [];
  const places = new Map<number, MarkPlace>();
  let at = within.start;
  const step = (span: Span | null): boolean => {
    if (!span || span.start < at || span.end > within.end || span.end < span.start) return false;
    at = span.end;
    return true;
  };
  const write = (list: readonly ChildNode[]): string | null => {
    let text = '';
    for (const node of list) {
      if (isText(node)) {
        if (!step(spanOf(node))) return null;
        text += escapeLandingText(node.value);
      } else if (isElement(node)) {
        const n = marks.length + 1;
        if (ATOMS.has(node.tagName)) {
          const whole = spanOf(node);
          if (!whole || !step(whole)) return null;
          marks.push({ n, tag: node.tagName, atom: true });
          places.set(n, { open: whole, close: null });
          text += `<${n}/>`;
          continue;
        }
        const open = startTag(node);
        if (!open || !step(open)) return null;
        marks.push({ n, tag: node.tagName, atom: false });
        const inside = write(node.childNodes);
        if (inside === null) return null;
        const close = endTag(node);
        // An unclosed mark would swallow whatever is written after it.
        if (!close || !step(close)) return null;
        places.set(n, { open, close });
        text += `<${n}>${inside}</${n}>`;
      }
    }
    return text;
  };
  const source = write(nodes);
  if (source === null) return null;
  return { source: source.replace(/[\t\n\f\r ]+/gu, ' ').trim(), marks, places };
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

/** `resolve` turns an address on this page into a file of the landing, or null. */
export function parsePage(
  page: string,
  html: string,
  resolve: (address: string) => string | null,
  counters: ParseCounters = { blocks: 0, media: 0 }
): ParsedPage {
  const document = parse(html, { sourceCodeLocationInfo: true });
  const blocks: ParsedBlock[] = [];
  const media: ParsedMedia[] = [];
  const css: InlineCss[] = [];
  let headStart = -1;
  let headEnd = -1;
  let language: string | null = null;

  const addBlock = (draft: Omit<ParsedBlock, 'id' | 'page'>) => {
    if (counters.blocks >= LANDING_MAX_BLOCKS) return;
    if (!/[\p{L}\p{N}]/u.test(draft.source.replace(/<\/?\d+\/?>/gu, ''))) return;
    if (draft.source.length > LANDING_MAX_BLOCK_CHARS) return;
    counters.blocks += 1;
    blocks.push({ id: `b${counters.blocks}`, page, ...draft });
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
      file: main ? resolve(main) : null,
      sprite: false,
      tag,
      element: whole,
      places
    });
  };

  const place = (element: Element, name: string, kind: MediaPlaceKind): MediaPlace[] => {
    const value = attribute(element, name);
    const span = attributeSpan(element, name);
    return value !== null && span ? [{ attribute: name, kind, span, value }] : [];
  };

  const readMedia = (element: Element, picture: Element | null) => {
    if (element.tagName === 'img') {
      const sources = picture?.childNodes.filter(isElement) ?? [];
      const places = [
        ...place(element, 'src', 'src'),
        ...place(element, 'data-src', 'src'),
        ...place(element, 'srcset', 'srcset'),
        ...place(element, 'data-srcset', 'srcset'),
        ...sources
          .filter(one => one.tagName === 'source')
          .flatMap(one => [
            ...place(one, 'srcset', 'srcset'),
            ...place(one, 'data-srcset', 'srcset')
          ])
      ];
      // A lazy picture keeps the real address in `data-src` and a stub in `src`.
      const main = attribute(element, 'data-src') ?? attribute(element, 'src');
      if (places.length) addMedia(element, 'image', main, places);
    } else if (element.tagName === 'video') {
      const sources = element.childNodes.filter(isElement).filter(one => one.tagName === 'source');
      const files = [
        ...place(element, 'src', 'src'),
        ...sources.flatMap(one => place(one, 'src', 'src'))
      ];
      addMedia(element, 'video', files[0]?.value ?? null, [
        ...files,
        ...place(element, 'poster', 'poster')
      ]);
    } else if (element.tagName === 'iframe') {
      const address = attribute(element, 'src') ?? attribute(element, 'data-src') ?? '';
      if (EMBED.test(address)) addMedia(element, 'embed', null, place(element, 'src', 'embed'));
    }
  };

  const readElement = (element: Element, picture: Element | null) => {
    for (const [name, applies] of Object.entries(TEXT_ATTRIBUTES)) {
      const value = attribute(element, name);
      const span = attributeSpan(element, name);
      if (value !== null && span && applies(element))
        addBlock({
          source: escapeLandingText(value.trim()),
          marks: [],
          attribute: name,
          span,
          places: new Map(),
          host: null
        });
    }
    const style = attribute(element, 'style');
    const styleSpan = attributeSpan(element, 'style');
    if (style && styleSpan) css.push({ span: styleSpan, css: style, attribute: true });
    readMedia(element, picture);
  };

  /** Finds the blocks of one run; `host` is the element whose whole content the run is. */
  const readRun = (run: readonly ChildNode[], host: Element | null) => {
    if (!run.some(hasWords)) return;
    const words = run.filter(node => !isBlank(node) && node.nodeName !== '#comment');
    const [only] = words;
    if (words.length === 1 && isElement(only!) && !ATOMS.has(only.tagName)) {
      readRun(only.childNodes, only);
      return;
    }
    const from = run.indexOf(words[0]!);
    const to = run.indexOf(words[words.length - 1]!);
    const nodes = run.slice(from, to + 1);
    const first = spanOf(nodes[0]!);
    const last = spanOf(nodes[nodes.length - 1]!);
    if (!first || !last || last.end <= first.start) return;
    const draft = draftRun(nodes, { start: first.start, end: last.end });
    if (!draft) return;
    const outside = html.slice(first.start, last.end);
    const start = first.start + (/^[\t\n\f\r ]*/u.exec(outside)?.[0].length ?? 0);
    const end = last.end - (/[\t\n\f\r ]*$/u.exec(outside)?.[0].length ?? 0);
    addBlock({ ...draft, span: { start, end }, host: host ? startTag(host) : null });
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
    readElement(element, picture);
    const { tagName } = element;
    if (tagName === 'html') language = attribute(element, 'lang');
    if (tagName === 'head') {
      const open = startTag(element);
      const close = endTag(element);
      if (open) headStart = open.end;
      if (close) headEnd = close.start;
    }
    if (tagName === 'style') {
      const [text] = element.childNodes;
      const span = text && isText(text) ? spanOf(text) : null;
      if (span) css.push({ span, css: html.slice(span.start, span.end), attribute: false });
    }
    if (CLOSED.has(tagName)) return;
    // Inside a run the words are already taken; its pictures and attributes are still to be read.
    if (texts) readRuns(element);
    for (const child of element.childNodes)
      if (isElement(child))
        visit(child, tagName === 'picture' ? element : null, texts && !isInline(child));
  };
  for (const child of document.childNodes) if (isElement(child)) visit(child, null, true);

  if (headStart < 0) headStart = documentStart(html);
  if (headEnd < headStart) headEnd = headStart;
  return { page, html, blocks, media, css, headStart, headEnd, language };
}

/** After the doctype and `<html>`, for a page that never wrote its `<head>`. */
function documentStart(html: string): number {
  const head = /^\uFEFF?\s*(?:<!--[\s\S]*?-->\s*)*(?:<!doctype[^>]*>\s*)?(?:<html\b[^>]*>)?/iu.exec(
    html
  );
  return head?.[0].length ?? 0;
}

/** Applies replacements that do not overlap; one that does is dropped with a clear error. */
export function applyEdits(text: string, edits: readonly TextEdit[], within?: Span): string {
  const { start, end } = within ?? { start: 0, end: text.length };
  let result = '';
  let at = start;
  const ordered = edits
    .filter(edit => edit.start >= start && edit.end <= end)
    .sort((a, b) => a.start - b.start || a.end - b.end);
  for (const edit of ordered) {
    if (edit.start < at) throw new Error('LANDING_EDITS_OVERLAP');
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
  for (const block of parsed.blocks) {
    if (block.attribute && blockChanged(state, block, language)) {
      const words = blockLanguage(state, block, language);
      const value = templateText(blockNodes(state, block, language), state.entities, words);
      attributes.push({ ...block.span, text: attributeText(block.attribute, value) });
    }
  }
  const small = [...inner, ...attributes];
  for (const block of parsed.blocks) {
    if (block.attribute || !blockChanged(state, block, language)) continue;
    const markup = new Map<number, { open: string; close: string }>();
    for (const [n, { open, close }] of block.places)
      markup.set(n, {
        open: applyEdits(html, small, open),
        close: close ? html.slice(close.start, close.end) : ''
      });
    texts.push({
      ...block.span,
      text: templateHtml(
        blockNodes(state, block, language),
        state.entities,
        blockLanguage(state, block, language),
        markup
      )
    });
  }
  const outside = small.filter(
    edit => !texts.some(text => edit.start >= text.start && edit.end <= text.end)
  );
  return applyEdits(html, [...texts, ...outside]);
}
