import type { FinalImageDurationMode } from '@video-compressor/shared';
import { SegmentedControl } from './Choice';
import { centeredRange, DurationSlider, windowCenter } from './DurationSlider';

/** Seconds at the boundary; the control displays whole minutes on a 1–60 scale. */
export interface RestitchDurationValue {
  finalDurationMode: FinalImageDurationMode;
  customFinalDurationSeconds?: number | null;
  finalDurationRangeSeconds?: readonly [number, number];
}

export interface RestitchDurationControlProps {
  value: RestitchDurationValue;
  disabled?: boolean;
  /** Only the centre is kept, so the ten minutes around it move as one piece. */
  fixedWindow?: boolean;
  labels: { duration: string; range: string; exact: string; unit: string };
  onChange: (value: RestitchDurationValue) => void;
}

function sliderValue(value: RestitchDurationValue): readonly [number, number] {
  const minutes = Math.round((value.customFinalDurationSeconds ?? 30 * 60) / 60);
  if (value.finalDurationMode === 'custom') return [minutes, 0];
  if (value.finalDurationMode === 'random-centered') {
    return value.finalDurationRangeSeconds
      ? [value.finalDurationRangeSeconds[0] / 60, value.finalDurationRangeSeconds[1] / 60]
      : centeredRange(minutes);
  }
  if (value.finalDurationMode === 'random-50-60') return [50, 60];
  if (value.finalDurationMode === 'random-40-50') return [40, 50];
  return [30, 40];
}

/** Shared presentation and mode conversion; callers own persistence and diagnostics. */
export function RestitchDurationControl({
  value,
  disabled,
  fixedWindow = false,
  labels,
  onChange
}: RestitchDurationControlProps) {
  const range = value.finalDurationMode !== 'custom';
  const current = sliderValue(value);
  const commit = (minutes: readonly [number, number], useRange: boolean) => {
    if (disabled) return;
    onChange({
      finalDurationMode: useRange ? 'random-centered' : 'custom',
      customFinalDurationSeconds:
        (!useRange
          ? minutes[0]
          : fixedWindow
            ? windowCenter(minutes)
            : Math.round((minutes[0] + minutes[1]) / 2)) * 60,
      finalDurationRangeSeconds: useRange ? [minutes[0] * 60, minutes[1] * 60] : undefined
    });
  };
  const choose = (mode: 'exact' | 'range') => {
    if (disabled || (mode === 'range') === range) return;
    const center = range ? Math.round((current[0] + current[1]) / 2) : Math.min(60, current[0]);
    if (range) {
      commit([center, 0], false);
      return;
    }
    // Preserve the selected point as the legacy center when opening a clipped window.
    const next = centeredRange(center);
    onChange({
      finalDurationMode: 'random-centered',
      customFinalDurationSeconds: center * 60,
      finalDurationRangeSeconds: [next[0] * 60, next[1] * 60]
    });
  };
  return (
    <div className="restitch-duration-control">
      <SegmentedControl
        size="sm"
        label={labels.duration}
        value={range ? 'range' : 'exact'}
        disabled={disabled}
        options={[
          { value: 'exact', label: labels.exact },
          { value: 'range', label: labels.range }
        ]}
        onChange={choose}
      />
      <DurationSlider
        value={current}
        range={range}
        fixedWindow={fixedWindow}
        disabled={disabled}
        label={range ? labels.range : labels.duration}
        unit={labels.unit}
        onCommit={minutes => commit(minutes, range)}
      />
    </div>
  );
}
