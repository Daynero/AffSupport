import { useEffect, useLayoutEffect, useRef, type KeyboardEvent, type PointerEvent } from 'react';
import { prefersReducedMotion } from '../../lib/navigation';
import { uiClasses } from './types';

/** Where the knob comes to rest: there is somewhere to go on both sides of it. */
const REST = 0.58;
const REFIT_MS = 620;
const SETTLE_MS = 220;
/** The end of the track answers after this long, so that a quick drag there is only a drag. */
const HOLD_AFTER_S = 0.18;
/** Values that may carry a label; a mark belongs to the largest of them it divides by. */
const LEVELS = [10, 50, 100, 500, 1_000, 5_000, 10_000, 50_000, 100_000];

const stepOf = (value: number) =>
  value < 600 ? 10 : value < 2_000 ? 50 : value < 6_000 ? 100 : value < 20_000 ? 500 : 1_000;
const snap = (value: number) => Math.round(value / stepOf(value)) * stepOf(value);
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const smooth = (from: number, to: number, value: number) => {
  const part = clamp((value - from) / (to - from));
  return part * part * (3 - 2 * part);
};
/** The scale at its shortest, and the one a value rests on. */
const shortest = (min: number) => Math.max(10, Math.ceil((min * 1.7) / 50) * 50);
export const openSliderFit = (min: number, value: number) =>
  Math.max(shortest(min), min + (value - min) / REST);

export interface OpenSliderProps {
  /** The left end: the slider at rest there means «none». */
  min: number;
  /** The most that can be reached; the track never shows it as its end. */
  top: number;
  value: number;
  onChange: (value: number) => void;
  /** True while a finger moves it: numbers beside it then follow at once instead of running. */
  onMoving?: (moving: boolean) => void;
  /** What waits further along the scale. */
  flag?: { at: number; label: string } | null;
  minLabel: string;
  markLabel: (value: number) => string;
  valueText: string;
  'aria-label': string;
  disabled?: boolean;
  className?: string;
}

interface Held {
  id: number;
  left: number;
  off: number;
  x: number;
  seconds: number;
  at: number;
  was: number;
}

/**
 * A slider with no ceiling. Held at its right end the scale itself grows, slowly and then faster;
 * let go, it settles so that the knob has room on both sides. The knob, the fill and the marks are
 * painted from one scale in one frame, by transforms alone.
 */
