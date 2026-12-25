import {
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent
} from 'react';
import { createPortal } from 'react-dom';
import { isKnowledgePlace, knowledgePlace, type KnowledgePlaceId } from '@video-compressor/shared';
import { analytics } from '../analytics/service';
import { useBrowserRoute } from '../lib/navigation';
import { parseTeamRoute, type TeamRouteQuery } from '../team/routes';
import { SPACE_HISTORY_RULES } from '../team/workspace/history-rules';
import { GuideMark, formatVideoLength } from './GuideMark';
import { knowledgeNames, placeNameKey, useWords } from './knowledge-names';
import { guideMarkState, useKnowledgeSnapshot, type GuideMarkState } from './knowledge-store';
import { LazyKnowledgePopover } from './LazyKnowledge';
import './knowledge-layer.css';

/**
 * 094 — the pins, as a layer over the product rather than a part of it.
 *
 * Nothing in a screen makes room for a pin. A place says where it is with an anchor — the
 * space's active section tab (found here by its ARIA state, the tab strip is not touched), or
 * an element carrying `data-knowledge-place="<id>"`, such as a window's title — and the layer
 * stands a pin just outside that anchor's top-right corner, so it covers no word of it. Only
 * the pin takes the pointer. A person may drag a pin aside; the offset is kept on this
 * device, per place.
 *
 * Where a pin lives:
 * - the section's pin, in a layer of its own inside the space's chrome right after the tab
 *   frame (so Tab reaches it after the last tab), under menus, dialogs, ⌘K and toasts,
 *   and only while no surface of the space is open over the section. One place for every
 *   section: in the tab row, past the last visible tab; not drawn when the tabs need «more»
 *   or the row has no room, nor where it would cover a control (isClear, a safeguard) — the
 *   atlas stays in the profile menu and ⌘K. Only its round button takes the pointer;
 * - a window's pin, portalled into that window (a modal traps Tab inside itself), above the
 *   window's own content and under the menus it raises; a popover's pin, the same way into the
 *   popover, so a press on it is not a press outside;
 * - one surface at a time: when windows or popovers stand over each other (Каталоги, then
 *   «Підмінити відео» over them), only the top one has a pin — the last that said it came and
 *   has not said it went — and the one under it gets its pin back when the top one closes.
 *
 * Geometry is read once per event, in one animation frame: the layer starting, the address
 * changing, a window with a place opening or closing (`soty:knowledge-place`), the chrome or
 * an anchor resizing, the tab strip or the page scrolling while a pin is shown, the tab frame's
 * «more» class changing. Nothing watches the page: one attribute observer on that one frame,
 * no polling, no per-frame loop.
 */

/** The pin's plate: `--control-height-md`. */
const PIN = 38;
/** Over an anchor the pin's tail sits this far in from the anchor's right edge. */
const TAIL_INSET = 14;
/** How far the `new` ring stands out of the plate (`--space-1`, guide-mark.css). */
const HALO = 4;
/** The gap between a pin and its anchor. */
const GAP = 6;
/** How far a pin may be dragged from its corner. */
const MAX_OFFSET = 240;
/** Under this a press is a press, not a drag. */
const DRAG_SLOP = 4;
const OFFSETS_KEY = 'soty.knowledge.pin-offsets.v1';

/**
 * The section's pin has one place for every section (Sirius, 21.12): in the tab row, 12 px
 * past the last visible tab, centred on the row, 34 px. Only what it says follows the active
 * section. Nothing is put into the frame — the frame measures its width for «more».
 */
const TABS_FRAME = '.team-space-tabs-frame';
/** The strip's tabs are links (components/ui/Navigation.tsx). */
const TABS = '.team-space-tabs a[href]';
/** `--space-6` + `--space-1`: the row pin's plate (guide-mark.css, `.kg-pin-body--row`). */
const ROW_PIN = 34;
/** `--space-3`: from the last tab to the row pin. */
const ROW_GAP = 12;
const ANCHOR = '[data-knowledge-place]';
/**
 * A window open over the section: the section's pin steps aside. Menus, popovers, ⌘K and
 * toasts stand above the pin's layer and need no check.
 */
