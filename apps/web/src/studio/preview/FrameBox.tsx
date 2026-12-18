/**
 * The box of the clip on the picture (087): a press on the picture takes the insert or the
 * hook that is on screen at that moment, and its box has four corners to size it and the inside
 * to move it. What it changes is the clip's `frame`, through the same `edit` and `settle` as the
 * timeline, so one drag is one step of the history.
 *
 * It stands over the picture, not in it: the picture cuts what passes its edge, and a box bigger
 * than the picture still has to be grabbed by its corners. Time is not state here either: only
 * which clip is on screen is read from the clock, and it changes at the clips' edges.
 */

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type PointerEvent,
  type ReactNode
} from 'react';
import type { InsertFrame } from '@video-compressor/shared';
import { withFrame } from '../montage/document';
import type { MontageClock, MontageEdit, MontageSelection, PreviewOverlay } from '../montage/types';
import { DRAG_THRESHOLD_PX } from '../timeline/gestures';
import { SNAP_PX } from '../timeline/view';

export interface FrameBoxProps {
  clock: MontageClock;
  overlays: readonly PreviewOverlay[];
  selection: MontageSelection;
  onSelect(target: MontageSelection): void;
  edit: MontageEdit;
  settle(): void;
  /** Width over height of the finished picture. */
  ratio: number;
  /** What the clip is called, for a screen reader. */
  nameOf(key: string): string;
}

type Corner = 'nw' | 'ne' | 'sw' | 'se';
const CORNERS: readonly Corner[] = ['nw', 'ne', 'sw', 'se'];
const WHOLE: InsertFrame = { scale: 1, x: 0, y: 0 };
const LOOSE = { x: false, y: false };

const targetOf = (overlay: PreviewOverlay): number | 'hook' =>
  overlay.id === 'hook' ? 'hook' : Number(overlay.id);

interface Hold {
  pointer: number;
  target: number | 'hook';
  mode: 'move' | 'size';
  x: number;
  y: number;
  /** The picture's box in the page when the press began. */
  rect: DOMRect;
  /** What the frame was; Escape puts it back. */
  origin: InsertFrame | null;
  moved: boolean;
}

const inside = (overlay: PreviewOverlay, fx: number, fy: number) => {
  const { scale, x, y } = overlay.frame ?? WHOLE;
  return Math.abs(fx - 0.5 - x) <= scale / 2 && Math.abs(fy - 0.5 - y) <= scale / 2;
};

