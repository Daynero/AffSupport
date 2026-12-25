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
    <div className="montage-canvas">
      <div
        ref={place}
        className="montage-picture"
        role="img"
        aria-label={label}
        style={
          {
            '--montage-ratio': ratio,
            ...(poster ? { backgroundImage: `url("${poster}")` } : {})
          } as CSSProperties
        }
      />
      {children}
    </div>
  );
}
