import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { LandingPageMessage, LandingRect } from '@video-compressor/shared';
import {
  FrameDiff,
  pageUrl,
  postToFrame,
  takeFrameMessage,
  type FrameContent,
  type FrameMode
} from './frame';

/** How long the frame must stand still before the buttons come back over it. */
const STILL_MS = 160;
/** A page that reloads itself in a loop is drawn again no more often than this. */
const READY_GAP_MS = 250;
/** `focus` for the next block follows `edit` of the last one at once. */
const NEXT_BLOCK_MS = 60;

export interface PreviewHandle {
  frame: RefObject<HTMLIFrameElement | null>;
  src: string;
  ready: boolean;
  rects: readonly LandingRect[];
  /** Pictures on their way: the page scrolls, or a carousel turns. Their buttons hide. */
  moving: ReadonlySet<string>;
  send: (message: LandingPageMessage) => void;
}

/** Pictures that went somewhere, not the ones that only changed their size. */
function moved(before: readonly LandingRect[], after: readonly LandingRect[]): string[] {
  const places = new Map(before.map(rect => [rect.id, rect]));
  return after.flatMap(rect => {
    const old = places.get(rect.id);
    return old && (old.x !== rect.x || old.y !== rect.y) && old.w === rect.w ? [rect.id] : [];
  });
}

/** One load of one page in the isolated frame: what it is told and what it says (097). */
export function usePreview({
  content,
  page,
  mode,
  onEdit,
  onSelect,
  returnFocus
}: {
  content: FrameContent;
  page: string;
  mode: FrameMode;
  onEdit: (blockId: string, text: string) => void;
  onSelect: (mediaId: string | null) => void;
  /** Text is no longer being typed: the page's own shortcuts should work again. */
  returnFocus: () => void;
}): PreviewHandle {
  const frame = useRef<HTMLIFrameElement>(null);
  const [channel] = useState(() => crypto.randomUUID());
  const [loads, setLoads] = useState(0);
  const [edits, setEdits] = useState(0);
  const [rects, setRects] = useState<readonly LandingRect[]>([]);
  const [moving, setMoving] = useState<ReadonlySet<string>>(() => new Set());
  const [diff] = useState(() => new FrameDiff());
  const handlers = useRef({ onEdit, onSelect, returnFocus });
  handlers.current = { onEdit, onSelect, returnFocus };

  const send = useCallback(
    (message: LandingPageMessage) => postToFrame(frame.current, channel, message),
    [channel]
  );

  useEffect(() => {
    let last: readonly LandingRect[] = [];
    const movedAt = new Map<string, number>();
    const showMoving = () => {
      window.clearTimeout(still);
      const now = performance.now();
      for (const [id, at] of movedAt) if (now - at >= STILL_MS) movedAt.delete(id);
      setMoving(before =>
        before.size === movedAt.size && [...before].every(id => movedAt.has(id))
          ? before
          : new Set(movedAt.keys())
      );
      if (movedAt.size) still = window.setTimeout(showMoving, STILL_MS);
    };
    let drawing = 0;
    let still = 0;
    let readyAt = 0;
    let readyTimer = 0;
    let focusTimer = 0;
    // Set only while the person's own focus is in the frame, so a script cannot edit by itself.
    let typing: string | null = null;

    const listen = (event: MessageEvent) => {
      const message = takeFrameMessage(event, frame.current, channel);
      if (!message) return;
      const inFrame = document.activeElement === frame.current;
      if (message.type === 'ready') {
        const wait = Math.max(0, readyAt + READY_GAP_MS - performance.now());
        window.clearTimeout(readyTimer);
        readyTimer = window.setTimeout(() => {
          readyAt = performance.now();
          diff.reset();
          setLoads(count => count + 1);
        }, wait);
      } else if (message.type === 'rects') {
        for (const id of moved(last, message.rects)) movedAt.set(id, performance.now());
        showMoving();
        last = message.rects;
        drawing ||= requestAnimationFrame(() => {
          drawing = 0;
          setRects(last);
        });
      } else if (message.type === 'focus') {
        if (!inFrame) return;
        window.clearTimeout(focusTimer);
        typing = message.blockId;
        handlers.current.onSelect(message.mediaId);
        if (!message.blockId) handlers.current.returnFocus();
      } else if (message.type === 'edit') {
        if (typing !== message.blockId) return;
        typing = null;
        diff.forget(message.blockId);
        handlers.current.onEdit(message.blockId, message.text);
        setEdits(count => count + 1);
        focusTimer = window.setTimeout(() => {
          if (document.activeElement === frame.current) handlers.current.returnFocus();
        }, NEXT_BLOCK_MS);
      }
    };
    window.addEventListener('message', listen);
    return () => {
      window.removeEventListener('message', listen);
      cancelAnimationFrame(drawing);
      for (const timer of [still, readyTimer, focusTimer]) window.clearTimeout(timer);
    };
  }, [channel, diff]);

  useEffect(() => {
    if (loads) send({ type: 'mode', outline: mode.outline, highlight: mode.highlight });
  }, [loads, mode, send]);

  useEffect(() => {
    if (!loads) return;
    const message = diff.next(content);
    if (message) send(message);
  }, [loads, edits, content, diff, send]);

  const src = useMemo(
    () => pageUrl(content.previewUrl, page, channel),
    [content.previewUrl, page, channel]
  );
  return { frame, src, ready: loads > 0, rects, moving, send };
}
