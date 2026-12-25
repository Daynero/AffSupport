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

/** How long a page that has loaded may say nothing. */
const SILENT_MS = 1_500;
/** How long the frame must stand still before the buttons come back over it. */
const STILL_MS = 160;
/** A page that reloads itself in a loop is drawn again no more often than this. */
const READY_GAP_MS = 250;
/** `focus` for the next block follows `edit` of the last one at once. */
const NEXT_BLOCK_MS = 60;
/** The words come back from the frame at once; a frame that is silent is not waited for. */
const FINISH_MS = 300;
/** A page that has said nothing for this long has not opened. */
const OPEN_MS = 15_000;
/** Blocks that follow one another faster than this are not a person's work: one step together. */
const HAND_MS = 500;
/** More edits than this in a second, and the rest are thrown away. */
const MOST_EDITS = 5;

/**
 * The person has pressed something in the last seconds, here or in the frame: the browser counts
 * a press in a frame for the page around it too, and a script cannot make one up.
 */
const byHand = () => navigator.userActivation?.isActive !== false;

/** What the editor may ask of the page on the stage. */
export interface StageControl {
  /** A block is being typed in. */
  editing: () => boolean;
  /** Takes what is typed, as a click elsewhere would. */
  finish: () => Promise<void>;
}

export interface PreviewHandle extends StageControl {
  frame: RefObject<HTMLIFrameElement | null>;
  src: string;
  ready: boolean;
  /** There is something to see in the frame: before that it is white. */
  drawn: boolean;
  /** It did not open. */
  stuck: boolean;
  /** For the frame's `load`. */
  loaded: () => void;
  rects: readonly LandingRect[];
  /** Pictures on their way: the page scrolls, or a carousel turns. Their buttons hide. */
  moving: ReadonlySet<string>;
  /** The link under the pointer. */
  link: LandingRect | null;
  send: (message: LandingPageMessage) => void;
  /** Draws the sizes as they are written, over the ones tried on. */
  redraw: () => void;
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
  onEditing,
  onSelect,
  onGo,
  returnFocus
}: {
  content: FrameContent;
  page: string;
  mode: FrameMode;
  /**
   * `language`: the one the block stood in when the person began to type. `group`: one step of
   * Undo; edits nobody made by hand are all one, so they cannot push the real steps out.
   */
  onEdit: (blockId: string, text: string, language: string, group: string) => void;
  onEditing: (editing: boolean) => void;
  onSelect: (mediaId: string | null) => void;
  /** A link was pressed with Ctrl or ⌘. */
  onGo: (linkId: string) => void;
  /** Text is no longer being typed: the page's own shortcuts should work again. */
  returnFocus: () => void;
}): PreviewHandle {
  const frame = useRef<HTMLIFrameElement>(null);
  const [channel] = useState(() => crypto.randomUUID());
  const [loads, setLoads] = useState(0);
  const [edits, setEdits] = useState(0);
  const [rects, setRects] = useState<readonly LandingRect[]>([]);
  const [moving, setMoving] = useState<ReadonlySet<string>>(() => new Set());
  const [link, setLink] = useState<LandingRect | null>(null);
  const [diff] = useState(() => new FrameDiff());
  const [stuck, setStuck] = useState(false);
  const [drawn, setDrawn] = useState(false);
  /** The landing went to another address by itself, so its scripts are off. */
  const [still, setStill] = useState(false);
  const { language } = content;
  const handlers = useRef({ onEdit, onEditing, onSelect, onGo, returnFocus, language });
  handlers.current = { onEdit, onEditing, onSelect, onGo, returnFocus, language };
  // Set only by a press with the focus in the frame, so a script cannot edit by itself.
  const typing = useRef<{ blockId: string; language: string } | null>(null);
  const finished = useRef<() => void>(() => {});
  /** The page in the frame has spoken since the frame loaded last. */
  const spoken = useRef(false);
  const silent = useRef(0);

  const setTyping = useCallback((blockId: string | null) => {
    if (blockId === (typing.current?.blockId ?? null)) return;
    typing.current = blockId === null ? null : { blockId, language: handlers.current.language };
    handlers.current.onEditing(blockId !== null);
    if (blockId === null) finished.current();
  }, []);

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
    let editedAt: number[] = [];
    let group = '';
    const openTimer = window.setTimeout(() => setStuck(true), OPEN_MS);

    const listen = (event: MessageEvent) => {
      const message = takeFrameMessage(event, frame.current, channel);
      if (!message) return;
      const inFrame = document.activeElement === frame.current;
      if (message.type === 'ready') {
        window.clearTimeout(openTimer);
        window.clearTimeout(silent.current);
        spoken.current = true;
        setStuck(false);
        // The page loaded anew under the hands: nothing is typed in it.
        setTyping(null);
        setLink(null);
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
          // Told from the page's own frame of animation, so it has been painted.
          setDrawn(true);
        });
      } else if (message.type === 'focus') {
        if (!message.blockId) setTyping(null);
        if (!inFrame) return;
        // Typing starts with a press; with no hand on anything it is a script talking. The words
        // themselves may come much later, when the person leaves the window after a pause.
        if (message.blockId && !byHand()) return;
        window.clearTimeout(focusTimer);
        setTyping(message.blockId);
        handlers.current.onSelect(message.mediaId);
        if (!message.blockId) handlers.current.returnFocus();
      } else if (message.type === 'edit') {
        const typed = typing.current;
        if (typed?.blockId !== message.blockId) return;
        diff.forget(message.blockId);
        const now = performance.now();
        const last = editedAt.at(-1);
        editedAt = editedAt.filter(at => now - at < 1000);
        if (editedAt.length < MOST_EDITS) {
          editedAt.push(now);
          if (!byHand()) group = 'typed';
          else if (last === undefined || now - last >= HAND_MS || group === 'typed')
            group = `typed:${crypto.randomUUID()}`;
          handlers.current.onEdit(message.blockId, message.text, typed.language, group);
        }
        setTyping(null);
        setEdits(count => count + 1);
        focusTimer = window.setTimeout(() => {
          if (document.activeElement === frame.current) handlers.current.returnFocus();
        }, NEXT_BLOCK_MS);
      } else if (message.type === 'link') setLink(message.rect);
      else if (message.type === 'go') {
        if (inFrame && byHand()) handlers.current.onGo(message.linkId);
      }
    };
    window.addEventListener('message', listen);
    return () => {
      window.removeEventListener('message', listen);
      cancelAnimationFrame(drawing);
      for (const timer of [still, readyTimer, focusTimer, openTimer, silent.current])
        window.clearTimeout(timer);
      setTyping(null);
    };
  }, [channel, diff, setTyping]);

  useEffect(() => {
    if (loads) send({ type: 'mode', outline: mode.outline, highlight: mode.highlight });
  }, [loads, mode, send]);

  useEffect(() => {
    if (!loads) return;
    const message = diff.next(content);
    if (message) send(message);
  }, [loads, edits, content, diff, send]);

  const editing = useCallback(() => typing.current !== null, []);
  const finish = useCallback(() => {
    if (!typing.current) return Promise.resolve();
    return new Promise<void>(resolve => {
      const timer = window.setTimeout(resolve, FINISH_MS);
      finished.current = () => {
        window.clearTimeout(timer);
        resolve();
      };
      handlers.current.returnFocus();
    });
  }, []);
  const redraw = useCallback(() => {
    diff.touch();
    setEdits(count => count + 1);
  }, [diff]);

  const src = useMemo(
    () => pageUrl(content.previewUrl, page, channel, still),
    [content.previewUrl, page, channel, still]
  );
  const ready = loads > 0;
  /**
   * Something loaded in the frame. When it is not the landing, it went away by itself: many send
   * their visitor on. It comes back without its scripts, and if that is no help the person is told.
   */
  const loaded = useCallback(() => {
    setDrawn(true);
    window.clearTimeout(silent.current);
    if (!spoken.current)
      silent.current = window.setTimeout(
        () => (still ? setStuck(true) : setStill(true)),
        SILENT_MS
      );
    spoken.current = false;
  }, [still]);
  return {
    frame,
    src,
    ready,
    drawn,
    loaded,
    stuck,
    rects,
    moving,
    link,
    send,
    editing,
    finish,
    redraw
  };
}
