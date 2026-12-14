/**
 * A clip's sound on the timeline, drawn the way CapCut draws it: bars of the file's peaks
 * standing on the clip's bottom edge, and a line across them that is the clip's volume.
 *
 * The line is the ceiling a full-scale peak reaches: dragged up the bars grow with it, down
 * they shrink, 0 at the bottom edge and 200% at the top; double-click puts it back at 100%.
 * The bars are drawn once per file, window and width, at full height; the volume only scales
 * the canvas, so dragging never redraws anything. Colours are the lane's own, read from the
 * stylesheet.
 */

import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { INSERT_VOLUME_MAX } from '@video-compressor/shared';
import { barPeaks, peaksOf, type Peaks } from './waveform';

/** Bars are this many device-independent pixels wide, with a gap the same size after them. */
const BAR_PX = 2;
/** A canvas wider than this is drawn at this width and stretched; a zoomed lane is huge. */
const MAX_CANVAS_PX = 8192;
/** The line sticks to 100% this close to it. */
const SNAP = 0.04;
const KEY_STEP = 0.05;

export interface ClipWaveProps {
  /** The file whose sound is drawn; null draws the line alone. */
  url: string | null;
  /** Where in the file the clip starts, and how long it plays. */
  startMs: number;
  lengthMs: number;
  /** The file repeats after this long (a looped music track). */
  wrapMs?: number;
  volume: number;
  /** A muted lane: the wave is dimmed, the line stays where it was set. */
  muted?: boolean;
  label: string;
  disabled?: boolean;
  /** A new volume; `live` while the line is still being dragged. */
  onChange: (volume: number, live: boolean) => void;
  /** The drag was let go: what it changed is one step to undo. */
  onSettle: () => void;
}

const round = (value: number) => Math.round(value * 100) / 100;
const clamp = (value: number) => Math.min(INSERT_VOLUME_MAX, Math.max(0, value));

export function ClipWave({
  url,
  startMs,
  lengthMs,
  wrapMs,
  volume,
  muted = false,
  label,
  disabled = false,
  onChange,
  onSettle
}: ClipWaveProps) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ id: number; y: number; from: number } | null>(null);
  // undefined: still being read; null: the file has no sound, so no wave and no line.
  const [peaks, setPeaks] = useState<Peaks | null | undefined>(undefined);
  const [width, setWidth] = useState(0);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    let current = true;
    setPeaks(undefined);
    if (url) void peaksOf(url).then(found => current && setPeaks(found));
    return () => {
      current = false;
    };
  }, [url]);

  useEffect(() => {
    const element = box.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setWidth(Math.round(element.clientWidth)));
    });
    observer.observe(element);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, []);

  useEffect(() => {
    const surface = canvas.current;
    if (!surface || !peaks || width <= 0) return;
    const scale = Math.min(window.devicePixelRatio || 1, MAX_CANVAS_PX / width);
    const pixels = Math.max(1, Math.round(width * scale));
    const height = Math.max(1, Math.round(surface.clientHeight * scale));
    surface.width = pixels;
    surface.height = height;
    const context = surface.getContext('2d');
    if (!context) return;
    const pitch = BAR_PX * 2 * scale;
    const bars = barPeaks(
      peaks,
      startMs,
      lengthMs,
      Math.max(1, Math.floor(pixels / pitch)),
      wrapMs
    );
    context.fillStyle = getComputedStyle(surface).color;
    bars.forEach((level, index) => {
      const bar = Math.max(1, Math.round(level * height));
      context.fillRect(index * pitch, height - bar, BAR_PX * scale, bar);
    });
  }, [peaks, width, startMs, lengthMs, wrapMs]);

  const stop = (event: { stopPropagation: () => void }) => event.stopPropagation();

  const move = (event: PointerEvent<HTMLElement>) => {
    const held = drag.current;
    const rect = box.current?.getBoundingClientRect();
    if (!held || held.id !== event.pointerId || !rect || rect.height <= 0) return;
    const raw = clamp(held.from - ((event.clientY - held.y) / rect.height) * INSERT_VOLUME_MAX);
    onChange(Math.abs(raw - 1) < SNAP ? 1 : round(raw), true);
  };

  const release = (event: PointerEvent<HTMLElement>) => {
    const held = drag.current;
    if (!held || held.id !== event.pointerId) return;
    drag.current = null;
    setDragging(false);
    event.currentTarget.releasePointerCapture?.(event.pointerId);
    onSettle();
  };

  const percent = Math.round(volume * 100);
  if (peaks === null) return null;
  return (
    <div
      ref={box}
      className={`inserts-wave${muted ? ' is-muted' : ''}${dragging ? ' is-dragging' : ''}${volume > 1.5 ? ' is-high' : ''}`}
      style={{ '--inserts-volume': volume / INSERT_VOLUME_MAX } as CSSProperties}
    >
      <canvas ref={canvas} aria-hidden="true" />
      <div
        className="inserts-wave-line"
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={label}
        aria-orientation="vertical"
        aria-valuemin={0}
        aria-valuemax={INSERT_VOLUME_MAX * 100}
        aria-valuenow={percent}
        aria-valuetext={`${percent}%`}
        aria-disabled={disabled}
        onPointerDown={event => {
          stop(event);
          if (disabled || event.button !== 0) return;
          event.currentTarget.setPointerCapture?.(event.pointerId);
          drag.current = { id: event.pointerId, y: event.clientY, from: volume };
          setDragging(true);
        }}
        onPointerMove={move}
        onPointerUp={release}
        onPointerCancel={release}
        onDoubleClick={event => {
          stop(event);
          if (!disabled && volume !== 1) onChange(1, false);
        }}
        onKeyDown={event => {
          if (disabled) return;
          const next =
            event.key === 'ArrowUp' || event.key === 'ArrowRight'
              ? volume + KEY_STEP
              : event.key === 'ArrowDown' || event.key === 'ArrowLeft'
                ? volume - KEY_STEP
                : event.key === 'Home'
                  ? 1
                  : null;
          if (next === null) return;
          event.preventDefault();
          stop(event);
          onChange(round(clamp(next)), false);
        }}
      >
        {dragging ? <span className="inserts-wave-value">{percent}%</span> : null}
      </div>
    </div>
  );
}