const SURFACES = '[aria-modal="true"]';
/** Where an anchor's pin is portalled: a window, or a popover (`surface="none"` has no role). */
const HOSTS = '[role="dialog"],.ui-popover';
/** A surface with a place (knowledge/useKnowledgePlace.ts) says it came and went. */
const PLACE_EVENT = 'soty:knowledge-place';
/** How long a window that has just opened is watched for its title to stand still. */
const SETTLE_FOR = 2500;
/** The one more reading after it stood still. */
const CHECK_AFTER = 300;
/** How long a page without the space's chrome is looked at for it to arrive, in ms. */
const SHELL_WAIT = 5000;

type Offset = { x: number; y: number };

function readOffsets(): Record<string, Offset> {
  try {
    const raw = localStorage.getItem(OFFSETS_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, Offset>) : {};
  } catch {
    return {};
  }
}

function clampOffset(offset: Offset): Offset {
  const clamp = (value: number) =>
    Math.max(-MAX_OFFSET, Math.min(MAX_OFFSET, Number.isFinite(value) ? Math.round(value) : 0));
  return { x: clamp(offset.x), y: clamp(offset.y) };
}

function saveOffset(place: KnowledgePlaceId, offset: Offset) {
  try {
    const all = readOffsets();
    all[place] = clampOffset(offset);
    localStorage.setItem(OFFSETS_KEY, JSON.stringify(all));
  } catch {
    // A private window without storage keeps the offset until the page closes.
  }
}

/** Whether something of the space is open over the section: a dialog, the palette, a preview. */
function surfaceOpenInAddress(query: TeamRouteQuery): boolean {
  return (Object.keys(SPACE_HISTORY_RULES) as Array<keyof TeamRouteQuery>).some(key => {
    const rule = SPACE_HISTORY_RULES[key];
    if (rule !== 'open' && rule !== 'surface') return false;
    // The trash is a place in the explorer, not something over it.
    if (key === 'trash') return false;
    const value = query[key];
    return value !== null && value !== undefined && value !== false && value !== '';
  });
}

function visible(rect: DOMRect): boolean {
  return rect.width > 0 && rect.height > 0;
}

const CHROME = '.team-space-shell-chrome';
/** What a pin must not cover: anything a person reads or presses, in the chrome or the section. */
const CONTROLS = [
  'a[href]',
  'button',
  'input',
  'select',
  'textarea',
  'summary',
  '[role="button"]',
  '[role="link"]',
  '[role="tab"]',
  '[role="treeitem"]',
  '[role="row"]',
  '[role="toolbar"]',
  '[tabindex]:not([tabindex="-1"])'
].join(',');

/**
 * Whether the section's pin, its plate at (x, y), covers nothing: no control and no text of
 * the chrome (by their boxes), and no control of the section's content under it (by
 * `elementsFromPoint` over the plate, so the content is not walked). Read once per measure.
 */
