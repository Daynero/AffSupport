import { isTool } from './destinations';
import { clamp, ease, put } from './show/motion';
import type { SpaceHandle } from './show/space';
import type { Cell, StageHandle } from './show/stage';
import type { ShowId } from './show/stories';
import type { WallFilter } from './wall-play';
import type { WallScene } from './wall-scene';

/** Shares of the pinned screen's height: the wall turns by the first, a cell opens by the rest. */
const TURN = 0.92;
const OPEN_FROM = 1.12;
const OPEN_LENGTH = 0.88;
/** From here on a person can reach into the opened show. */
const REACHABLE = 0.6;
/** The blurred picture stays under the wall until the wall has faded in over it. */
const POSTER_LEAVES_MS = 1500;
const TRAVEL_MS = 950;
const LONGEST_STEP = 0.05;
/** With no word from the person for this long, the wall is drawn at half the pace. */
const IDLE_AFTER_MS = 10_000;
/** The longest frame then: 30 pictures a second are enough for so slow a drift, fewer are not. */
const IDLE_FRAME_MS = 35;
/** What tells that somebody is here. A scroll has a listener of its own. */
const SIGNS = ['pointermove', 'pointerdown', 'wheel', 'keydown'] as const;

/** The corners of a cell of radius 1, as the wall draws them. */
const HEXAGON = Array.from({ length: 6 }, (_, index) => {
  const angle = (Math.PI / 3) * index + Math.PI / 6;
  return [Math.cos(angle), Math.sin(angle)] as const;
});

export interface DirectorParts {
  hero: HTMLElement;
  /** Pinned while the hero scrolls by. */
  stage: HTMLElement;
  canvas: HTMLElement;
  labels: HTMLElement;
  shade: HTMLElement;
  copy: HTMLElement;
  /** What the opened shows (or their skeleton) stand in. */
  shows: HTMLElement;
  /** The place on the page where the tools are fully open. */
  toolsAnchor: HTMLElement;
  spaceBlock: HTMLElement;
  /** The small button in the bar, which takes over from the one on the first screen. */
  mini: HTMLElement | null;
}

export interface DirectorOptions {
  /** The page without a moving wall: nothing is pinned, the shows stand below one another. */
  still: boolean;
  calm: boolean;
  tools: () => StageHandle | null;
  space: () => SpaceHandle | null;
  /** The shows are about to be needed, before the page is scrolled to them. */
  onNeed: (what: 'tools' | 'space') => void;
}

export interface Director {
  /** Asks for a frame; does nothing in a hidden tab. */
  wake(): void;
  setScene(scene: WallScene | null): void;
  filter(kind: WallFilter): void;
  /** The shows' code has come, or their handle is new. */
  arrived(): void;
  /** The words changed: they take another place. */
  measure(): void;
  /**
   * Opens the show a cell leads to, out of that cell. Without one it was asked for by its name:
   * it opens out of the middle, and the next Tab goes on from it.
   */
  travel(to: ShowId, cell?: Cell): void;
  destroy(): void;
}

/**
 * The page's one loop. A scroll reads no layout and writes each value into the very element that
 * shows it, so the browser neither lays the page out nor restyles the scene in the middle of a
 * frame. Frames are asked for only while something moves on screen.
 */
