/**
 * A clip's sound the way CapCut draws it: bars of the file's peaks standing on the block's
 * bottom edge, and a line across them that is the clip's volume.
 *
 * Only the part in sight is drawn (a zoomed main video is far wider than any canvas can be),
 * on bar-aligned pixels so that scrolling does not shuffle the bars. The bars are drawn at full
 * height and the volume only scales the canvas (`--montage-volume`), so dragging the line
 * redraws nothing. The line itself is only a picture: the pointer is read by the block
 * (Clip.tsx), which owns the press, so a click anywhere in a block selects it.
 */

import {
  memo,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties
} from 'react';
import { INSERT_VOLUME_MAX } from '@video-compressor/shared';
import { barPeaks, type Peaks } from '../../inserts/waveform';
import type { MediaLibrary } from '../montage/types';
import { ViewContext } from './view';

/** Bars are this many CSS pixels wide, one gap after each. */
const BAR_PX = 2;
const PITCH_PX = 3;
/** A canvas wider than this is drawn at this width and stretched. */
const MAX_CANVAS_PX = 8192;

/**
 * A file's peaks: undefined while they are read, null when the file has no sound or cannot be
 * read (the block then has no wave and no line).
 */
export function usePeaks(library: MediaLibrary, clipKey: string): Peaks | null | undefined {
  const [found, setFound] = useState<{ key: string; peaks: Peaks | null } | null>(null);
  useEffect(() => {
    let current = true;
    const show = (peaks: Peaks | null) => {
      if (current) setFound({ key: clipKey, peaks });
    };
    void library.peaks(clipKey).then(show, () => show(null));
    return () => {
      current = false;
    };
  }, [library, clipKey]);
  return found?.key === clipKey ? found.peaks : undefined;
}

export interface WaveProps {
  peaks: Peaks;
  /** Where the block starts on the montage, how long it is, and where in the file it starts. */
  startMs: number;
  lengthMs: number;
  offsetMs: number;
  /** The file repeats after this long (a looped music track). */
  wrapMs?: number;
  /** Plain gain, 0 to `INSERT_VOLUME_MAX`. */
  volume: number;
  muted: boolean;
  /** The number shown beside the line while it is dragged, in percent. */
  reading: number | null;
}

const drawings = new Set<() => void>();

/**
 * Draws once everything on screen has been read. Resizing a canvas makes the browser lay the
 * page out again for the next block that asks for its size, so a timeline of forty blocks asks
 * first and draws after, all of it before the next picture.
 */
function afterReading(draw: () => void): () => void {
  if (drawings.size === 0)
    queueMicrotask(() => {
      const all = [...drawings];
      drawings.clear();
      for (const each of all) each();
    });
  drawings.add(draw);
  return () => drawings.delete(draw);
}

export const Wave = memo(function Wave({
  peaks,
  startMs,
  lengthMs,
  offsetMs,
  wrapMs,
  volume,
  muted,
  reading
}: WaveProps) {
  const { scale, fromMs, toMs } = useContext(ViewContext);
  const canvas = useRef<HTMLCanvasElement>(null);

  const blockPx = lengthMs * scale;
  const fromPx = Math.max(0, Math.floor(((fromMs - startMs) * scale) / PITCH_PX) * PITCH_PX);
  const toPx = Math.min(blockPx, Math.max(fromPx, (toMs - startMs) * scale));
  const widthPx = Math.max(0, toPx - fromPx);

  useLayoutEffect(() => {
    const surface = canvas.current;
    if (!surface || !(widthPx > 0) || !(scale > 0)) return;
    const ratio = Math.min(window.devicePixelRatio || 1, MAX_CANVAS_PX / widthPx);
    const width = Math.max(1, Math.round(widthPx * ratio));
    const height = Math.max(1, Math.round(surface.clientHeight * ratio));
    // The bars take the block's own colour, which is a token in the stylesheet.
    const { color } = getComputedStyle(surface);
    return afterReading(() => {
      surface.width = width;
      surface.height = height;
      const context = surface.getContext('2d');
      if (!context) return;
      const pitch = PITCH_PX * ratio;
      const bars = barPeaks(
        peaks,
        offsetMs + fromPx / scale,
        widthPx / scale,
        Math.max(1, Math.round(width / pitch)),
        wrapMs
      );
      context.fillStyle = color;
      bars.forEach((level, index) => {
        const bar = Math.max(1, Math.round(level * height));
        context.fillRect(index * pitch, height - bar, BAR_PX * ratio, bar);
      });
    });
  }, [peaks, offsetMs, wrapMs, scale, fromPx, widthPx, muted]);

  const share = Math.min(1, Math.max(0, volume / INSERT_VOLUME_MAX));
  return (
    <span
      className={`montage-wave${muted ? ' is-muted' : ''}`}
      style={{ '--montage-volume': share } as CSSProperties}
      aria-hidden="true"
    >
      <canvas ref={canvas} style={{ left: fromPx, width: widthPx }} />
      <span className="montage-volume" />
      {reading !== null ? <span className="montage-volume-value">{reading}%</span> : null}
    </span>
  );
});
