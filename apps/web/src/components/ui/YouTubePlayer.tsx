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
 * `infoDelivery`) — no `iframe_api` script. When YouTube cannot be reached (network, CSP) or
 * will not play the video here (`onError`: removed, embedding forbidden), the poster comes back,
 * with a link that opens the video on YouTube; another press tries again.
 *
 * Its rules (`styles/youtube-player.css`) are imported here, not by `styles/index.css`: they
 * travel with the lazy chunk of whoever shows a video (the atlas, the welcome window). For the
 * same reason the component is not in `components/ui/index.ts` — a barrel export would pull
 * the sheet into the first screens. Import it from `components/ui/YouTubePlayer`.
 * The words are the caller's, like every inventory component's.
 */

export const YOUTUBE_EMBED_ORIGIN = 'https://www.youtube-nocookie.com';
/** How long the frame may take to load on a slow network. */
const PLAYER_LOAD_MS = 30_000;
/** How long the player may stay silent after loading before it is taken for unreachable. */
const PLAYER_SILENCE_MS = 8000;
/** A loaded player may miss the first «listening»: it is said again until the player answers. */
const PLAYER_ASK_MS = 500;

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

function playerMessage(data: unknown): { event?: unknown; info?: unknown } | null {
  let message: unknown = data;
  if (typeof message === 'string') {
    try {
      message = JSON.parse(message);
    } catch {
      return null;
    }
  }
  return message && typeof message === 'object' ? message : null;
}

/** The player's state from one message, or null when the message says nothing about it. */
export function playerStateOf(data: unknown): number | null {
  const { event, info } = playerMessage(data) ?? {};
  if (event === 'onStateChange' && typeof info === 'number') return info;
  if (event === 'infoDelivery' && info && typeof info === 'object') {
    const state = (info as { playerState?: unknown }).playerState;
    return typeof state === 'number' ? state : null;
  }
  return null;
}

/** Where the player is: seconds, and YouTube's number of its state (1 plays, 3 waits, 0 ended). */
export interface PlayerSample {
  time: number;
  duration: number;
  state: number;
}

/** The player sends only what changed: the rest is what it said before. */
function sampleAfter(before: PlayerSample, data: unknown): PlayerSample {
  const { info } = playerMessage(data) ?? {};
  const said = (info && typeof info === 'object' ? info : {}) as Record<string, unknown>;
  const number = (value: unknown, kept: number) =>
    typeof value === 'number' && Number.isFinite(value) ? value : kept;
  return {
    time: number(said.currentTime, before.time),
    duration: number(said.duration, before.duration),
    state: number(said.playerState, playerStateOf(data) ?? before.state)
  };
}

export interface YouTubePlayerProps {
  youtubeId: string;
  /** Names the frame. */
  title: string;
  /** The poster button's accessible name, e.g. «Відтворити: {title}». */
  playLabel: string;
  /** The link shown when the video will not play here, e.g. «Відкрити на YouTube». */
  fallbackLabel: string;
  /** The press was made elsewhere (a row of a list): the video plays as soon as it is shown. */
  startNow?: boolean;
  /** The first time the video plays. */
  onStarted?: () => void;
  /** The video reached its end; `watchedMs` is the time since it started. */
  onEnded?: (watchedMs: number) => void;
  /** Where the player is, a few times a second while it plays and at every change of its state. */
  onProgress?: (sample: PlayerSample) => void;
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
  onProgress,
  className
}: YouTubePlayerProps) {
  const [playing, setPlaying] = useState(startNow);
  const [unreachable, setUnreachable] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [posterless, setPosterless] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  const heard = useRef(false);
  const callbacks = useRef({ onStarted, onEnded, onProgress });
  callbacks.current = { onStarted, onEnded, onProgress };

  // Another video in the same place starts from its poster again.
  const [shown, setShown] = useState(youtubeId);
  if (shown !== youtubeId) {
    setShown(youtubeId);
    setPlaying(startNow);
    setUnreachable(false);
    setLoaded(false);
    setPosterless(false);
  }
  const framed = playing && !unreachable;

  useEffect(() => {
    if (!framed) return;
    heard.current = false;
    let startedAt: number | null = null;
    let ended = false;
    let sample: PlayerSample = { time: 0, duration: 0, state: -1 };
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== YOUTUBE_EMBED_ORIGIN) return;
      if (event.source !== frame.current?.contentWindow) return;
      heard.current = true;
      // Any error of the player: this video will not play in this frame.
      if (playerMessage(event.data)?.event === 'onError') {
        setUnreachable(true);
        return;
      }
      const state = playerStateOf(event.data);
      if (state === 1 && startedAt === null) {
        startedAt = Date.now();
        callbacks.current.onStarted?.();
      }
      const before = sample;
      sample = sampleAfter(before, event.data);
      if (sample.duration > 0 && (sample.time !== before.time || sample.state !== before.state))
        callbacks.current.onProgress?.(sample);
      if (state === 0 && !ended) {
        ended = true;
        callbacks.current.onEnded?.(startedAt === null ? 0 : Date.now() - startedAt);
      } else if (state === 1) {
        ended = false;
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [framed, youtubeId]);

  // Two waits, one after the other: for the frame to load, then for the player in it to answer.
  useEffect(() => {
    if (!framed) return;
    if (!loaded) {
      const load = setTimeout(() => setUnreachable(true), PLAYER_LOAD_MS);
      return () => clearTimeout(load);
    }
    /** Ask the player to talk: the handshake the iframe API script would have done. */
    const listen = () => {
      const target = frame.current?.contentWindow;
      if (!target) return;
      const say = (message: object) =>
        target.postMessage(JSON.stringify(message), YOUTUBE_EMBED_ORIGIN);
      say({ event: 'listening', id: youtubeId, channel: 'widget' });
      for (const name of ['onStateChange', 'onError'])
        say({ event: 'command', func: 'addEventListener', args: [name], id: youtubeId });
    };
    // Once whatever it has said already, then again while it says nothing.
    listen();
    const ask = setInterval(() => {
      if (!heard.current) listen();
    }, PLAYER_ASK_MS);
    const silence = setTimeout(() => {
      if (!heard.current) setUnreachable(true);
    }, PLAYER_SILENCE_MS);
    return () => {
      clearInterval(ask);
      clearTimeout(silence);
    };
  }, [framed, loaded, youtubeId]);

  const press = () => {
    setLoaded(false);
    setUnreachable(false);
    setPlaying(true);
  };

  return (
    <div className={['ui-youtube', className].filter(Boolean).join(' ')}>
      {framed ? (
        <iframe
          ref={frame}
          className="ui-youtube-frame"
          src={youTubeEmbedUrl(youtubeId, window.location.origin)}
          title={title}
          allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
          allowFullScreen
          referrerPolicy="strict-origin-when-cross-origin"
          onLoad={() => setLoaded(true)}
        />
      ) : (
        <button type="button" className="ui-youtube-poster" aria-label={playLabel} onClick={press}>
          {/* Without its picture the video still plays: the button stands on an empty frame. */}
          {!posterless && (
            <img
              src={youTubePoster(youtubeId)}
              alt=""
              loading="lazy"
              decoding="async"
              onError={() => setPosterless(true)}
            />
          )}
          <span className="ui-youtube-play" aria-hidden="true">
            <Play size={ICON_SIZE} strokeWidth={ICON_STROKE} />
          </span>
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
