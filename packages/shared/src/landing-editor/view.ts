import { blockLanguage, blockNodes } from './edits.js';
import { ownPattern } from './own.js';
import { readLandingRoom, type LandingBox } from './size.js';
import { tokenValue, type LandingNode } from './template.js';
import {
  LANDING_ENTITY_KEYS,
  LANDING_MAX_BLOCK_CHARS,
  LANDING_MAX_MEDIA,
  LANDING_SIDES,
  type LandingBlock,
  type LandingEntityKey,
  type LandingEditState,
  type LandingFreeOn,
  type LandingPlace,
  type LandingSide,
  type LandingSpot
} from './types.js';

/**
 * What goes between the page and the preview frame. The frame runs the landing's own scripts, so
 * everything that comes out of it may be forged: it is read here, field by field, as data.
 */

export type LandingHighlight = LandingEntityKey | 'own';

/** Text (with what it stands for), a mark with its inside, or an atom. */
export type LandingPiece =
  { t: string; h?: LandingHighlight } | { m: number; c: LandingPiece[] } | { a: number };

function splitOwn(text: string, pattern: RegExp | null): LandingPiece[] {
  if (!pattern) return [{ t: text }];
  const pieces: LandingPiece[] = [];
  let at = 0;
  for (const found of text.matchAll(pattern)) {
    if (found.index > at) pieces.push({ t: text.slice(at, found.index) });
    pieces.push({ t: found[0], h: 'own' });
    at = found.index + found[0].length;
  }
  if (at < text.length) pieces.push({ t: text.slice(at) });
  return pieces;
}

/** One block ready to show, names and prices filled in and named for the highlight. */
export function blockPieces(
  state: LandingEditState,
  block: LandingBlock,
  language: string,
  query = ''
): LandingPiece[] {
  const words = blockLanguage(state, block, language);
  const pattern = ownPattern(query);
  const walk = (nodes: readonly LandingNode[]): LandingPiece[] =>
    nodes.flatMap((node): LandingPiece[] => {
      if (node.type === 'text') return splitOwn(node.text, pattern);
      if (node.type === 'atom') return [{ a: node.n }];
      if (node.type === 'mark') return [{ m: node.n, c: walk(node.children) }];
      return [
        {
          t: tokenValue(node, state.entities, words),
          h: node.name === 'short' ? 'person' : node.name
        }
      ];
    });
  return walk(blockNodes(state, block, language));
}

export const LANDING_BRIDGE_VERSION = 1;
export const LANDING_MAX_RECTS = 500;
/** The words a spot is known by, for a person who hears where a picture is going. */
export const LANDING_MAX_NEAR = 60;

export interface LandingRect {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  visible: boolean;
  /** A picture's width as it is laid out, without what an animation makes of it. */
  own?: number;
}

/** Where a picture may be put: one of the sides of a piece of the page. */
export type LandingTarget = NonNullable<LandingPlace['to']>;
/** A key on the handle of a picture: the next place, a side of it, the end of the move. */
export type LandingStepKey = 'up' | 'down' | 'left' | 'right' | 'drop' | 'cancel';

export type LandingFrameMessage =
  | { type: 'ready' }
  | { type: 'rects'; rects: LandingRect[] }
  | { type: 'edit'; blockId: string; text: string }
  | { type: 'focus'; blockId: string | null; mediaId: string | null }
  /** The link under the pointer or the focus, and where it stands; null when there is none. */
  | { type: 'link'; rect: LandingRect | null }
  /** Opening a link was asked for with Ctrl or ⌘; Soty decides where it leads by its own list. */
  | { type: 'go'; linkId: string }
  /** The answer to `measure`: original boxes on a screen `width` wide. */
  | { type: 'measured'; width: number; boxes: LandingMeasured[] }
  /** A picture is being carried and would stand here; `id` is null once it is let go. */
  | { type: 'spot'; id: string | null; to: LandingTarget | null; near: string }
  /** A picture is pressed, and may be carried next: the frame must not go from under the hand. */
  | { type: 'hold'; on: boolean }
  /** It was let go there. Soty decides whether it goes. */
  | { type: 'move'; id: string; to: LandingTarget }
  /**
   * Over the page it stands so far from its place now: carried there, or the answer to `free`.
   * `x` in per cent of the width it is seen with.
   */
  | { type: 'free'; id: string; x: number; y: number }
  /** The answer to `middle`: the place nearest to the middle of what is seen. */
  | { type: 'middle'; to: LandingTarget | null }
  /** How far the page is scrolled; `asked`: the answer to `scroll`, with the pictures there drawn. */
  | ({ type: 'scrolled'; asked: boolean } & LandingScroll);

