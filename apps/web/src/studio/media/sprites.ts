/**
 * A file's frames without playing it. The space keeps one picture per video with ten frames
 * spread evenly over its length, made when the file was uploaded; the timeline, the clips'
 * panel and the preview (while a player is not ready) all show moments of a clip from it.
 */

import type { ClipSprite } from '../montage/types';

/**
 * The frame that stands for a moment of the file: each covers an equal share of the stretch the
 * frames were taken over (its whole length unless the sprite says less). Past that stretch, the
 * file is a held still and the last frame stands for it.
 */
export function spriteFrameAt(sprite: ClipSprite, ms: number): number {
  if (!(sprite.durationMs > 0)) return 0;
  const span = sprite.spanMs !== undefined && sprite.spanMs > 0 ? sprite.spanMs : sprite.durationMs;
  const share = Math.max(0, ms) / span;
  return Math.min(sprite.frames - 1, Math.floor(share * sprite.frames));
}

/** How a box the shape of one frame shows that frame of the picture. */
export function spriteBackground(
  sprite: ClipSprite,
  frame: number
): { backgroundImage: string; backgroundSize: string; backgroundPosition: string } {
  const column = frame % sprite.columns;
  const row = Math.floor(frame / sprite.columns);
  const along = (at: number, count: number) => (count > 1 ? (at / (count - 1)) * 100 : 0);
  return {
    backgroundImage: `url(${JSON.stringify(sprite.url)})`,
    backgroundSize: `${sprite.columns * 100}% ${sprite.rows * 100}%`,
    backgroundPosition: `${along(column, sprite.columns)}% ${along(row, sprite.rows)}%`
  };
}
