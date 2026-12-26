import { useEffect, useRef, useState } from 'react';
import {
  LANDING_SCALE_MAX,
  LANDING_SCALE_MIN,
  scaleToSlider,
  sliderToScale,
  stepScale
} from '@video-compressor/shared';
import { Slider } from '../components/ui/index';
import { useI18n } from '../i18n';

/** A run of arrow presses is one step until the keys rest. */
const REST_MS = 800;
/** Page Up and Page Down. */
const PAGE_STEP = 25;

/** The width of the picture as it stands on the stage, and the one it came with. */
export interface SeenSize {
  width: number;
  of: number;
}

/** 10–100–300 %, a hundred in the middle (097). It ends where the picture has no more room. */
export function SizeSlider({
  scale: written,
  limit = LANDING_SCALE_MAX,
  seen,
  disabled,
  onLive,
  onCommit,
  onSettle,
  onDragging
}: {
  /** null: no size of the person's, and the picture is as wide as it comes. */
  scale: number | null;
  limit?: number;
  seen: SeenSize | null;
  disabled: boolean;
  /** Shown at once, nothing written. */
  onLive: (scale: number) => void;
  /** Written; the same `run` is the same step of Undo. */
  onCommit: (scale: number, run: string) => void;
  onSettle: () => void;
  onDragging: (dragging: boolean) => void;
}) {
  const { t } = useI18n();
  const [position, setPosition] = useState<number | null>(null);
  // Unique, not counted: the buttons are drawn anew all the time, and a count would start again.
  const run = useRef({ id: '', at: -Infinity });
  const rest = useRef(0);
  const settle = useRef(onSettle);
  settle.current = onSettle;
  const max = scaleToSlider(limit);
  // The end of the slider is the end of the room, and not the hundred it would stick to near it.
  const at = (next: number) => (next >= max ? limit : Math.min(limit, sliderToScale(next)));
  // Another device may have given it more than there is room for on this one.
  const scale = Math.min(written ?? 100, limit);
  const asked = position === null ? scale : at(position);
  // The number is of the picture that is seen, whatever the landing's own rules make of it.
  const shown =
    seen && Math.abs(seen.width - (seen.of * asked) / 100) > Math.max(1.5, seen.of * 0.015)
      ? Math.round((seen.width / seen.of) * 100)
      : asked;
  /** From where the arrows go: another file may stand there narrower than the original. */
  const from = written === null ? Math.min(shown, limit) : scale;

  useEffect(
    () => () => {
      if (rest.current) {
        window.clearTimeout(rest.current);
        settle.current();
      }
    },
    []
  );

  const write = (next: number, within: number) => {
    // No more room here: the larger size another screen was given stays its own.
    if (written !== null && written > limit && next === limit) return;
    const now = performance.now();
    if (now - run.current.at > within) run.current.id = crypto.randomUUID();
    run.current.at = now;
    onCommit(next, run.current.id);
  };
  const byKey = (next: number) => {
    window.clearTimeout(rest.current);
    rest.current = window.setTimeout(() => {
      rest.current = 0;
      onSettle();
    }, REST_MS);
    write(next, REST_MS);
  };

  return (
    <span className="landing-editor-size">
      <Slider
        size="sm"
        min={-1}
        max={max}
        step={0.005}
        value={position ?? Math.min(max, scaleToSlider(shown))}
        disabled={disabled}
        aria-label={`${t('landingEditorSize')} · ${shown} %`}
        onChange={next => {
          if (position === null) onDragging(true);
          setPosition(next);
          onLive(at(next));
        }}
        onChangeEnd={next => {
          setPosition(null);
          onDragging(false);
          // A press that moved nothing is not an edit.
          if (position !== null) write(at(next), 0);
        }}
        onKeyDown={event => {
          const next =
            event.key === 'ArrowRight' || event.key === 'ArrowUp'
              ? stepScale(from, 1)
              : event.key === 'ArrowLeft' || event.key === 'ArrowDown'
                ? stepScale(from, -1)
                : event.key === 'PageUp'
                  ? stepScale(from, 1, PAGE_STEP)
                  : event.key === 'PageDown'
                    ? stepScale(from, -1, PAGE_STEP)
                    : event.key === 'Home'
                      ? LANDING_SCALE_MIN
                      : event.key === 'End'
                        ? limit
                        : null;
          if (next === null || disabled) return;
          event.preventDefault();
          event.stopPropagation();
          byKey(Math.min(limit, next));
        }}
      />
      <output className="landing-editor-size-value">{shown} %</output>
    </span>
  );
}
