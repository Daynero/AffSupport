import { useEffect, useRef, useState } from 'react';
import { Play } from 'lucide-react';
import { ICON_SIZE, ICON_STROKE } from '../icons';
import { Link } from './Navigation';
import '../../styles/youtube-player.css';

/**
 * One YouTube video, asked for only when a person presses play (094; also the welcome window).
 *
 * Until then it is a poster from `i.ytimg.com` and a button: no iframe, no request to YouTube's
 * player. The press puts the `youtube-nocookie.com` embed in its place with `autoplay=1`, and
 * the player's state comes back over `postMessage` (`listening` → `onStateChange` /
 * `infoDelivery`) — no `iframe_api` script. When YouTube cannot be reached (network, CSP,
 * an embed the owner forbade) the poster stays and a link opens the video on YouTube.
 *
 * Its rules (`styles/youtube-player.css`) are imported here, not by `styles/index.css`: they
 * travel with the lazy chunk of whoever shows a video (the atlas, the welcome window). For the
 * same reason the component is not in `components/ui/index.ts` — a barrel export would pull
 * the sheet into the first screens. Import it from `components/ui/YouTubePlayer`.
 * The words are the caller's, like every inventory component's.
 */

export const YOUTUBE_EMBED_ORIGIN = 'https://www.youtube-nocookie.com';
/** How long the player may stay silent after loading before it is taken for unreachable. */
const PLAYER_SILENCE_MS = 8000;

export function youTubePoster(id: string): string {
  return `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
}

export function youTubeWatchUrl(id: string): string {
  return `https://www.youtube.com/watch?v=${id}`;
}

export function youTubeEmbedUrl(id: string, origin: string): string {
  const params = new URLSearchParams({
    enablejsapi: '1',
    autoplay: '1',
    rel: '0',
    modestbranding: '1',
    playsinline: '1',
    origin
  });
  return `${YOUTUBE_EMBED_ORIGIN}/embed/${id}?${params.toString()}`;
}

/** The player's state from one message, or null when the message says nothing about it. */
export function playerStateOf(data: unknown): number | null {
  let message: unknown = data;
  if (typeof message === 'string') {
    try {
      message = JSON.parse(message);
    } catch {
      return null;
    }
  }
  if (!message || typeof message !== 'object') return null;
  const { event, info } = message as { event?: unknown; info?: unknown };
  if (event === 'onStateChange' && typeof info === 'number') return info;
  if (event === 'infoDelivery' && info && typeof info === 'object') {
    const state = (info as { playerState?: unknown }).playerState;
    return typeof state === 'number' ? state : null;
  }
  return null;
}

export interface YouTubePlayerProps {
  youtubeId: string;
  /** Names the frame. */
  title: string;
  /** The poster button's accessible name, e.g. «Відтворити: {title}». */
  playLabel: string;
  /** The link shown when YouTube cannot be reached, e.g. «Відкрити на YouTube». */
  fallbackLabel: string;
  /** The press was made elsewhere (a row of a list): the video plays as soon as it is shown. */
  startNow?: boolean;
  /** The first time the video plays. */
  onStarted?: () => void;
  /** The video reached its end; `watchedMs` is the time since it started. */
  onEnded?: (watchedMs: number) => void;
  className?: string;
}

export function YouTubePlayer({
  youtubeId,
  title,
  playLabel,
  fallbackLabel,
  startNow = false,
  onStarted,
  onEnded,
  className
}: YouTubePlayerProps) {
  const [playing, setPlaying] = useState(startNow);
  const [unreachable, setUnreachable] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  const callbacks = useRef({ onStarted, onEnded });
  callbacks.current = { onStarted, onEnded };

  // Another video in the same place starts from its poster again.
  const [shown, setShown] = useState(youtubeId);
  if (shown !== youtubeId) {
    setShown(youtubeId);
    setPlaying(startNow);
    setUnreachable(false);
  }

  useEffect(() => {
    if (!playing) return;
    let heard = false;
    let startedAt: number | null = null;
    let ended = false;
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== YOUTUBE_EMBED_ORIGIN) return;
      if (event.source !== frame.current?.contentWindow) return;
      heard = true;
      const state = playerStateOf(event.data);
      if (state === 1 && startedAt === null) {
        startedAt = Date.now();
        callbacks.current.onStarted?.();
      } else if (state === 0 && !ended) {
        ended = true;
        callbacks.current.onEnded?.(startedAt === null ? 0 : Date.now() - startedAt);
      } else if (state === 1) {
        ended = false;
      }
    };
    window.addEventListener('message', onMessage);
    const silence = setTimeout(() => {
      if (!heard) setUnreachable(true);
    }, PLAYER_SILENCE_MS);
    return () => {
      window.removeEventListener('message', onMessage);
      clearTimeout(silence);
    };
  }, [playing]);

  /** Ask the player to talk: the handshake the iframe API script would have done. */
  const listen = () => {
    const target = frame.current?.contentWindow;
    if (!target) return;
    const say = (message: object) =>
      target.postMessage(JSON.stringify(message), YOUTUBE_EMBED_ORIGIN);
    say({ event: 'listening', id: youtubeId, channel: 'widget' });
    say({ event: 'command', func: 'addEventListener', args: ['onStateChange'], id: youtubeId });
  };

  return (
    <div className={['ui-youtube', className].filter(Boolean).join(' ')}>
      {playing && !unreachable ? (
        <iframe
          ref={frame}
          className="ui-youtube-frame"
          src={youTubeEmbedUrl(youtubeId, window.location.origin)}
          title={title}
          allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
          allowFullScreen
          referrerPolicy="strict-origin-when-cross-origin"
          onLoad={listen}
        />
      ) : (
        <button
          type="button"
          className="ui-youtube-poster"
          aria-label={playLabel}
          onClick={() => setPlaying(true)}
          disabled={unreachable}
        >
          <img
            src={youTubePoster(youtubeId)}
            alt=""
            loading="lazy"
            decoding="async"
            onError={() => setUnreachable(true)}
          />
          {!unreachable && (
            <span className="ui-youtube-play" aria-hidden="true">
              <Play size={ICON_SIZE} strokeWidth={ICON_STROKE} />
            </span>
          )}
        </button>
      )}
      {unreachable && (
        <Link
          href={youTubeWatchUrl(youtubeId)}
          target="_blank"
          rel="noopener noreferrer"
          className="ui-youtube-fallback"
        >
          {fallbackLabel}
        </Link>
      )}
    </div>
  );
}