export function createDirector(parts: DirectorParts, options: DirectorOptions): Director {
  const { hero, stage, canvas, labels, shade, copy, shows, toolsAnchor, spaceBlock, mini } = parts;
  const { still, calm, tools, space } = options;
  let scene: WallScene | null = null;
  let filter: WallFilter = null;
  let heroTop = 0;
  let screen = 1;
  let approach = 0;
  let open = 0;
  /** What the shows were last told, and whom: a new handle has to be told again. */
  let told = -1;
  let known: StageHandle | null = null;
  /**
   * Frames spent on the first show while the wall already faces the reader and no cell opens yet:
   * one for its values, the next for the styles and layout of what was hidden. Otherwise all of it
   * falls on the first frame of the opening. Until then the shows are there but transparent.
   */
  let prepared = 0;
  /** Where a person was going while the code of the shows was still on its way. */
  let going: ShowId | null = null;
  let goingFrom = 0;
  let byName = false;
  let seen = true;
  let lit = false;
  let frame = 0;
  let last = 0;
  /** When the person last did anything, and whether a frame was held back since the last one. */
  let active = 0;
  let ticked = 0;
  let held = false;
  let posterTimer: ReturnType<typeof setTimeout> | undefined;
  let gone = false;

  const wake = () => {
    if (!frame && !gone && !document.hidden) frame = requestAnimationFrame(loop);
  };

  const sign = () => {
    active = performance.now();
  };

  const measureSelf = () => {
    heroTop = hero.getBoundingClientRect().top + window.scrollY;
    screen = stage.clientHeight || 1;
  };

  const veil = () => {
    const opened = still || open > 0;
    put(shows, 'visibility', opened || prepared > 1 ? 'visible' : 'hidden');
    put(shows, 'opacity', opened || prepared < 2 ? '' : '0');
  };

  /** Tells the tools' shows how far they are open. The frames between the ends come from `loop`. */
  const tellShows = () => {
    const stageShows = tools();
    if (!stageShows || still) return;
    if (stageShows !== known) {
      known = stageShows;
      told = -1;
      prepared = 0;
      veil();
    }
    if (open === 1 && told < 1) {
      if (!stageShows.ready) stageShows.pick('compress');
      stageShows.setOpen(1);
    } else if (open === 0 && told !== 0) stageShows.setOpen(0);
    told = open;
    stageShows.setHeads(ease((open - 0.62) / 0.34));
    stageShows.setShown(open > 0 || prepared > 1, open >= REACHABLE);
  };

  const scroll = () => {
    sign();
    const passed = (window.scrollY - heroTop) / screen;
    const past = clamp(passed / TURN);
    approach = still ? 0 : past;
    open = still ? 0 : clamp((passed - OPEN_FROM) / OPEN_LENGTH);
    if (!open || open === 1) scene?.forget();
    const wallOpacity = (1 - ease((open - 0.12) / 0.5)).toFixed(3);
    put(canvas, '--hive-wall-opacity', wallOpacity);
    put(labels, '--hive-wall-opacity', wallOpacity);
    if (approach < 0.9) prepared = 0;
    veil();
    put(copy, '--hive-gone', ease(approach * 4).toFixed(4));
    put(shade, '--hive-gone', ease(approach).toFixed(4));
    const away = approach > 0.3;
    if (copy.inert !== away) copy.inert = away;
    if (mini) {
      const here = ease((past - 0.3) * 3);
      put(mini, 'opacity', here.toFixed(3));
      if (mini.inert !== here < 0.5) mini.inert = here < 0.5;
    }
    tellShows();
    space()?.scroll();
    wake();
  };

  const showWall = () => {
    lit = true;
    canvas.dataset.on = 'true';
    stage.dataset.on = 'true';
    posterTimer = setTimeout(() => {
      stage.dataset.on = 'only';
    }, POSTER_LEAVES_MS);
  };
  const hideWall = () => {
    lit = false;
    clearTimeout(posterTimer);
    delete canvas.dataset.on;
    delete stage.dataset.on;
  };

  const loop = (now: number) => {
    frame = 0;
    const raw = now - last;
    const tick = now - ticked;
    ticked = now;
    const drawn = !!scene && seen && open < 1;
    if (drawn && lit && raw + tick < IDLE_FRAME_MS && now - active > IDLE_AFTER_MS) {
      held = true;
      return wake();
    }
    const dt = Math.min(LONGEST_STEP, raw / 1000 || 0.016);
    last = now;
    if (tools() !== known) tellShows();
    if (drawn) scene?.draw(now / 1000, dt, held ? null : raw, approach, open);
    held = false;
    // Drawing may have found the wall dead; the page then takes this director away.
    if (gone) return;
    if (open > 0 && open < 1) tools()?.setOpen(open, scene?.cell);
    tools()?.frame(dt);
    space()?.frame(dt);
    if (drawn && known && approach === 1 && !open && prepared < 2) {
      if (++prepared === 1) known.prepare();
      else {
        veil();
        known.setShown(true, false);
      }
    }
    if (scene && !lit && !scene.pending) showWall();
    if (drawn || tools()?.busy || space()?.busy) wake();
  };

  const scrollToTools = () =>
    window.scrollTo({
      top: toolsAnchor.getBoundingClientRect().top + window.scrollY,
      behavior: 'instant'
    });
  /** Goes to a show now; false when its code is not here yet and only its place is. */
  const goTo = (to: ShowId): boolean => {
    if (isTool(to)) {
      tools()?.pick(to, true);
      scrollToTools();
      if (byName) toolsAnchor.focus({ preventScroll: true });
      return tools() !== null;
    }
    const block = space();
    const article = block?.article(to);
    (article ?? spaceBlock).scrollIntoView({
      block: article ? 'center' : 'start',
      behavior: 'instant'
    });
    block?.seek(to, 0);
    if (byName) (article ?? spaceBlock).focus({ preventScroll: true });
    return block !== null;
  };

  /** The cell grows over the whole screen, and the page under it is already where it leads. */
  const travel = (to: ShowId, from?: Cell) => {
    byName = !from;
    options.onNeed(isTool(to) ? 'tools' : 'space');
    const jump = () => {
      going = goTo(to) ? null : to;
      goingFrom = window.scrollY;
      scroll();
    };
    if (calm || !document.startViewTransition) return jump();
    const box = stage.getBoundingClientRect();
    const cell = from ?? { x: box.width / 2, y: box.height / 2, rp: 100 };
    const x = box.left + cell.x;
    const y = box.top + cell.y;
    const whole = Math.hypot(window.innerWidth, window.innerHeight) * 1.25;
    const cut = (radius: number) =>
      `polygon(${HEXAGON.map(([a, b]) => `${x + a * radius}px ${y + b * radius}px`).join()})`;
    const root = document.documentElement;
    const over = '::view-transition-new(root)';
    root.dataset.hiveTravel = '';
    const transition = document.startViewTransition(jump);
    transition.ready
      .then(() => {
        root.animate(
          {
            clipPath: [cut(cell.rp * 0.96), cut(cell.rp * 1.12), cut(whole)],
            offset: [0, 0.22, 1],
            easing: ['cubic-bezier(.3,0,.3,1)', 'cubic-bezier(.6,0,.2,1)', 'linear']
          },
          { duration: TRAVEL_MS, fill: 'both', pseudoElement: over }
        );
        root.animate({ opacity: [0, 1] }, { duration: 210, fill: 'both', pseudoElement: over });
        root.animate(
          { filter: ['brightness(1)', 'brightness(.25)'] },
          { duration: 700, fill: 'both', pseudoElement: '::view-transition-old(root)' }
        );
      })
      .catch(() => undefined);
    const done = () => {
      delete root.dataset.hiveTravel;
    };
    transition.finished.then(done, done);
  };

  const resize = () => {
    measureSelf();
    scene?.measure();
    scroll();
  };
  const front = () => {
    sign();
    last = active;
    wake();
  };
  const watcher =
    typeof IntersectionObserver === 'undefined'
      ? null
      : new IntersectionObserver(entries => {
          seen = entries.at(-1)?.isIntersecting ?? true;
          front();
        });
  watcher?.observe(stage);
  window.addEventListener('scroll', scroll, { passive: true });
  window.addEventListener('resize', resize);
  for (const name of SIGNS) window.addEventListener(name, sign, { passive: true });
  document.addEventListener('visibilitychange', front);
  last = performance.now();
  measureSelf();
  scroll();

  return {
    wake,
    setScene(next) {
      scene?.dispose();
      hideWall();
      scene = next;
      scene?.filter(filter);
      scene?.measure();
      wake();
    },
    filter(kind) {
      filter = kind;
      scene?.filter(kind);
      wake();
    },
    arrived() {
      if (tools() !== known) {
        if (known === null) scene?.forget();
        tellShows();
      }
      if (going) {
        // Whoever has scrolled on meanwhile is not brought back.
        const stayed = Math.abs(window.scrollY - goingFrom) < screen / 2;
        if (!stayed || goTo(going)) going = null;
      }
      space()?.scroll();
      wake();
    },
    measure: resize,
    travel,
    destroy() {
      gone = true;
      cancelAnimationFrame(frame);
      watcher?.disconnect();
      window.removeEventListener('scroll', scroll);
      window.removeEventListener('resize', resize);
      for (const name of SIGNS) window.removeEventListener(name, sign);
      document.removeEventListener('visibilitychange', front);
      hideWall();
      scene?.dispose();
      scene = null;
    }
  };
}
