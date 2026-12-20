/**
 * «Before» and «After» side by side with one control (088): one play button, one timeline, both
 * pictures frame for frame, the sound from one of them.
 *
 * Two players with their own controls would drift apart at the first press, and the difference
 * a person looks for — the inserts — is seen only when the same second stands side by side. So
 * the browser's controls are off and this is the only one. «After» is the clock: «Before»
 * follows it, and is put back on it whenever they part by more than a frame. When either is
 * waiting for data, the other waits too.
 *
 * The two can be different videos (a catalog shown another one), of different lengths. Then the
 * longer one is the clock, so the timeline covers both, and the shorter one stands on its last
 * frame once the clock has passed its end.
 */

import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Pause, Play, Volume2 } from 'lucide-react';
import { IconButton, SegmentedControl, Slider, Spinner } from '../../../components/ui/index';
import { ICON_SIZE, ICON_STROKE } from '../../../components/icons';
import { useI18n } from '../../../i18n';

/** Apart by more than this, «Before» is put back on «After»'s second: one frame at 30 fps. */
export const COMPARE_DRIFT_SECONDS = 1 / 30;
/**
 * «Before» is the clock only when it is longer than «After» by more than this. Two versions of
 * one video differ by a frame or two, and there «After» stays the clock.
 */
export const COMPARE_LONGER_SECONDS = 1;
/** `HTMLMediaElement.HAVE_FUTURE_DATA`: the player can go on from where it stands. */
const CAN_GO_ON = 3;
/** Until a player says its size, the frame has the common shape of a clip. */
const DEFAULT_ASPECT = 16 / 9;

export type CompareSide = 'before' | 'after';

export interface CompareSource {
  src: string | null;
  /** The address may have run out: the caller asks for another one. */
  onFailed(): void;
}

/** The clock has passed the follower's end: the shorter video has nothing more to show. */
const ranOut = (clock: HTMLVideoElement, follower: HTMLVideoElement) =>
  Number.isFinite(follower.duration) && clock.currentTime >= follower.duration;

