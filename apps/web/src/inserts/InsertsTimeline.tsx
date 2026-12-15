/**
 * The inserts timeline: what the export will be, before it is rendered.
 *
 * Three lanes on one scale, the voiceover's time: the voiceover, the inserts over it (the hook
 * first, from 0), and the music under it. An insert is a block: press it to select, drag it to
 * move, drag an edge to lengthen or shorten it, and the selected one can be swapped for another
 * clip or taken out. The hook is one too, pinned to the start: only its end moves, and the
 * inserts stay after it. The voice lane carries the caption lines as plain text, so a block
 * can be placed against what is said. A press anywhere else on the strip moves the playhead
 * there, and holding it scrubs. Long videos are seen closer through the scale. Every edit only
 * moves numbers; nothing renders until Export.
 *
 * Presentation and input only. The caller owns the list, the playhead, the scale, the history,
 * the selected block's actions and the live region the timeline speaks through.
 */

import {
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent
} from 'react';
import {
  clipVolume,
  type CaptionCue,
  type InsertClip,
  type InsertPlacement
} from '@video-compressor/shared';
import { Eye, EyeOff, Volume2, VolumeX } from 'lucide-react';
import { ICON_SIZE, ICON_STROKE } from '../components/icons';
import { ClipWave } from './ClipWave';
import { IconButton } from '../components/ui';
import { useI18n } from '../i18n';
import {
  dragPlacement,
  formatTimelineMs,
  msAtShare,
  placementBox,
  resizeHook,
  rulerTicks,
  shareAt,
  timelineKeyAction,
  timelineTotalMs,
  timelineWords,
  type TimelineFrame,
  type TimelineGrip,
  type TimelineTarget
} from './timeline';

/** What each lane's header holds: muted lanes, and the inserts lane hidden from the picture. */
export interface TimelineTracks {
  voiceMuted: boolean;
  insertsMuted: boolean;
  musicMuted: boolean;
  insertsHidden: boolean;
}

/** What a volume line belongs to: the voiceover, the music, the hook or an insert's slot. */
export type VolumeTarget = 'voice' | 'music' | TimelineTarget;

export interface InsertsTimelineProps {
  tracks: TimelineTracks;
  onTracks: (change: Partial<TimelineTracks>) => void;
  clipName?: (key: string) => string | undefined;
  clipUrl?: (key: string) => string | null;
  frame: TimelineFrame;
  placements: readonly InsertPlacement[];
  /** The music track's name, or null when the video has none. */
  music: string | null;
  /** The music file and the voiceover file, whose sound is drawn on their clips. */
  musicWave: { url: string; offsetMs: number; durationMs: number } | null;
  voiceUrl: string | null;
  /** Each clip's volume: the voiceover's and the music's (the inserts carry their own). */
  volumes: { voice: number; music: number };
  /** A clip's new volume; `live` while its line is being dragged, settled by `onSettle`. */
  onVolume: (target: VolumeTarget, volume: number, live: boolean) => void;
  /** The hook over the start: its length, how long it may grow, and its folder's name. */
  hook: {
    durationMs: number;
    roomMs: number;
    folder: string;
    clipKey: string;
    offsetMs: number;
    volume?: number;
  } | null;
  selected: TimelineTarget | null;
  onSelect: (target: TimelineTarget | null) => void;
  /** A new list after a move, a stretch or a removal; `live` while a drag is still going. */
  onChange: (placements: InsertPlacement[], live?: boolean) => void;
  /** The hook's new length, or null once it is taken out; `live` while a drag is going. */
  onHook: (durationMs: number | null, live?: boolean) => void;
  /** A drag let go: what it changed is one step to undo. */
  onSettle: () => void;
  onReroll: (target: TimelineTarget) => void;
  onRemove: (target: TimelineTarget) => void;
  /** Says a change in the caller's live region. */
  onSay: (words: string) => void;
  /** How many times wider than its box the strip is drawn. */
  zoom: number;
  /** The caption lines, drawn as text on the voice lane. */
  phrases: readonly CaptionCue[];
  /** The finished video's time under the playhead. */
  playheadMs: number;
  onSeek: (outputMs: number) => void;
  /** Playing: the strip scrolls to keep the playhead in sight. */
  follow?: boolean;
  /** The clip an insert plays, so a stretch stops where the clip runs out. */
  clipFor: (clipKey: string) => InsertClip | null;
  disabled?: boolean;
}

