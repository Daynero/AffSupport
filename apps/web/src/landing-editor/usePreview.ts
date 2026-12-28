import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type {
  LandingEditState,
  LandingFree,
  LandingPageMessage,
  LandingScroll,
  LandingRect,
  LandingStepKey,
  LandingTarget
} from '@video-compressor/shared';
import {
  FrameDiff,
  pageUrl,
  postToFrame,
  takeFrameMessage,
  type FrameContent,
  type FrameLayout,
  type FrameMode,
  type SizeTrial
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
/** How long the frame may look for the middle of what is seen. */
const MIDDLE_MS = 500;
/** How long the page may take to say where a picture lifted by its button is. */
const FLOAT_MS = 2000;
/** A page opened anew that does not say it is scrolled is shown as it stands. */
const RESUME_MS = 2_500;
const MOST_ASKS = 4;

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
  /** The place across the page nearest to the middle of what is seen. */
  middle: () => Promise<LandingTarget | null>;
  /** Takes the focus: what had it is gone. */
  focus: () => void;
}

/** A picture on its way: where it would stand if it were let go now, and next to what words. */
export interface Carry {
  id: string;
  to: LandingTarget | null;
  near: string;
}

const isThere = (one: LandingScroll, other: LandingScroll) =>
  Math.abs(one.y - other.y) <= 1 &&
  one.near?.at === other.near?.at &&
  Math.abs((one.near?.top ?? 0) - (other.near?.top ?? 0)) <= 1;
const isSame = (one: LandingTarget | null, other: LandingTarget | null) =>
  one?.at === other?.at && one?.side === other?.side;

/** The frame is not believed: only what this page has goes only where this page has a place. */
export const mayStand = ({ spots, media }: FrameLayout, id: string | null, to: LandingTarget) =>
  (id === null || media.includes(id)) &&
  spots.some(({ at, sides }) => at === to.at && sides.includes(to.side));

