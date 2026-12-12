import { useCallback, useEffect, useRef, useState, type PointerEvent, type RefObject } from 'react';

/**
 * Where the assistant's corner button stands, and moving it by hand (owner, 2026-12-05: «треба
 * щоб не перекривав або можна було посунути, типу затримати — він хапається і тягається»). It
 * sat over the last columns of the accounts table with nothing to do about it.
 *
 * Pressed, held and pulled, it follows the pointer; let go, it stays there, in this browser
 * (localStorage), on every page. A press that does not travel is still a click. It never leaves
 * the window: the place is kept as a distance from the right and bottom edges and is clamped
 * to the window again whenever the window changes size.
 */

export const ASSISTANT_POSITION_KEY = 'soty.assistant.position';
/** How far a press has to travel before it is a drag and not a click. */
export const ASSISTANT_DRAG_THRESHOLD = 6;
/** The least room kept between the button and the window's edge. */
export const ASSISTANT_EDGE = 8;

export interface AssistantPosition {
  /** Distance from the window's right edge to the button's, px. */
  right: number;
  /** Distance from the window's bottom edge to the button's, px. */
  bottom: number;
}

export function clampAssistantPosition(
  position: AssistantPosition,
  size: { width: number; height: number },
  viewport: { width: number; height: number }
): AssistantPosition {
  const maxRight = Math.max(ASSISTANT_EDGE, viewport.width - size.width - ASSISTANT_EDGE);
  const maxBottom = Math.max(ASSISTANT_EDGE, viewport.height - size.height - ASSISTANT_EDGE);
  return {
    right: Math.round(Math.min(maxRight, Math.max(ASSISTANT_EDGE, position.right))),
    bottom: Math.round(Math.min(maxBottom, Math.max(ASSISTANT_EDGE, position.bottom)))
  };
}

export function readAssistantPosition(): AssistantPosition | null {
  try {
    const raw = localStorage.getItem(ASSISTANT_POSITION_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as unknown;
    if (
      typeof value === 'object' &&
      value !== null &&
      Number.isFinite((value as AssistantPosition).right) &&
      Number.isFinite((value as AssistantPosition).bottom)
    )
      return {
        right: (value as AssistantPosition).right,
        bottom: (value as AssistantPosition).bottom
      };
  } catch {
    /* a per-viewer convenience only */
  }
  return null;
}

function writeAssistantPosition(position: AssistantPosition): void {
  try {
    localStorage.setItem(ASSISTANT_POSITION_KEY, JSON.stringify(position));
  } catch {
    /* a per-viewer convenience only */
  }
}

function viewport() {
  return { width: window.innerWidth, height: window.innerHeight };
}

export function useAssistantPosition(handle: RefObject<HTMLElement | null>) {
  const [position, setPosition] = useState<AssistantPosition | null>(readAssistantPosition);
  const [dragging, setDragging] = useState(false);
  // Read by the button's own press: a press that ended a drag is not a click.
  const dragged = useRef(false);

  const placed = position !== null;
  // A window made smaller never leaves the button outside it.
  useEffect(() => {
    if (!placed) return;
    const fit = () => {
      const node = handle.current;
      if (!node) return;
      setPosition(current =>
        current
          ? clampAssistantPosition(
              current,
              { width: node.offsetWidth, height: node.offsetHeight },
              viewport()
            )
          : current
      );
    };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [handle, placed]);

  const onPointerDownCapture = useCallback(
    (event: PointerEvent<HTMLElement>) => {
      const node = handle.current;
      if (!node || event.button !== 0 || !node.contains(event.target as Node)) return;
      const rect = node.getBoundingClientRect();
      const view = viewport();
      const start = {
        x: event.clientX,
        y: event.clientY,
        right: view.width - rect.right,
        bottom: view.height - rect.bottom
      };
      const size = { width: rect.width, height: rect.height };
      let moving = false;
      let last: AssistantPosition | null = null;
      const move = (next: globalThis.PointerEvent) => {
        const dx = next.clientX - start.x;
        const dy = next.clientY - start.y;
        if (!moving && Math.hypot(dx, dy) < ASSISTANT_DRAG_THRESHOLD) return;
        if (!moving) {
          moving = true;
          dragged.current = true;
          setDragging(true);
        }
        next.preventDefault();
        last = clampAssistantPosition(
          { right: start.right - dx, bottom: start.bottom - dy },
          size,
          viewport()
        );
        setPosition(last);
      };
      const end = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', end);
        window.removeEventListener('pointercancel', end);
        if (!moving) return;
        setDragging(false);
        if (last) writeAssistantPosition(last);
        // The press ends on this same pointer-up; the flag outlives it by one turn.
        setTimeout(() => {
          dragged.current = false;
        }, 0);
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', end);
      window.addEventListener('pointercancel', end);
    },
    [handle]
  );

  return { position, dragging, dragged, onPointerDownCapture };
}