export function isClear(
  chrome: Element,
  spot: { x: number; y: number },
  size: number = PIN
): boolean {
  // The `new` halo reaches this far past the plate: it must not lie on anything either.
  const box = {
    left: spot.x - HALO,
    top: spot.y - HALO,
    right: spot.x + size + HALO,
    bottom: spot.y + size + HALO
  };
  const hits = (rect: DOMRect) =>
    visible(rect) &&
    rect.left < box.right &&
    box.left < rect.right &&
    rect.top < box.bottom &&
    box.top < rect.bottom;
  // The section's own pin lives in the chrome too: it is not something it could cover.
  const ours = (node: Node) => node.parentElement?.closest('.kg-layer') != null;
  for (const control of chrome.querySelectorAll(CONTROLS))
    if (!ours(control) && hits(control.getBoundingClientRect())) return false;
  const doc = chrome.ownerDocument;
  const range = doc.createRange();
  if (typeof range.getClientRects === 'function') {
    const walker = doc.createTreeWalker(chrome, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.nodeValue?.trim() || ours(node)) continue;
      range.selectNodeContents(node);
      for (const rect of range.getClientRects()) if (hits(rect)) return false;
    }
  }
  if (typeof doc.elementsFromPoint !== 'function') return true;
  const xs = [box.left + 2, spot.x + size / 2, box.right - 2];
  const ys = [box.top + 2, spot.y + size / 2, box.bottom - 2];
  for (const x of xs)
    for (const y of ys)
      for (const element of doc.elementsFromPoint(x, y))
        if (!element.closest('.kg-layer') && element.matches(CONTROLS)) return false;
  return true;
}

export interface PinSpot {
  place: KnowledgePlaceId;
  /** `section`: the space's tab; `surface`: an anchored element. */
  kind: 'section' | 'surface';
  anchor: HTMLElement;
  /** The window or popover the anchor sits in; null for the page. */
  dialog: HTMLElement | null;
  /**
   * Over the anchor's top-right corner, its tail pointing down at it (an anchor with
   * `data-knowledge-side="above"`), beside the anchor's end, or — the section's pin — the
   * small pin in the tab row past the last tab.
   */
  side: 'above' | 'end' | 'row';
  /** The pin's top-left corner, in viewport coordinates. */
  x: number;
  y: number;
  /**
   * A window's pin whose middle is not within the window (above or below it): a reading
   * taken while the window still moved. Drawn unseen until the next reading puts it back.
   */
  outside?: boolean;
  /**
   * Where the pins' layer in the window was when the pin was read: the pin is drawn from it,
   * so a layer that moves while the title does not (on screen) still has to move the pin.
   */
  host?: { x: number; y: number };
}

/**
 * Every pin there is room for right now, one per place: the section's tab, and every anchor
 * on screen — unless a surface stands over them. `opened` is the places that said they came
 * and have not said they went, oldest first: when one of them, or any anchor in a window or a
 * popover, has a spot, only the topmost such spot stays — the latest said; among the unsaid,
 * the last in the document, since an overlay is portalled after the one it opened from.
 * Exported for the tests, which give it a document of their own.
 */
/**
 * Whether a window's pin stands off its window: its middle above or below the window (a pin
 * over its anchor may stand a pin's height above it), or more than a pin's width beside it.
 */
function outsideOf(box: DOMRect, spot: Pick<PinSpot, 'x' | 'y' | 'side'>): boolean {
  const middleX = spot.x + PIN / 2;
  const middleY = spot.y + PIN / 2;
  const above = spot.side === 'above' ? PIN + GAP : 0;
  return (
    middleY < box.top - above ||
    middleY > box.bottom ||
    middleX < box.left - PIN ||
    middleX > box.right + PIN
  );
}

/**
 * Whether the tabs run past their frame («ще» or «раніше»), read from where the tabs stand
 * now. The frame's `has-more`/`has-before` decide only where nothing is laid out: the class
 * is the shell's reading of an earlier moment and can lag behind a window made wider again.
 */
function crowded(frame: HTMLElement): boolean {
  const edge = frame.getBoundingClientRect();
  if (edge.width === 0) return frame.matches('.has-more, .has-before');
  for (const tab of frame.querySelectorAll<HTMLElement>(TABS)) {
    const rect = tab.getBoundingClientRect();
    if (visible(rect) && (rect.right > edge.right + 1 || rect.left < edge.left - 1)) return true;
  }
  return false;
}

