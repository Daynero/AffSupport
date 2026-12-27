import { memo, type ComponentType } from 'react';
import type { Language } from '../../i18n';
import type { Scene, SceneProps } from '../../start/LiveScene';
import { STUDIO_PICS } from '../../start/studio-pics';
import { NEWS_PICS } from './news-pics';

/** The canvas a scene is drawn on; the stage scales it whole, so nothing inside reflows. */
const WIDE = 1040;
const PHONE = 358;
/** Below this stage width the phone canvas is used. */
export const NEWS_PHONE_WIDTH = 460;

const EASE = {
  io: (p: number) => (p < 0.5 ? 4 * p * p * p : 1 - (-2 * p + 2) ** 3 / 2),
  out: (p: number) => 1 - (1 - p) ** 3,
  lin: (p: number) => p,
  back: (p: number) => 1 + 2.4 * (p - 1) ** 3 + 1.4 * (p - 1) ** 2
};

type Point = readonly [x: number, y: number];
interface Pose {
  x?: number;
  y?: number;
  s?: number;
  sx?: number;
  sy?: number;
  r?: number;
  o?: number;
}

/** What a scene's `draw` moves its named parts (`data-n`) with. Times are in milliseconds. */
export interface StageTools {
  /** Progress between two moments, eased, from 0 to 1. */
  seg(t: number, from: number, to: number, ease?: keyof typeof EASE): number;
  el(name: string): HTMLElement | null;
  set(name: string, pose: Pose): void;
  /** Where a part lies without its own motion: its middle, plus an offset. */
  at(name: string, dx?: number, dy?: number): Point;
  o(name: string, value: number): void;
  txt(name: string, value: string): void;
  on(name: string, value: boolean, className?: string): void;
  cursor(
    t: number,
    way: ReadonlyArray<readonly [at: number, x: number, y: number]>,
    presses?: readonly number[],
    from?: number,
    to?: number
  ): void;
  press(name: string, t: number, at: number): void;
}

function stageTools(root: HTMLElement): StageTools {
  const parts = new Map<string, HTMLElement | null>();
  const places = new Map<string, Point>();
  const { seg, el, set } = {
    seg: (t: number, from: number, to: number, ease: keyof typeof EASE = 'io') =>
      EASE[ease](Math.min(1, Math.max(0, (t - from) / (to - from)))),
    el(name: string) {
      if (!parts.has(name)) parts.set(name, root.querySelector<HTMLElement>(`[data-n="${name}"]`));
      return parts.get(name) ?? null;
    },
    set(name: string, { x = 0, y = 0, s = 1, sx = s, sy = s, r = 0, o }: Pose) {
      const part = el(name);
      if (!part) return;
      part.style.transform = `translate(${x.toFixed(2)}px,${y.toFixed(2)}px) rotate(${r.toFixed(2)}deg) scale(${sx.toFixed(4)},${sy.toFixed(4)})`;
      if (o !== undefined) part.style.opacity = o.toFixed(3);
    }
  };
  return {
    seg,
    el,
    set,
    at(name, dx = 0, dy = 0) {
      let place = places.get(name);
      if (!place) {
        let part = el(name);
        let x = (part?.offsetWidth ?? 0) / 2;
        let y = (part?.offsetHeight ?? 0) / 2;
        for (; part && part !== root; part = part.offsetParent as HTMLElement | null) {
          x += part.offsetLeft;
          y += part.offsetTop;
        }
        place = [x, y];
        places.set(name, place);
      }
      return [place[0] + dx, place[1] + dy];
    },
    o(name, value) {
      const part = el(name);
      if (part) part.style.opacity = value.toFixed(3);
    },
    txt(name, value) {
      const part = el(name);
      if (part && part.textContent !== value) part.textContent = value;
    },
    on(name, value, className = 'on') {
      el(name)?.classList.toggle(className, value);
    },
    cursor(t, way, presses = [], from = 0, to = Infinity) {
      let step = 0;
      while (step < way.length - 1 && t >= way[step + 1]![0]) step += 1;
      const a = way[step]!;
      const b = way[step + 1] ?? a;
      const p = b === a ? 1 : seg(t, a[0], b[0]);
      const down = presses.reduce((most, at) => Math.max(most, 1 - Math.abs(t - at) / 160), 0);
      set('cur', {
        x: a[1] + (b[1] - a[1]) * p,
        y: a[2] + (b[2] - a[2]) * p,
        s: 1 - 0.16 * down,
        o: seg(t, from, from + 250) * (to === Infinity ? 1 : 1 - seg(t, to, to + 300))
      });
    },
    press(name, t, at) {
      set(name, { s: 1 - 0.04 * Math.max(0, 1 - Math.abs(t - at) / 150) });
    }
  };
}