export function OpenSlider(props: OpenSliderProps) {
  const { min, top, value, flag, minLabel, disabled = false } = props;
  const latest = useRef(props);
  latest.current = props;
  const root = useRef<HTMLDivElement>(null);
  const knob = useRef<HTMLSpanElement>(null);
  const fill = useRef<HTMLSpanElement>(null);
  const flagged = useRef<HTMLSpanElement>(null);
  const marks = useRef<HTMLDivElement>(null);
  const scale = useRef({
    min,
    max: openSliderFit(min, value),
    value,
    /** Between two values, while something moves. */
    shown: null as number | null,
    frame: 0
  });
  const held = useRef<Held | null>(null);

  const part = (at: number) => {
    const { min: low, max } = scale.current;
    return clamp((at - low) / (max - low));
  };

  const paint = () => {
    const track = root.current;
    const box = marks.current;
    if (!track || !box) return;
    const width = track.clientWidth;
    const { min: low, max, shown, value: now } = scale.current;
    const x = part(shown ?? now) * width;
    if (knob.current) knob.current.style.transform = `translateX(${x}px)`;
    if (fill.current) fill.current.style.transform = `translateX(${x - width}px)`;
    const waits = latest.current.flag;
    if (flagged.current && waits)
      flagged.current.style.transform = `translateX(${part(waits.at) * width}px)`;
    if (!width) return;

    const unit = width / (max - low);
    const seen = new Set<string>();
    const put = (key: string, at: number, opacity: number, text: string | null) => {
      seen.add(key);
      let mark = box.querySelector<HTMLElement>(`[data-mark="${key}"]`);
      if (!mark) {
        mark = document.createElement('span');
        mark.dataset.mark = key;
        mark.className = text === null ? 'ui-open-slider-dot' : 'ui-open-slider-mark';
        box.append(mark);
      }
      if (text !== null && mark.textContent !== text) mark.textContent = text;
      mark.style.transform = `translateX(${at}px)`;
      mark.style.opacity = String(opacity);
    };
    const need = width < 500 ? 64 : 86;
    const base = LEVELS.find(level => level * unit > 7) ?? LEVELS.at(-1)!;
    for (let at = Math.ceil(low / base) * base; at <= max; at += base) {
      const px = (at - low) * unit;
      const level = LEVELS.filter(item => at % item === 0).at(-1) ?? base;
      const label =
        smooth(need * 0.62, need, level * unit) *
        smooth(need + 26, need + 58, px) *
        smooth(-6, 26, width - px);
      const dot =
        smooth(7, 15, level * unit) * smooth(4, 20, px) * smooth(0, width * 0.08, width - px);
      if (dot > 0.02) put(`dot-${at}`, px, dot * (label > 0.5 ? 1 : 0.55), null);
      if (label > 0.02) put(`at-${at}`, px, label, latest.current.markLabel(at));
    }
    for (const mark of [...box.querySelectorAll<HTMLElement>('[data-mark]')])
      if (!seen.has(mark.dataset.mark!)) mark.remove();
  };

  /** The scale flows to a new length while the knob goes to where the value stands on it. */
  const refit = (max: number, ms = REFIT_MS) => {
    const state = scale.current;
    cancelAnimationFrame(state.frame);
    if (prefersReducedMotion()) {
      state.max = max;
      state.shown = null;
      paint();
      return;
    }
    const from = state.max;
    const start = state.shown ?? state.value;
    const end = state.value;
    const began = performance.now();
    const step = (now: number) => {
      const done = clamp((now - began) / ms);
      const eased = 1 - (1 - done) ** 3.2;
      state.max = from * (max / from) ** eased;
      state.shown = done < 1 ? start + (end - start) * eased : null;
      paint();
      if (done < 1) state.frame = requestAnimationFrame(step);
    };
    state.frame = requestAnimationFrame(step);
  };
  const rest = () => refit(openSliderFit(scale.current.min, scale.current.value));

  const set = (next: number) => {
    const state = scale.current;
    const to = next - state.min < 5 ? state.min : Math.min(latest.current.top, next);
    if (to === state.value) return;
    state.value = to;
    latest.current.onChange(to);
  };

  const release = (canceled: boolean) => {
    const drag = held.current;
    if (!drag) return;
    held.current = null;
    const state = scale.current;
    cancelAnimationFrame(state.frame);
    root.current?.classList.remove('is-held', 'is-growing');
    root.current?.style.removeProperty('--slider-heat');
    latest.current.onMoving?.(false);
    if (canceled) {
      set(drag.was);
      rest();
      return;
    }
    const at = part(state.value);
    const least = shortest(state.min);
    if (
      at > 0.8 ||
      (at < 0.3 && state.max > least * 1.02 && state.value > state.min) ||
      (state.value <= state.min && state.max !== least)
    )
      rest();
    else refit(state.max, SETTLE_MS);
  };

  const drag = (now: number) => {
    const finger = held.current;
    const track = root.current;
    if (!finger || !track) return;
    const state = scale.current;
    const limit = latest.current.top;
    const passed = Math.min(0.05, Math.max(0, now - finger.at) / 1000);
    finger.at = now;
    const width = track.clientWidth;
    const growing = finger.x >= width - 10;
    let heat = 0;
    if (growing) {
      finger.seconds += passed;
      const seconds = Math.max(0, finger.seconds - HOLD_AFTER_S);
      const rate = seconds
        ? Math.min(0.6, 0.08 + 0.13 * seconds) * clamp(((limit - state.max) / limit) * 3)
        : 0;
      heat = rate / 0.6;
      state.max = Math.max(state.min + 10, Math.min(limit, state.max * (1 + rate * passed)));
      state.shown = state.max;
      set(snap(state.max));
    } else {
      finger.seconds = 0;
      const least = shortest(state.min);
      if (finger.x <= 6 && state.max > least)
        state.max = Math.max(least, state.max * (1 - 3 * passed));
      state.shown = state.min + clamp(finger.x / width) * (state.max - state.min);
      set(snap(state.shown));
    }
    track.classList.toggle('is-growing', growing);
    track.style.setProperty('--slider-heat', heat.toFixed(3));
    paint();
    state.frame = requestAnimationFrame(drag);
  };

  const press = (event: PointerEvent<HTMLDivElement>) => {
    if (disabled || event.button || held.current) return;
    event.preventDefault();
    const track = event.currentTarget;
    track.focus({ preventScroll: true });
    cancelAnimationFrame(scale.current.frame);
    const box = track.getBoundingClientRect();
    const at = part(scale.current.value) * box.width;
    const x = event.clientX - box.left;
    const near = Math.abs(x - at) < 26;
    held.current = {
      id: event.pointerId,
      left: box.left,
      off: near ? x - at : 0,
      x: near ? at : x,
      seconds: 0,
      at: performance.now(),
      was: scale.current.value
    };
    track.setPointerCapture?.(event.pointerId);
    track.classList.add('is-held');
    latest.current.onMoving?.(true);
    scale.current.frame = requestAnimationFrame(drag);
  };

  const type = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape' && held.current) {
      event.preventDefault();
      release(true);
      return;
    }
    if (disabled || held.current) return;
    const state = scale.current;
    const now = state.value;
    const step = stepOf(now);
    const by = {
      ArrowRight: step,
      ArrowUp: step,
      ArrowLeft: -step,
      ArrowDown: -step,
      PageUp: 5 * step,
      PageDown: -5 * step
    }[event.key];
    let to: number;
    if (by) to = Math.max(state.min, now + by);
    else if (event.key === 'Home') to = state.min;
    else if (event.key === 'End') to = state.max;
    else return;
    event.preventDefault();
    state.shown = now;
    set(to <= state.min ? state.min : snap(to));
    const at = part(state.value);
    if (at > 0.8 || at < 0.12 || event.key === 'End') rest();
    else refit(state.max, SETTLE_MS);
  };

  // Set from outside — typed, put back, saved, a plan that grew: the scale flows there too.
  useLayoutEffect(() => {
    const state = scale.current;
    if (held.current) return;
    if (state.value === value && state.min === min) return;
    state.shown = state.shown ?? state.value;
    state.min = min;
    state.value = value;
    rest();
  }, [min, value]);
  useLayoutEffect(paint);
  useEffect(() => {
    const track = root.current;
    const watch =
      track && typeof ResizeObserver === 'function' ? new ResizeObserver(() => paint()) : null;
    if (track) watch?.observe(track);
    const state = scale.current;
    return () => {
      watch?.disconnect();
      cancelAnimationFrame(state.frame);
      held.current = null;
    };
  }, []);

  return (
    <div
      className={uiClasses('open-slider', {
        className: props.className,
        states: { off: value <= min, disabled }
      })}
    >
      <div
        ref={root}
        className="ui-open-slider-track"
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={props['aria-label']}
        aria-valuemin={min}
        aria-valuemax={top}
        aria-valuenow={value}
        aria-valuetext={props.valueText}
        aria-disabled={disabled || undefined}
        onPointerDown={press}
        onPointerMove={event => {
          const finger = held.current;
          if (finger?.id === event.pointerId) finger.x = event.clientX - finger.left - finger.off;
        }}
        onPointerUp={event => held.current?.id === event.pointerId && release(false)}
        onPointerCancel={event => held.current?.id === event.pointerId && release(true)}
        onKeyDown={type}
      >
        <span className="ui-open-slider-rail">
          <span ref={fill} />
        </span>
        <span ref={flagged} className={`ui-open-slider-flag${flag ? ' is-on' : ''}`} aria-hidden>
          <span>{flag?.label}</span>
        </span>
        <svg className="ui-open-slider-more" viewBox="0 0 34 14" aria-hidden="true">
          <path d="m3 2 5 5-5 5" />
          <path d="m14 2 5 5-5 5" />
          <path d="m25 2 5 5-5 5" />
        </svg>
        <span ref={knob} className="ui-open-slider-knob">
          <span />
        </span>
      </div>
      <div ref={marks} className="ui-open-slider-marks" aria-hidden="true">
        <span className="ui-open-slider-least">{minLabel}</span>
      </div>
    </div>
  );
}