export function findPinSpots(
  root: ParentNode,
  route: string,
  shouldShow: (place: KnowledgePlaceId) => boolean,
  opened: readonly KnowledgePlaceId[] = []
): PinSpot[] {
  const spots: PinSpot[] = [];
  const taken = new Set<KnowledgePlaceId>();
  const corner = (rect: DOMRect, side: PinSpot['side']) =>
    side === 'above'
      ? { side, x: rect.right - TAIL_INSET, y: rect.top - PIN - GAP }
      : { side, x: rect.right + GAP, y: rect.top + rect.height / 2 - PIN / 2 };

  // The topmost surface is chosen before anything is filtered: a window over another one
  // hides the lower one's pin even when its own place has no pin to show.
  let top: PinSpot | null = null;
  let topRank = -2;
  for (const anchor of root.querySelectorAll<HTMLElement>(ANCHOR)) {
    const place = anchor.getAttribute('data-knowledge-place');
    if (!isKnowledgePlace(place) || taken.has(place)) continue;
    const rect = anchor.getBoundingClientRect();
    if (!visible(rect)) continue;
    taken.add(place);
    const dialog = anchor.closest<HTMLElement>(HOSTS);
    const side = anchor.getAttribute('data-knowledge-side') === 'above' ? 'above' : 'end';
    const spot: PinSpot = { place, kind: 'surface', anchor, dialog, ...corner(rect, side) };
    if (dialog) {
      const box = dialog.getBoundingClientRect();
      spot.outside = outsideOf(box, spot);
      // The pins' layer in it is what the pin is drawn from; a window that is not positioned
      // leaves the layer to an ancestor (an overlay that slides in), which moves on its own.
      const layer = dialog.querySelector<HTMLElement>(':scope > .kg-layer');
      const origin = layer?.getBoundingClientRect() ?? box;
      spot.host = { x: origin.left, y: origin.top };
    }
    const rank = opened.lastIndexOf(place);
    // `>=`: of two unsaid ones (rank -1), the later in the document is on top.
    if ((rank !== -1 || dialog) && rank >= topRank) {
      top = spot;
      topRank = rank;
    }
    if (shouldShow(place)) spots.push(spot);
  }
  if (top) return shouldShow(top.place) ? [top] : [];

  const team = parseTeamRoute(route);
  if (team?.kind === 'space' && isKnowledgePlace(team.section) && !taken.has(team.section)) {
    const place = team.section;
    const frame = root.querySelector<HTMLElement>(TABS_FRAME);
    const over = surfaceOpenInAddress(team.query) || root.querySelector(SURFACES) !== null;
    // Tabs past the edge («more»): the row has no room for a pin.
    if (frame && !over && shouldShow(place) && !crowded(frame)) {
      const edge = frame.getBoundingClientRect();
      let last: HTMLElement | null = null;
      for (const tab of frame.querySelectorAll<HTMLElement>(TABS)) {
        const rect = tab.getBoundingClientRect();
        if (visible(rect) && rect.right <= edge.right + 1) last = tab;
      }
      const rect = last?.getBoundingClientRect();
      const row = (last?.closest('.team-space-tabs') ?? frame).getBoundingClientRect();
      const at = rect && {
        side: 'row' as const,
        x: rect.right + ROW_GAP,
        y: row.top + row.height / 2 - ROW_PIN / 2
      };
      // Room up to the frame's right edge, and — as a safeguard — nothing under the plate.
      if (
        last &&
        at &&
        edge.right - rect.right >= ROW_PIN + ROW_GAP &&
        isClear(last.closest(CHROME) ?? frame, at, ROW_PIN)
      )
        spots.push({ place, kind: 'section', anchor: last, dialog: null, ...at });
    }
  }
  return spots;
}

function sameSpots(a: PinSpot[], b: PinSpot[]): boolean {
  return (
    a.length === b.length &&
    a.every((spot, index) => {
      const other = b[index]!;
      return (
        spot.place === other.place &&
        spot.anchor === other.anchor &&
        spot.dialog === other.dialog &&
        spot.side === other.side &&
        Math.abs(spot.x - other.x) < 0.5 &&
        Math.abs(spot.y - other.y) < 0.5 &&
        !spot.outside === !other.outside &&
        Math.abs((spot.host?.x ?? 0) - (other.host?.x ?? 0)) < 0.5 &&
        Math.abs((spot.host?.y ?? 0) - (other.host?.y ?? 0)) < 0.5
      );
    })
  );
}

