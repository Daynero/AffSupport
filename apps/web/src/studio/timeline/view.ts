/**
 * What the timeline shows of the montage: how many pixels a millisecond is worth, where the
 * strip is scrolled, which ticks the ruler draws, where an edge snaps. The arithmetic is pure
 * and tested alone; `useTimelineView` is the one place that carries it to the page.
 *
 * The scale and the playhead are written to the DOM directly (`--montage-scale`,
 * `--montage-now`) so that a wheel turn or a frame of playback moves the strip without React
 * rendering anything; React hears about the scale only to redraw what depends on it (frames,
 * waves, ticks), and about the scroll only when it crosses a chunk of the strip.
 */

import {
  createContext,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject
} from 'react';
import type { MontageClock } from '../montage/types';

export const FRAME_MS = 1000 / 30;
/** The closest view: one frame is this many pixels wide. */
export const MAX_FRAME_PX = 12;
export const MAX_SCALE = MAX_FRAME_PX / FRAME_MS;
/** Ruler labels stand at least this far apart. */
export const MIN_LABEL_PX = 70;
/** The zoom slider's range; its steps are equal ratios, not equal pixels. */
export const SLIDER_MAX = 100;
/** One press of a zoom button or key. */
export const ZOOM_FACTOR = 1.4;
/** An edge this close to the playhead or a phrase's edge sticks to it. */
export const SNAP_PX = 6;
/** A dragged block near the strip's edge scrolls it this far. */
export const EDGE_PX = 24;
const FLIP_MARGIN_PX = 16;
const FLIP_LEAD_PX = 24;
const MIN_SCALE = 1e-6;

/** The ruler's label steps: a few frames, then seconds, up to five minutes. */
export const RULER_STEPS_MS: readonly number[] = [
  FRAME_MS,
  2 * FRAME_MS,
  5 * FRAME_MS,
  10 * FRAME_MS,
  500,
  1_000,
  2_000,
  5_000,
  10_000,
  15_000,
  30_000,
  60_000,
  120_000,
  300_000
];

// ---------------------------------------------------------------- scale

/** The scale at which the whole montage fits `trackPx` of width. */
export function fitScale(totalMs: number, trackPx: number): number {
  if (!(totalMs > 0) || !(trackPx > 0)) return MIN_SCALE;
  return Math.max(MIN_SCALE, trackPx / totalMs);
}

/** The closest the view may go; a clip so short that it fits closer is the exception. */
export const maxScaleFor = (fit: number): number => Math.max(MAX_SCALE, fit);

export function clampScale(scale: number, fit: number): number {
  if (!Number.isFinite(scale)) return fit;
  return Math.min(maxScaleFor(fit), Math.max(fit, scale));
}

/** The zoom slider is logarithmic: each step multiplies the scale by the same ratio. */
export function scaleAtSlider(value: number, fit: number): number {
  const ratio = maxScaleFor(fit) / fit;
  if (!(ratio > 1)) return fit;
  const share = Math.min(1, Math.max(0, value / SLIDER_MAX));
  return fit * Math.pow(ratio, share);
}

export function sliderAtScale(scale: number, fit: number): number {
  const ratio = maxScaleFor(fit) / fit;
  if (!(ratio > 1) || !(scale > 0)) return 0;
  const share = Math.log(clampScale(scale, fit) / fit) / Math.log(ratio);
  return Math.round(Math.min(1, Math.max(0, share)) * SLIDER_MAX * 10) / 10;
}

/**
 * Where to scroll so that the moment under `anchorPx` (measured from the scroller's left edge)
 * stays under it when the scale changes. `startPad` is the room before the strip's start.
 */
export function anchoredScroll(
  scrollLeft: number,
  scale: number,
  next: number,
  anchorPx: number,
  startPad: number
): number {
  if (!(scale > 0)) return Math.max(0, scrollLeft);
  const anchorMs = (scrollLeft + anchorPx - startPad) / scale;
  return Math.max(0, anchorMs * next + startPad - anchorPx);
}

/** What a wheel turn asks for: a zoom by a factor, a pan by pixels, or nothing for the page. */
export type WheelIntent = { kind: 'zoom'; factor: number } | { kind: 'pan'; dx: number } | null;