/**
 * How far a page is scrolled. `near`: a piece that is seen and how far it is from the top, once the
 * page stands still; the same number is another place while pictures above have not loaded.
 */
export interface LandingScroll {
  y: number;
  near?: { at: number; top: number };
}

/** One picture on the screen just measured. */
export type LandingMeasured = Omit<LandingBox, 'v'> & { id: string };

/** A new file as the frame shows it; an older Soty is not told its `kind` and goes by the address. */
export interface LandingShown {
  url: string;
  poster: string | null;
  kind?: 'image' | 'video';
}

export type LandingPageMessage =
  | {
      type: 'render';
      /** Only the blocks that changed since the last message. */
      blocks: Record<string, LandingPiece[]>;
      /** Replaced files, by address in the preview server; null puts the original back. */
      media: Record<string, LandingShown | null>;
      /** Sizes, as `scaleCss` and `placeCss` wrote them. */
      css: string;
      language: string;
      /** Something changed its side or came out of the flow: the page turns into that. */
      turn?: boolean;
      /** Moved since the frame opened: put there at once, until it is opened anew laid out. */
      places?: Record<string, LandingTarget>;
    }
  | { type: 'mode'; outline: boolean; highlight: LandingHighlight[] }
  | { type: 'scrollTo'; id: string }
  | { type: 'measure' }
  /** What may be carried on this page, and to where; `placed` are those that already were. */
  | {
      type: 'spots';
      spots: Pick<LandingSpot, 'at' | 'sides'>[];
      media: string[];
      placed: Record<string, LandingTarget>;
      /** Those over the page: on a computer, on a phone. */
      free: Record<LandingFreeOn, string[]>;
    }
  /** Out of the flow with these sizes: how far from its new place is it seen now? */
  | { type: 'free'; id: string; css: string }
  /** The handle in Soty's own layer is dragged: the pointer in the pixels of the page. */
  | { type: 'drag'; id: string; phase: 'move' | 'drop' | 'cancel'; x: number; y: number }
  | { type: 'step'; id: string; key: LandingStepKey }
  | { type: 'middle' }
  | ({ type: 'scroll' } & LandingScroll);

export type LandingEnvelope<Message> = Message & { v: number; channel: string };

/** `b12` for a block, `m3` for a picture: never a word an object already has a meaning for. */
const ID = /^[a-z]{1,3}\d{1,6}$/u;

