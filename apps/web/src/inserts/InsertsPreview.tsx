/**
 * The inserts preview: the export, played live from the sources, before it is rendered.
 *
 * Nothing is cut or copied for it. The voiceover plays in one `<video>`, the insert of the
 * moment in a second one laid over it (seeked into its clip, zoomed the way the render will
 * zoom it), the hook in a third, the music in an `<audio>`, and the captions are drawn on a
 * canvas on top with the very code the export uses. One clock drives them all, so the
 * players only get sought when they drift, and a long video previews as cheaply as a short
 * one: the browser streams whatever the URLs point at (space files from R2, or the agent's
 * own media).
 *
 * The preview's volume cannot go past 100%; a voice set louder than that is only louder in
 * the export.
 */

import { useCallback, useEffect, useRef, type CSSProperties } from 'react';
import {
  cuesAt,
  type CaptionCue,
  type DrawnCaptionStyle,
  type InsertCaptionLayout,
  type InsertClip,
  type InsertPlacement
} from '@video-compressor/shared';
import { cuesKey, drawCaptionCues, type CaptionContext } from './captionDraw';
import {
  loopedMs,
  previewStateAt,
  PREVIEW_DRIFT_MS,
  timelineTotalMs,
  type PreviewHook,
  type TimelineFrame
} from './timeline';

export interface InsertsPreviewProps {
  frame: TimelineFrame;
  /** Size of the finished picture; the captions are drawn at this size. */
  width: number;
  height: number;
  placements: readonly InsertPlacement[];
  mainUrl: string;
  hook: (PreviewHook & { url: string }) | null;
  music: { url: string; offsetMs: number; durationMs: number } | null;
  /** Where a clip can be streamed from; null while it is not known yet. */
  clipUrl: (clipKey: string) => string | null;
  clipFor: (clipKey: string) => InsertClip | null;
  /** Captions in the finished video's time; empty when captions are off. */
  cues: readonly CaptionCue[];
  captionStyle: DrawnCaptionStyle;
  captionLayout: InsertCaptionLayout;
  voiceVolume: number;
  musicVolume: number;
  playheadMs: number;
  playing: boolean;
  /** The clock moved on while playing; the parent mirrors it in the timeline. */
  onTime: (outputMs: number) => void;
  /** Reached the end. */
  onEnded: () => void;
  label: string;
}

function sync(media: HTMLMediaElement | null, ms: number, play: boolean): void {
  if (!media) return;
  if (Math.abs(media.currentTime * 1000 - ms) > PREVIEW_DRIFT_MS) {
    media.currentTime = Math.max(0, ms / 1000);
  }
  if (play && media.paused) void media.play().catch(() => undefined);
  if (!play && !media.paused) media.pause();
}

const audible = (volume: number) => Math.min(1, Math.max(0, volume));