export function wheelIntent(event: {
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  deltaX: number;
  deltaY: number;
  deltaMode?: number;
}): WheelIntent {
  const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1;
  const dx = event.deltaX * unit;
  const dy = event.deltaY * unit;
  // A pinch arrives as a wheel with ctrlKey and small deltas; a real wheel with ⌘ or Ctrl held
  // has large ones, so both are held to a sensible step.
  if (event.ctrlKey || event.metaKey)
    return { kind: 'zoom', factor: Math.exp(-Math.min(60, Math.max(-60, dy)) * 0.01) };
  if (event.shiftKey) return { kind: 'pan', dx: dy || dx };
  if (Math.abs(dx) > Math.abs(dy)) return { kind: 'pan', dx };
  return dy ? { kind: 'pan', dx: dy } : null;
}

// ---------------------------------------------------------------- ruler

/** The first step of the ruler that keeps its labels `MIN_LABEL_PX` apart at this scale. */
export function rulerStep(scale: number): number {
  return (
    RULER_STEPS_MS.find(step => step * scale >= MIN_LABEL_PX) ?? RULER_STEPS_MS.at(-1) ?? 1_000
  );
}

/** The small marks between two labels: fifths of a second or more, halves of less. */
export const minorStep = (step: number): number => (step >= 1_000 ? step / 5 : step / 2);

/** The labelled moments between `fromMs` and `toMs`, never past the end. */
export function tickTimes(step: number, fromMs: number, toMs: number, totalMs: number): number[] {
  if (!(step > 0) || !(totalMs > 0)) return [];
  const first = Math.max(0, Math.floor(fromMs / step));
  const last = Math.floor(Math.min(totalMs, toMs) / step);
  const ticks: number[] = [];
  for (let index = first; index <= last; index += 1) ticks.push(Math.round(index * step));
  return ticks;
}

// ---------------------------------------------------------------- snapping

/**
 * The shift that puts the nearest of `edges` exactly onto the nearest of `points`, when one is
 * within `reachPx` at this scale; null when none is.
 */
export function snapShift(
  edges: readonly number[],
  points: readonly number[],
  scale: number,
  reachPx = SNAP_PX
): { shiftMs: number; point: number } | null {
  if (!(scale > 0)) return null;
  const reach = reachPx / scale;
  let best: { shiftMs: number; point: number } | null = null;
  for (const edge of edges)
    for (const point of points) {
      const shift = point - edge;
      if (Math.abs(shift) <= reach && (!best || Math.abs(shift) < Math.abs(best.shiftMs)))
        best = { shiftMs: shift, point };
    }
  return best;
}

/** How far a dragged block's pointer, `x` from the scroller's left, scrolls the strip a frame. */
export function edgeScroll(x: number, width: number): number {
  if (!(width > EDGE_PX * 2)) return 0;
  if (x < EDGE_PX) return -Math.ceil(((EDGE_PX - Math.max(0, x)) / EDGE_PX) * 18);
  if (x > width - EDGE_PX)
    return Math.ceil(((Math.min(width, x) - (width - EDGE_PX)) / EDGE_PX) * 18);
  return 0;
}

// ---------------------------------------------------------------- following

/**
 * Where to scroll while playing, or null to stay. The playhead that has reached the right edge
 * turns the page: it stands near the left edge afterwards, the way CapCut does it.
 */
export function followScroll(nowPx: number, scrollLeft: number, width: number): number | null {
  if (!(width > 0)) return null;
  if (nowPx > scrollLeft + width - FLIP_MARGIN_PX || nowPx < scrollLeft)
    return Math.max(0, nowPx - FLIP_LEAD_PX);
  return null;
}

/** Where to scroll to bring a moment that is out of sight to the middle; null when in sight. */
export function revealScroll(nowPx: number, scrollLeft: number, width: number): number | null {
  if (!(width > 0)) return null;
  if (nowPx >= scrollLeft && nowPx <= scrollLeft + width) return null;
  return Math.max(0, nowPx - width / 2);
}

/** The strip is cut into chunks of half a screen; what is drawn follows the chunk. */
export function chunkOf(scrollLeft: number, width: number): number {
  return Math.floor(Math.max(0, scrollLeft) / chunkWidth(width));
}

const chunkWidth = (width: number) => Math.max(200, width / 2);

/** The part of the montage to draw: the screen and one more to each side, in ms. */
export function drawnRange(
  chunk: number,
  width: number,
  scale: number,
  startPad: number
): { fromMs: number; toMs: number } {
  const size = chunkWidth(width);
  const toMs = (px: number) => Math.max(0, (px - startPad) / (scale > 0 ? scale : MIN_SCALE));
  return { fromMs: toMs((chunk - 1) * size), toMs: toMs((chunk + 4) * size) };
}

// ---------------------------------------------------------------- the hook

