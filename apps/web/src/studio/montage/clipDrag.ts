/**
 * A clip dragged from the clips' tab onto the timeline (087), kept apart from React: the pointer
 * moves sixty times a second, and nothing in the page may be drawn again for it. The panel
 * reports the pointer; whoever draws something for the drag (the picture under the pointer,
 * the ghost on the lane) subscribes and writes it to the page itself. The clip is drawn once:
 * under the pointer until it has a place, and then in that place, at its own length.
 *
 * `aimClip` is the one place that says where a dropped clip lands: the ghost shows its answer
 * and the drop performs it, so what was shown is what happens.
 */

import { putClip, spanOf, type MontageContext } from './document';
import type { InsertClip } from '@video-compressor/shared';
import type { MontageDoc } from './types';

/** Where the pointer is, in client pixels. */
export interface ClipDragPoint {
  x: number;
  y: number;
  /** Alt is held: the ghost does not stick to the playhead and the phrases. */
  alt: boolean;
}

export interface ClipDragEvent {
  type: 'start' | 'move' | 'drop' | 'cancel';
  key: string;
  at: ClipDragPoint;
  /** The tile's picture, for what follows the pointer. */
  picture: string | null;
  /** The timeline shows the clip in the place it would take. */
  placed: boolean;
}

export interface ClipDrag {
  start(key: string, picture: string | null, at: ClipDragPoint): void;
  move(at: ClipDragPoint): void;
  /** The timeline's word on whether it shows the clip in its place. */
  place(placed: boolean): void;
  /** Lets go where the pointer last was. */
  drop(): void;
  cancel(): void;
  /** Whether a clip is being dragged now. */
  active(): boolean;
  /** Whether the timeline shows it in the place it would take. */
  placed(): boolean;
  subscribe(listener: (event: ClipDragEvent) => void): () => void;
}

export function createClipDrag(): ClipDrag {
  const listeners = new Set<(event: ClipDragEvent) => void>();
  let held: Omit<ClipDragEvent, 'type'> | null = null;

  const tell = (type: ClipDragEvent['type']) => {
    if (!held) return;
    const event = { ...held, type };
    for (const listener of [...listeners]) listener(event);
  };

  return {
    start(key, picture, at) {
      if (held) return;
      held = { key, picture, at, placed: false };
      tell('start');
    },
    move(at) {
      if (!held) return;
      held.at = at;
      tell('move');
    },
    place(placed) {
      if (!held || held.placed === placed) return;
      held.placed = placed;
      tell('move');
    },
    drop() {
      if (!held) return;
      tell('drop');
      held = null;
    },
    cancel() {
      if (!held) return;
      tell('cancel');
      held = null;
    },
    active: () => held !== null,
    placed: () => held?.placed ?? false,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }
  };
}

/** What a clip let go at a moment would do: over what, and where the block would stand. */
export interface ClipAim {
  /** The hook, an insert's slot, or null for a new insert in the free lane. */
  over: 'hook' | number | null;
  startMs: number;
  endMs: number;
}

/**
 * Where `clip` lands when let go at `atMs` on the inserts lane: in place of the hook over its
 * span, in place of an insert over its own, else in the free room as a click would put it
 * (`putClip`). Null when there is no room.
 */
export function aimClip(
  doc: MontageDoc,
  clip: InsertClip,
  atMs: number,
  context: MontageContext
): ClipAim | null {
  if (doc.hook && atMs < doc.hook.durationMs)
    return { over: 'hook', startMs: 0, endMs: doc.hook.durationMs };
  const laid = putClip(doc, clip, atMs, context);
  if (!laid) return null;
  const existing = doc.placements.some(item => item.slotIndex === laid.slot);
  const span = spanOf(existing ? doc : laid.doc, laid.slot, context.facts);
  if (!span) return null;
  return { over: existing ? laid.slot : null, ...span };
}
