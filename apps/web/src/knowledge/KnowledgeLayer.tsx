import {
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
import { useI18n, type TranslationKey } from '../i18n';
import { useBrowserRoute } from '../lib/navigation';
import { parseTeamRoute, type TeamRouteQuery } from '../team/routes';
import { SPACE_HISTORY_RULES } from '../team/workspace/history-rules';
import { GuideMark, formatVideoLength } from './GuideMark';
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
 * - the section's pin, in a layer of its own in `body`, under menus, dialogs, ⌘K and toasts,
 *   and only while no surface of the space is open over the section;
 * - a window's pin, portalled into that window (a modal makes everything outside it inert),
 *   above the window's own content and under the menus it raises.
 *
 * Geometry is read once per event, in one animation frame: the address changing, the chrome
 * or an anchor resizing, the tab strip or the page scrolling, an anchor arriving or leaving.
 * No polling, no per-frame loop.
 */

/** The pin's plate: `--control-height-md`. */
const PIN = 38;
/** Over an anchor the pin's tail sits this far in from the anchor's right edge. */
const TAIL_INSET = 14;
/** The gap between a pin and its anchor. */
const GAP = 6;
/** How far a pin may be dragged from its corner. */
const MAX_OFFSET = 240;
/** Under this a press is a press, not a drag. */
const DRAG_SLOP = 4;
const OFFSETS_KEY = 'soty.knowledge.pin-offsets.v1';

const SECTION_TAB =
  '.team-space-tabs [role="tab"][aria-selected="true"], .team-space-tabs [aria-current="page"]';
const ANCHOR = '[data-knowledge-place]';
/** What is open over a section: any of these, and the section's pin steps aside. */
const SURFACES = '[aria-modal="true"], [role="menu"], .ui-popover:not(.kg-popover)';
const WATCHED = `${ANCHOR}, ${SURFACES}, [role="dialog"], .team-space-tabs`;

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

export interface PinSpot {
  place: KnowledgePlaceId;
  /** `section`: the space's tab; `surface`: an anchored element. */
  kind: 'section' | 'surface';
  anchor: HTMLElement;
  /** The window the anchor sits in; null for the page. */
  dialog: HTMLElement | null;
  /**
   * Over the anchor's top-right corner, its tail pointing down at it (the section's tab, or an
   * anchor with `data-knowledge-side="above"`), or beside the anchor's end.
   */
  side: 'above' | 'end';
  /** The pin's top-left corner, in viewport coordinates. */
  x: number;
  y: number;
}

/**
 * Every pin there is room for right now, one per place: the section's tab, and every anchor
 * on screen. Exported for the tests, which give it a document of their own.
 */
export function findPinSpots(
  root: ParentNode,
  route: string,
  shouldShow: (place: KnowledgePlaceId) => boolean
): PinSpot[] {
  const spots: PinSpot[] = [];
  const taken = new Set<KnowledgePlaceId>();
  const corner = (rect: DOMRect, side: PinSpot['side']) =>
    side === 'above'
      ? { side, x: rect.right - TAIL_INSET, y: rect.top - PIN - GAP }
      : { side, x: rect.right + GAP, y: rect.top + rect.height / 2 - PIN / 2 };

  for (const anchor of root.querySelectorAll<HTMLElement>(ANCHOR)) {
    const place = anchor.getAttribute('data-knowledge-place');
    if (!isKnowledgePlace(place) || taken.has(place) || !shouldShow(place)) continue;
    const rect = anchor.getBoundingClientRect();
    if (!visible(rect)) continue;
    taken.add(place);
    const dialog = anchor.closest<HTMLElement>('[role="dialog"]');
    const side = anchor.getAttribute('data-knowledge-side') === 'above' ? 'above' : 'end';
    spots.push({ place, kind: 'surface', anchor, dialog, ...corner(rect, side) });
  }

  const team = parseTeamRoute(route);
  if (team?.kind === 'space' && isKnowledgePlace(team.section) && !taken.has(team.section)) {
    const place = team.section;
    const tab = root.querySelector<HTMLElement>(SECTION_TAB);
    const strip = tab?.closest<HTMLElement>('.team-space-tabs') ?? null;
    const over =
      surfaceOpenInAddress(team.query) ||
      [...root.querySelectorAll<HTMLElement>(SURFACES)].some(
        element => !element.closest('.kg-layer, .kg-popover')
      );
    if (tab && strip && !over && shouldShow(place)) {
      const rect = tab.getBoundingClientRect();
      const frame = strip.getBoundingClientRect();
      // A tab scrolled past the strip's edge on a narrow window has no pin.
      const inFrame = rect.left >= frame.left - 1 && rect.right <= frame.right + 1;
      if (visible(rect) && inFrame)
        spots.push({ place, kind: 'section', anchor: tab, dialog: null, ...corner(rect, 'above') });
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
        Math.abs(spot.y - other.y) < 0.5
      );
    })
  );
}

