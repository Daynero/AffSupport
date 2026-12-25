import { ease, fade, lin, mix, move, seg } from './motion';

/** The panel's corner while it opens; `--radius-hive-panel` takes over once it is open. */
const CORNER = 28;
/** The seed picture's own width, which its scale is counted from. */
const SEED = 400;

/** A hexagon standing on its point, as directions from its centre. */
const HEX = Array.from({ length: 6 }, (_, index) => {
  const angle = (index * Math.PI) / 3;
  return [Math.sin(angle), -Math.cos(angle)] as const;
});

/**
 * The outline between a hexagon of radius `radius` (q = 0) and a `width`×`height` panel with
 * round corners (q = 1): always the same number of points, so it flows.
 */
export function morph(width: number, height: number, radius: number, q: number, corner = CORNER) {
  const points: Array<[number, number]> = [];
  const add = (vertex: number, x: number, y: number) => {
    const [dx, dy] = HEX[vertex]!;
    points.push([mix(width / 2 + dx * radius, x, q), mix(height / 2 + dy * radius, y, q)]);
  };
  const arc = (vertex: number, x: number, y: number, from: number) => {
    for (let step = 0; step <= 5; step++) {
      const angle = from + ((step / 5) * Math.PI) / 2;
      add(vertex, x + Math.cos(angle) * corner, y + Math.sin(angle) * corner);
    }
  };
  const quarter = Math.PI / 2;
  add(0, width / 2, 0);
  arc(1, width - corner, corner, -quarter);
  arc(2, width - corner, height - corner, 0);
  add(3, width / 2, height);
  arc(4, corner, height - corner, quarter);
  arc(5, corner, corner, quarter * 2);
  return points;
}

export type Opener = {
  /** Reads the panel's size. Call it before any write of the same frame. */
  size(): void;
  /**
   * How far the panel is open, 0…1, out of a hexagon of `radius` pixels standing `dx`, `dy`
   * away from the panel's centre.
   */
  set(q: number, radius?: number, dx?: number, dy?: number): void;
};

/** Opens one panel: its cut, the light rim, and the cell's picture that melts into the content. */
export function createOpener(panel: HTMLElement): Opener {
  const frame = panel.parentElement!;
  const seed = panel.querySelector<HTMLElement>('.hs-seed')!;
  const body = panel.querySelector<HTMLElement>('.hs-body')!;
  const glow = frame.querySelector<HTMLElement>('.hs-glow')!;
  const rim = frame.querySelector<SVGSVGElement>('.hs-rim')!;
  const line = rim.querySelector('path')!;
  let last = '';
  let width = 0;
  let height = 0;
  let moving = false;

  return {
    size() {
      width = panel.offsetWidth;
      height = panel.offsetHeight;
      last = '';
    },
    set(q, radius = 170, dx = 0, dy = 0) {
      const key = [q, radius, dx, dy].map(value => value.toFixed(3)).join();
      if (key === last || !width) return;
      last = key;
      const full = q >= 0.999;
      const k = ease(q);

      // Layers of their own only while the panel opens: a frame then moves ready pictures instead
      // of painting the content again.
      const hot = !full && q > 0.001;
      if (hot !== moving) {
        moving = hot;
        panel.style.willChange = rim.style.willChange = hot ? 'transform' : '';
        body.style.willChange = seed.style.willChange = hot ? 'transform, opacity' : '';
        glow.style.willChange = hot ? 'opacity' : '';
      }

      if (full) {
        panel.style.clipPath = panel.style.transform = '';
        rim.style.display = 'none';
      } else {
        const points = morph(width, height, radius, k).map(
          ([x, y]) => [x.toFixed(1), y.toFixed(1)] as const
        );
        const shift = `translate(${(dx * (1 - k)).toFixed(1)}px, ${(dy * (1 - k)).toFixed(1)}px)`;
        panel.style.clipPath = `polygon(${points.map(([x, y]) => `${x}px ${y}px`).join()})`;
        panel.style.transform = rim.style.transform = shift;
        rim.style.display = 'block';
        rim.style.opacity = (1 - lin(0.8, 1, q)).toFixed(3);
        line.setAttribute('d', `M${points.map(point => point.join(' ')).join('L')}Z`);
      }

      const side = mix(radius * 2.1, Math.max(width, height) * 1.02, k);
      fade(seed, 1 - seg(0.22, 0.66, q));
      move(seed, `translate(-50%, -50%) scale(${(side / SEED).toFixed(4)})`);
      fade(body, seg(0.3, 0.74, q));
      const fit = Math.min(
        mix(radius * 1.62, width, k) / width,
        mix(radius * 1.62, height, k) / height
      );
      move(body, full ? 'none' : `scale(${fit.toFixed(4)})`);
      fade(glow, seg(0.2, 1, q));
    }
  };
}
