import '../../styles/share-slider.lazy.css';
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent
} from 'react';
import { uiClasses } from './types';

/**
 * A person's share of the team's pool: what is taken in their full colour, the rest of
 * the share in the same colour muted, what they still ask for hatched past the thumb.
 *
 * Only the thumb is a control, and only while the button that took it is down: a press on the
 * track changes nothing, and a release that never arrived ends the drag at the next move.
 * Every end leaves the share where it was last seen; only the system's own cancel, and Escape,
 * bring the earlier one back.
 */

export const SHARE_TONES = ['teal', 'orange', 'blue', 'green', 'purple'] as const;
export type ShareTone = (typeof SHARE_TONES)[number];

/** The colour goes with the person's standing place, so it is the same wherever they are drawn. */
export function shareTone(place: number): ShareTone {
  return SHARE_TONES[place % SHARE_TONES.length]!;
}

/** `min`: down to what is taken. `max`: the pool has nothing more to give. */
export type ShareLimit = 'min' | 'max';

export interface ShareSliderProps {
  /** The share as the server knows it, GB. */
  value: number;
  /** What is taken, rounded up. */
  min: number;
  /** The share and all that is free in the pool. */
  max: number;
  /** The length of the track in GB: the same for every person, so the shares compare. */
  scale: number;
  /** What is taken, exactly. */
  taken: number;
  /** Still asked for on top of the share. */
  wants?: number;
  place: number;
  disabled?: boolean;
  label: string;
  valueText: (value: number) => string;
  /** Every whole step on the way; `null` when it all ended with nothing to commit. */
  onDrag?: (value: number | null) => void;
  /**
   * Once, when the thumb is let go or the key comes up, and only if the share changed. It stays
   * where it was left until `value` changes or the returned promise settles, so a refusal that
   * leaves `value` as it was needs the promise to bring the thumb back.
   */
  onCommit: (value: number, from: number) => void | Promise<unknown>;
  /** The thumb is pushed against an end; `null` when it no longer is. */
  onLimit?: (edge: ShareLimit | null) => void;
}

interface Hold {
  by: 'pointer' | 'keys';
  from: number;
  value: number;
  /** Where the thumb stands: between whole steps, and a little past an end. */
  at: number;
  beyond: boolean;
  /** Kept from the start: a new scale must not pull the thumb from under the finger. */
  scale: number;
  goal: number;
}

const STEPS: Record<string, number> = {
  ArrowRight: 1,
  ArrowUp: 1,
  ArrowLeft: -1,
  ArrowDown: -1,
  PageUp: 10,
  PageDown: -10
};
const isShareKey = (key: string) => key in STEPS || key === 'Home' || key === 'End';

/** A finger shows its direction first: up or down scrolls the page. */
const FINGER_SLACK = 6;
/** How long the keys rest before the number they came to is the one meant. */
const KEY_REST_MS = 450;
/** How far the thumb yields past an end, in pixels. */
const GIVE = 10;

/** One thumb at a time on the whole page: two at once would hand out the same free room twice. */
let pressed = false;

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));

