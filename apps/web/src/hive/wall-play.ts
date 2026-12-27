import type { HiveCapId } from './caps';
import { clamp, ease, mix } from './show/motion';
import type { WallActor, WallCell } from './wall/types';

/** One picture's story, in seconds, and how long its cell glows before the story starts. */
const LOOP = 5.4;
const HOLD = 0.75;
/** A story the pointer started begins sooner, and only after a moment of standing still. */
const HOVER_HOLD = 0.2;
const HOVER_AFTER = 0.14;
/** How many of the last pictures are not shown again. */
const REMEMBER = 12;

/** The pictures that say the most stand first in line. */
const STRONG: readonly HiveCapId[] = [
  'launches',
  'inserts',
  'compress',
  'landedit',
  'transcribe',
  'translate',
  'storage',
  'ranks',
  'catalog'
];

export type WallFilter = 'open' | 'space' | null;

/** What the scene knows in a frame. */
export interface PlayState {
  time: number;
  /** How far the wall has turned to face the reader, 0…1. */
  approach: number;
  hover: string | null;
  hoverSince: number;
  filter: WallFilter;
}

interface Play {
  readonly id: HiveCapId;
  readonly start: number;
  readonly auto: boolean;
  x: number;
  y: number;
  seen: number;
}

export interface WallPlay {
  readonly actor: WallActor;
  /** Starts the next picture when the last one is over. */
  direct(cells: readonly WallCell[], size: readonly [number, number]): void;
  /** Forgets the stories whose cells left the screen in this frame. */
  endFrame(): void;
}

/** One cell at a time comes alive by itself, one more under the pointer; the rest are calm. */
export function createPlay(options: {
  state: PlayState;
  rest: number;
  small: boolean;
  /** How free of the page's own words a cell is, 0…1. */
  mask: (cell: WallCell) => number;
}): WallPlay {
  const { state, rest, small, mask } = options;
  const plays = new Map<string, Play>();
  const recent: HiveCapId[] = [];
  let nextAt = 0;

  const score = (cell: WallCell) => {
    const place = STRONG.indexOf(cell.cap!.id);
    return cell.radius + (place < 0 ? 0 : 90 - place * 5);
  };

  return {
    actor(cell) {
      const { time, hover, filter, approach } = state;
      const hovered = hover === cell.key && !!cell.cap && time - state.hoverSince > HOVER_AFTER;
      let play = plays.get(cell.key);
      if (hovered && !play && cell.cap) {
        play = { id: cell.cap.id, start: time, auto: false, x: cell.x, y: cell.y, seen: time };
        plays.set(cell.key, play);
      }
      let live = 0;
      let phase: number | null = null;
      if (play) {
        play.x = cell.x;
        play.y = cell.y;
        play.seen = time;
        const past = Math.max(0, time - play.start - (play.auto ? HOLD : HOVER_HOLD)) / LOOP;
        if (past >= 1 && !hovered) plays.delete(cell.key);
        else {
          phase = (rest + past) % 1;
          live = hovered ? 1 : play.auto && !hover ? clamp((1 - past) * 9) : 0;
        }
      }
      const chosen = !!filter && !!cell.cap && cell.cap.open === (filter === 'open');
      if (chosen) live = Math.max(live, 0.72);
      if (hovered) live = 1;
      return {
        live,
        hover: hovered ? 1 : 0,
        lift: filter ? live * 0.16 : live * mix(0.5, 0.12, ease(approach)),
        dim: filter && !chosen ? 0.82 : 1 - mask(cell),
        t: phase
      };
    },
    direct(cells, [width, height]) {
      const { time } = state;
      if (state.filter || state.hover || state.approach > 0.9 || time < nextAt) return;
      const going = [...plays.values()];
      if (going.some(play => play.auto)) return;
      const ready = cells.filter(
        cell =>
          cell.cap &&
          cell.radius > (small ? 62 : 84) &&
          cell.x > cell.radius * 0.75 &&
          cell.x < width - cell.radius * 0.75 &&
          cell.y > 90 + cell.radius * 0.4 &&
          cell.y < height - cell.radius * 0.75 &&
          mask(cell) > 0.85 &&
          !recent.includes(cell.cap.id) &&
          !going.some(
            play =>
              play.id === cell.cap!.id ||
              Math.hypot(play.x - cell.x, play.y - cell.y) < cell.radius * 2.6
          )
      );
      if (!ready.length) {
        recent.shift();
        nextAt = time + 0.3;
        return;
      }
      const cell = ready.reduce((best, other) => (score(other) > score(best) ? other : best));
      const { id } = cell.cap!;
      plays.set(cell.key, { id, start: time, auto: true, x: cell.x, y: cell.y, seen: time });
      recent.push(id);
      if (recent.length > REMEMBER) recent.shift();
      nextAt = time + LOOP + HOLD - 0.2;
    },
    endFrame() {
      for (const [key, play] of plays) if (play.seen !== state.time) plays.delete(key);
    }
  };
}