/** Pins a person has already been shown this session: `knowledge_guide_shown` once per place. */
const shownThisSession = new Set<KnowledgePlaceId>();

export function resetKnowledgeLayerForTests() {
  shownThisSession.clear();
}

export function KnowledgeLayer() {
  const route = useBrowserRoute();
  const snapshot = useKnowledgeSnapshot();
  const [spots, setSpots] = useState<PinSpot[]>([]);
  const [openPlace, setOpenPlace] = useState<KnowledgePlaceId | null>(null);
  const frame = useRef<number | null>(null);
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

  const measure = useCallback(() => {
    if (frame.current !== null) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      const next = findPinSpots(document, `${location.pathname}${location.search}`, place =>
        showable.current(place)
      );
      setSpots(previous => (sameSpots(previous, next) ? previous : next));
    });
  }, []);

  // The address, the snapshot or the open popover changed: read again, once.
  useLayoutEffect(() => {
    measure();
  }, [measure, route, snapshot, openPlace]);

  // Anchors and surfaces arriving or leaving.
  useEffect(() => {
    const observer = new MutationObserver(records => {
      for (const record of records) {
        if (record.type === 'attributes') {
          measure();
          return;
        }
        for (const node of [...record.addedNodes, ...record.removedNodes]) {
          if (!(node instanceof Element)) continue;
          if (node.closest('.kg-layer')) continue;
          if (node.matches(WATCHED) || node.querySelector(WATCHED)) {
            measure();
            return;
          }
        }
      }
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-knowledge-place', 'aria-modal']
    });
    const onScroll = (event: Event) => {
      const target = event.target;
      // The page (the chrome is sticky until it settles) or the tab strip; nothing else moves an anchor.
      if (
        target === document ||
        (target instanceof Element && target.classList.contains('team-space-tabs'))
      )
        measure();
    };
    window.addEventListener('scroll', onScroll, { capture: true, passive: true });
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      window.removeEventListener('scroll', onScroll, { capture: true });
      window.removeEventListener('resize', measure);
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = null;
    };
  }, [measure]);

  // The chrome and every anchor resizing.
  useEffect(() => {
    if (typeof ResizeObserver !== 'function') return;
    const observer = new ResizeObserver(() => measure());
    const chrome = document.querySelector('.team-space-shell-chrome');
    if (chrome) observer.observe(chrome);
    for (const spot of spots) observer.observe(spot.anchor);
    return () => observer.disconnect();
  }, [measure, spots]);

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

/** One layer element per container: `body` for the page, the window itself for a window. */
function useLayerElement(dialog: HTMLElement | null, kind: PinSpot['kind']): HTMLElement | null {
  const [element, setElement] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const host = dialog ?? document.body;
    const layer = document.createElement('div');
    layer.className = `kg-layer kg-layer--${dialog ? 'window' : kind}`;
    host.appendChild(layer);
    setElement(layer);
    return () => {
      layer.remove();
      setElement(null);
    };
  }, [dialog, kind]);
  return element;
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
  const { t } = useI18n();
  const layer = useLayerElement(spot.dialog, spot.kind);
  const button = useRef<HTMLButtonElement>(null);
  const [offset, setOffset] = useState<Offset>(() =>
    clampOffset(readOffsets()[spot.place] ?? { x: 0, y: 0 })
  );
  const dragged = useRef(false);
  const label = t(knowledgePlace(spot.place).labelKey as TranslationKey);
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
  const x = spot.x - origin.left + offset.x;
  const y = spot.y - origin.top + offset.y;
  return createPortal(
    <span
      className="kg-pin"
      data-knowledge-pin={spot.place}
      style={{ transform: `translate(${Math.round(x)}px, ${Math.round(y)}px)` }}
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
      {open && (
        <LazyKnowledgePopover
          place={spot.place}
          anchor={button}
          onClose={() => {
            onClose();
            button.current?.focus();
          }}
        />
      )}
    </span>,
    layer
  );
}
