/**
 * The montage's picture: a place in the page for the player's media elements. The player owns
 * them; React only says where they go and what they play.
 */

import { useCallback, useEffect, type CSSProperties, type ReactNode, type RefObject } from 'react';
import type { MontagePlayer, PreviewSource } from '../montage/types';

export interface PreviewProps {
  player: MontagePlayer;
  source: PreviewSource;
  /** Width over height of the finished picture. */
  ratio: number;
  label: string;
  /** The video's still picture: stands there until its first frame is in. */
  poster?: string | null;
  /** The picture's box, for whoever shows it on the whole screen. */
  picture?: RefObject<HTMLDivElement | null>;
  /** Beside the montage stands the video it was made of (Compare.tsx). */
  side?: boolean;
  /** Stands over the picture, in its box (the clip's frame). */
  children?: ReactNode;
}

export function Preview({
  player,
  source,
  ratio,
  label,
  poster = null,
  picture,
  side = false,
  children
}: PreviewProps): ReactNode {
  // The returned function is the ref's cleanup: the picture leaves the page with its host.
  const place = useCallback(
    (host: HTMLDivElement | null) => {
      if (!host) return;
      if (picture) picture.current = host;
      const leave = player.mount(host);
      return () => {
        leave();
        if (picture) picture.current = null;
      };
    },
    [player, picture]
  );

  useEffect(() => {
    player.load(source);
  }, [player, source]);

  return (
    <div
      className="montage-canvas"
      data-view={side ? 'side' : undefined}
      data-wide={ratio >= 1 || undefined}
      style={{ '--montage-ratio': ratio } as CSSProperties}
    >
      <div
        ref={place}
        className="montage-picture"
        role="img"
        aria-label={label}
        style={poster ? { backgroundImage: `url("${poster}")` } : undefined}
      />
      {children}
    </div>
  );
}
