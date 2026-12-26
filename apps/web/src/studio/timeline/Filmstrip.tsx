/**
 * A clip's frames, the way CapCut lays them: tiles as wide as a frame is, each showing the
 * moment of the clip that lies under its middle. The picture is the space's sprite (ten frames
 * to a file), so nothing is decoded here; a zoomed main video is thousands of pixels wide, so
 * only the tiles of the part in sight are made.
 */

import { memo, useContext, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { insertBlurShare } from '@video-compressor/shared';
import { spriteBackground, spriteFrameAt } from '../media/sprites';
import type { MediaLibrary } from '../montage/types';
import { ViewContext } from './view';

export interface FilmstripProps {
  library: MediaLibrary;
  clipKey: string;
  /** Where the block starts on the montage, and where in the file its first frame is. */
  startMs: number;
  lengthMs: number;
  offsetMs: number;
  /** No sound under the frames: they take the block's whole height. */
  full: boolean;
  /** The clip's blur, percent: its frames here hide what the picture hides. */
  blur?: number;
}

/** Under this a small frame would look sharp, and the block would not say it is blurred. */
const BLUR_LEAST_PX = 0.8;

/** The tiles that cover [`fromPx`, `toPx`) of a block, as a first index and a count. */
export function tileWindow(
  tilePx: number,
  blockPx: number,
  fromPx: number,
  toPx: number
): { first: number; count: number } {
  if (!(tilePx > 0) || !(blockPx > 0)) return { first: 0, count: 0 };
  const first = Math.max(0, Math.floor(Math.max(0, fromPx) / tilePx));
  const last = Math.min(Math.ceil(blockPx / tilePx), Math.ceil(Math.min(blockPx, toPx) / tilePx));
  return { first, count: Math.max(0, last - first) };
}

export const Filmstrip = memo(function Filmstrip({
  library,
  clipKey,
  startMs,
  lengthMs,
  offsetMs,
  full,
  blur
}: FilmstripProps) {
  const sprite = useSyncExternalStore(
    library.subscribe,
    () => library.sprite(clipKey),
    () => null
  );
  const { scale, fromMs, toMs } = useContext(ViewContext);
  const box = useRef<HTMLSpanElement>(null);
  const [height, setHeight] = useState(0);
  // The height is the lane's (a token), so it is read, not repeated here.
  useLayoutEffect(() => {
    const element = box.current;
    if (element) setHeight(element.clientHeight);
  }, [full]);

  const className = `montage-frames${full ? ' is-full' : ''}`;
  if (!sprite || !(height > 0) || !(scale > 0)) return <span ref={box} className={className} />;
  const tilePx = height * sprite.aspect;
  const { first, count } = tileWindow(
    tilePx,
    lengthMs * scale,
    (fromMs - startMs) * scale,
    (toMs - startMs) * scale
  );
  const blurPx = insertBlurShare(blur) * Math.min(tilePx, height);
  return (
    <span
      ref={box}
      className={className}
      aria-hidden="true"
      style={blurPx > 0 ? { filter: `blur(${Math.max(BLUR_LEAST_PX, blurPx)}px)` } : undefined}
    >
      {first > 0 ? <i className="montage-frame-gap" style={{ width: first * tilePx }} /> : null}
      {Array.from({ length: count }, (_, step) => {
        const index = first + step;
        const at = offsetMs + ((index + 0.5) * tilePx) / scale;
        return (
          <i
            key={index}
            className="montage-frame"
            style={{ width: tilePx, ...spriteBackground(sprite, spriteFrameAt(sprite, at)) }}
          />
        );
      })}
    </span>
  );
});
