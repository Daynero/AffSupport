import { useEffect, useMemo, useRef, type MouseEvent, type PointerEvent } from 'react';

/** How long a finger rests on a thing before it is a long press, and how far it may drift. */
const HOLD_MS = 450;
const DRIFT_PX = 10;
/** What is pressed for itself: a button on the card, a tick, a name being typed. */
const OWN_PRESS = 'button,input,label,textarea,[role="menu"]';

/**
 * A finger resting on a card. `run` is called once, while the finger is still down; the click that
 * may follow it is not a press on the card, and the browser's own menu of a link does not open.
 */
export function useLongPress(run: () => void, enabled: boolean) {
  const latest = useRef({ run, enabled });
  latest.current = { run, enabled };
  const press = useRef({ touch: false, held: false, x: 0, y: 0, timer: 0 });
  useEffect(() => {
    const current = press.current;
    return () => window.clearTimeout(current.timer);
  }, []);

  return useMemo(() => {
    const drop = () => window.clearTimeout(press.current.timer);
    const hold = () => {
      drop();
      if (press.current.held) return;
      press.current.held = true;
      latest.current.run();
    };
    return {
      onPointerDownCapture: (event: PointerEvent) => {
        drop();
        press.current.touch = event.pointerType === 'touch';
        press.current.held = false;
        if (!latest.current.enabled || !press.current.touch) return;
        if (event.target instanceof Element && event.target.closest(OWN_PRESS)) return;
        press.current.x = event.clientX;
        press.current.y = event.clientY;
        press.current.timer = window.setTimeout(hold, HOLD_MS);
      },
      onPointerMoveCapture: (event: PointerEvent) => {
        const { x, y } = press.current;
        if (Math.hypot(event.clientX - x, event.clientY - y) > DRIFT_PX) drop();
      },
      onPointerUpCapture: drop,
      onPointerCancelCapture: drop,
      /** True when the last press came from a finger. */
      byTouch: () => press.current.touch,
      /** True, once, for the click that ends a long press. */
      endsHold: () => {
        const { held } = press.current;
        press.current.held = false;
        return held;
      },
      /** The browser asks for its menu at a long press too, sometimes before the time is up. */
      onTouchMenu: (event: MouseEvent) => {
        event.preventDefault();
        if (event.target instanceof Element && event.target.closest(OWN_PRESS)) return;
        if (latest.current.enabled) hold();
      }
    };
  }, []);
}