export function ShareSlider({
  value,
  min,
  max,
  scale,
  taken,
  wants = 0,
  place,
  disabled = false,
  label,
  valueText,
  onDrag,
  onCommit,
  onLimit
}: ShareSliderProps) {
  const [hold, setHold] = useState<Hold | null>(null);
  /** Commits not answered yet, oldest first: an answer to a superseded one must not undo the last. */
  const [sent, setSent] = useState<readonly number[]>([]);
  const [springing, setSpringing] = useState(false);
  const track = useRef<HTMLDivElement>(null);
  const held = useRef<Hold | null>(null);
  const letGo = useRef<(() => void) | null>(null);
  const edge = useRef<ShareLimit | null>(null);
  const commits = useRef(0);
  const resting = useRef(0);

  const shown = hold?.value ?? sent.at(-1) ?? value;
  const goal = wants > 0 ? (hold?.goal ?? Math.min(shown, value) + wants) : 0;
  const latest = useRef({ min, max, scale, disabled, shown, goal, onDrag, onCommit, onLimit });
  latest.current = { min, max, scale, disabled, shown, goal, onDrag, onCommit, onLimit };

  const put = (next: Hold | null) => {
    held.current = next;
    setHold(next);
  };
  const begin = (by: Hold['by']) => {
    const now = latest.current;
    setSpringing(false);
    put({
      by,
      from: now.shown,
      value: now.shown,
      at: now.shown,
      beyond: false,
      scale: now.scale,
      goal: now.goal
    });
  };
  const bounds = ({ from, scale: length }: Hold) => {
    const high = Math.max(from, Math.min(latest.current.max, Math.floor(length)));
    return { low: Math.min(latest.current.min, high), high };
  };
  const move = (now: Hold, next: number, at: number, beyond: boolean) => {
    put({ ...now, value: next, at, beyond });
    if (next !== now.value) latest.current.onDrag?.(next);
  };
  const tellLimit = (next: ShareLimit | null) => {
    if (edge.current === next) return;
    edge.current = next;
    latest.current.onLimit?.(next);
  };

  const finish = (undo: boolean) => {
    letGo.current?.();
    const done = held.current;
    if (!done) return;
    put(null);
    tellLimit(null);
    setSpringing(done.beyond);
    if (undo || done.value === done.from) {
      latest.current.onDrag?.(null);
      return;
    }
    setSent(list => [...list, done.value]);
    const number = ++commits.current;
    const answer = latest.current.onCommit(done.value, done.from);
    const settle = () => {
      if (number === commits.current) setSent([]);
    };
    // A refusal is told by whoever sent it; here it only brings the thumb back.
    if (answer) answer.then(settle, settle);
  };
  const finishRef = useRef(finish);
  finishRef.current = finish;

  useEffect(() => {
    if (disabled) finishRef.current(true);
  }, [disabled]);
  useEffect(
    () => () => {
      letGo.current?.();
      window.clearTimeout(resting.current);
      held.current = null;
    },
    []
  );
  useLayoutEffect(() => {
    setSent(list => {
      const answered = list.indexOf(value);
      if (answered >= 0 && answered < list.length - 1) return list.slice(answered + 1);
      return list.length ? [] : list;
    });
  }, [value]);

  const pull = (now: Hold, distance: number) => {
    const { low, high } = bounds(now);
    const step = now.scale / Math.max(1, track.current?.getBoundingClientRect().width ?? 1);
    const give = GIVE * step;
    const wanted = now.from + distance * step;
    const at =
      wanted < low
        ? low - give * (1 - Math.exp((wanted - low) / give / 2))
        : wanted > high
          ? high + (give / 2) * (1 - Math.exp((high - wanted) / give))
          : wanted;
    const whole = Math.round(wanted);
    move(now, whole === now.from ? whole : clamp(whole, low, high), at, at < low || at > high);
    tellLimit(
      wanted > now.from + 0.4 && wanted > high - 0.5
        ? 'max'
        : wanted < now.from - 0.4 && wanted < low + 0.5
          ? 'min'
          : null
    );
  };

  const press = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (disabled || pressed || event.button !== 0 || event.ctrlKey) return;
    finish(false);
    const thumb = event.currentTarget;
    const id = event.pointerId;
    const finger = event.pointerType === 'touch';
    const listening = new AbortController();
    const scope = { capture: true, signal: listening.signal };
    let x = event.clientX;
    const y = event.clientY;

    pressed = true;
    letGo.current = () => {
      letGo.current = null;
      pressed = false;
      listening.abort();
      if (thumb.hasPointerCapture?.(id)) thumb.releasePointerCapture(id);
    };
    const mine = (act: (event: PointerEvent) => void) => (event: Event) => {
      if ((event as PointerEvent).pointerId === id) act(event as PointerEvent);
    };
    const drop = () => finishRef.current(false);

    window.addEventListener(
      'pointermove',
      mine(now => {
        if (!finger && (now.buttons & 1) === 0) return drop();
        if (held.current) return pull(held.current, now.clientX - x);
        const across = Math.abs(now.clientX - x);
        const along = Math.abs(now.clientY - y);
        if (Math.max(across, along) < FINGER_SLACK) return;
        if (across <= along) return drop();
        x = now.clientX;
        begin('pointer');
      }),
      scope
    );
    window.addEventListener('pointerup', mine(drop), scope);
    window.addEventListener(
      'pointercancel',
      mine(() => finishRef.current(true)),
      scope
    );
    thumb.addEventListener('lostpointercapture', mine(drop), scope);
    window.addEventListener(
      'contextmenu',
      // A long press asks for the menu; for a finger it is still the same drag.
      menu => (finger ? menu.preventDefault() : drop()),
      scope
    );
    window.addEventListener('blur', blur => blur.target === window && drop(), scope);
    document.addEventListener('visibilitychange', drop, scope);
    window.addEventListener(
      'keydown',
      key => {
        if (key.key !== 'Escape' || !held.current) return;
        // The drag is what Escape closes, not the dialog around it.
        key.preventDefault();
        key.stopPropagation();
        finishRef.current(true);
      },
      scope
    );
    try {
      thumb.setPointerCapture(id);
    } catch {
      // The pointer is already gone; the window still hears how the press ends.
    }
    if (event.pointerType === 'mouse') begin('pointer');
  };

  const step = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!isShareKey(event.key) || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    window.clearTimeout(resting.current);
    if (disabled || pressed) return;
    if (!held.current) begin('keys');
    const now = held.current!;
    const { low, high } = bounds(now);
    const next =
      event.key === 'Home'
        ? low
        : event.key === 'End'
          ? high
          : clamp(now.value + STEPS[event.key]!, low, high);
    move(now, next, next, false);
  };
  // Five presses in a row are one change, and one to take back.
  const endKeys = () => {
    window.clearTimeout(resting.current);
    if (held.current?.by === 'keys') finishRef.current(false);
  };
  const restKeys = () => {
    window.clearTimeout(resting.current);
    resting.current = window.setTimeout(endKeys, KEY_REST_MS);
  };

  const length = hold?.scale ?? scale;
  const at = hold?.at ?? shown;
  const top = Math.max(hold?.from ?? shown, max);
  const share = (amount: number) => `${(amount / length) * 100}%`;

  return (
    <div
      ref={track}
      className={uiClasses('share-slider', {
        states: { held: hold?.by === 'pointer', springing, disabled }
      })}
      data-tone={shareTone(place)}
      style={
        {
          '--share-at': share(at),
          '--share-taken': share(Math.min(taken, Math.max(0, at))),
          '--share-goal': share(Math.min(goal, length)),
          '--share-limit': share(Math.min(top, length))
        } as CSSProperties
      }
    >
      <span className="ui-share-slider-wants" aria-hidden="true" />
      <span className="ui-share-slider-share" aria-hidden="true" />
      <span className="ui-share-slider-taken" aria-hidden="true" />
      <span className="ui-share-slider-limit" aria-hidden="true" />
      <div
        className="ui-share-slider-carrier"
        onTransitionEnd={event => {
          if (event.target === event.currentTarget) setSpringing(false);
        }}
      >
        <div
          role="slider"
          tabIndex={0}
          className="ui-share-slider-thumb"
          aria-label={label}
          aria-orientation="horizontal"
          aria-valuemin={Math.min(min, shown)}
          aria-valuemax={top}
          aria-valuenow={shown}
          aria-valuetext={valueText(shown)}
          aria-disabled={disabled || undefined}
          onPointerDown={press}
          onKeyDown={step}
          onKeyUp={event => isShareKey(event.key) && restKeys()}
          onBlur={endKeys}
        />
      </div>
    </div>
  );
}
