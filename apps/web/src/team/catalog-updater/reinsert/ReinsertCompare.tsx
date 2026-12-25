/**
 * «Before» and «After» side by side with one control (088): one play button, one timeline, both
 * pictures frame for frame, the sound from one of them.
 *
 * Two players with their own controls would drift apart at the first press, and the difference
 * a person looks for — the inserts — is seen only when the same second stands side by side. So
 * the browser's controls are off and this is the only one. «After» is the clock: «Before»
 * follows it. A small distance between them is made up by speed — a jump empties a player's
 * buffer, and jumping back every frame was itself what made the pair stutter — and only a large
 * one by a jump. When either is waiting for data, the other waits too, until both have some.
 *
 * With no new version there is one picture, across the whole width: an empty «After» frame said
 * nothing. The sound is a mark on the picture it comes from; as a «Before | After» switch it
 * read as the choice of a result (the owner's notes H and K, 2026-12-22).
 *
 * The two can be different videos (a catalog shown another one), of different lengths. Then the
 * longer one is the clock, so the timeline covers both, and the shorter one stands on its last
 * frame once the clock has passed its end.
 */

import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Pause, Play, Volume2, VolumeX } from 'lucide-react';
import { FileName, IconButton, Slider, Spinner } from '../../../components/ui/index';
import { ICON_SIZE, ICON_STROKE } from '../../../components/icons';
import { useI18n } from '../../../i18n';

/** Apart by no more than this, the two are together: one frame at 30 fps. */
export const COMPARE_DRIFT_SECONDS = 1 / 30;
/** Apart by more than this, «Before» jumps to «After»'s second; under it, speed closes the gap. */
export const COMPARE_JUMP_SECONDS = 0.5;
/** The most the muted player is sped up or slowed down to meet the other one. */
export const COMPARE_RATE_MOST = 0.1;
/** Held for data, the pair goes on once each player has this much ahead, not one frame. */
export const COMPARE_AHEAD_SECONDS = 1.5;
/** …or after this long, if the players can go on at all: a browser may stop loading ahead. */
export const COMPARE_HELD_MOST_MS = 4000;
/** Started and on the same second for this long, a player has not begun yet, whatever it says. */
export const COMPARE_STUCK_MS = 120;
/** A shorter wait shows no spinner: it would only blink. */
export const COMPARE_SPINNER_MS = 300;
/** The timeline moves this often while playing; every frame of it re-drew the whole control. */
const TIMELINE_MS = 100;
/**
 * «Before» is the clock only when it is longer than «After» by more than this. Two versions of
 * one video differ by a frame or two, and there «After» stays the clock.
 */
export const COMPARE_LONGER_SECONDS = 1;
/** `HTMLMediaElement.HAVE_FUTURE_DATA`: the player can go on from where it stands. */
const CAN_GO_ON = 3;
/** `HTMLMediaElement.HAVE_ENOUGH_DATA`: the browser expects to reach the end without a stop. */
const ENOUGH = 4;
/** A player that never says its size gets the common shape of a clip. */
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

/** The player has enough ahead to go on without stopping again at once. */
function hasAhead(video: HTMLVideoElement): boolean {
  if (video.readyState >= ENOUGH) return true;
  if (video.readyState < CAN_GO_ON) return false;
  const { buffered, currentTime, duration } = video;
  for (let index = 0; index < buffered.length; index += 1)
    if (buffered.start(index) <= currentTime && buffered.end(index) >= currentTime)
      return (
        buffered.end(index) - currentTime >= COMPARE_AHEAD_SECONDS ||
        buffered.end(index) >= duration - COMPARE_DRIFT_SECONDS
      );
  return false;
}

const setRate = (video: HTMLVideoElement, rate: number) => {
  if (video.playbackRate !== rate) video.playbackRate = rate;
};

/**
 * Brings the follower to the clock's second. The heard player keeps its speed — a voice sped up
 * is heard — so the muted one makes up the distance, whichever of the two it is.
 */
function meet(clock: HTMLVideoElement, follower: HTMLVideoElement) {
  const ahead = follower.currentTime - clock.currentTime;
  const apart = Math.abs(ahead);
  if (apart > COMPARE_JUMP_SECONDS) {
    setRate(clock, 1);
    setRate(follower, 1);
    // One jump at a time: a second one before the first has landed starts the loading over.
    if (!follower.seeking) follower.currentTime = clock.currentTime;
    return;
  }
  // Two steps, not a slope: a new speed on every frame is work for the player too.
  const change =
    apart <= COMPARE_DRIFT_SECONDS
      ? 0
      : apart > COMPARE_RATE_MOST
        ? COMPARE_RATE_MOST
        : COMPARE_RATE_MOST / 2;
  const quiet = follower.muted ? follower : clock;
  const slower = quiet === follower ? ahead > 0 : ahead < 0;
  setRate(quiet, slower ? 1 - change : 1 + change);
  setRate(quiet === follower ? clock : follower, 1);
}

