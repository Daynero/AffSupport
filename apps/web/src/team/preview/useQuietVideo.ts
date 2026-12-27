import { useEffect, type RefObject } from 'react';

const STAGE = '.team-preview-stage';
const inViewer = (node: Element) => node.closest('[role="dialog"]') !== null;
const onScreen = (node: Element) => node.getClientRects().length > 0;

/**
 * One video is heard at a time, and only one that can be seen: it is paused where it stands when
 * another player starts — the viewer opened over a card that plays — or when its section is put
 * out of sight and goes on living there. What stands under the viewer does not start either.
 */
export function useQuietVideo(
  stage: RefObject<HTMLElement | null>,
  video: RefObject<HTMLVideoElement | null>
): void {
  useEffect(() => {
    const frame = stage.current;
    if (!frame) return;
    const onPlay = (event: Event) => {
      const own = video.current;
      const other = event.target;
      if (!own || !(other instanceof HTMLVideoElement)) return;
      if (other === own) {
        const covered = !inViewer(own) && document.querySelector(`[role="dialog"] ${STAGE}`);
        if (covered || !onScreen(own)) own.pause();
        return;
      }
      // A tile that moves under the pointer is not a player.
      if (!other.closest(STAGE) || (inViewer(own) && !inViewer(other))) return;
      own.pause();
    };
    document.addEventListener('play', onPlay, true);
    // Scrolled away it may be listened to; without a box it is not on the screen at all.
    const watcher =
      typeof IntersectionObserver === 'undefined'
        ? null
        : new IntersectionObserver(() => {
            if (!onScreen(frame)) video.current?.pause();
          });
    watcher?.observe(frame);
    return () => {
      document.removeEventListener('play', onPlay, true);
      watcher?.disconnect();
    };
  }, [stage, video]);
}