/** Pins a person has already been shown this session: `knowledge_guide_shown` once per place. */
const shownThisSession = new Set<KnowledgePlaceId>();

export function resetKnowledgeLayerForTests() {
  shownThisSession.clear();
}

/**
 * A finite animation running on the window, inside it, or on anything that holds it (the
 * overlay, the backdrop). The pins' own motion and a spinner that never ends do not count.
 */
function settling(dialog: HTMLElement): boolean {
  const moving = (animation: Animation) => {
    if (animation.playState !== 'running') return false;
    const effect = animation.effect;
    const end = effect?.getComputedTiming().endTime;
    if (typeof end !== 'number' || !Number.isFinite(end)) return false;
    const target = effect && 'target' in effect ? (effect as KeyframeEffect).target : null;
    return !target?.closest('.kg-layer');
  };
  const own =
    typeof dialog.getAnimations === 'function' ? dialog.getAnimations({ subtree: true }) : [];
  if (own.some(moving)) return true;
  const all = typeof document.getAnimations === 'function' ? document.getAnimations() : [];
  return all.some(animation => {
    const effect = animation.effect;
    const target = effect && 'target' in effect ? (effect as KeyframeEffect).target : null;
    return target !== null && target !== dialog && target.contains(dialog) && moving(animation);
  });
}