export function ReinsertCompare({
  before,
  after,
  alone = false,
  names
}: {
  before: CompareSource;
  /** Null while there is no new version: «Before» plays alone, across the whole width. */
  after: CompareSource | null;
  /**
   * The one video is the new version (the old one is gone): `before` holds it, and it is called
   * «After».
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
  /** The size each player said, and the address it could not play. */
  const [shapes, setShapes] = useState<Partial<Record<CompareSide, number>>>({});
  const [failed, setFailed] = useState<Partial<Record<CompareSide, string | null>>>({});
  /**
   * Null until the shape is known: the frame is not painted before that, or a wide one was
   * drawn first and turned narrow under the reader's eyes.
   */
  const [shape, setShape] = useState<number | null>(null);
  /** The address whose first picture has come, by side: a new address fades in again. */
  const [shown, setShown] = useState<Partial<Record<CompareSide, string | null>>>({});
  const [waiting, setWaiting] = useState(false);
  const [slow, setSlow] = useState(false);
  // One wait from the first request to the picture: the address and then the size, not a spinner each.
  const holding = waiting || shape === null;
  const loading = holding || !before.src || (after !== null && !after.src);
  useEffect(() => {
    if (!loading) return setSlow(false);
    const timer = setTimeout(() => setSlow(true), COMPARE_SPINNER_MS);
    return () => clearTimeout(timer);
  }, [loading]);

  /** Alone, «Before» is heard whatever the switch says. */
  const heard: CompareSide = after ? sound : 'before';
  // The sound comes from one player only.
  useEffect(() => {
    if (left.current) left.current.muted = heard !== 'before';
    if (right.current) right.current.muted = heard !== 'after';
  }, [heard, before.src, after?.src]);

  const hasAfter = Boolean(after);
  /** One picture: no names over it and no choice of the sound. */
  const single = alone || !after;
  /** The frame has the shape of «After» when it is there: that is what the catalogs will show. */
  const shapeSide: CompareSide = after ? 'after' : 'before';
  const lead = after ?? before;
  const otherSide: CompareSide = after ? 'before' : 'after';
  // The other one's size stands in only when the main one has none to wait for: whichever
  // answered first gave the frame its shape, and the main one then changed it in one frame.
  const settled =
    shapes[shapeSide] ??
    (lead.src && !failed[shapeSide]
      ? null
      : (shapes[otherSide] ??
        (failed[otherSide] || (failed[shapeSide] && !(after && before.src))
          ? DEFAULT_ASPECT
          : null)));
  // Kept while a new version's size is on its way: a painted frame is not taken away.
  if (settled !== null && settled !== shape) setShape(settled);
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
    let shownAt = 0;
    let heldSince: number | null = null;
    // Where each player was last seen moving. One can say it has data and still stand for seconds
    // after `play`; the other ran ahead meanwhile and was thrown back, over and over.
    const moved = new Map<HTMLVideoElement, { at: number; since: number }>();
    const stuckFor = (video: HTMLVideoElement, now: number) => {
      const last = moved.get(video);
      if (video.paused || video.seeking || !last || last.at !== video.currentTime) {
        moved.set(video, { at: video.currentTime, since: now });
        return 0;
      }
      return now - last.since;
    };
    const tick = () => {
      const now = performance.now();
      const { clock, follower } = pair();
      if (clock && follower) {
        // A video that has run out is not waited for, and is not started again from its end.
        const out = ranOut(clock, follower);
        const running = out ? [clock] : [clock, follower];
        const canGoOn = running.every(video => video.readyState >= CAN_GO_ON);
        // Once held, one frame of data is not enough to go on: it would stop again at once.
        const held =
          heldSince === null
            ? !canGoOn
            : !canGoOn || (!running.every(hasAhead) && now - heldSince < COMPARE_HELD_MOST_MS);
        heldSince = held ? (heldSince ?? now) : null;
        setWaiting(held);
        if (held) {
          if (!clock.paused) clock.pause();
          if (!follower.paused) follower.pause();
        } else {
          const clockStuck = stuckFor(clock, now) >= COMPARE_STUCK_MS;
          const followerFor = out ? 0 : stuckFor(follower, now);
          const followerStuck =
            followerFor >= COMPARE_STUCK_MS && followerFor < COMPARE_HELD_MOST_MS;
          if (out) {
            if (clock.paused && !clock.ended) void clock.play()?.catch(() => undefined);
            setRate(clock, 1);
            if (!follower.paused) follower.pause();
          } else if (clockStuck && !followerStuck) {
            if (!follower.paused) follower.pause();
            meet(clock, follower);
          } else if (followerStuck && !clockStuck) {
            if (!clock.paused) clock.pause();
            meet(clock, follower);
          } else {
            if (clock.paused && !clock.ended) void clock.play()?.catch(() => undefined);
            meet(clock, follower);
            if (follower.paused && !clock.paused) void follower.play()?.catch(() => undefined);
          }
        }
      }
      // The other one went away (a version declined): this one is heard now, at its own speed.
      if (clock && !follower) setRate(clock, 1);
      if (clock && now - shownAt >= TIMELINE_MS) {
        shownAt = now;
        setAt(clock.currentTime);
      }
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
      setAt(clock.currentTime);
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

  const paint = (side: CompareSide, src: string | null) =>
    setShown(known => (known[side] === src ? known : { ...known, [side]: src }));
  /** It could not be played and has no picture to leave there: the dark place says so. */
  const lost = (side: CompareSide, src: string) =>
    shape !== null && failed[side] === src && shown[side] !== src;

  const ready = Boolean(before.src && (!after || after.src));
  const clock = (seconds: number) => {
    const whole = Math.max(0, Math.floor(seconds));
    return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
  };

  return (
    <div
      className="catalog-reinsert-compare"
      style={{ '--reinsert-aspect': String(shape ?? DEFAULT_ASPECT) } as CSSProperties}
    >
      <div className="catalog-reinsert-players" data-alone={single || undefined}>
        {(
          [
            ['before', before, left],
            ['after', after, right]
          ] as const
        )
          .filter(([side]) => !single || side === 'before')
          .map(([side, source, ref]) => (
            <figure key={side} className="catalog-reinsert-player" data-side={side}>
              {!single && (
                <figcaption>
                  {t(side === 'before' ? 'catalogReinsertBefore' : 'catalogReinsertAfter')}
                  {names?.[side] && <FileName name={names[side]} />}
                </figcaption>
              )}
              <div className="catalog-reinsert-stage">
                <div className="catalog-reinsert-frame" data-shaped={shape !== null || undefined}>
                  {source?.src && (
                    <video
                      ref={element => {
                        ref.current = element;
                        element?.setAttribute('referrerpolicy', 'no-referrer');
                      }}
                      src={source.src}
                      data-shown={shown[side] === source.src || undefined}
                      onLoadedData={() => paint(side, source.src)}
                      // Safari on iOS may have no first picture to report before «Play».
                      onCanPlay={() => paint(side, source.src)}
                      onPlaying={() => paint(side, source.src)}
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
                        const sized = videoWidth > 0 && videoHeight > 0;
                        setShapes(known => ({
                          ...known,
                          [side]: sized ? videoWidth / videoHeight : (known[side] ?? DEFAULT_ASPECT)
                        }));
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
                      onError={() => {
                        setFailed(known => ({ ...known, [side]: source.src }));
                        source.onFailed();
                      }}
                    />
                  )}
                  {source?.src && lost(side, source.src) ? (
                    <span className="catalog-reinsert-loading">
                      {t('teamTaskPreviewUnavailable')}
                    </span>
                  ) : (
                    source &&
                    slow &&
                    (holding || !source.src) && (
                      <span className="catalog-reinsert-loading">
                        <Spinner />
                      </span>
                    )
                  )}
                  {!single && (
                    <span className="catalog-reinsert-sound">
                      <IconButton
                        size="sm"
                        title=""
                        variant="soft"
                        label={`${t('catalogReinsertSound')} · ${t(
                          side === 'before' ? 'catalogReinsertBefore' : 'catalogReinsertAfter'
                        )}`}
                        aria-pressed={heard === side}
                        onClick={() => setSound(side)}
                      >
                        {heard === side ? (
                          <Volume2 size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                        ) : (
                          <VolumeX size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                        )}
                      </IconButton>
                    </span>
                  )}
                </div>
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
          {clock(at)} / {clock(duration)}
        </span>
      </div>
    </div>
  );
}