/**
 * One news scene: still markup with named parts, and `draw`, which puts every part where it is
 * at a moment. `draw` is a pure function of time, so any moment can be shown, held or repeated.
 * Parts that `txt` writes into are left empty in the markup.
 */
export interface NewsScene<Words> {
  /** The whole story, and its most telling moment, in milliseconds. */
  ms: number;
  still: number;
  words: Record<Language, Words>;
  View: ComponentType<{ phone: boolean; w: Words }>;
  draw(t: number, s: StageTools, phone: boolean, w: Words): void;
}

export type SceneFor = (language: Language) => Scene;

/** Makes a news scene playable by the one player of live scenes (start/LiveScene). */
export function newsScene<Words>(
  id: string,
  { ms, still, words, View, draw }: NewsScene<Words>
): SceneFor {
  const made = new Map<Language, Scene>();
  const Still = memo(View) as unknown as ComponentType<{ phone: boolean; w: Words }>;
  const make = (language: Language): Scene => {
    const w = words[language];
    const stages = new WeakMap<Element, StageTools>();
    function Canvas({ phone }: SceneProps) {
      return (
        <div className={`wn-canvas${phone ? ' is-tall' : ''}`} aria-hidden="true">
          <div key={String(phone)} className={`wn-in wn-${id}`}>
            <Still phone={phone} w={w} />
            <svg className="wn-cur" data-n="cur" viewBox="0 0 24 24">
              <path
                d="M4 2l15 11.5-6.8.9L9 21z"
                fill="#fff"
                stroke="#120f17"
                strokeWidth="1.5"
                strokeLinejoin="round"
              />
            </svg>
          </div>
        </div>
      );
    }
    return {
      length: ms / 1000,
      still: still / 1000,
      hold: 0,
      phoneWidth: NEWS_PHONE_WIDTH,
      marks: {},
      View: Canvas,
      after(pane, t) {
        const canvas = pane.firstElementChild as HTMLElement | null;
        const root = canvas?.firstElementChild as HTMLElement | null;
        if (!canvas || !root) return;
        const phone = canvas.classList.contains('is-tall');
        const width = pane.clientWidth;
        if (width) canvas.style.transform = `scale(${width / (phone ? PHONE : WIDE)})`;
        let tools = stages.get(root);
        if (!tools) stages.set(root, (tools = stageTools(root)));
        draw(t * 1000, tools, phone, w);
      }
    };
  };
  return language => {
    let scene = made.get(language);
    if (!scene) made.set(language, (scene = make(language)));
    return scene;
  };
}

/** The pictures drawn by the news alone; the rest are shared with the open page's scenes. */
const OWN = new Set(['man', 'manw', 'serum', 'bottle', 'phones']);
export type PicName =
  | 'man'
  | 'manw'
  | 'serum'
  | 'bottle'
  | 'phones'
  | 'host'
  | 'box'
  | 'lamp'
  | 'cup'
  | 'sunset'
  | 'watch'
  | 'bag';

export function Pic({ name, fit }: { name: PicName; fit?: 'cover' }) {
  return (
    <svg
      className="wn-pic"
      viewBox={fit ? '0 0 100 100' : undefined}
      preserveAspectRatio={fit ? 'xMidYMid slice' : undefined}
    >
      <use href={`#${OWN.has(name) ? 'wn' : 'st'}-p-${name}`} />
    </svg>
  );
}

/** The same picture side by side: a strip of a clip's frames. */
export const Pics = ({ name, count }: { name: PicName; count: number }) =>
  Array.from({ length: count }, (_, index) => <Pic key={index} name={name} />);

/**
 * Symbols behind `Pic`. They stand in the body and stay: the picture of a closing dialog
 * (`takeExitCopy`) drops every id of its own, and would lose them mid-way.
 */
export function standPictures() {
  if (document.querySelector('.wn-defs')) return;
  const defs = document.createElement('div');
  defs.className = 'wn-defs';
  defs.setAttribute('aria-hidden', 'true');
  defs.innerHTML = STUDIO_PICS + NEWS_PICS;
  document.body.append(defs);
}