/** What the parts that draw by the pixel (frames, waves, ticks) need of the view. */
export interface ViewShare {
  scale: number;
  fromMs: number;
  toMs: number;
}
export const ViewContext = createContext<ViewShare>({ scale: MIN_SCALE, fromMs: 0, toMs: 0 });

export interface TimelineView {
  root: RefObject<HTMLElement | null>;
  scroller: RefObject<HTMLDivElement | null>;
  strip: RefObject<HTMLDivElement | null>;
  /** The two lines across the lanes. Each carries its own place, so moving one is one element's work. */
  playhead: RefObject<HTMLSpanElement | null>;
  snapLine: RefObject<HTMLSpanElement | null>;
  scale: number;
  fit: number;
  fitted: boolean;
  range: { fromMs: number; toMs: number };
  /** The zoom slider's value for the scale now. */
  slider: number;
  /** A new scale, keeping the moment under `anchorX` (client coordinates) or the playhead. */
  zoomTo: (scale: number, anchorX?: number) => void;
  zoomBy: (factor: number, anchorX?: number) => void;
  zoomSlider: (value: number) => void;
  fitAll: () => void;
  /** Scrolls so that a moment is in sight. */
  reveal: (ms: number) => void;
  /** The moment under a client x coordinate. */
  msAt: (clientX: number) => number;
  /** Scrolls the strip by pixels; false when it could not move. */
  pan: (dx: number) => boolean;
  /** The pointer is over the strip's edge during a drag: scrolls and says whether it did. */
  edge: (clientX: number) => number;
}