export function KnowledgeLayer() {
  const route = useBrowserRoute();
  const snapshot = useKnowledgeSnapshot();
  const [spots, setSpots] = useState<PinSpot[]>([]);
  const [openPlace, setOpenPlace] = useState<KnowledgePlaceId | null>(null);
  const frame = useRef<number | null>(null);
  /** The surfaces that said they came and have not said they went, oldest first. */
  const opened = useRef<KnowledgePlaceId[]>([]);
  const stateOf = useCallback(
    (place: KnowledgePlaceId) => guideMarkState(snapshot, place),
    [snapshot]
  );
  const showable = useRef<(place: KnowledgePlaceId) => boolean>(() => false);
  showable.current = place => {
    if (place === openPlace) return true;
    const state = stateOf(place);
    return state === 'new' || state === 'seen';
  };

  /*
   * After a window says it opened, its title is read every frame until it stands still for
   * three frames running (at most ~2.5 s), and once more ~300 ms later: a window that grows
   * in, whose backdrop or tabs slide into place, moves its title by transform, which no
   * observer sees, and an animation may end before anyone listens for it.
   */
  const settle = useRef<{ until: number; last: string; still: number }>({
    until: 0,
    last: '',
    still: 0
  });
  const check = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** The chrome the observers hang on (null: none on the page), and when it was last met. */
  const shell = useRef<Element | null | undefined>(undefined);
  const [shellAt, setShellAt] = useState(0);
  /** The windows of the last reading: one not among them is new to the layer. */
  const seen = useRef<Set<HTMLElement>>(new Set());
  const measure = useCallback(() => {
    if (frame.current !== null) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      const next = findPinSpots(
        document,
        `${location.pathname}${location.search}`,
        place => showable.current(place),
        opened.current
      );
      setSpots(previous => (sameSpots(previous, next) ? previous : next));
      // The chrome the observers hang on was replaced or went (another space, a reload of
      // the shell): find it again.
      if (shell.current !== undefined && document.querySelector(CHROME) !== shell.current)
        setShellAt(count => count + 1);
      const watch = settle.current;
      const windows = next.filter(spot => spot.dialog);
      // A window met for the first time (the layer came after it opened), or one still
      // animating: watch it as if it had just said it opened.
      const known = seen.current;
      seen.current = new Set(windows.map(spot => spot.dialog!));
      if (
        watch.until === 0 &&
        windows.some(spot => !known.has(spot.dialog!) || settling(spot.dialog!))
      )
        settle.current = { until: performance.now() + SETTLE_FOR, last: '', still: 0 };
      if (settle.current.until === 0) return;
      const key = windows
        .map(spot => `${Math.round(spot.x)},${Math.round(spot.y)},${spot.host?.x},${spot.host?.y}`)
        .join('|');
      const moving = windows.some(spot => settling(spot.dialog!));
      const now = settle.current;
      now.still = key === now.last && !moving ? now.still + 1 : 0;
      now.last = key;
      if (now.still < 3 && performance.now() < now.until) {
        measure();
        return;
      }
      now.until = 0;
      if (check.current !== null) clearTimeout(check.current);
      check.current = setTimeout(() => {
        check.current = null;
        measure();
      }, CHECK_AFTER);
    });
  }, []);
  const settleFrom = useCallback(() => {
    settle.current = { until: performance.now() + SETTLE_FOR, last: '', still: 0 };
    measure();
  }, [measure]);

  // The address, the snapshot or the open popover changed: read again, once.
  useLayoutEffect(() => {
    measure();
  }, [measure, route, snapshot, openPlace]);

  // A surface with a place opening or closing; the window resizing.
  useEffect(() => {
    const onPlace = (event: Event) => {
      const detail = (event as CustomEvent<{ place?: unknown; open?: unknown }>).detail;
      const place = detail?.place;
      if (isKnowledgePlace(place)) {
        // Said again (its heading arrived) keeps its rank; said gone leaves the order.
        const list = opened.current;
        if (!detail.open) opened.current = list.filter(other => other !== place);
        else if (!list.includes(place)) opened.current = [...list, place];
        if (detail.open) {
          settleFrom();
          return;
        }
      }
      measure();
    };
    window.addEventListener(PLACE_EVENT, onPlace);
    window.addEventListener('resize', measure);
    return () => {
      window.removeEventListener(PLACE_EVENT, onPlace);
      window.removeEventListener('resize', measure);
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = null;
      if (check.current !== null) clearTimeout(check.current);
      check.current = null;
    };
  }, [measure, settleFrom]);

  // While a window's pin is shown: a transition or an animation ending anywhere but in the
  // pins' own layer may have been the window settling — read again.
  const inWindow = spots.some(spot => spot.dialog);
  useEffect(() => {
    if (!inWindow) return;
    const onEnd = (event: Event) => {
      const target = event.target;
      if (target instanceof Element && target.closest('.kg-layer')) return;
      measure();
    };
    document.addEventListener('transitionend', onEnd, true);
    document.addEventListener('animationend', onEnd, true);
    return () => {
      document.removeEventListener('transitionend', onEnd, true);
      document.removeEventListener('animationend', onEnd, true);
    };
  }, [inWindow, measure]);

  // Scrolling, only while a pin is shown: the page (the chrome is sticky until it settles) or
  // the tab strip; nothing else moves an anchor.
  const showing = spots.length > 0;
  useEffect(() => {
    if (!showing) return;
    const onScroll = (event: Event) => {
      const target = event.target;
      if (
        target === document ||
        (target instanceof Element && target.classList.contains('team-space-tabs'))
      )
        measure();
    };
    window.addEventListener('scroll', onScroll, { capture: true, passive: true });
    return () => window.removeEventListener('scroll', onScroll, { capture: true });
  }, [measure, showing]);

  // The chrome and every anchor resizing; and the chrome's controls and their rows, so a chip
  // that fills in late (the space's state, the schedule) moves the section's pin out of its way.
  // Nothing wider than the chrome is watched: a section changing puts thousands of nodes in.
  const waited = useRef<string | null>(null);
  useEffect(() => {
    const chrome = document.querySelector(CHROME);
    shell.current = chrome;
    measure();
    const observer =
      typeof ResizeObserver === 'function' ? new ResizeObserver(() => measure()) : null;
    // A window's own size too: a centred window that grows moves its title without resizing it.
    if (observer)
      for (const spot of spots) {
        observer.observe(spot.anchor);
        if (spot.dialog) observer.observe(spot.dialog);
      }
    // No chrome yet (the space still loading): look for it each frame, a few seconds at most,
    // once per address.
    let look: number | null = null;
    if (!chrome && waited.current !== route && typeof requestAnimationFrame === 'function') {
      waited.current = route;
      const until = performance.now() + SHELL_WAIT;
      const next = () => {
        look = null;
        if (document.querySelector(CHROME)) setShellAt(count => count + 1);
        else if (performance.now() < until) look = requestAnimationFrame(next);
      };
      look = requestAnimationFrame(next);
    }
    const watching = typeof MutationObserver === 'function';
    const parts =
      chrome && watching
        ? new MutationObserver(records => {
            // The pins' own layer lives in the chrome; its changes are the reading's, not news.
            if (
              records.some(
                record => !(record.target instanceof Element && record.target.closest('.kg-layer'))
              )
            )
              measure();
          })
        : null;
    const around =
      chrome && watching
        ? new MutationObserver(() => {
            if (!chrome.isConnected) setShellAt(count => count + 1);
          })
        : null;
    if (chrome) {
      if (observer) {
        observer.observe(chrome);
        for (const control of chrome.querySelectorAll(CONTROLS)) {
          if (control.closest('.kg-layer')) continue;
          observer.observe(control);
          if (control.parentElement) observer.observe(control.parentElement);
        }
        // The frame, its strip and every tab, both ways (narrower, then wider again).
        const frame = chrome.querySelector(TABS_FRAME);
        if (frame) {
          observer.observe(frame);
          const strip = frame.querySelector('.team-space-tabs');
          if (strip) observer.observe(strip);
          for (const tab of frame.querySelectorAll(TABS)) observer.observe(tab);
        }
      }
      // Tabs arriving or leaving, the frame's «more» (a class, at no size change): inside the
      // chrome only. The chrome itself put away: its parent and the shell's, children only.
      parts?.observe(chrome, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['class']
      });
      const parent = chrome.parentElement;
      if (parent) around?.observe(parent, { childList: true });
      if (parent?.parentElement) around?.observe(parent.parentElement, { childList: true });
    }
    return () => {
      if (look !== null) cancelAnimationFrame(look);
      observer?.disconnect();
      parts?.disconnect();
      around?.disconnect();
    };
  }, [measure, spots, shellAt, route]);

  // An open popover whose anchor went away closes with it.
  useEffect(() => {
    if (openPlace && !spots.some(spot => spot.place === openPlace)) setOpenPlace(null);
  }, [openPlace, spots]);

  return (
    <>
      {spots.map(spot => (
        <PinPortal
          key={`${spot.place}:${spot.kind}`}
          spot={spot}
          state={(stateOf(spot.place) === 'new' ? 'new' : 'seen') as 'new' | 'seen'}
          open={openPlace === spot.place}
          onOpen={() => setOpenPlace(spot.place)}
          onClose={() => setOpenPlace(current => (current === spot.place ? null : current))}
        />
      ))}
    </>
  );
}

