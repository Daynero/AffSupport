/**
 * What the pointer does on the strip: a press selects, a drag moves or trims a block, a drag on
 * the volume line sets its gain, a press on the ruler or an empty place moves time.
 *
 * One controller serves every block, so the blocks stay memoised and a drag renders only the
 * one that moves. It reads the latest props through a ref and holds no document of its own: it
 * starts from the document as it was when the pointer went down, so a drag that ran into a
 * neighbour and came back lands where the pointer is, and Escape can put everything back.
 */

import { useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { INSERT_VOLUME_MAX, type CaptionCue } from '@video-compressor/shared';
import { currentBrowserPlatform } from '../../lib/platform';
import type { TimelineGrip } from '../montage/placements';
import {
  dragInsert,
  spanOf,
  withHookLength,
  withVolume,
  type MontageContext
} from '../montage/document';
import type {
  MontageBlock,
  MontageClock,
  MontageDoc,
  MontageEdit,
  MontageSelection,
  MontageVolumeTarget
} from '../montage/types';
import { snapShift, type TimelineView } from './view';

/** A press that travels less than this is a click, not a drag. */
export const DRAG_THRESHOLD_PX = 3;
/** The volume line sticks to 100% this close to it. */
const VOLUME_SNAP = 0.04;

/** A block on the strip: an insert by its slot, the hook, the main video or the music. */
export type ClipId = number | 'hook' | 'main' | 'music';

export type Grab = TimelineGrip | 'volume';

export interface BlockController {
  down(
    event: PointerEvent<HTMLElement>,
    id: ClipId,
    grip: Grab,
    volume: number,
    waveHeight: number
  ): void;
  move(event: PointerEvent<HTMLElement>): void;
  up(event: PointerEvent<HTMLElement>): void;
  holding(): boolean;
  focus(id: ClipId): void;
  resetVolume(id: ClipId): void;
}

export interface GestureInput {
  doc: MontageDoc;
  context: MontageContext;
  edit: MontageEdit;
  settle: () => void;
  selection: MontageSelection;
  onSelect: (target: MontageSelection) => void;
  /** A block was pressed and not dragged, selected before or not. */
  onPress: ((target: MontageBlock) => void) | null;
  /** Several blocks selected together; empty for one or none. */
  group: readonly MontageBlock[];
  /** A press with ⌘ or Ctrl (one more, one less) or with Shift (`through`: all up to it). */
  onPick: ((target: MontageBlock, through: boolean) => void) | null;
  clock: MontageClock;
  totalMs: number;
  phrases: readonly CaptionCue[];
  view: Pick<TimelineView, 'scale' | 'scroller' | 'snapLine' | 'edge' | 'msAt'>;
  /** What a screen reader hears once a block has been moved. */
  describe: (id: ClipId) => string;
  say: (words: string) => void;
}

interface Hold {
  pointer: number;
  id: ClipId;
  grip: Grab;
  x: number;
  y: number;
  lastX: number;
  lastY: number;
  alt: boolean;
  scroll: number;
  origin: MontageDoc;
  volume: number;
  waveHeight: number;
  /** The moments an edge sticks to: the playhead and the edges of the phrases. */
  points: readonly number[];
  moved: boolean;
}

const volumeTarget = (id: ClipId): MontageVolumeTarget =>
  id === 'main' ? 'voice' : id === 'music' ? 'music' : id;

const round = (value: number) => Math.round(value * 100) / 100;

/** The edges a drag carries, in the montage's time, for the grip it holds. */
function movingEdges(grip: Grab, span: { startMs: number; endMs: number }, deltaMs: number) {
  if (grip === 'start') return [span.startMs + deltaMs];
  if (grip === 'end') return [span.endMs + deltaMs];
  return [span.startMs + deltaMs, span.endMs + deltaMs];
}

export function useGestures(input: GestureInput) {
  const latest = useRef(input);
  latest.current = input;
  const hold = useRef<Hold | null>(null);
  const scrub = useRef<{ pointer: number; lastX: number } | null>(null);
  const frame = useRef(0);
  const [dragging, setDragging] = useState(false);
  const [reading, setReading] = useState<{ id: ClipId; percent: number } | null>(null);

  const stopLoop = () => {
    if (frame.current) cancelAnimationFrame(frame.current);
    frame.current = 0;
  };
  useEffect(() => stopLoop, []);

  /** While a pointer is held near the strip's edge, scrolls it and repeats the gesture. */
  const startLoop = (repeat: () => void, x: () => number | null) => {
    if (frame.current || typeof requestAnimationFrame === 'undefined') return;
    const tick = () => {
      const at = x();
      if (at === null) {
        frame.current = 0;
        return;
      }
      if (latest.current.view.edge(at)) repeat();
      frame.current = requestAnimationFrame(tick);
    };
    frame.current = requestAnimationFrame(tick);
  };

  const showSnap = (ms: number | null) => {
    const line = latest.current.view.snapLine.current;
    if (!line) return;
    if (ms === null) {
      delete line.dataset.shown;
      return;
    }
    line.style.setProperty('--montage-snap', String(ms));
    line.dataset.shown = 'true';
  };

  const scrolled = (h: Hold) => (latest.current.view.scroller.current?.scrollLeft ?? 0) - h.scroll;

  const apply = (h: Hold) => {
    const { context, edit, view } = latest.current;
    if (!(view.scale > 0)) return;
    if (h.grip === 'volume') {
      const raw = Math.min(
        INSERT_VOLUME_MAX,
        Math.max(0, h.volume - ((h.lastY - h.y) / Math.max(1, h.waveHeight)) * INSERT_VOLUME_MAX)
      );
      const next = Math.abs(raw - 1) < VOLUME_SNAP ? 1 : round(raw);
      edit(doc => withVolume(doc, volumeTarget(h.id), next), true);
      setReading({ id: h.id, percent: Math.round(next * 100) });
      return;
    }
    if (h.id === 'main' || h.id === 'music') return;
    let delta = (h.lastX - h.x + scrolled(h)) / view.scale;
    const span = spanOf(h.origin, h.id, context.facts);
    if (!span) return;
    const snap = h.alt ? null : snapShift(movingEdges(h.grip, span, delta), h.points, view.scale);
    if (snap) delta += snap.shiftMs;
    let next: MontageDoc;
    if (h.id === 'hook') {
      // The hook is pinned to the start: only its end moves.
      if (h.grip === 'move' || !h.origin.hook) return;
      next = withHookLength(h.origin, h.origin.hook.durationMs + delta, context);
    } else {
      const slot = h.id;
      const placement = h.origin.placements.find(item => item.slotIndex === slot);
      if (!placement) return;
      // A clip shorter than its slot ends the block early; the end is dragged from where it is drawn.
      const asked = h.grip === 'end' ? delta + (span.endMs - placement.endMs) : delta;
      next = dragInsert(h.origin, slot, h.grip, asked, context);
    }
    edit(() => next, true);
    const after = spanOf(next, h.id, context.facts);
    const landed =
      snap && after && movingEdges(h.grip, after, 0).some(edge => Math.abs(edge - snap.point) < 2);
    showSnap(landed && snap ? snap.point : null);
  };

  const pressed = useRef(false);
  useEffect(() => {
    const release = () => {
      pressed.current = false;
    };
    window.addEventListener('pointerup', release, true);
    window.addEventListener('pointercancel', release, true);
    return () => {
      window.removeEventListener('pointerup', release, true);
      window.removeEventListener('pointercancel', release, true);
    };
  }, []);

  const controller = useMemo<BlockController>(
    () => ({
      down(event, id, grip, volume, waveHeight) {
        if (event.button !== 0) return;
        event.stopPropagation();
        const { doc, clock, phrases, selection, onSelect, group, onPick, view } = latest.current;
        // The press also focuses the block, and that must not select it alone again.
        pressed.current = true;
        const adds = currentBrowserPlatform() === 'macos' ? event.metaKey : event.ctrlKey;
        if (
          onPick &&
          (adds || event.shiftKey) &&
          (grip === 'move' || grip === 'volume') &&
          (typeof id === 'number' || id === 'hook')
        )
          return onPick(id, !adds);
        event.currentTarget.setPointerCapture?.(event.pointerId);
        hold.current = {
          pointer: event.pointerId,
          id,
          grip,
          x: event.clientX,
          y: event.clientY,
          lastX: event.clientX,
          lastY: event.clientY,
          alt: event.altKey,
          scroll: view.scroller.current?.scrollLeft ?? 0,
          origin: doc,
          volume,
          waveHeight,
          points: [clock.now(), ...phrases.flatMap(cue => [cue.startMs, cue.endMs])],
          moved: false
        };
        if (id !== 'main' && (selection !== id || group.length)) onSelect(id);
      },
      move(event) {
        const h = hold.current;
        if (!h || h.pointer !== event.pointerId) return;
        h.lastX = event.clientX;
        h.lastY = event.clientY;
        h.alt = event.altKey;
        if (!h.moved) {
          if (Math.hypot(h.lastX - h.x, h.lastY - h.y) < DRAG_THRESHOLD_PX) return;
          h.moved = true;
          // Not the one at the press: letting go of a field may have put its number into it since.
          h.origin = latest.current.doc;
          setDragging(true);
          if (h.grip !== 'volume')
            startLoop(
              () => hold.current && apply(hold.current),
              () => hold.current?.lastX ?? null
            );
        }
        apply(h);
      },
      up(event) {
        const h = hold.current;
        if (!h || h.pointer !== event.pointerId) return;
        hold.current = null;
        stopLoop();
        event.currentTarget.releasePointerCapture?.(event.pointerId);
        if (!h.moved) {
          if (typeof h.id === 'number' || h.id === 'hook') latest.current.onPress?.(h.id);
          return;
        }
        setDragging(false);
        setReading(null);
        showSnap(null);
        latest.current.settle();
        latest.current.say(latest.current.describe(h.id));
      },
      holding: () => hold.current !== null,
      focus(id) {
        const { selection, onSelect, group } = latest.current;
        // A closed menu gives the focus back to one of several: they stay selected.
        if (pressed.current || group.some(block => block === id)) return;
        if (id !== 'main' && selection !== id) onSelect(id);
      },
      resetVolume(id) {
        latest.current.edit(doc => withVolume(doc, volumeTarget(id), 1));
      }
    }),
    // The controller reads everything through `latest`, so it is made once.
    []
  );

  /** Puts a drag back as it was and lets go of it; false when there was none to cancel. */
  const cancel = () => {
    const h = hold.current;
    if (!h?.moved) return false;
    hold.current = null;
    stopLoop();
    const { edit, settle } = latest.current;
    edit(() => h.origin, true);
    settle();
    setDragging(false);
    setReading(null);
    showSnap(null);
    return true;
  };

  const seekAt = (clientX: number) => {
    const { clock, view, totalMs } = latest.current;
    clock.seek(Math.round(Math.min(totalMs, Math.max(0, view.msAt(clientX)))));
  };

  // The ruler and the empty places of the lanes: a press sets the time, a drag leads it.
  const strip = {
    onPointerDown(event: PointerEvent<HTMLElement>) {
      if (event.button !== 0) return;
      event.currentTarget.setPointerCapture?.(event.pointerId);
      scrub.current = { pointer: event.pointerId, lastX: event.clientX };
      seekAt(event.clientX);
      const { selection, onSelect } = latest.current;
      const onRuler = event.target instanceof Element && event.target.closest('.montage-ruler');
      if (!onRuler && selection !== null) onSelect(null);
      startLoop(
        () => scrub.current && seekAt(scrub.current.lastX),
        () => scrub.current?.lastX ?? null
      );
    },
    onPointerMove(event: PointerEvent<HTMLElement>) {
      const s = scrub.current;
      if (!s || s.pointer !== event.pointerId) return;
      s.lastX = event.clientX;
      seekAt(event.clientX);
    },
    onPointerUp(event: PointerEvent<HTMLElement>) {
      if (scrub.current?.pointer !== event.pointerId) return;
      scrub.current = null;
      stopLoop();
    }
  };

  return { controller, strip, dragging, reading, cancel };
}
