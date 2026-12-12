/**
 * The inserts timeline: what the export will be, before it is rendered.
 *
 * Three lanes on one scale, the voiceover's time: the voiceover, the inserts over it (the hook
 * first, from 0), and the music under it. An insert is a block: press it to select, drag it to
 * move, drag an edge to lengthen or shorten it, and the selected one can be swapped for another
 * clip or taken out. The hook is one too, pinned to the start: only its end moves, and the
 * inserts stay after it. A press anywhere else on the strip moves the
 * playhead there, and holding it scrubs. Long voiceovers zoom in. Every edit only moves
 * numbers; nothing renders until Export.
 *
 * Presentation and input only. The caller owns the list, the playhead and the history.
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
import { Dices, Trash2 } from 'lucide-react';
import type { InsertClip, InsertPlacement } from '@video-compressor/shared';
import { ICON_SIZE, ICON_STROKE } from '../components/icons';
import { Badge, Button, HelpTip, Slider } from '../components/ui';
import { useI18n } from '../i18n';
import {
  decimalMark,
  dragPlacement,
  formatTimelineMs,
  msAtShare,
  placementBox,
  resizeHook,
  rulerTicks,
  shareAt,
  timelineKeyAction,
  timelineTotalMs,
  type TimelineFrame,
  type TimelineGrip,
  type TimelineTarget
} from './timeline';

export interface InsertsTimelineProps {
  frame: TimelineFrame;
  placements: readonly InsertPlacement[];
  /** The music track's name, or null when the video has none. */
  music: string | null;
  /** The hook over the start: its length, how long it may grow, and its folder's name. */
  hook: { durationMs: number; roomMs: number; folder: string } | null;
  selected: TimelineTarget | null;
  onSelect: (target: TimelineTarget | null) => void;
  /** A new list after a move, a stretch or a removal; `live` while a drag is still going. */
  onChange: (placements: InsertPlacement[], live?: boolean) => void;
  /** The hook's new length, or null once it is taken out; `live` while a drag is going. */
  onHook: (durationMs: number | null, live?: boolean) => void;
  /** A drag let go: what it changed is one step to undo. */
  onSettle: () => void;
  onReroll: (target: TimelineTarget) => void;
  /** A short note beside the selected insert, such as a swap that found nothing. */
  notice?: string | null;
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

