/**
 * One block on a lane: frames over a wave with the volume line, the outline and the two grips
 * when it is selected. The block only draws and reports where the pointer went down; what a
 * press, a drag or a trim does is decided in gestures.ts, which this block shares with every
 * other so that dragging one of them renders none of the rest.
 *
 * A press anywhere in the block selects it. The volume line takes the press only right at the
 * line (±`LINE_REACH_PX`) and only over the wave, so it can never swallow the middle of a block
 * the way a line spread over the whole height once did.
 */

import { memo, useRef, type CSSProperties, type MouseEvent, type PointerEvent } from 'react';
import { INSERT_VOLUME_MAX } from '@video-compressor/shared';
import { Droplet, MessageCircleOff } from 'lucide-react';
import { ICON_STROKE } from '../../components/icons';
import type { MediaLibrary } from '../montage/types';
import { ClipUpload } from '../montage/UploadNote';
import { Filmstrip } from './Filmstrip';
import type { BlockController, ClipId } from './gestures';
import { usePeaks, Wave } from './Wave';

/** The pointer is on the volume line when it is this close to it. */
export const LINE_REACH_PX = 5;

export interface ClipProps {
  id: ClipId;
  kind: 'insert' | 'hook' | 'main' | 'music';
  clipKey: string;
  /** What the screen reader says, and what the tooltip shows. */
  label: string;
  title: string;
  startLabel: string;
  endLabel: string;
  /** Where the block starts on the montage, how long it is, and where in its file it starts. */
  startMs: number;
  lengthMs: number;
  offsetMs: number;
  /** A looped track repeats after this long. */
  wrapMs?: number;
  volume: number;
  muted: boolean;
  /** Percent; its frames are blurred here too, and a small mark says so. */
  blur?: number;
  selected: boolean;
  /** It can be trimmed: it is selected, and alone. */
  trims: boolean;
  gone: boolean;
  /** The burned captions under it may not carry over whole: marked by the warning colour. */
  doubt?: boolean;
  /** The words over it are about something else: a small mark says so. */
  unspoken?: boolean;
  /** A reading beside the volume line while it is dragged. */
  reading: number | null;
  library: MediaLibrary;
  controller: BlockController;
}

/** Whether a pointer at `y` is on the volume line of a wave (a rectangle in client pixels). */
export function onVolumeLine(
  y: number,
  wave: { top: number; bottom: number; height: number },
  share: number
): boolean {
  if (!(wave.height > 0)) return false;
  const line = wave.bottom - share * wave.height;
  return (
    y >= wave.top - LINE_REACH_PX &&
    y <= wave.bottom + LINE_REACH_PX &&
    Math.abs(y - line) <= LINE_REACH_PX
  );
}

export const Clip = memo(function Clip({
  id,
  kind,
  clipKey,
  label,
  title,
  startLabel,
  endLabel,
  startMs,
  lengthMs,
  offsetMs,
  wrapMs,
  volume,
  muted,
  blur,
  selected,
  trims,
  gone,
  doubt = false,
  unspoken = false,
  reading,
  library,
  controller
}: ClipProps) {
  const peaks = usePeaks(library, clipKey);
  const box = useRef<HTMLDivElement>(null);
  const share = Math.min(1, Math.max(0, volume / INSERT_VOLUME_MAX));

  /** The wave's place in the page when the pointer is on its volume line, else null. */
  const lineAt = (clientY: number) => {
    const wave = box.current?.querySelector('.montage-wave')?.getBoundingClientRect();
    return peaks && wave && onVolumeLine(clientY, wave, share) ? wave : null;
  };

  const down = (event: PointerEvent<HTMLElement>) => {
    const wave = lineAt(event.clientY);
    // The main video is not selectable: off its line a press is the strip's (it moves time).
    if (kind === 'main' && !wave) return;
    controller.down(event, id, wave ? 'volume' : 'move', volume, wave?.height ?? 0);
  };

  const hover = (event: PointerEvent<HTMLElement>) => {
    controller.move(event);
    if (controller.holding()) return;
    const hot = lineAt(event.clientY) ? 'true' : '';
    if ((event.currentTarget.dataset.line ?? '') !== hot) event.currentTarget.dataset.line = hot;
  };

  const handlers = {
    onPointerDown: down,
    onPointerMove: hover,
    onPointerUp: controller.up,
    onPointerCancel: controller.up,
    onDoubleClick: (event: MouseEvent<HTMLElement>) => {
      if (lineAt(event.clientY)) controller.resetVolume(id);
    }
  };

  const grips = (kind === 'hook' ? (['end'] as const) : (['start', 'end'] as const)).map(grip => (
    <span
      key={grip}
      className={`montage-grip is-${grip}`}
      role="presentation"
      title={grip === 'start' ? startLabel : endLabel}
      onPointerDown={event => controller.down(event, id, grip, volume, 0)}
      onPointerMove={controller.move}
      onPointerUp={controller.up}
      onPointerCancel={controller.up}
    />
  ));

  return (
    <div
      ref={box}
      className={`montage-clip is-${kind}${selected ? ' is-selected' : ''}${gone ? ' is-gone' : ''}`}
      style={{ '--montage-start': startMs, '--montage-length': lengthMs } as CSSProperties}
      data-clip={String(id)}
      data-doubt={doubt ? 'true' : undefined}
      title={title}
    >
      {kind !== 'music' ? (
        <Filmstrip
          library={library}
          clipKey={clipKey}
          startMs={startMs}
          lengthMs={lengthMs}
          offsetMs={offsetMs}
          full={peaks === null}
          blur={blur}
        />
      ) : null}
      {peaks ? (
        <Wave
          peaks={peaks}
          startMs={startMs}
          lengthMs={lengthMs}
          offsetMs={offsetMs}
          wrapMs={wrapMs}
          volume={volume}
          muted={muted}
          reading={reading}
        />
      ) : null}
      {kind === 'main' ? (
        <div className="montage-clip-body" {...handlers} />
      ) : (
        <button
          type="button"
          className="montage-clip-body"
          aria-label={label}
          aria-pressed={selected}
          onFocus={() => controller.focus(id)}
          {...handlers}
        />
      )}
      {blur || unspoken ? (
        <span className="montage-clip-mark" aria-hidden="true">
          {unspoken ? <MessageCircleOff size={12} strokeWidth={ICON_STROKE} /> : null}
          {blur ? <Droplet size={12} strokeWidth={ICON_STROKE} /> : null}
        </span>
      ) : null}
      {library.sending && <ClipUpload library={library} clipKey={clipKey} />}
      {trims && kind !== 'music' ? grips : null}
    </div>
  );
});