export interface PreviewHandle extends Omit<StageControl, 'focus'> {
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
  /** The picture being carried. */
  carry: Carry | null;
  /** A picture is pressed in the frame. */
  pressed: boolean;
  /** Nothing is pressed any more, whatever the frame has heard. */
  release: () => void;
  /** Carries it by a handle of Soty's own; the place is in the pixels of the page. */
  drag: (id: string, phase: 'move' | 'drop' | 'cancel', x?: number, y?: number) => void;
  /** Carries it with the keys. */
  step: (id: string, key: LandingStepKey) => void;
  /** Takes it out of the flow with these places, seen where it is seen now. */
  float: (id: string, places: FrameContent) => void;
  /** Opened anew over the page that is seen, it stands and looks the same as that one. */
  resumed: boolean;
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
  trial,
  page,
  mode,
  opened,
  resume,
  onEdit,
  onEditing,
  onSelect,
  onGo,
  onMove,
  onFree,
  onScroll,
  returnFocus
}: {
  content: FrameContent;
  /** A size being tried on. */
  trial: SizeTrial | null;
  page: string;
  mode: FrameMode;
  /** The landing as it was laid out when the frame was opened. */
  opened: LandingEditState;
  /** How far to scroll it before it is shown; null: not now. */
  resume: (() => LandingScroll) | null;
  /**
   * `language`: the one the block stood in when the person began to type. `group`: one step of
   * Undo; edits nobody made by hand are all one, so they cannot push the real steps out.
   */
  onEdit: (blockId: string, text: string, language: string, group: string) => void;
  onEditing: (editing: boolean) => void;
  onSelect: (mediaId: string | null) => void;
  /** A link was pressed with Ctrl or ⌘. */
  onGo: (linkId: string) => void;
  /** A picture was put next to something else. */
  onMove: (mediaId: string, to: LandingTarget) => void;
  /** Over the page: so far from its place, `x` in per cent of the width it is seen with. */
  onFree: (mediaId: string, free: LandingFree) => void;
  onScroll: (to: LandingScroll) => void;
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
  const [diff] = useState(() => new FrameDiff(opened));
  const [stuck, setStuck] = useState(false);
  const [drawn, setDrawn] = useState(false);
  /** The landing went to another address by itself, so its scripts are off. */
  const [still, setStill] = useState(false);
  const [carry, setCarry] = useState<Carry | null>(null);
  const [resumed, setResumed] = useState(false);
  /** Where a page opened anew was asked to be: its own number may differ until all has loaded. */
  const scrolledTo = useRef<LandingScroll>({ y: 0 });
  const [pressed, setPressed] = useState(false);
  const { language, layout } = content;
  const latest = {
    onEdit,
    onEditing,
    onSelect,
    onGo,
    onMove,
    onFree,
    onScroll,
    returnFocus,
    language,
    layout,
    resume
  };
  const handlers = useRef(latest);
  handlers.current = latest;
  /** As `carry`; `asked`: the person took hold of a handle here, so the frame may answer. */
  const carried = useRef<{ now: Carry | null; asked: string | null; floating: string | null }>({
    now: null,
    asked: null,
    floating: null
  });
  const middleTold = useRef<(to: LandingTarget | null) => void>(() => {});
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
    let movedTimes: number[] = [];
    let group = '';
    let asks = 0;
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
        setPressed(false);
        setCarry((carried.current.now = null));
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
      } else if (message.type === 'hold') setPressed(message.on);
      else if (message.type === 'spot') {
        const { now, asked } = carried.current;
        const { id, to, near } = message;
        if (id === null) {
          carried.current.asked = null;
          // The click after it is hushed, so nothing else would give the page its shortcuts back.
          if (inFrame && !typing.current) handlers.current.returnFocus();
          return setCarry((carried.current.now = null));
        }
        // Taken by a hand: later the browser forgets the press, however long it is carried.
        if (now?.id !== id && asked !== id && !(inFrame && byHand())) return;
        const { layout } = handlers.current;
        if (!layout.media.includes(id) || (to && !mayStand(layout, id, to))) return;
        setCarry((carried.current.now = { id, to, near }));
      } else if (message.type === 'move') {
        const { now } = carried.current;
        const { id, to } = message;
        carried.current.asked = null;
        if (now?.id !== id || !isSame(now.to, to)) return;
        // One hold, one move: the next one needs a hand again.
        setCarry((carried.current.now = null));
        const at = performance.now();
        movedTimes = movedTimes.filter(time => at - time < 1000);
        if (movedTimes.length >= MOST_EDITS || !mayStand(handlers.current.layout, id, to)) return;
        movedTimes.push(at);
        handlers.current.onMove(id, to);
      } else if (message.type === 'free') {
        const { now, floating } = carried.current;
        const { id, x, y } = message;
        const { media, free } = handlers.current.layout;
        const over = free.free.includes(id) || free.phone.includes(id);
        if (!media.includes(id) || (floating !== id && !(over && now?.id === id))) return;
        carried.current.floating = carried.current.asked = null;
        setCarry((carried.current.now = null));
        const at = performance.now();
        movedTimes = movedTimes.filter(time => at - time < 1000);
        if (movedTimes.length >= MOST_EDITS) return;
        movedTimes.push(at);
        handlers.current.onFree(id, { x, y });
      } else if (message.type === 'middle') middleTold.current(message.to);
      else if (message.type === 'scrolled') {
        const { y, near } = message;
        handlers.current.onScroll(near ? { y, near } : { y });
        const { resume } = handlers.current;
        if (!message.asked || !resume) return;
        // The page that is seen went on meanwhile.
        const to = resume();
        if (!isThere(to, scrolledTo.current) && asks < MOST_ASKS) {
          asks += 1;
          scrolledTo.current = to;
          postToFrame(frame.current, channel, { type: 'scroll', ...to });
        } else setResumed(true);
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
    const spots = layout.spots.map(({ at, sides }) => ({ at, sides }));
    send({
      type: 'spots',
      spots,
      media: [...layout.media],
      placed: { ...layout.placed },
      free: layout.free
    });
  }, [loads, layout, send]);

  useEffect(() => {
    if (!loads) return;
    const message = diff.next(content, trial);
    if (message) send(message);
  }, [loads, edits, content, trial, diff, send]);

  const waits = resume !== null;
  useEffect(() => {
    if (!loads || !waits || resumed) return;
    scrolledTo.current = handlers.current.resume?.() ?? { y: 0 };
    send({ type: 'scroll', ...scrolledTo.current });
    const timer = window.setTimeout(() => setResumed(true), RESUME_MS);
    return () => window.clearTimeout(timer);
  }, [loads, waits, resumed, send]);

  const drag = useCallback<PreviewHandle['drag']>(
    (id, phase, x = 0, y = 0) => {
      if (phase === 'move') carried.current.asked = id;
      else if (phase === 'cancel') carried.current.asked = null;
      send({ type: 'drag', id, phase, x, y });
    },
    [send]
  );
  const step = useCallback<PreviewHandle['step']>(
    (id, key) => {
      if (key === 'cancel') carried.current.asked = null;
      else if (key !== 'drop') carried.current.asked = id;
      send({ type: 'step', id, key });
    },
    [send]
  );
  const floatTimer = useRef(0);
  useEffect(() => () => window.clearTimeout(floatTimer.current), []);
  const float = useCallback<PreviewHandle['float']>(
    (id, places) => {
      carried.current.floating = id;
      window.clearTimeout(floatTimer.current);
      // An answer that never came is not waited for: later the page would move it by itself.
      floatTimer.current = window.setTimeout(() => (carried.current.floating = null), FLOAT_MS);
      send({ type: 'free', id, css: diff.sizes(places) });
    },
    [diff, send]
  );
  const middle = useCallback(
    () =>
      new Promise<LandingTarget | null>(resolve => {
        const answer = (to: LandingTarget | null) => {
          window.clearTimeout(timer);
          middleTold.current = () => {};
          resolve(to && mayStand(handlers.current.layout, null, to) ? to : null);
        };
        const timer = window.setTimeout(() => answer(null), MIDDLE_MS);
        middleTold.current = answer;
        send({ type: 'middle' });
      }),
    [send]
  );

  const release = useCallback(() => setPressed(false), []);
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

  const src = useMemo(
    () => pageUrl(content.previewUrl, page, channel, { still }),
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
    carry,
    pressed,
    release,
    drag,
    step,
    float,
    resumed,
    send,
    editing,
    finish,
    middle
  };
}
