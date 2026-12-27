import { useCallback, useEffect, useRef, type RefObject } from 'react';
import type { KnowledgePlaceId } from '@video-compressor/shared';

/**
 * 094 — how a surface tells the knowledge guide where it is.
 *
 * It lives in the chunk of the first screen's windows, so it carries no list of places and no
 * layer: an element gets `data-knowledge-place`, and the window hears `soty:knowledge-place`
 * with `{ place, element, open }` when the place comes and goes. The layer
 * (KnowledgeLayer.tsx) stands the pin; a later `open: true` is a surface over an earlier one.
 */

function say(place: KnowledgePlaceId, element: HTMLElement, open: boolean) {
  dispatchEvent(new CustomEvent('soty:knowledge-place', { detail: { place, element, open } }));
}

const HEADING = 'h1,h2,h3';

/**
 * The first heading a person can see. A visually hidden one (the 1×1 px `sr-only` box, or
 * clipped away) names the window for a screen reader, but a pin stood by it would point at
 * nothing; it is passed over for the next visible heading, or the surface.
 */
function visibleHeading(surface: HTMLElement): HTMLElement | null {
  for (const heading of surface.querySelectorAll<HTMLElement>(HEADING)) {
    const { width, height } = heading.getBoundingClientRect();
    const style = getComputedStyle(heading);
    const tiny = (width > 0 || height > 0) && width <= 2 && height <= 2;
    const clipped =
      `${style.clipPath}`.startsWith('inset(50%') ||
      /^rect\(0/u.test(`${style.clip}`.replace(/\s/gu, ''));
    if (!tiny && !clipped) return heading;
  }
  return null;
}

/**
 * A window's place: its first heading carries it, or the surface itself until a heading
 * arrives. Without a place (or while the window is closed: pass `undefined`) nothing changes.

 * Both windows use it: components/Modal.tsx and the inventory Modal (components/ui/Overlay.tsx).
 */
export function useKnowledgePlace(
  surfaceRef: RefObject<HTMLElement | null>,
  place: KnowledgePlaceId | undefined
): void {
  useEffect(() => {
    const surface = place && surfaceRef.current;
    if (!surface) return;
    let element: HTMLElement = visibleHeading(surface) ?? surface;
    element.dataset.knowledgePlace = place;
    say(place, element, true);
    // A window whose content arrives later (Каталоги: a frame, then the manager) has no heading
    // yet. Watch this surface only, and only until one appears; then the place moves onto it
    // and is said again — the layer keys a pin by its place, so the pin moves, not doubles.
    let watch: MutationObserver | null = null;
    if (element === surface && typeof MutationObserver === 'function') {
      watch = new MutationObserver(() => {
        const heading = visibleHeading(surface);
        if (!heading) return;
        watch?.disconnect();
        watch = null;
        delete element.dataset.knowledgePlace;
        element = heading;
        element.dataset.knowledgePlace = place;
        say(place, element, true);
      });
      watch.observe(surface, { childList: true, subtree: true });
    }
    return () => {
      watch?.disconnect();
      delete element.dataset.knowledgePlace;
      say(place, element, false);
    };
  }, [place, surfaceRef]);
}

/**
 * The place of something that is not a window — the Studio's full-screen editor, a popover.
 * A callback ref: the element it lands on carries the place and says it came; when the
 * element goes (or the place changes) it says it went.
 */
export function useKnowledgeAnchor(
  place: KnowledgePlaceId | undefined
): (element: HTMLElement | null) => void {
  const current = useRef<HTMLElement | null>(null);
  return useCallback(
    (element: HTMLElement | null) => {
      const previous = current.current;
      if (previous === element || !place) return;
      if (previous) {
        delete previous.dataset.knowledgePlace;
        say(place, previous, false);
      }
      current.current = element;
      if (element) {
        element.dataset.knowledgePlace = place;
        say(place, element, true);
      }
    },
    [place]
  );
}