export function useTimelineView(totalMs: number, clock: MontageClock): TimelineView {
  const root = useRef<HTMLElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const playhead = useRef<HTMLSpanElement>(null);
  const snapLine = useRef<HTMLSpanElement>(null);
  const metrics = useRef({ width: 0, startPad: 0, endPad: 0 });
  const scaleNow = useRef(MIN_SCALE);
  const fitNow = useRef(MIN_SCALE);
  const fitMode = useRef(true);
  const detached = useRef(false);
  const scrolled = useRef(0);
  const [scale, setScale] = useState(MIN_SCALE);
  const [fit, setFit] = useState(MIN_SCALE);
  const [chunk, setChunk] = useState(0);
  const [pads, setPads] = useState(0);

  const writeScale = useCallback((next: number) => {
    const node = root.current;
    if (!node) return;
    node.style.setProperty('--montage-scale', String(next));
    node.style.setProperty('--montage-step', String(minorStep(rulerStep(next))));
  }, []);

  const scrollTo = useCallback((left: number) => {
    const box = scroller.current;
    if (!box) return;
    box.scrollLeft = left;
    scrolled.current = box.scrollLeft;
  }, []);

  const apply = useCallback(
    (wanted: number, anchorPx: number | null) => {
      const box = scroller.current;
      const fitted = fitNow.current;
      const next = clampScale(wanted, fitted);
      const before = scaleNow.current;
      fitMode.current = next <= fitted * 1.0005;
      if (next === before || !box) return;
      const { startPad, width } = metrics.current;
      const left = box.scrollLeft;
      let anchor = anchorPx;
      if (anchor === null) {
        const playheadPx = startPad + clock.now() * before - left;
        anchor = playheadPx >= 0 && playheadPx <= width ? playheadPx : width / 2;
      }
      scaleNow.current = next;
      writeScale(next);
      scrollTo(anchoredScroll(left, before, next, anchor, startPad));
      setScale(next);
      setChunk(chunkOf(scrolled.current, width));
    },
    [clock, scrollTo, writeScale]
  );

  const measure = useCallback(() => {
    const box = scroller.current;
    const bar = strip.current;
    if (!box || !bar) return;
    const style = getComputedStyle(bar);
    const startPad = parseFloat(style.marginLeft) || 0;
    const endPad = parseFloat(style.marginRight) || 0;
    metrics.current = { width: box.clientWidth, startPad, endPad };
    const fitted = fitScale(totalMs, box.clientWidth - startPad - endPad);
    fitNow.current = fitted;
    setFit(fitted);
    setPads(startPad);
    if (fitMode.current || scaleNow.current < fitted) {
      scaleNow.current = fitted;
      fitMode.current = true;
      writeScale(fitted);
      setScale(fitted);
    }
    setChunk(chunkOf(box.scrollLeft, box.clientWidth));
  }, [totalMs, writeScale]);

  useLayoutEffect(() => {
    measure();
  }, [measure]);

  useEffect(() => {
    const box = scroller.current;
    if (!box || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, [measure]);

  // The playhead and the following of it: no React, one write per frame.
  useEffect(() => {
    const onClock = () => {
      const line = playhead.current;
      const box = scroller.current;
      if (!line || !box) return;
      const now = clock.now();
      line.style.setProperty('--montage-now', String(now));
      const { startPad, width } = metrics.current;
      const nowPx = startPad + now * scaleNow.current;
      const left = scrolled.current;
      const inSight = nowPx >= left && nowPx <= left + width;
      if (!clock.playing()) {
        detached.current = false;
        const target = revealScroll(nowPx, left, width);
        if (target !== null) scrollTo(target);
        return;
      }
      // Someone scrolled away while it plays: leave them there until the playhead is in sight.
      if (detached.current) {
        if (inSight) detached.current = false;
        return;
      }
      const target = followScroll(nowPx, left, width);
      if (target !== null && target !== left) scrollTo(target);
    };
    onClock();
    return clock.subscribe(onClock);
  }, [clock, scrollTo]);

  useEffect(() => {
    const box = scroller.current;
    if (!box) return;
    const onScroll = () => {
      const left = box.scrollLeft;
      const mine = Math.abs(left - scrolled.current) < 1;
      scrolled.current = left;
      const { startPad, width } = metrics.current;
      if (!mine && clock.playing()) {
        const nowPx = startPad + clock.now() * scaleNow.current;
        detached.current = nowPx < left || nowPx > left + width;
      }
      setChunk(current => {
        const next = chunkOf(left, width);
        return next === current ? current : next;
      });
    };
    box.addEventListener('scroll', onScroll, { passive: true });
    return () => box.removeEventListener('scroll', onScroll);
  }, [clock]);

  // The wheel: ⌘/Ctrl or a pinch zooms about the pointer; the rest scrolls along the strip.
  useEffect(() => {
    const box = scroller.current;
    if (!box) return;
    const onWheel = (event: WheelEvent) => {
      const intent = wheelIntent(event);
      if (!intent) return;
      if (intent.kind === 'zoom') {
        event.preventDefault();
        apply(scaleNow.current * intent.factor, event.clientX - box.getBoundingClientRect().left);
        return;
      }
      // Sideways wheel is the browser's own; a vertical one becomes sideways only if there is
      // somewhere to go, so a short strip still lets the tracks scroll up and down.
      if (Math.abs(event.deltaX) > Math.abs(event.deltaY) && !event.shiftKey) return;
      const room = box.scrollWidth - box.clientWidth;
      const left = box.scrollLeft;
      const next = Math.min(room, Math.max(0, left + intent.dx));
      if (room <= 0 || next === left) return;
      event.preventDefault();
      box.scrollLeft = next;
    };
    box.addEventListener('wheel', onWheel, { passive: false });
    return () => box.removeEventListener('wheel', onWheel);
  }, [apply]);

  const zoomTo = useCallback(
    (next: number, anchorX?: number) => {
      const box = scroller.current;
      apply(next, anchorX !== undefined && box ? anchorX - box.getBoundingClientRect().left : null);
    },
    [apply]
  );

  const reveal = useCallback(
    (ms: number) => {
      const { startPad, width } = metrics.current;
      const target = revealScroll(startPad + ms * scaleNow.current, scrolled.current, width);
      if (target !== null) scrollTo(target);
    },
    [scrollTo]
  );

  const msAt = useCallback((clientX: number) => {
    const rect = strip.current?.getBoundingClientRect();
    if (!rect || !(scaleNow.current > 0)) return 0;
    return (clientX - rect.left) / scaleNow.current;
  }, []);

  const pan = useCallback((dx: number) => {
    const box = scroller.current;
    if (!box) return false;
    const before = box.scrollLeft;
    box.scrollLeft = before + dx;
    return box.scrollLeft !== before;
  }, []);

  const edge = useCallback(
    (clientX: number) => {
      const box = scroller.current;
      if (!box) return 0;
      const step = edgeScroll(clientX - box.getBoundingClientRect().left, box.clientWidth);
      return step && pan(step) ? step : 0;
    },
    [pan]
  );

  return {
    root,
    scroller,
    strip,
    playhead,
    snapLine,
    scale,
    fit,
    fitted: scale <= fit * 1.0005,
    range: drawnRange(chunk, metrics.current.width, scale, pads),
    slider: sliderAtScale(scale, fit),
    zoomTo,
    zoomBy: (factor, anchorX) => zoomTo(scaleNow.current * factor, anchorX),
    zoomSlider: value => zoomTo(scaleAtSlider(value, fitNow.current)),
    fitAll: () => zoomTo(fitNow.current),
    reveal,
    msAt,
    pan,
    edge
  };
}