/**
 * One layer element per container: the window itself for a window; for the section's pin,
 * the space's chrome, right after the tab frame — a sibling, never inside the frame (it
 * measures its width for «more»), so Tab goes from the last tab to the pin; `body` for any
 * other anchor on the page. The state changes only when the host does; the cleanup sets
 * nothing, so an effect that is torn down and set up again (a Suspense boundary hiding and
 * showing the pin) cannot feed itself.
 */
function useLayerElement(spot: PinSpot): HTMLElement | null {
  const [element, setElement] = useState<HTMLElement | null>(null);
  const { dialog, kind } = spot;
  const frame = kind === 'section' ? spot.anchor.closest<HTMLElement>(TABS_FRAME) : null;
  const chrome = frame?.parentElement ?? null;
  useLayoutEffect(() => {
    const layer = document.createElement('div');
    layer.className = `kg-layer kg-layer--${dialog ? 'window' : kind}`;
    if (dialog) dialog.appendChild(layer);
    else if (frame && chrome) chrome.insertBefore(layer, frame.nextSibling);
    else document.body.appendChild(layer);
    setElement(layer);
    return () => layer.remove();
  }, [dialog, kind, frame, chrome]);
  return element?.isConnected ? element : null;
}

function PinPortal({
  spot,
  state,
  open,
  onOpen,
  onClose
}: {
  spot: PinSpot;
  state: Exclude<GuideMarkState, 'hidden'>;
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
}) {
  const { t } = useWords(knowledgeNames);
  const layer = useLayerElement(spot);
  const button = useRef<HTMLButtonElement>(null);
  const [offset, setOffset] = useState<Offset>(() =>
    clampOffset(readOffsets()[spot.place] ?? { x: 0, y: 0 })
  );
  const dragged = useRef(false);
  const label = t(placeNameKey(knowledgePlace(spot.place).labelKey));
  const length = useKnowledgeSnapshot().videos.get(spot.place)?.durationSeconds;

  useEffect(() => {
    if (shownThisSession.has(spot.place)) return;
    shownThisSession.add(spot.place);
    analytics.track('knowledge_guide_shown', {
      feature_identifier: spot.place,
      source_kind: spot.kind === 'section' ? 'section' : 'window'
    });
  }, [spot.kind, spot.place]);

  const onPointerDown = (event: ReactPointerEvent<HTMLSpanElement>) => {
    if (event.button !== 0) return;
    const start = { x: event.clientX, y: event.clientY };
    const from = offset;
    let moved = false;
    let last = from;
    dragged.current = false;
    const onMove = (move: PointerEvent) => {
      const dx = move.clientX - start.x;
      const dy = move.clientY - start.y;
      if (!moved && Math.hypot(dx, dy) < DRAG_SLOP) return;
      moved = true;
      dragged.current = true;
      last = clampOffset({ x: from.x + dx, y: from.y + dy });
      setOffset(last);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      if (moved) saveOffset(spot.place, last);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  if (!layer) return null;
  const origin = layer.getBoundingClientRect();
  // Whole pixels on the screen, not in the layer: a layer at a fractional origin would
  // otherwise put the ring between pixels and soften its edge.
  const x = Math.round(spot.x + offset.x) - origin.left;
  const y = Math.round(spot.y + offset.y) - origin.top;
  return createPortal(
    <span
      className={spot.outside ? 'kg-pin is-outside' : 'kg-pin'}
      data-knowledge-pin={spot.place}
      style={{ transform: `translate(${x}px, ${y}px)` }}
      onPointerDownCapture={onPointerDown}
    >
      <GuideMark
        ref={button}
        placeLabel={label}
        state={state}
        side={spot.side}
        length={formatVideoLength(length)}
        expanded={open}
        onPress={() => {
          // The press that ends a drag is the end of the drag, not a press.
          if (dragged.current) {
            dragged.current = false;
            return;
          }
          if (open) onClose();
          else onOpen();
        }}
      />
      {/* Its own boundary: the popover's chunk arriving must not hide the pin (and its layer)
          under the root's boundary — hiding tears the layer down, showing builds it again, and
          that was an endless loop (beta, 21.12). */}
      {open && (
        <Suspense fallback={null}>
          <LazyKnowledgePopover
            place={spot.place}
            anchor={button}
            onClose={() => {
              onClose();
              button.current?.focus();
            }}
          />
        </Suspense>
      )}
    </span>,
    layer
  );
}