export function FrameBox({
  clock,
  overlays,
  selection,
  onSelect,
  edit,
  settle,
  ratio,
  nameOf
}: FrameBoxProps): ReactNode {
  const subscribe = useCallback((listener: () => void) => clock.subscribe(listener), [clock]);
  // The clip on screen, as a name: it changes at the clips' edges, not at every frame.
  const onScreen = useSyncExternalStore(subscribe, () => {
    const now = clock.now();
    return overlays.find(item => now >= item.startMs && now < item.endMs)?.id ?? '';
  });
  const shown = overlays.find(item => item.id === onScreen) ?? null;
  const chosen = shown && selection === targetOf(shown) ? shown : null;

  const latest = useRef({ overlays, selection, onSelect, edit, settle, clock });
  latest.current = { overlays, selection, onSelect, edit, settle, clock };
  const hold = useRef<Hold | null>(null);
  // Where the box stuck to the middle of the picture, drawn as a hairline.
  const [stuck, setStuck] = useState(LOOSE);
  const stick = (x: boolean, y: boolean) =>
    setStuck(was => (was.x === x && was.y === y ? was : { x, y }));

  const put = (target: number | 'hook', frame: InsertFrame | null) =>
    latest.current.edit(doc => withFrame(doc, target, frame), true);

  const down = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const { overlays: items, selection: picked, onSelect: choose, clock: time } = latest.current;
    const rect = event.currentTarget.getBoundingClientRect();
    if (!(rect.width > 0 && rect.height > 0)) return;
    const now = time.now();
    const item = items.find(entry => now >= entry.startMs && now < entry.endMs) ?? null;
    const corner =
      event.target instanceof Element && event.target.closest('[data-corner]') !== null;
    const fx = (event.clientX - rect.left) / rect.width;
    const fy = (event.clientY - rect.top) / rect.height;
    // The corners belong to the clip that is already chosen; elsewhere the press picks.
    const hit = item && (corner ? picked === targetOf(item) : inside(item, fx, fy)) ? item : null;
    if (!hit) {
      if (picked !== null) choose(null);
      return;
    }
    const target = targetOf(hit);
    if (picked !== target) choose(target);
    event.currentTarget.setPointerCapture?.(event.pointerId);
    hold.current = {
      pointer: event.pointerId,
      target,
      mode: corner ? 'size' : 'move',
      x: event.clientX,
      y: event.clientY,
      rect,
      origin: hit.frame ?? null,
      moved: false
    };
  };

  const move = (event: PointerEvent<HTMLDivElement>) => {
    const h = hold.current;
    if (!h || h.pointer !== event.pointerId) return;
    if (!h.moved && Math.hypot(event.clientX - h.x, event.clientY - h.y) < DRAG_THRESHOLD_PX)
      return;
    h.moved = true;
    const from = h.origin ?? WHOLE;
    const { width, height } = h.rect;
    if (h.mode === 'move') {
      let x = from.x + (event.clientX - h.x) / width;
      let y = from.y + (event.clientY - h.y) / height;
      // The middle of the picture holds the box, on each axis; Alt lets it go.
      const sticksX = !event.altKey && Math.abs(x * width) < SNAP_PX;
      const sticksY = !event.altKey && Math.abs(y * height) < SNAP_PX;
      if (sticksX) x = 0;
      if (sticksY) y = 0;
      stick(sticksX, sticksY);
      put(h.target, { scale: from.scale, x, y });
      return;
    }
    // Sized from the box's middle: the pointer twice as far from it makes the box twice as big.
    const cx = h.rect.left + (0.5 + from.x) * width;
    const cy = h.rect.top + (0.5 + from.y) * height;
    const was = Math.hypot(h.x - cx, h.y - cy);
    if (!(was > 0)) return;
    let scale = (from.scale * Math.hypot(event.clientX - cx, event.clientY - cy)) / was;
    if (!event.altKey && Math.abs(scale - 1) * width < SNAP_PX) scale = 1;
    put(h.target, { scale, x: from.x, y: from.y });
  };

  const release = (event: PointerEvent<HTMLDivElement>) => {
    const h = hold.current;
    if (!h || h.pointer !== event.pointerId) return;
    hold.current = null;
    event.currentTarget.releasePointerCapture?.(event.pointerId);
    setStuck(LOOSE);
    if (h.moved) latest.current.settle();
  };

  // Escape puts the box back as it was and lets go of the drag.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const h = hold.current;
      if (event.code !== 'Escape' || !h?.moved) return;
      hold.current = null;
      event.preventDefault();
      event.stopPropagation();
      latest.current.edit(doc => withFrame(doc, h.target, h.origin), true);
      latest.current.settle();
      setStuck(LOOSE);
    };
    // On the way down, before the timeline's own Escape.
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  const frame = chosen?.frame ?? WHOLE;
  const left = 0.5 + frame.x - frame.scale / 2;
  const top = 0.5 + frame.y - frame.scale / 2;
  const share = (value: number) => `${value * 100}%`;
  // A corner that left the picture is kept on its edge, where a hand can still find it.
  const edge = (value: number) => share(Math.min(1, Math.max(0, value)));

  return (
    <div
      className="montage-frame-layer"
      style={{ '--montage-ratio': ratio } as CSSProperties}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={release}
      onPointerCancel={release}
    >
      {chosen && (
        <div role="group" aria-label={nameOf(chosen.key)} className="montage-frame-box">
          {stuck.x && <i className="montage-frame-guide is-vertical" aria-hidden="true" />}
          {stuck.y && <i className="montage-frame-guide is-horizontal" aria-hidden="true" />}
          <i
            className="montage-frame-outline"
            style={{
              left: share(left),
              top: share(top),
              width: share(frame.scale),
              height: share(frame.scale)
            }}
          />
          {CORNERS.map(corner => (
            <i
              key={corner}
              role="presentation"
              data-corner={corner}
              className="montage-frame-handle"
              style={{
                left: edge(corner.endsWith('w') ? left : left + frame.scale),
                top: edge(corner.startsWith('n') ? top : top + frame.scale)
              }}
            />
          ))}
        </div>
      )}
    </div>
  );
}
