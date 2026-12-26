import type { DefaultTreeAdapterTypes } from 'parse5';

/** What `parse5` gives, asked about the places in the file, and the pieces of the file rewritten. */

export type Node = DefaultTreeAdapterTypes.Node;
export type ParentNode = DefaultTreeAdapterTypes.ParentNode;
export type Document = DefaultTreeAdapterTypes.Document;
export type ChildNode = DefaultTreeAdapterTypes.ChildNode;
export type Element = DefaultTreeAdapterTypes.Element;
export type TextNode = DefaultTreeAdapterTypes.TextNode;

export interface Span {
  start: number;
  end: number;
}

/** A replacement of one piece of the file. */
export interface TextEdit extends Span {
  text: string;
}

export const INLINE = new Set(
  'a abbr b big cite del em font i ins label mark nobr q s small span strike strong sub sup time u'.split(
    ' '
  )
);
export const ATOMS = new Set(['br', 'wbr', 'img', 'picture', 'svg', 'input']);
export const CLOSED = new Set(
  'script style noscript template textarea iframe object embed video audio canvas svg math'.split(
    ' '
  )
);

export const isElement = (node: Node): node is Element => 'tagName' in node;
export const isText = (node: Node): node is TextNode => node.nodeName === '#text';
export const isComment = (node: Node) => node.nodeName === '#comment';

export function spanOf(node: ChildNode): Span | null {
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

export function startTag(element: Element): Span | null {
  const at = element.sourceCodeLocation;
  if (!at) return null;
  // Without an end tag parse5 gives the element's own place as the start tag's for void ones.
  const tag = at.startTag ?? (element.childNodes.length ? null : at);
  return tag ? { start: tag.startOffset, end: tag.endOffset } : null;
}

export function endTag(element: Element): Span | null {
  const at = element.sourceCodeLocation?.endTag;
  return at ? { start: at.startOffset, end: at.endOffset } : null;
}

export function attribute(element: Element, name: string): string | null {
  return element.attrs.find(one => one.name === name)?.value ?? null;
}

/** Marks and words all the way down: nothing in it starts a paragraph or a box of its own. */
export function isInline(node: ChildNode): boolean {
  if (!isElement(node)) return true;
  if (ATOMS.has(node.tagName)) return true;
  return INLINE.has(node.tagName) && node.childNodes.every(isInline);
}

/** Spaces HTML drops at an edge; `&nbsp;` is not one of them. */
export const isBlank = (node: ChildNode) => isText(node) && !/[^\t\n\f\r ]/u.test(node.value);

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
