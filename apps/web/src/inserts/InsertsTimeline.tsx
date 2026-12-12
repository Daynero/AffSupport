/**
 * The inserts timeline: what the export will be, before it is rendered.
 *
 * Three lanes on one scale, the finished video's time: the voiceover (with a prepended hook
 * in front of it), the inserts over it, and the music under it. An insert is a block: press
 * it to select, drag it to move, drag an edge to lengthen or shorten it, and the selected one
 * can be swapped for another clip ("оновити") or taken out. A press anywhere else on the strip
 * moves the playhead there. Every edit only moves numbers; nothing renders until Export.
 *
 * Presentation and input only. The caller owns the list, the playhead and the words.
 */

import { useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { Dices, Trash2 } from 'lucide-react';
import type { InsertClip, InsertPlacement } from '@video-compressor/shared';
import { ICON_STROKE } from '../components/icons';
import { Button } from '../components/ui';
import {
  dragPlacement,
  formatTimelineMs,
  msAtShare,
  placementBox,
  rulerTicks,
  shareAt,
  timelineKeyAction,
  timelineTotalMs,
  type TimelineFrame,
  type TimelineGrip
} from './timeline';

export interface InsertsTimelineLabels {
  voice: string;
  hook: string;
  inserts: string;
  music: string;
  noMusic: string;
  reroll: string;
  remove: string;
  /** How an insert is announced: its folder, where it starts and how long it is. */
  insert: (placement: InsertPlacement) => string;
  /** The keys, said once for the whole strip. */
  keys: string;
  playhead: string;
}

export interface InsertsTimelineProps {
  frame: TimelineFrame;
  placements: readonly InsertPlacement[];
  /** The music track's name, or null when the video has none. */
  music: string | null;
  selected: number | null;
  onSelect: (slotIndex: number | null) => void;
  /** A new list after a move, a stretch or a removal. */
  onChange: (placements: InsertPlacement[]) => void;
  onReroll: (slotIndex: number) => void;
  /** The finished video's time under the playhead. */
  playheadMs: number;
  onSeek: (outputMs: number) => void;
  /** The clip an insert plays, so a stretch stops where the clip runs out. */
  clipFor: (clipKey: string) => InsertClip | null;
  disabled?: boolean;
  labels: InsertsTimelineLabels;
}

interface Hold {
  id: number;
  slotIndex: number;
  grip: TimelineGrip;
  x: number;
  origin: readonly InsertPlacement[];
  moved: boolean;
}

/** A pointer that travels less than this is a press, not a drag. */
const DRAG_THRESHOLD_PX = 3;

export function InsertsTimeline({
  frame,
  placements,
  music,
  selected,
  onSelect,
  onChange,
  onReroll,
  playheadMs,
  onSeek,
  clipFor,
  disabled = false,
  labels
}: InsertsTimelineProps) {
  const lanes = useRef<HTMLDivElement>(null);
  const hold = useRef<Hold | null>(null);
  const [dragging, setDragging] = useState(false);
  const totalMs = timelineTotalMs(frame);
  const chosen = placements.find(placement => placement.slotIndex === selected) ?? null;

  const widthPx = () => lanes.current?.getBoundingClientRect().width ?? 0;

  const seekAt = (clientX: number) => {
    const rect = lanes.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    onSeek(msAtShare((clientX - rect.left) / rect.width, totalMs));
  };

  const step = (
    origin: readonly InsertPlacement[],
    slotIndex: number,
    grip: TimelineGrip,
    deltaMs: number
  ) => {
    const current = origin.find(placement => placement.slotIndex === slotIndex);
    if (!current) return;
    const next = dragPlacement(origin, slotIndex, grip, deltaMs, {
      videoMs: frame.mainMs,
      clip: clipFor(current.clipKey)
    });
    if (next.some((placement, index) => placement !== origin[index])) onChange(next);
  };

  const grab = (event: PointerEvent<HTMLElement>, slotIndex: number, grip: TimelineGrip) => {
    if (disabled || event.button !== 0) return;
    event.stopPropagation();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    hold.current = {
      id: event.pointerId,
      slotIndex,
      grip,
      x: event.clientX,
      origin: placements,
      moved: false
    };
    if (selected !== slotIndex) onSelect(slotIndex);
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
    const width = widthPx();
    if (width <= 0) return;
    step(current.origin, current.slotIndex, current.grip, (dx / width) * totalMs);
  };

  const release = (event: PointerEvent<HTMLElement>) => {
    const current = hold.current;
    if (!current || current.id !== event.pointerId) return;
    hold.current = null;
    setDragging(false);
    event.currentTarget.releasePointerCapture?.(event.pointerId);
  };

  const onKey = (event: KeyboardEvent<HTMLElement>, placement: InsertPlacement) => {
    if (disabled) return;
    const action = timelineKeyAction(event);
    if (!action) return;
    event.preventDefault();
    if (action.kind === 'drag') step(placements, placement.slotIndex, action.grip, action.deltaMs);
    else if (action.kind === 'remove') onChange(placements.filter(p => p !== placement));
    else if (action.kind === 'reroll') onReroll(placement.slotIndex);
    else onSelect(null);
  };

  const hookBox = frame.hookMs > 0 ? shareAt(frame.hookMs, totalMs) : 0;
  const playhead = shareAt(playheadMs, totalMs);

  return (
    <div
      className={`inserts-timeline${dragging ? ' is-dragging' : ''}${disabled ? ' is-disabled' : ''}`}
      aria-describedby="inserts-timeline-keys"
    >
      <p id="inserts-timeline-keys" className="inserts-timeline-sr">
        {labels.keys}
      </p>
      <div className="inserts-timeline-tools">
        <span className="inserts-timeline-time" aria-label={labels.playhead}>
          {formatTimelineMs(playheadMs, true)} / {formatTimelineMs(totalMs)}
        </span>
        {chosen ? (
          <span className="inserts-timeline-actions">
            <span className="inserts-timeline-chosen">{chosen.folder}</span>
            <Button
              size="sm"
              variant="soft"
              disabled={disabled}
              leading={<Dices size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />}
              onClick={() => onReroll(chosen.slotIndex)}
            >
              {labels.reroll}
            </Button>
            <Button
              size="sm"
              variant="soft"
              color="error"
              disabled={disabled}
              leading={<Trash2 size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />}
              onClick={() => {
                onChange(placements.filter(placement => placement !== chosen));
                onSelect(null);
              }}
            >
              {labels.remove}
            </Button>
          </span>
        ) : null}
      </div>

      <div className="inserts-timeline-body">
        <div className="inserts-timeline-names" aria-hidden="true">
          <span>{labels.voice}</span>
          <span>{labels.inserts}</span>
          <span>{labels.music}</span>
        </div>
        <div
          ref={lanes}
          className="inserts-timeline-lanes"
          onPointerDown={event => {
            if (event.button !== 0) return;
            seekAt(event.clientX);
            if (selected !== null) onSelect(null);
          }}
        >
          <div className="inserts-timeline-ruler" aria-hidden="true">
            {rulerTicks(totalMs).map(tick => (
              <span
                key={tick}
                className="inserts-timeline-tick"
                style={{ '--at': shareAt(tick, totalMs) } as CSSProperties}
              >
                {formatTimelineMs(tick)}
              </span>
            ))}
          </div>

          <div className="inserts-timeline-lane is-voice">
            {hookBox > 0 ? (
              <span
                className="inserts-timeline-hook"
                style={{ '--width': hookBox } as CSSProperties}
              >
                {labels.hook}
              </span>
            ) : null}
            <span
              className="inserts-timeline-voice"
              style={{ '--left': hookBox, '--width': 1 - hookBox } as CSSProperties}
            />
          </div>

          <div className="inserts-timeline-lane is-inserts" role="list" aria-label={labels.inserts}>
            {placements.map(placement => {
              const box = placementBox(placement, frame);
              const isSelected = placement.slotIndex === selected;
              return (
                <div
                  key={placement.slotIndex}
                  role="listitem"
                  className={`inserts-timeline-insert is-${placement.kind}${isSelected ? ' is-selected' : ''}`}
                  style={{ '--left': box.left, '--width': box.width } as CSSProperties}
                >
                  <button
                    type="button"
                    className="inserts-timeline-insert-body"
                    aria-label={labels.insert(placement)}
                    aria-pressed={isSelected}
                    disabled={disabled}
                    onPointerDown={event => grab(event, placement.slotIndex, 'move')}
                    onPointerMove={drag}
                    onPointerUp={release}
                    onPointerCancel={release}
                    onKeyDown={event => onKey(event, placement)}
                    onFocus={() => {
                      if (!disabled && selected !== placement.slotIndex)
                        onSelect(placement.slotIndex);
                    }}
                  >
                    <span className="inserts-timeline-insert-name">{placement.folder}</span>
                  </button>
                  {isSelected && !disabled ? (
                    <>
                      <span
                        className="inserts-timeline-edge is-start"
                        aria-hidden="true"
                        onPointerDown={event => grab(event, placement.slotIndex, 'start')}
                        onPointerMove={drag}
                        onPointerUp={release}
                        onPointerCancel={release}
                      />
                      <span
                        className="inserts-timeline-edge is-end"
                        aria-hidden="true"
                        onPointerDown={event => grab(event, placement.slotIndex, 'end')}
                        onPointerMove={drag}
                        onPointerUp={release}
                        onPointerCancel={release}
                      />
                    </>
                  ) : null}
                </div>
              );
            })}
          </div>

          <div className="inserts-timeline-lane is-music">
            {music ? (
              <span className="inserts-timeline-music">{music}</span>
            ) : (
              <span className="inserts-timeline-empty">{labels.noMusic}</span>
            )}
          </div>

          <span
            className="inserts-timeline-playhead"
            aria-hidden="true"
            style={{ '--at': playhead } as CSSProperties}
          />
        </div>
      </div>
    </div>
  );
}