export function InsertsPreview(props: InsertsPreviewProps) {
  const main = useRef<HTMLVideoElement>(null);
  const insert = useRef<HTMLVideoElement>(null);
  const hookVideo = useRef<HTMLVideoElement>(null);
  const musicAudio = useRef<HTMLAudioElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const drawn = useRef<string | null>(null);
  const latest = useRef(props);
  latest.current = props;
  const clock = useRef<{ startedAt: number; fromMs: number } | null>(null);
  /** Where the clock last put the players. */
  const at = useRef(0);

  /** Puts every player and the captions where the moment says. */
  const apply = useCallback((outputMs: number, play: boolean) => {
    const p = latest.current;
    const state = previewStateAt(outputMs, p.frame, p.placements, {
      hook: p.hook,
      musicOffsetMs: p.music?.offsetMs ?? 0,
      clipFor: p.clipFor
    });

    const voice = main.current;
    if (voice) {
      voice.volume = audible(p.voiceVolume);
      voice.muted = !state.main.audible;
      voice.style.visibility = state.main.visible ? 'visible' : 'hidden';
      // A covering hook keeps the voiceover playing underneath; a prepended one holds it.
      sync(voice, state.main.ms, play && state.main.audible);
    }

    const hook = hookVideo.current;
    if (hook) {
      hook.style.visibility = state.hook ? 'visible' : 'hidden';
      hook.muted = !state.hook?.audible;
      hook.volume = audible(p.voiceVolume);
      if (state.hook) sync(hook, state.hook.ms, play);
      else if (!hook.paused) hook.pause();
    }

    const over = insert.current;
    if (over) {
      const url = state.insert ? p.clipUrl(state.insert.placement.clipKey) : null;
      if (state.insert && url) {
        if (over.dataset.src !== url) {
          over.dataset.src = url;
          over.src = url;
        }
        over.style.visibility = 'visible';
        over.style.setProperty('--inserts-scale', String(state.insert.scale));
        sync(over, state.insert.ms, play);
      } else {
        over.style.visibility = 'hidden';
        if (!over.paused) over.pause();
      }
    }

    const track = musicAudio.current;
    if (track && p.music) {
      track.volume = audible(p.musicVolume);
      sync(track, loopedMs(state.musicMs, p.music.durationMs), play);
    }

    const surface = canvas.current?.getContext('2d') as unknown as CaptionContext | null;
    if (surface) {
      const showing = cuesAt(p.cues, outputMs);
      const key = `${p.captionStyle}|${p.captionLayout.y}|${p.captionLayout.scale}|${cuesKey(showing)}`;
      if (drawn.current !== key) {
        drawn.current = key;
        drawCaptionCues(surface, showing, {
          style: p.captionStyle,
          layout: p.captionLayout,
          width: p.width,
          height: p.height
        });
      }
    }
  }, []);

  // Play: one clock, one frame loop. While a player waits for data the clock holds, so a
  // slow stream pauses the preview instead of being sought again on every frame.
  useEffect(() => {
    if (!props.playing) {
      clock.current = null;
      apply(latest.current.playheadMs, false);
      return;
    }
    at.current = latest.current.playheadMs;
    const restart = () => {
      clock.current = { startedAt: performance.now(), fromMs: at.current };
    };
    restart();
    let held = false;
    let frameId = 0;
    const wait = () => {
      if (held) return;
      held = true;
      apply(at.current, false);
    };
    const resume = () => {
      if (!held) return;
      held = false;
      restart();
    };
    const media = [main.current, insert.current, hookVideo.current, musicAudio.current];
    for (const player of media) {
      player?.addEventListener('waiting', wait);
      player?.addEventListener('canplay', resume);
      player?.addEventListener('playing', resume);
    }
    const tick = () => {
      const started = clock.current;
      if (!started) return;
      if (!held) {
        const total = timelineTotalMs(latest.current.frame);
        const now = started.fromMs + (performance.now() - started.startedAt);
        if (now >= total) {
          apply(total, false);
          latest.current.onTime(total);
          latest.current.onEnded();
          return;
        }
        at.current = now;
        apply(now, true);
        latest.current.onTime(now);
      }
      frameId = requestAnimationFrame(tick);
    };
    frameId = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frameId);
      for (const player of media) {
        player?.removeEventListener('waiting', wait);
        player?.removeEventListener('canplay', resume);
        player?.removeEventListener('playing', resume);
        player?.pause();
      }
    };
  }, [props.playing, apply]);

  // Playing, a seek from outside moves the clock; its own ticks come back as they went.
  useEffect(() => {
    if (props.playing && Math.abs(props.playheadMs - at.current) > PREVIEW_DRIFT_MS) {
      at.current = props.playheadMs;
      clock.current = { startedAt: performance.now(), fromMs: props.playheadMs };
      apply(props.playheadMs, false);
    }
  }, [props.playing, props.playheadMs, apply]);

  // Paused: a seek, an edit or a new caption setting shows at once.
  useEffect(() => {
    if (!props.playing) apply(props.playheadMs, false);
  }, [
    props.playing,
    props.playheadMs,
    props.placements,
    props.cues,
    props.captionStyle,
    props.captionLayout,
    props.voiceVolume,
    props.musicVolume,
    apply
  ]);

  return (
    <div
      className="inserts-preview"
      role="img"
      aria-label={props.label}
      style={{ '--inserts-ratio': props.width / Math.max(1, props.height) } as CSSProperties}
    >
      <video
        ref={main}
        className="inserts-preview-layer"
        src={props.mainUrl}
        playsInline
        preload="auto"
      />
      <video
        ref={insert}
        className="inserts-preview-layer is-insert"
        muted
        playsInline
        preload="auto"
      />
      {props.hook ? (
        <video
          ref={hookVideo}
          className="inserts-preview-layer"
          src={props.hook.url}
          playsInline
          preload="auto"
        />
      ) : null}
      {props.music ? <audio ref={musicAudio} src={props.music.url} loop preload="auto" /> : null}
      <canvas
        ref={canvas}
        className="inserts-preview-layer is-captions"
        width={props.width}
        height={props.height}
      />
    </div>
  );
}
