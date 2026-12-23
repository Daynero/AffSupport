import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  type ComponentType
} from 'react';
import { leaveGhost, useCalm, useFrames, useOnStage } from './stage-clock';

/** How long the finished picture stands before the scene plays again, in seconds. */
const HOLD = 3.5;
/** How long a person's own choice stays after they leave the scene, in milliseconds. */
const AWAY = 15_000;
/** Below this stage width a scene draws its phone layout. */
const PHONE_WIDTH = 660;
const SAID_FOR = 1_800;

export type SceneProps = {
  /** Seconds into the story. */
  t: number;
  phone: boolean;
  /** What the person picked in the scene, or an empty string. */
  pick: string;
  /** A short answer to a press that does not move the story. */
  said: string;
  /** Moves the story to the moment this action happens. */
  act: (mark: string, pick?: string) => void;
  say: (text: string) => void;
};

export type Scene = {
  length: number;
  /** The second that tells the story in one still picture; the last one by default. */
  still?: number;
  /** How long the finished picture stands before a repeat, in seconds. */
  hold?: number;
  /** Below this stage width the scene draws its phone layout. */
  phoneWidth?: number;
  /** Action → the second it happens at. */
  marks: Readonly<Record<string, number>>;
  View: ComponentType<SceneProps>;
  /** Places what CSS cannot: runs after each drawn frame. */
  after?: (pane: HTMLElement, t: number) => void;
};

/**
 * One looping story of the product. The clock stops off screen and in a hidden tab; with
 * reduced motion the finished state stands still. A press on a button inside answers at once.
 */
export function LiveScene({
  scene,
  label,
  play: allowed = true
}: {
  scene: Scene;
  label: string;
  /** False pauses the clock: of several scenes on one screen only the chosen one plays. */
  play?: boolean;
}) {
  const stage = useRef<HTMLDivElement>(null);
  const pane = useRef<HTMLDivElement>(null);
  const ghosts = useRef<HTMLDivElement>(null);
  const calm = useCalm();
  const seen = useOnStage(stage);
  const still = scene.still ?? scene.length;
  const phoneWidth = scene.phoneWidth ?? PHONE_WIDTH;
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  const play = useRef({
    t: calm ? still : 0,
    hold: 0,
    take: 0,
    inside: false,
    acted: 0,
    touched: false,
    phone: false,
    pick: '',
    said: ''
  });
  const saidTimer = useRef(0);

  useLayoutEffect(() => {
    const element = stage.current;
    if (!element) return;
    const measure = () => {
      play.current.phone = element.clientWidth > 0 && element.clientWidth < phoneWidth;
      redraw();
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const watcher = new ResizeObserver(measure);
    watcher.observe(element);
    return () => watcher.disconnect();
  }, [phoneWidth]);

  useEffect(() => {
    const now = play.current;
    now.t = calm ? still : 0;
    now.hold = 0;
    redraw();
    return () => window.clearTimeout(saidTimer.current);
  }, [calm, scene, still]);

  useFrames(seen && allowed && !calm, seconds => {
    const now = play.current;
    if (now.t < scene.length) {
      now.t = Math.min(scene.length, now.t + seconds);
      return redraw();
    }
    // A keyboard reader's place is not taken away: the story repeats once they move on.
    if (pane.current?.querySelector(':focus-visible')) return;
    if (now.touched && (now.inside || performance.now() - now.acted < AWAY)) return;
    now.hold += seconds;
    if (now.hold < (scene.hold ?? HOLD)) return;
    if (pane.current && ghosts.current) leaveGhost(pane.current, ghosts.current);
    Object.assign(now, { t: 0, hold: 0, take: now.take + 1, touched: false, pick: '' });
    redraw();
  });

  const act = useCallback(
    (mark: string, pick?: string) => {
      const now = play.current;
      const at = scene.marks[mark];
      if (at === undefined) return;
      if (pick) now.pick = pick;
      // With reduced motion a press shows what it leads to: the moment before the next action.
      const next = Math.min(scene.length, ...Object.values(scene.marks).filter(m => m > at));
      Object.assign(now, {
        t: calm ? Math.max(at + 0.01, next - 0.3) : at + 0.01,
        hold: 0,
        touched: true,
        acted: performance.now()
      });
      redraw();
    },
    [calm, scene, still]
  );
  const say = useCallback((text: string) => {
    Object.assign(play.current, { said: text, touched: true, acted: performance.now() });
    redraw();
    window.clearTimeout(saidTimer.current);
    saidTimer.current = window.setTimeout(() => {
      play.current.said = '';
      redraw();
    }, SAID_FOR);
  }, []);

  const { t, take, phone, pick, said } = play.current;
  useLayoutEffect(() => {
    if (pane.current) scene.after?.(pane.current, play.current.t);
  });

  return (
    <div
      ref={stage}
      className={`sc${phone ? ' is-phone' : ''}`}
      role="group"
      aria-label={label}
      onPointerEnter={() => {
        play.current.inside = true;
      }}
      onPointerLeave={() => {
        play.current.inside = false;
        play.current.acted = performance.now();
      }}
    >
      <div ref={pane} key={take} className="sc-pane">
        <scene.View t={t} phone={phone} pick={pick} said={said} act={act} say={say} />
      </div>
      <div ref={ghosts} className="sc-ghosts" />
    </div>
  );
}
