import { useLayoutEffect, useState, type CSSProperties, type RefObject } from 'react';

/** Room an arrow keeps from the ends of its layer. */
const CORNER = 24;

/**
 * Fixed-position placement for a layer rendered outside its anchor's DOM.
 *
 * The inventory's own: `Popover` (and every menu built on it) is placed here.
 * It lived beside the shim until 070 (T034), as if a screen could pick it up;
 * no screen does, and none should — a screen asks for a `Popover`.
 *
 * A popover inside a list card is clipped by the card: the card hides its overflow for its
 * status rail and skips rendering off-screen (`content-visibility`), and both clip anything
 * that spills past its edge. The layer is therefore portalled to the body and placed here
 * — under the anchor when there is room, above it when there is more room there, and never
 * past the viewport's sides. Re-placed on scroll and resize for as long as it is open.
 */
export function useAnchoredLayer(
  anchor: RefObject<HTMLElement | null>,
  layer: RefObject<HTMLElement | null>,
  open: boolean,
  options: {
    align?: 'start' | 'end';
    side?: 'top' | 'bottom';
    gap?: number;
    matchWidth?: boolean;
    /**
     * Floor for the layer's width when it matches its anchor's.
     *
     * A control sized to its own short text — a language chip in a row — would otherwise
     * open a list too narrow to read the names in. The placement below is told the real
     * width rather than left to discover it from a stylesheet, so the layer still cannot
     * run off the right of the window.
     */
    minWidth?: number;
    maxHeight?: number;
    /** Keeps the layer between the sides of the dialog its anchor stands in, not only the window's. */
    insideDialog?: boolean;
  } = {}
): CSSProperties | null {
  const [style, setStyle] = useState<CSSProperties | null>(null);
  const {
    align = 'start',
    side = 'bottom',
    gap = 4,
    matchWidth = false,
    minWidth = 0,
    maxHeight = Infinity,
    insideDialog = false
  } = options;
  useLayoutEffect(() => {
    if (!open) {
      setStyle(null);
      return;
    }
    const place = () => {
      const anchorElement = anchor.current;
      const layerElement = layer.current;
      if (!anchorElement || !layerElement) return;
      const rect = anchorElement.getBoundingClientRect();
      const margin = 8;
      const viewport = window.visualViewport;
      const viewportLeft = viewport?.offsetLeft ?? 0;
      const viewportTop = viewport?.offsetTop ?? 0;
      const viewportWidth = viewport?.width ?? window.innerWidth;
      const viewportHeight = viewport?.height ?? window.innerHeight;
      const dialog = insideDialog
        ? anchorElement.closest('.ui-modal')?.getBoundingClientRect()
        : undefined;
      const leftEdge = Math.max(viewportLeft, dialog?.left ?? viewportLeft) + margin;
      const viewportRight = viewportLeft + viewportWidth;
      const rightEdge = Math.min(viewportRight, dialog?.right ?? viewportRight) - margin;
      // Never reserve more header space than a very short viewport can hold.
      const topEdge = Math.min(
        Math.max(viewportTop, topBarHeight()) + margin,
        viewportTop + viewportHeight - margin
      );
      const bottomEdge = Math.max(topEdge, viewportTop + viewportHeight - margin);
      const availableWidth = Math.max(0, rightEdge - leftEdge);
      const width = Math.min(
        availableWidth,
        Math.max(minWidth, matchWidth ? rect.width : layerElement.offsetWidth)
      );
      // scrollHeight retains the full content height after maxHeight clips the
      // surface. Measuring only offsetHeight made a clipped menu forget its
      // size and flip back below the trigger on the next resize.
      const height = Math.max(layerElement.offsetHeight, layerElement.scrollHeight);
      const below = Math.max(0, bottomEdge - Math.max(topEdge, rect.bottom + gap));
      const above = Math.max(0, Math.min(bottomEdge, rect.top - gap) - topEdge);
      const wanted = Math.min(height, maxHeight);
      const upward =
        side === 'top' ? wanted <= above || above >= below : wanted > below && above > below;
      // On a short window neither side may fit even one complete action.
      // Use the free viewport then, rather than a sliver beside the trigger.
      const useViewport = Math.max(above, below) < Math.min(wanted, 120);
      // A layer that fits the window but neither side of its trigger slides over the trigger
      // and shows whole (070 T069): a calendar under a phone's toolbar opened as a 344 px
      // scrolled sliver, its month and weekdays out of sight above.
      const slides =
        !useViewport && wanted > (upward ? above : below) && wanted <= bottomEdge - topEdge;
      const shown = Math.max(
        0,
        Math.min(wanted, useViewport || slides ? bottomEdge - topEdge : upward ? above : below)
      );
      const preferredTop = useViewport
        ? topEdge
        : upward
          ? rect.top - gap - shown
          : rect.bottom + gap;
      const top = Math.max(topEdge, Math.min(preferredTop, bottomEdge - shown));
      const preferred = align === 'end' ? rect.right - width : rect.left;
      const left = Math.max(leftEdge, Math.min(preferred, rightEdge - width));
      const middle = (rect.left + rect.right) / 2 - left;
      setStyle({
        // For a layer that draws an arrow: where along it the anchor's middle is, and which edge
        // faces the anchor. Clear of the rounded corners, however far the layer had to slide.
        ['--anchored-x' as string]: `${Math.max(CORNER, Math.min(middle, width - CORNER))}px`,
        ['--anchored-y' as string]: upward ? '100%' : '0%',
        ['--anchored-turn' as string]: upward ? '225deg' : '45deg',
        position: 'fixed',
        top,
        left,
        right: 'auto',
        bottom: 'auto',
        width: matchWidth ? width : undefined,
        minWidth: Math.min(minWidth, availableWidth),
        maxWidth: availableWidth,
        maxHeight: shown,
        /* Above the dialog stack: what raises an anchored surface is very often
           a dialog — the row menu inside the task editor, the sort menu inside
           the updater — and the pre-024 rung sat below `--layer-modal`, so the
           first menu ever opened from inside a dialog rendered behind it. */
        zIndex: 'var(--layer-anchored)' as unknown as number,
        transformOrigin: `${align === 'end' ? 'right' : 'left'} ${upward ? 'bottom' : 'top'}`
      });
    };
    place();
    window.addEventListener('resize', place);
    document.addEventListener('scroll', place, true);
    window.visualViewport?.addEventListener('resize', place);
    window.visualViewport?.addEventListener('scroll', place);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place);
    if (anchor.current) observer?.observe(anchor.current);
    if (layer.current) observer?.observe(layer.current);
    const contentObserver = new MutationObserver(place);
    if (layer.current) {
      contentObserver.observe(layer.current, {
        childList: true,
        subtree: true,
        characterData: true
      });
    }
    return () => {
      window.removeEventListener('resize', place);
      document.removeEventListener('scroll', place, true);
      window.visualViewport?.removeEventListener('resize', place);
      window.visualViewport?.removeEventListener('scroll', place);
      observer?.disconnect();
      contentObserver.disconnect();
    };
  }, [open, anchor, layer, align, side, gap, matchWidth, minWidth, maxHeight, insideDialog]);
  return style;
}

function topBarHeight(): number {
  const value = getComputedStyle(document.documentElement).getPropertyValue('--topbar-h');
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 62;
}