interface Hold {
  id: number;
  target: TimelineTarget;
  grip: TimelineGrip;
  x: number;
  origin: readonly InsertPlacement[];
  hookMs: number;
  moved: boolean;
}

/** A pointer that travels less than this is a press, not a drag. */
const DRAG_THRESHOLD_PX = 3;
const KINDS = {
  theme: 'insertsKindTheme',
  wish: 'insertsKindWish',
  fill: 'insertsKindFill'
} as const;

// Only decode frames in view. Keep at most two video readers alive and release
// each source after painting, including on tab switches and failed seeks.
const waiting = new Set<() => void>();
let readers = 0;
function pumpFrames() {
  while (readers < 2 && waiting.size) {
    const next = waiting.values().next().value;
    if (!next) return;
    waiting.delete(next);
    next();
  }
}
export function ClipFrame({ url, ms }: { url: string; ms: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  /** The moment the canvas shows; a renewed address (grant.ts) does not draw it again. */
  const drawn = useRef<number | null>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || typeof IntersectionObserver === 'undefined' || drawn.current === ms) return;
    let close: (() => void) | undefined;
    const start = () => {
      readers++;
      const video = document.createElement('video');
      let released = false;
      const finish = () => {
        if (released) return;
        released = true;
        clearTimeout(timer);
        video.onloadedmetadata = video.onseeked = video.onerror = null;
        video.removeAttribute('src');
        video.load();
        readers--;
        pumpFrames();
      };
      const timer = setTimeout(finish, 10000);
      close = finish;
      video.muted = true;
      video.preload = 'auto';
      video.onerror = finish;
      video.onloadedmetadata = () => {
        video.currentTime = Math.max(0, Math.min(video.duration / 1.01, ms / 1000 + 0.04));
      };
      video.onseeked = () => {
        try {
          canvas.width = 96;
          canvas.height = Math.max(
            1,
            Math.min(192, Math.round((96 * video.videoHeight) / video.videoWidth))
          );
          canvas.getContext('2d')?.drawImage(video, 0, 0, canvas.width, canvas.height);
          drawn.current = ms;
        } finally {
          finish();
        }
      };
      video.src = url;
    };
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(e => e.isIntersecting)) return;
      observer.disconnect();
      waiting.add(start);
      pumpFrames();
    });
    observer.observe(canvas);
    return () => {
      observer.disconnect();
      waiting.delete(start);
      close?.();
    };
  }, [url, ms]);
  return <canvas ref={ref} aria-hidden="true" />;
}
function CueWords({ text }: { text: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      el.style.visibility = el.scrollWidth > el.clientWidth ? 'hidden' : 'visible';
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [text]);
  return (
    <span ref={ref} className="block overflow-hidden">
      {text}
    </span>
  );
}
export function InsertsTimeline({
  tracks,
  onTracks,
  clipName,
  clipUrl,
  frame,
  placements,
  music,
  musicWave,
  voiceUrl,
  volumes,
  onVolume,
  hook,
  selected,
  onSelect,
  onChange,
  onHook,
  onSettle,
  onReroll,
  onRemove,
  onSay: say,
  zoom,
  phrases,
  playheadMs,
  onSeek,
  follow = false,
  clipFor,
  disabled = false
}: InsertsTimelineProps) {
  const { t, language } = useI18n();
  const keysId = useId();
  const scroller = useRef<HTMLDivElement>(null);
  const lanes = useRef<HTMLDivElement>(null);
  const hold = useRef<Hold | null>(null);
  const scrub = useRef<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const totalMs = timelineTotalMs(frame);
  const hookName = t('insertsLaneHook');
  const { at, length, span } = timelineWords(language);
  const hookSpan = { startMs: 0, endMs: hook?.durationMs ?? 0 };

  // Zoomed in and playing: keep the playhead in sight.
  useEffect(() => {
    const box = scroller.current;
    if (!follow || !box) return;
    const x = shareAt(playheadMs, totalMs) * box.scrollWidth;
    if (x < box.scrollLeft || x > box.scrollLeft + box.clientWidth)
      box.scrollLeft = x - box.clientWidth / 4;
  }, [follow, playheadMs, totalMs]);

  const seekAt = (clientX: number) => {
    const rect = lanes.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    onSeek(msAtShare((clientX - rect.left) / rect.width, totalMs));
  };

  const step = (
    origin: readonly InsertPlacement[],
    slotIndex: number,
    grip: TimelineGrip,
    deltaMs: number,
    live?: boolean
  ) => {
    const current = origin.find(placement => placement.slotIndex === slotIndex);
    if (!current) return null;
    const next = dragPlacement(origin, slotIndex, grip, deltaMs, {
      videoMs: frame.mainMs,
      clip: clipFor(current.clipKey),
      floorMs: hook?.durationMs ?? 0
    });
    onChange(next, live);
    return next.find(placement => placement.slotIndex === slotIndex) ?? null;
  };

  /** The hook's end, dragged by `deltaMs` from `fromMs`; returns the new length. */
  const stretchHook = (fromMs: number, deltaMs: number, live?: boolean) => {
    if (!hook) return null;
    const next = resizeHook(fromMs, deltaMs, hook.roomMs);
    onHook(next, live);
    return next;
  };

  const grab = (event: PointerEvent<HTMLElement>, target: TimelineTarget, grip: TimelineGrip) => {
    if (disabled || event.button !== 0) return;
    event.stopPropagation();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    hold.current = {
      id: event.pointerId,
      target,
      grip,
      x: event.clientX,
      origin: placements,
      hookMs: hook?.durationMs ?? 0,
      moved: false
    };
    if (selected !== target) onSelect(target);
  };

  const drag = (event: PointerEvent<HTMLElement>) => {
    const current = hold.current;
    if (!current || current.id !== event.pointerId) return;
    const dx = event.clientX - current.x;
    if (!current.moved && Math.abs(dx) < DRAG_THRESHOLD_PX) return;
    if (!current.moved) {
      current.moved = true;
      setDragging(true);
    }
    const width = lanes.current?.getBoundingClientRect().width ?? 0;
    if (width <= 0) return;
    const deltaMs = (dx / width) * totalMs;
    if (current.target !== 'hook')
      step(current.origin, current.target, current.grip, deltaMs, true);
    else if (current.grip === 'end') stretchHook(current.hookMs, deltaMs, true);
  };

  const release = (event: PointerEvent<HTMLElement>) => {
    const current = hold.current;
    if (!current || current.id !== event.pointerId) return;
    hold.current = null;
    setDragging(false);
    event.currentTarget.releasePointerCapture?.(event.pointerId);
    if (current.moved) onSettle();
  };

  const onKey = (event: KeyboardEvent<HTMLElement>, target: TimelineTarget) => {
    if (disabled || event.ctrlKey || event.metaKey) return;
    const action = timelineKeyAction(event);
    if (!action) return;
    event.preventDefault();
    if (action.kind === 'drag') {
      // The hook stays at the start: either arrow moves its end.
      if (target === 'hook') {
        const next = hook && stretchHook(hook.durationMs, action.deltaMs);
        if (next) say(`${hookName}: ${span({ startMs: 0, endMs: next })}`);
        return;
      }
      const moved = step(placements, target, action.grip, action.deltaMs);
      if (moved) say(`${moved.folder}: ${span(moved)}`);
    } else if (action.kind === 'remove') onRemove(target);
    else if (action.kind === 'reroll') onReroll(target);
    else onSelect(null);
  };

  const grips = (target: TimelineTarget) =>
    (target === 'hook' ? (['end'] as const) : (['start', 'end'] as const)).map(grip => (
      <span
        key={grip}
        className={`inserts-timeline-edge is-${grip}`}
        aria-hidden="true"
        onPointerDown={event => grab(event, target, grip)}
        onPointerMove={drag}
        onPointerUp={release}
        onPointerCancel={release}
      />
    ));

  /** One block on the inserts lane: an insert, or the hook. */
  const block = (
    target: TimelineTarget,
    range: { startMs: number; endMs: number },
    kind: string,
    name: string,
    label: string,
    clipKey?: string,
    ms = 0,
    flags?: InsertPlacement,
    volume?: number,
    soundKey = clipKey
  ) => {
    const url = clipKey ? clipUrl?.(clipKey) : null;
    const title = clipKey ? (clipName?.(clipKey) ?? name) : name;
    const box = placementBox(range, frame);
    const isSelected = target === selected;
    return (
      <div
        key={target}
        role="listitem"
        className={`inserts-timeline-insert is-${kind}${isSelected ? ' is-selected' : ''}`}
        style={{ '--inserts-left': box.left, '--inserts-width': box.width } as CSSProperties}
      >
        <button
          type="button"
          className="inserts-timeline-insert-body"
          data-slot={target}
          title={[title, flags?.reused ? t('insertsReused') : null].filter(Boolean).join(' · ')}
          aria-label={title === name ? label : title + ' · ' + label}
          aria-describedby={keysId}
          aria-pressed={isSelected}
          disabled={disabled}
          onPointerDown={event => grab(event, target, 'move')}
          onPointerMove={drag}
          onPointerUp={release}
          onPointerCancel={release}
          onKeyDown={event => onKey(event, target)}
          onFocus={() => {
            if (!disabled && selected !== target) onSelect(target);
          }}
        >
          {url ? (
            <ClipFrame key={clipKey} url={url} ms={ms} />
          ) : (
            <span className="visually-hidden">{name}</span>
          )}
        </button>
        <ClipWave
          url={(soundKey && clipUrl?.(soundKey)) || null}
          startMs={ms}
          lengthMs={range.endMs - range.startMs}
          volume={clipVolume(volume)}
          muted={tracks.insertsMuted}
          label={t('insertsClipVolume')}
          disabled={disabled}
          onChange={(next, live) => onVolume(target, next, live)}
          onSettle={onSettle}
        />
        {isSelected && !disabled ? grips(target) : null}
      </div>
    );
  };

  /** A clip shorter than its slot ends the block with the clip; it is not drawn looping. */
  const shown = (placement: InsertPlacement) => {
    const clip = clipFor(placement.clipKey);
    const left = clip ? clip.durationMs - placement.clipOffsetMs : 0;
    return left > 0 && placement.endMs - placement.startMs > left
      ? { startMs: placement.startMs, endMs: placement.startMs + left }
      : placement;
  };

  const muteButton = (
    muted: boolean,
    label: 'insertsMuteVoice' | 'insertsMuteInserts' | 'insertsMuteMusic',
    toggle: () => void
  ) => (
    <IconButton size="sm" label={t(label)} pressed={muted} disabled={disabled} onClick={toggle}>
      {muted ? (
        <VolumeX size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
      ) : (
        <Volume2 size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
      )}
    </IconButton>
  );

  const kinds = [
    ...(hook ? [['hook', 'insertsLaneHook'] as const] : []),
    ...(Object.entries(KINDS) as [keyof typeof KINDS, (typeof KINDS)[keyof typeof KINDS]][]).filter(
      ([kind]) => placements.some(placement => placement.kind === kind)
    )
  ];

  return (
    <div
      className={`inserts-timeline${dragging ? ' is-dragging' : ''}${disabled ? ' is-disabled' : ''}`}
    >
      <p id={keysId} className="visually-hidden">
        {t('insertsTimelineKeys')}
      </p>
      <div className="inserts-timeline-body">
        <div className="inserts-timeline-heads">
          <div className="inserts-timeline-head">
            {muteButton(tracks.voiceMuted, 'insertsMuteVoice', () =>
              onTracks({ voiceMuted: !tracks.voiceMuted })
            )}
          </div>
          <div className="inserts-timeline-head">
            {muteButton(tracks.insertsMuted, 'insertsMuteInserts', () =>
              onTracks({ insertsMuted: !tracks.insertsMuted })
            )}
            <IconButton
              size="sm"
              label={t('insertsHideInserts')}
              pressed={tracks.insertsHidden}
              disabled={disabled}
              onClick={() => onTracks({ insertsHidden: !tracks.insertsHidden })}
            >
              {tracks.insertsHidden ? (
                <EyeOff size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
              ) : (
                <Eye size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
              )}
            </IconButton>
          </div>
          <div className="inserts-timeline-head">
            {muteButton(tracks.musicMuted, 'insertsMuteMusic', () =>
              onTracks({ musicMuted: !tracks.musicMuted })
            )}
          </div>
        </div>
        <div ref={scroller} className="inserts-timeline-scroll">
          <div
            ref={lanes}
            className="inserts-timeline-lanes"
            style={{ '--inserts-zoom': zoom } as CSSProperties}
            onPointerDown={event => {
              if (event.button !== 0) return;
              event.currentTarget.setPointerCapture?.(event.pointerId);
              scrub.current = event.pointerId;
              seekAt(event.clientX);
              if (selected !== null) onSelect(null);
            }}
            onPointerMove={event => {
              if (scrub.current === event.pointerId) seekAt(event.clientX);
            }}
            onPointerUp={() => (scrub.current = null)}
            onPointerCancel={() => (scrub.current = null)}
          >
            <div
              className="inserts-timeline-ruler"
              role="slider"
              tabIndex={0}
              aria-label={t('insertsPlayhead')}
              aria-valuemin={0}
              aria-valuemax={totalMs}
              aria-valuenow={Math.round(playheadMs)}
              aria-valuetext={t('insertsPosition', { now: at(playheadMs), total: at(totalMs) })}
              onKeyDown={event => {
                const jump = event.shiftKey ? 5_000 : 1_000;
                const next = (
                  {
                    ArrowLeft: playheadMs - jump,
                    ArrowRight: playheadMs + jump,
                    Home: 0,
                    End: totalMs
                  } as Record<string, number | undefined>
                )[event.key];
                if (next === undefined) return;
                event.preventDefault();
                onSeek(Math.min(totalMs, Math.max(0, next)));
              }}
            >
              {rulerTicks(totalMs, 12 * zoom).map(tick => {
                const share = shareAt(tick, totalMs);
                return (
                  <span
                    key={tick}
                    className={`inserts-timeline-tick${share > 1 - 0.1 / zoom ? ' is-end' : ''}`}
                    style={{ '--inserts-at': share } as CSSProperties}
                  >
                    {formatTimelineMs(tick)}
                  </span>
                );
              })}
            </div>

            <div
              className="inserts-timeline-lane is-voice"
              role="group"
              aria-label={t('insertsLaneVoice')}
            >
              <span className="inserts-timeline-voice" />
              <ClipWave
                url={voiceUrl}
                startMs={0}
                lengthMs={frame.mainMs}
                volume={volumes.voice}
                muted={tracks.voiceMuted}
                label={t('insertsClipVolume')}
                disabled={disabled}
                onChange={(next, live) => onVolume('voice', next, live)}
                onSettle={onSettle}
              />
              {phrases.map(cue => {
                const box = placementBox(cue, frame);
                return (
                  <span
                    key={cue.startMs}
                    className="inserts-timeline-insert inserts-timeline-cue"
                    style={
                      { '--inserts-left': box.left, '--inserts-width': box.width } as CSSProperties
                    }
                  >
                    <CueWords text={cue.words.join(' ')} />
                  </span>
                );
              })}
            </div>

            <div
              className="inserts-timeline-lane is-inserts"
              role="list"
              aria-label={t('insertsLaneInserts')}
            >
              {hook
                ? block(
                    'hook',
                    hookSpan,
                    'hook',
                    hookName,
                    t('insertsInsertLabel', {
                      folder: hook.folder || hookName,
                      kind: hookName,
                      start: at(0),
                      length: length(hookSpan)
                    }),
                    undefined,
                    hook.offsetMs,
                    undefined,
                    hook.volume,
                    hook.clipKey
                  )
                : null}
              {placements.map(placement =>
                block(
                  placement.slotIndex,
                  shown(placement),
                  placement.kind,
                  placement.folder,
                  t('insertsInsertLabel', {
                    folder: placement.folder,
                    kind: t(KINDS[placement.kind]),
                    start: at(placement.startMs),
                    length: length(placement)
                  }),
                  placement.clipKey,
                  placement.clipOffsetMs,
                  placement,
                  placement.volume
                )
              )}
            </div>

            <div
              className="inserts-timeline-lane is-music"
              role="group"
              aria-label={t('insertsLaneMusic')}
            >
              {music ? (
                <>
                  <span className="inserts-timeline-music">{music}</span>
                  <ClipWave
                    url={musicWave?.url ?? null}
                    startMs={musicWave?.offsetMs ?? 0}
                    lengthMs={totalMs}
                    wrapMs={musicWave?.durationMs}
                    volume={volumes.music}
                    muted={tracks.musicMuted}
                    label={t('insertsClipVolume')}
                    disabled={disabled}
                    onChange={(next, live) => onVolume('music', next, live)}
                    onSettle={onSettle}
                  />
                </>
              ) : (
                <span className="inserts-timeline-empty">{t('insertsNoMusic')}</span>
              )}
            </div>

            <span
              className="inserts-timeline-playhead"
              aria-hidden="true"
              style={{ '--inserts-at': shareAt(playheadMs, totalMs) } as CSSProperties}
            />
          </div>
        </div>
      </div>

      {kinds.length > 1 ? (
        <ul className="inserts-timeline-legend">
          {kinds.map(([kind, key]) => (
            <li key={kind}>
              <span className={`inserts-timeline-swatch is-${kind}`} aria-hidden="true" />
              {t(key)}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
