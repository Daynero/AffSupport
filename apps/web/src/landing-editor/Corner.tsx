import { useEffect, useRef } from 'react';
import { clampScale } from '@video-compressor/shared';
import type { ScreenRect } from './media';

/** Near the size it came with it stops at it, as the slider does. */
const SNAP = 3;

/** What of the picture stays where it is while its size changes. */
export type Anchor = 'left' | 'center' | 'right';

/** The corner a picture is made larger or smaller by: the slider under another hand (097). */
export function Corner({
  rect,
  anchor,
  scale,
  limit,
  onLive,
  onCommit,
  onSettle,
  onDragging
}: {
  rect: ScreenRect;
  anchor: Anchor;
  /** Its size now, per cent of the original. */
  scale: number;
  limit: number;
  onLive: (scale: number) => void;
  onCommit: (scale: number, run: string) => void;
  onSettle: () => void;
  onDragging: (dragging: boolean) => void;
}) {
  const press = useRef<{ x: number; width: number; scale: number; next: number | null } | null>(
    null
  );
  const end = (write: boolean) => {
    const was = press.current;
    press.current = null;
    if (!was || was.next === null) return;
    onDragging(false);
    if (!write || was.next === was.scale) return;
    onCommit(was.next, crypto.randomUUID());
    onSettle();
  };
  const ending = useRef(end);
  ending.current = end;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !press.current) return;
      event.preventDefault();
      event.stopPropagation();
      ending.current(false);
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      ending.current(false);
    };
  }, []);

  const left = anchor === 'right';
  return (
    <span
      className="landing-editor-corner"
      aria-hidden="true"
      data-side={left ? 'left' : 'right'}
      style={{ left: rect.left + (left ? 0 : rect.width), top: rect.top + rect.height }}
      onPointerDown={event => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture?.(event.pointerId);
        press.current = { x: event.clientX, width: rect.width, scale, next: null };
      }}
      onPointerMove={event => {
        const from = press.current;
        if (!from) return;
        // From the middle it grows on both sides at once.
        const way = (event.clientX - from.x) * (anchor === 'center' ? 2 : left ? -1 : 1);
        const asked = (from.scale * (from.width + way)) / from.width;
        const near = Math.abs(asked - 100) < SNAP ? 100 : asked;
        const next = Math.min(limit, clampScale(near));
        if (next === (from.next ?? from.scale)) return;
        if (from.next === null) onDragging(true);
        from.next = next;
        onLive(next);
      }}
      onPointerUp={() => end(true)}
      onPointerCancel={() => end(false)}
    />
  );
}