export function isLandingId(value: unknown): value is string {
  return typeof value === 'string' && ID.test(value);
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** A length on the page; anything that is not one is refused rather than drawn somewhere odd. */
function length(value: unknown, min = 0): value is number {
  return typeof value === 'number' && value >= min && value <= 1_000_000;
}

function readRect(value: unknown): LandingRect | null {
  const rect = record(value);
  if (!rect || !isLandingId(rect.id)) return null;
  const { id, x, y, w, h } = rect;
  if (!length(x, -1_000_000) || !length(y, -1_000_000) || !length(w) || !length(h)) return null;
  const own = length(rect.own) ? { own: rect.own } : {};
  return { id, x, y, w, h, visible: rect.visible === true, ...own };
}

function readTarget(value: unknown): LandingTarget | null {
  const to = record(value);
  if (!to || !Number.isSafeInteger(to.at) || (to.at as number) < 0) return null;
  if (!(LANDING_SIDES as readonly unknown[]).includes(to.side)) return null;
  return { at: to.at as number, side: to.side as LandingSide };
}

export function readFrameMessage(value: unknown, channel: string): LandingFrameMessage | null {
  const data = record(value);
  if (!data || data.v !== LANDING_BRIDGE_VERSION || !channel || data.channel !== channel)
    return null;
  if (data.type === 'ready') return { type: 'ready' };
  if (data.type === 'edit') {
    if (!isLandingId(data.blockId) || typeof data.text !== 'string') return null;
    if (data.text.length > LANDING_MAX_BLOCK_CHARS) return null;
    return { type: 'edit', blockId: data.blockId, text: data.text };
  }
  if (data.type === 'focus') {
    const blockId = isLandingId(data.blockId) ? data.blockId : null;
    const mediaId = isLandingId(data.mediaId) ? data.mediaId : null;
    return { type: 'focus', blockId, mediaId };
  }
  if (data.type === 'go')
    return isLandingId(data.linkId) ? { type: 'go', linkId: data.linkId } : null;
  if (data.type === 'link') {
    if (data.rect === null) return { type: 'link', rect: null };
    const rect = readRect(data.rect);
    return rect && { type: 'link', rect };
  }
  if (data.type === 'rects') {
    if (!Array.isArray(data.rects) || data.rects.length > LANDING_MAX_RECTS) return null;
    const rects: LandingRect[] = [];
    for (const item of data.rects) {
      const rect = readRect(item);
      if (!rect) return null;
      rects.push(rect);
    }
    return { type: 'rects', rects };
  }
  if (data.type === 'measured') {
    if (!length(data.width, 1) || !Array.isArray(data.boxes)) return null;
    if (data.boxes.length > LANDING_MAX_MEDIA) return null;
    const boxes: LandingMeasured[] = [];
    for (const item of data.boxes) {
      const box = record(item);
      if (!box || !isLandingId(box.id)) return null;
      const { id, w, h, x } = box;
      if (!length(w) || !length(h) || !length(x, -1_000_000)) return null;
      boxes.push({ id, w, h, x, ...readLandingRoom(box) });
    }
    return { type: 'measured', width: data.width, boxes };
  }
  if (data.type === 'spot') {
    if (data.id === null) return { type: 'spot', id: null, to: null, near: '' };
    const to = data.to === null ? null : readTarget(data.to);
    if (!isLandingId(data.id) || (data.to !== null && !to)) return null;
    const near = typeof data.near === 'string' ? data.near.slice(0, LANDING_MAX_NEAR) : '';
    return { type: 'spot', id: data.id, to, near };
  }
  if (data.type === 'hold') return { type: 'hold', on: data.on === true };
  if (data.type === 'move') {
    const to = readTarget(data.to);
    return to && isLandingId(data.id) ? { type: 'move', id: data.id, to } : null;
  }
  if (data.type === 'free') {
    const { id, x, y } = data;
    if (!isLandingId(id) || !length(x, -1_000_000) || !length(y, -1_000_000)) return null;
    return { type: 'free', id, x, y };
  }
  if (data.type === 'middle') return { type: 'middle', to: readTarget(data.to) };
  if (data.type === 'scrolled') {
    if (!length(data.y)) return null;
    const near = record(data.near);
    const known = near && Number.isSafeInteger(near.at) && (near.at as number) >= 0;
    return {
      type: 'scrolled',
      y: data.y,
      asked: data.asked === true,
      ...(known && length(near.top, -1_000_000)
        ? { near: { at: near.at as number, top: near.top } }
        : {})
    };
  }
  return null;
}

export function isHighlight(value: unknown): value is LandingHighlight {
  return value === 'own' || (LANDING_ENTITY_KEYS as readonly unknown[]).includes(value);
}