export function ReinsertCompare({
  before,
  after,
  alone = false,
  names
}: {
  before: CompareSource;
  /** Null while there is no new version: «Before» plays alone and «After» stands empty. */
  after: CompareSource | null;
  /**
   * One video and nothing to compare it with (the old version is gone): `before` plays across
   * the whole width, without the «Before» and «After» names and without the sound switch.
   */
  alone?: boolean;
  /** The files' names beside «Before» and «After», when the two are different videos. */
  names?: Partial<Record<CompareSide, string>>;
}) {
  const { t } = useI18n();
  const left = useRef<HTMLVideoElement | null>(null);
  const right = useRef<HTMLVideoElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [at, setAt] = useState(0);
  const [lengths, setLengths] = useState<Record<CompareSide, number | null>>({
    before: null,
    after: null
  });
  const [sound, setSound] = useState<CompareSide>('after');
  const [aspect, setAspect] = useState(DEFAULT_ASPECT);
  const [waiting, setWaiting] = useState(false);

  /** Alone, «Before» is heard whatever the switch says. */
  const heard: CompareSide = after ? sound : 'before';
  // The sound comes from one player only.
  useEffect(() => {
    if (left.current) left.current.muted = heard !== 'before';
    if (right.current) right.current.muted = heard !== 'after';
  }, [heard, before.src, after?.src]);

  const hasAfter = Boolean(after);
  /** The frame has the shape of «After» when it is there: that is what the catalogs will show. */
  const shapeSide: CompareSide = after ? 'after' : 'before';
  /** «After» is the clock when it is there, unless «Before» is the longer one; alone, «Before». */
  const clockSide: CompareSide =
    !after ||
    (lengths.before !== null &&
      lengths.after !== null &&
      lengths.before - lengths.after > COMPARE_LONGER_SECONDS)
      ? 'before'
      : 'after';
  const duration = lengths[clockSide] ?? lengths[clockSide === 'after' ? 'before' : 'after'] ?? 0;
  const pair = () => {
    const [clock, follower] =
      clockSide === 'after' ? [right.current, left.current] : [left.current, right.current];
    return { clock, follower: hasAfter ? follower : null };
  };

  // While playing, every frame: «Before» follows «After», and a player without data holds both.
  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    const tick = () => {
      const { clock, follower } = pair();
      if (clock && follower) {
        // A video that has run out is not waited for, and is not started again from its end.
        const out = ranOut(clock, follower);
        const held = clock.readyState < CAN_GO_ON || (!out && follower.readyState < CAN_GO_ON);
        setWaiting(held);
        if (held) {
          if (!clock.paused) clock.pause();
          if (!follower.paused) follower.pause();
        } else {
          if (clock.paused && !clock.ended) void clock.play()?.catch(() => undefined);
          if (out) {
            if (!follower.paused) follower.pause();
          } else {
            if (Math.abs(follower.currentTime - clock.currentTime) > COMPARE_DRIFT_SECONDS)
              follower.currentTime = clock.currentTime;
            if (follower.paused && !clock.paused) void follower.play()?.catch(() => undefined);
          }
        }
      }
      if (clock) setAt(clock.currentTime);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
    // `pair` reads the refs as they are: a player that appears restarts the loop.
  }, [playing, hasAfter, clockSide]);

  const toggle = () => {
    const { clock, follower } = pair();
    if (!clock) return;
    if (playing) {
      clock.pause();
      if (follower) {
        follower.pause();
        follower.currentTime = clock.currentTime;
      }
      setPlaying(false);
      setWaiting(false);
      return;
    }
    if (clock.ended) {
      clock.currentTime = 0;
      if (follower) follower.currentTime = 0;
    }
    // A follower that has run out stays on its last frame; `play` would start it over.
    const joins = follower && !ranOut(clock, follower) ? follower : null;
    if (joins) joins.currentTime = clock.currentTime;
    void clock.play()?.catch(() => undefined);
    if (joins) void joins.play()?.catch(() => undefined);
    setPlaying(true);
  };

  const seek = (seconds: number) => {
    if (right.current) right.current.currentTime = seconds;
    if (left.current) left.current.currentTime = seconds;
    setAt(seconds);
  };

  const ended = () => {
    left.current?.pause();
    right.current?.pause();
    setPlaying(false);
    setWaiting(false);
  };

  const ready = Boolean(before.src && (!after || after.src));
  const clock = (seconds: number) => {
    const whole = Math.max(0, Math.floor(seconds));
    return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
  };

  return (
    <div
      className="catalog-reinsert-compare"
      style={{ '--reinsert-aspect': String(aspect) } as CSSProperties}
    >
      <div className="catalog-reinsert-players" data-alone={alone || undefined}>
        {(
          [
            ['before', before, left],
            ['after', after, right]
          ] as const
        )
          .filter(([side]) => !alone || side === 'before')
          .map(([side, source, ref]) => (
            <figure key={side} className="catalog-reinsert-player" data-side={side}>
              {!alone && (
                <figcaption>
                  {t(side === 'before' ? 'catalogReinsertBefore' : 'catalogReinsertAfter')}
                  {names?.[side] && (
                    <span className="catalog-reinsert-name" title={names[side]}>
                      {names[side]}
                    </span>
                  )}
                </figcaption>
              )}
              <div className="catalog-reinsert-frame">
                {!source ? null : source.src ? (
                  <video
                    ref={element => {
                      ref.current = element;
                      element?.setAttribute('referrerpolicy', 'no-referrer');
                    }}
                    src={source.src}
                    playsInline
                    preload="auto"
                    disablePictureInPicture
                    muted={heard !== side}
                    // Alone, it is the version the catalogs show now.
                    aria-label={t(
                      side === 'after' || alone ? 'catalogReinsertAfter' : 'catalogReinsertBefore'
                    )}
                    onLoadedMetadata={event => {
                      const { videoWidth, videoHeight, duration: length } = event.currentTarget;
                      if (side === shapeSide && videoWidth > 0 && videoHeight > 0)
                        setAspect(videoWidth / videoHeight);
                      if (Number.isFinite(length))
                        setLengths(known =>
                          known[side] === length ? known : { ...known, [side]: length }
                        );
                      // A new address goes on from the second the timeline shows: after a
                      // replace both sides get new addresses at once, so neither can be asked.
                      if (at > 0 && Number.isFinite(length))
                        event.currentTarget.currentTime = Math.min(at, length);
                    }}
                    onTimeUpdate={
                      side === clockSide && !playing
                        ? event => {
                            // A player emptied for a new address says zero: that is not a seek.
                            if (event.currentTarget.readyState > 0)
                              setAt(event.currentTarget.currentTime);
                          }
                        : undefined
                    }
                    onEnded={side === clockSide ? ended : undefined}
                    onError={source.onFailed}
                  />
                ) : (
                  <Spinner />
                )}
              </div>
            </figure>
          ))}
      </div>
      <div className="catalog-reinsert-controls">
        <IconButton
          label={t(playing ? 'insertsPause' : 'insertsPlay')}
          title=""
          variant="soft"
          disabled={!ready}
          onClick={toggle}
        >
          {playing ? (
            <Pause size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
          ) : (
            <Play size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
          )}
        </IconButton>
        <Slider
          className="catalog-reinsert-timeline"
          aria-label={t('insertsPlayhead')}
          min={0}
          max={Math.max(duration, 0.001)}
          step={0.01}
          value={Math.min(at, duration)}
          disabled={!ready || duration <= 0}
          onChange={seek}
        />
        <span className="catalog-reinsert-time" aria-live="off">
          {waiting ? <Spinner /> : null}
          {clock(at)} / {clock(duration)}
        </span>
        {!alone && (
          <span className="catalog-reinsert-sound">
            <Volume2 size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            <SegmentedControl<CompareSide>
              size="sm"
              label={t('catalogReinsertSound')}
              value={heard}
              disabled={!after}
              onChange={setSound}
              options={[
                { value: 'before', label: t('catalogReinsertBefore') },
                { value: 'after', label: t('catalogReinsertAfter') }
              ]}
            />
          </span>
        )}
      </div>
    </div>
  );
}