export function InsertsTimeline({
  frame,
  placements,
  music,
  hook,
  selected,
  onSelect,
  onChange,
  onHook,
  onSettle,
  onReroll,
  notice,
  playheadMs,
  onSeek,
  follow = false,
  clipFor,
  disabled = false
}: InsertsTimelineProps) {
  const { t, language } = useI18n();
  const keysId = useId();
  const root = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const lanes = useRef<HTMLDivElement>(null);
  const hold = useRef<Hold | null>(null);
  const scrub = useRef<number | null>(null);
  const refocus = useRef<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [said, say] = useState('');
  const totalMs = timelineTotalMs(frame);
  const chosen = placements.find(placement => placement.slotIndex === selected) ?? null;
  const hookChosen = hook && selected === 'hook';
  const hookName = t('insertsLaneHook');
  const mark = decimalMark(language);
  const at = (ms: number) => formatTimelineMs(ms, true, mark);
  const length = (p: { startMs: number; endMs: number }) =>
    ((p.endMs - p.startMs) / 1000).toLocaleString(language, {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1
    });
  const span = (p: { startMs: number; endMs: number }) => `${at(p.startMs)}–${at(p.endMs)}`;
  const hookSpan = { startMs: 0, endMs: hook?.durationMs ?? 0 };

  // After a removal, the keys go on from the neighbour (or from the playhead).
  useEffect(() => {
    const target = refocus.current;
    if (target === null) return;
    refocus.current = null;
    root.current
      ?.querySelector<HTMLElement>(
        target < 0 ? '.inserts-timeline-ruler' : `[data-slot="${target}"]`
      )
      ?.focus();
  });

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

  const remove = (target: TimelineTarget) => {
    const ordered = [...placements].sort((a, b) => a.startMs - b.startMs);
    const placement = placements.find(p => p.slotIndex === target);
    const index = placement ? ordered.indexOf(placement) : -1;
    const neighbour = ordered[index + 1] ?? ordered[index - 1];
    if (placement) onChange(placements.filter(p => p !== placement));
    else onHook(null);
    onSelect(neighbour?.slotIndex ?? null);
    refocus.current = neighbour?.slotIndex ?? -1;
    say(t('insertsRemoved', { folder: placement?.folder ?? hookName }));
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
    } else if (action.kind === 'remove') remove(target);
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
    label: string
  ) => {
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
          aria-label={label}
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
          <span className="inserts-timeline-insert-name">{name}</span>
        </button>
        {isSelected && !disabled ? grips(target) : null}
      </div>
    );
  };

  const kinds = [
    ...(hook ? [['hook', 'insertsLaneHook'] as const] : []),
    ...(Object.entries(KINDS) as [keyof typeof KINDS, (typeof KINDS)[keyof typeof KINDS]][]).filter(
      ([kind]) => placements.some(placement => placement.kind === kind)
    )
  ];

  return (
    <div
      ref={root}
      className={`inserts-timeline${dragging ? ' is-dragging' : ''}${disabled ? ' is-disabled' : ''}`}
    >
      <p id={keysId} className="visually-hidden">
        {t('insertsTimelineKeys')}
      </p>
      <span className="visually-hidden" role="status">
        {said}
      </span>
      <div className="inserts-timeline-tools">
        <span className="inserts-timeline-time">
          {at(playheadMs)} / {at(totalMs)}
          <HelpTip label={t('insertsTimelineKeys')}>{t('insertsTimelineKeys')}</HelpTip>
        </span>
        <span className="inserts-timeline-zoom">
          {t('insertsZoomLevel')}
          <Slider
            aria-label={t('insertsZoomLevel')}
            min={1}
            max={20}
            step={1}
            value={zoom}
            onChange={setZoom}
          />
        </span>
        {chosen || hookChosen ? (
          <span className="inserts-timeline-actions">
            <span className="inserts-timeline-chosen">
              {chosen?.folder ?? hookName} ·{' '}
              {t('insertsSpan', {
                span: span(chosen ?? hookSpan),
                length: length(chosen ?? hookSpan)
              })}
            </span>
            {chosen?.reused ? (
              <Badge size="xs" color="warning">
                {t('insertsReused')}
              </Badge>
            ) : null}
            {chosen?.loop ? <Badge size="xs">{t('insertsLoops')}</Badge> : null}
            <Button
              size="sm"
              variant="soft"
              disabled={disabled}
              leading={<Dices size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
              onClick={() => onReroll(chosen?.slotIndex ?? 'hook')}
            >
              {t('insertsReroll')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              color="error"
              disabled={disabled}
              leading={<Trash2 size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
              onClick={() => remove(chosen?.slotIndex ?? 'hook')}
            >
              {t('insertsRemove')}
            </Button>
            {notice ? (
              <span className="inserts-timeline-notice" role="status">
                {notice}
              </span>
            ) : null}
          </span>
        ) : null}
      </div>

      <div className="inserts-timeline-body">
        <div className="inserts-timeline-names" aria-hidden="true">
          <span>{t('insertsLaneVoice')}</span>
          <span>{t('insertsLaneInserts')}</span>
          <span>{t('insertsLaneMusic')}</span>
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

            <div className="inserts-timeline-lane is-voice">
              <span className="inserts-timeline-voice" />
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
                    })
                  )
                : null}
              {placements.map(placement =>
                block(
                  placement.slotIndex,
                  placement,
                  placement.kind,
                  placement.folder,
                  t('insertsInsertLabel', {
                    folder: placement.folder,
                    kind: t(KINDS[placement.kind]),
                    start: at(placement.startMs),
                    length: length(placement)
                  })
                )
              )}
            </div>

            <div className="inserts-timeline-lane is-music">
              {music ? (
                <span className="inserts-timeline-music">{music}</span>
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

      {kinds.length ? (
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
