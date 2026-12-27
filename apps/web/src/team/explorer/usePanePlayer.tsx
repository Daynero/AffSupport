import { lazy, Suspense, useState, type ReactNode } from 'react';

/* The player and its stream are asked for at the first press on a picture. */
const LazyPaneVideo = lazy(() =>
  import('./PaneVideo').then(module => ({ default: module.PaneVideo }))
);

/**
 * The card's own player: a press on a video's picture plays it there, and the whole screen is a
 * button beside it. Another file, or the whole screen, stops it.
 */
export function usePanePlayer({
  teamId,
  materialId,
  enabled,
  picture,
  onOpen
}: {
  teamId: string;
  /** The video on show; nothing plays without one. */
  materialId: string | null;
  enabled: boolean;
  /** Stays up until the player has arrived. */
  picture: ReactNode;
  /** The full viewer. */
  onOpen?: () => void;
}): { onPlay?: () => void; player?: ReactNode; onOpen?: () => void } {
  const [playing, setPlaying] = useState<string | null>(null);
  if (playing !== null && playing !== materialId) setPlaying(null);
  if (!enabled || materialId === null) return { onOpen };
  const open = onOpen
    ? () => {
        setPlaying(null);
        onOpen();
      }
    : undefined;
  return {
    onPlay: () => setPlaying(materialId),
    player:
      playing === materialId ? (
        <Suspense fallback={picture}>
          <LazyPaneVideo
            key={materialId}
            teamId={teamId}
            materialId={materialId}
            onRefused={open}
          />
        </Suspense>
      ) : undefined,
    onOpen: open
  };
}
