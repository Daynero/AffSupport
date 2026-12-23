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

/** Two presses this close are one gesture, and one step of Undo. */
const DOUBLE_MS = 600;
/** A run of arrow presses is one step until the keys rest. */
const REST_MS = 800;
/** Page Up and Page Down. */
const PAGE_STEP = 25;

/** 10–100–300 %, a hundred in the middle (097). */
export function SizeSlider({
  scale,
  disabled,
  onLive,
  onCommit,
  onSettle,
  onDragging
}: {
  scale: number;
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
  const shown = position === null ? scale : sliderToScale(position);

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
    <span
      className="landing-editor-size"
      onDoubleClick={() => {
        setPosition(null);
        onDragging(false);
        write(100, DOUBLE_MS);
      }}
    >
      <Slider
        size="sm"
        min={-1}
        max={1}
        step={0.005}
        value={position ?? scaleToSlider(scale)}
        disabled={disabled}
        aria-label={`${t('landingEditorSize')} · ${shown} %`}
        onChange={next => {
          if (position === null) onDragging(true);
          setPosition(next);
          onLive(sliderToScale(next));
        }}
        onChangeEnd={next => {
          setPosition(null);
          onDragging(false);
          // A press that moved nothing is not an edit.
          if (position !== null) write(sliderToScale(next), 0);
        }}
        onKeyDown={event => {
          const next =
            event.key === 'ArrowRight' || event.key === 'ArrowUp'
              ? stepScale(scale, 1)
              : event.key === 'ArrowLeft' || event.key === 'ArrowDown'
                ? stepScale(scale, -1)
                : event.key === 'PageUp'
                  ? stepScale(scale, 1, PAGE_STEP)
                  : event.key === 'PageDown'
                    ? stepScale(scale, -1, PAGE_STEP)
                    : event.key === 'Home'
                      ? LANDING_SCALE_MIN
                      : event.key === 'End'
                        ? LANDING_SCALE_MAX
                        : null;
          if (next === null || disabled) return;
          event.preventDefault();
          event.stopPropagation();
          byKey(next);
        }}
      />
      <output className="landing-editor-size-value">{shown} %</output>
    </span>
  );
}
