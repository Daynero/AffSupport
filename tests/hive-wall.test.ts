// @vitest-environment jsdom
import { existsSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HIVE_CAPS, type HiveCap } from '../apps/web/src/hive/caps';
import { visibleCaps } from '../apps/web/src/hive/gates';
import { createProjection, newCamera } from '../apps/web/src/hive/wall/camera';
import { createWall } from '../apps/web/src/hive/wall/create-wall';
import {
  STEP_CHANGES_PER_FRAME,
  createLabelFitter,
  createStepBudget,
  fontStep
} from '../apps/web/src/hive/wall/label-type';
import { createLabels } from '../apps/web/src/hive/wall/labels';
import { buildLayout, capAtCell, cellAtPoint, cellCenter } from '../apps/web/src/hive/wall/layout';
import { SCENES, quietScene } from '../apps/web/src/hive/wall/scenes';
import {
  STILLS_OF,
  STILL_NAMES,
  loadStills,
  stillsSettled
} from '../apps/web/src/hive/wall/stills';
import type { WallOptions } from '../apps/web/src/hive/wall/types';

const BOOLS = [false, true];
const GATE_SETS = BOOLS.flatMap(studio =>
  BOOLS.flatMap(landingEditor =>
    BOOLS.flatMap(endVideo => BOOLS.map(pilot => ({ studio, landingEditor, endVideo, pilot })))
  )
);

/** Lets the frames of the pictures «load» in jsdom, which fetches nothing. */
let requested: string[] = [];
beforeEach(() => {
  requested = [];
  Object.defineProperty(HTMLImageElement.prototype, 'decode', {
    configurable: true,
    value(this: HTMLImageElement) {
      requested.push(new URL(this.src).pathname);
      return Promise.resolve();
    }
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe('the layout of the wall', () => {
  it.each(GATE_SETS)('shows every feature once in a block with %o', gates => {
    const caps = visibleCaps(gates);
    const cells = buildLayout(caps).flat();
    const shown = cells.filter((cap): cap is HiveCap => cap !== null);
    expect(shown.map(cap => cap.id).sort()).toEqual(caps.map(cap => cap.id).sort());
    expect(cells.length - shown.length).toBeLessThanOrEqual(4);
    expect(new Set(buildLayout(caps).map(row => row.length)).size).toBe(1);
  });

  it('keeps the hand-made order when nothing is hidden', () => {
    const layout = buildLayout(HIVE_CAPS);
    expect(layout).toHaveLength(5);
    expect(layout[0].map(cap => cap?.id)).toEqual([
      'search',
      'accounts',
      'tasks',
      'power',
      'members',
      'tags',
      'widget',
      'cover'
    ]);
    expect(layout[1][7]).toBeNull();
  });

  it.each([1, 5, 14, 23])('stays whole with only %i features', count => {
    const layout = buildLayout(HIVE_CAPS.slice(0, count));
    const shown = layout.flat().filter(Boolean);
    expect(shown).toHaveLength(count);
    expect(layout.flat().length - count).toBeLessThanOrEqual(4);
  });

  it('never puts a feature next to itself', () => {
    for (const gates of GATE_SETS) {
      const layout = buildLayout(visibleCaps(gates));
      for (let row = -12; row <= 12; row++) {
        for (let col = -12; col <= 12; col++) {
          const cap = capAtCell(layout, col, row);
          if (!cap) continue;
          const odd = Math.abs(row % 2);
          const around = [
            [col + 1, row],
            [col + odd, row + 1],
            [col + odd - 1, row + 1]
          ];
          for (const [c, r] of around) expect(capAtCell(layout, c, r)?.id).not.toBe(cap.id);
        }
      }
    }
  });

  it('finds the cell under a point', () => {
    for (const [col, row] of [
      [0, 0],
      [3, -2],
      [-4, 5],
      [7, 1]
    ]) {
      const [u, v] = cellCenter(col, row);
      expect(cellAtPoint(u + 0.3, v - 0.4)).toEqual([col, row]);
    }
  });
});

describe('the camera', () => {
  it('finds the point of the wall it has drawn', () => {
    const cam = Object.assign(newCamera(), { u: 2, v: -1, yaw: 0.5, pitch: -0.2, roll: 0.1 });
    const projection = createProjection(cam);
    projection.width = 1440;
    projection.height = 900;
    projection.update();
    const [x, y] = projection.project(2.6, -0.4, 0.1);
    const [u, v] = projection.pick(((x + 1) / 2) * 1440, ((1 - y) / 2) * 900, 0.1);
    expect(u).toBeCloseTo(2.6, 4);
    expect(v).toBeCloseTo(-0.4, 4);
  });
});

describe('the names on the cells', () => {
  /** Half an em per letter, and the letter spacing of a label. */
  const fitter = createLabelFitter(text => text.length * 0.5);
  const em = (letters: number) => letters * (0.5 - 0.018);

  it('knows the narrowest width for every number of lines', () => {
    const limits = fitter.thresholds('Текст із відео');
    expect(limits).toHaveLength(3);
    expect(limits[0]).toBeCloseTo(em(14));
    expect(limits[1]).toBeCloseTo(em(8));
    expect(limits[2]).toBeCloseTo(em(5));
  });

  it('may break a word after its hyphen', () => {
    expect(fitter.thresholds('Drag-and-drop').at(-1)).toBeCloseTo(em(5));
  });

  it('writes a width that keeps its distance from the thresholds', () => {
    const [one, two] = fitter.thresholds('Текст із відео');
    expect(fitter.wrap('Текст із відео', one + 3)).toEqual([1, one + 3]);
    expect(fitter.wrap('Текст із відео', one + 0.01)).toEqual([1, one + 0.25]);
    expect(fitter.wrap('Текст із відео', one - 0.01)).toEqual([2, one - 0.25]);
    expect(fitter.wrap('Текст із відео', two)).toEqual([2, two + 0.25]);
  });

  it('leaves the width alone when the longest word does not fit', () => {
    expect(fitter.wrap('Транскрипція', 2)).toEqual([-2, 2]);
  });

  it('takes the first font step that is not noticeably smaller', () => {
    expect([12.5, 13.3, 13.4, 18.3, 22, 30.3, 38].map(fontStep)).toEqual([
      13, 13, 14, 18, 25, 30, 40
    ]);
  });

  it('changes at most three font steps in one frame', () => {
    const choose = createStepBudget();
    const chosen = Array.from({ length: 6 }, () => choose(18, 19));
    expect(chosen.filter(step => step === 21)).toHaveLength(STEP_CHANGES_PER_FRAME);
    expect(chosen.slice(STEP_CHANGES_PER_FRAME)).toEqual([18, 18, 18]);
    expect(createStepBudget()(18, 19)).toBe(21);
  });

  it('does not keep a new or a badly stretched label waiting', () => {
    const choose = createStepBudget();
    for (let i = 0; i < 5; i++) choose(18, 19);
    expect(choose(0, 19)).toBe(21);
    expect(choose(18, 20)).toBe(21);
    expect(choose(30, 17)).toBe(18);
  });

  it('keeps labels in a pool and writes the DOM only on a change', () => {
    const root = document.createElement('div');
    const labels = createLabels(root, cap => (cap.open ? 'open' : 'space'));
    const [first, second] = [HIVE_CAPS[0], HIVE_CAPS[HIVE_CAPS.length - 1]];
    labels.take('0_0', first, 'en').setStep(18);
    labels.endFrame();
    const element = root.firstElementChild as HTMLElement;
    expect(element.querySelector('b')?.textContent).toBe(first.en);
    expect(element.dataset.kind).toBe('open');

    const same = labels.take('0_0', first, 'en');
    const write = vi.spyOn(element.style, 'fontSize', 'set');
    same.setStep(18);
    expect(write).not.toHaveBeenCalled();
    labels.endFrame();

    labels.endFrame();
    expect(element.style.opacity).toBe('0');
    expect(labels.take('5_5', second, 'uk').step).toBe(0);
    expect(root.childElementCount).toBe(1);
    expect(element.querySelector('b')?.textContent).toBe(second.uk);
    expect(element.dataset.kind).toBe('space');
  });
});

describe('the pictures of the cells', () => {
  /** A 2D context that only notes which frames it was given. */
  const recorder = (drawn: Set<string>) =>
    new Proxy({} as CanvasRenderingContext2D, {
      get(target, key) {
        if (key === 'measureText') return (text: string) => ({ width: text.length * 0.05 });
        if (key === 'createLinearGradient' || key === 'createRadialGradient') {
          return () => ({ addColorStop: () => undefined });
        }
        if (key === 'drawImage') {
          return (image: HTMLImageElement) =>
            drawn.add(image.src.replace(/^.*\/(\w+)\.webp$/, '$1'));
        }
        return Reflect.get(target, key) ?? (() => undefined);
      }
    });

  it('draw exactly the frames they ask for, in both languages', async () => {
    loadStills(HIVE_CAPS);
    await vi.waitFor(() => expect(HIVE_CAPS.every(cap => stillsSettled(cap.id))).toBe(true));
    for (const { id } of HIVE_CAPS) {
      const drawn = new Set<string>();
      const context = recorder(drawn);
      for (let t = 0; t <= 1; t += 0.02) {
        SCENES[id](t, context, context, 'uk');
        SCENES[id](t, context, context, 'en');
      }
      expect([...drawn].sort(), id).toEqual([...(STILLS_OF[id] ?? [])].sort());
    }
    expect(() => quietScene(0, recorder(new Set()), recorder(new Set()), 'uk')).not.toThrow();
  });

  it('do not hold the wall back when one neither comes nor fails', async () => {
    vi.useFakeTimers();
    try {
      vi.resetModules();
      const fresh = await import('../apps/web/src/hive/wall/stills');
      Object.defineProperty(HTMLImageElement.prototype, 'decode', {
        configurable: true,
        value: () => new Promise(() => {})
      });
      fresh.loadStills(HIVE_CAPS.filter(cap => cap.id === 'compress'));
      vi.advanceTimersByTime(3_999);
      expect(fresh.stillsSettled('compress')).toBe(false);
      vi.advanceTimersByTime(1);
      expect(fresh.stillsSettled('compress')).toBe(true);
      expect(fresh.stillImage('dune')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('paint a late one into its resting cells, once, with one upload in a frame', async () => {
    vi.useFakeTimers();
    try {
      vi.resetModules();
      const fresh = await import('../apps/web/src/hive/wall/stills');
      const { createTextures } = await import('../apps/web/src/hive/wall/textures');
      const drawn = new Set<string>();
      vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
        this: HTMLCanvasElement
      ) {
        const context = recorder(drawn);
        Object.defineProperty(context, 'canvas', { value: this, configurable: true });
        return context as never;
      } as never);
      const arrive = new Map<string, () => void>();
      Object.defineProperty(HTMLImageElement.prototype, 'decode', {
        configurable: true,
        value(this: HTMLImageElement) {
          const name = this.src.replace(/^.*\/(\w+)\.webp$/, '$1');
          return new Promise<void>(resolve => arrive.set(name, resolve));
        }
      });
      let planes = 0;
      const gl = new Proxy({} as WebGL2RenderingContext, {
        get: (_, key) => (key === 'texImage2D' ? () => void planes++ : () => ({}))
      });
      const textures = createTextures(gl, {
        lang: () => 'uk',
        small: false,
        everyFrameComplete: false
      });
      planes = 0;
      /** One frame with `transcribe` at rest and `compress` at `phase` or at rest; its uploads. */
      const frame = (phase: number | null = null) => {
        const before = planes;
        textures.beginFrame(performance.now(), 0.016, 1);
        textures.want('compress', 100);
        textures.want('transcribe', 100);
        textures.plan(phase !== null);
        textures.get('compress', phase);
        textures.get('transcribe', null);
        textures.endFrame();
        return (planes - before) / 2;
      };
      const frames = (count: number, phase?: (i: number) => number) =>
        Array.from({ length: count }, (_, i) => frame(phase?.(i) ?? null));
      const total = (uploads: number[]) => uploads.reduce((sum, n) => sum + n, 0);

      fresh.loadStills(HIVE_CAPS.filter(cap => ['compress', 'transcribe'].includes(cap.id)));
      vi.advanceTimersByTime(4_000);
      frames(10);
      expect(textures.pending).toBe(0);
      expect(drawn.size).toBe(0);

      arrive.get('dune')!();
      await Promise.resolve();
      expect(total(frames(100))).toBe(1);
      expect([...drawn]).toEqual(['dune']);

      // Beside a picture at play the late one takes a frame that one gives up.
      arrive.get('voice')!();
      await Promise.resolve();
      const playing = frames(20, i => 0.3 + i * 0.02);
      expect(Math.max(...playing)).toBe(1);
      expect(drawn.has('voice')).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('has a file for every frame', () => {
    const missing = STILL_NAMES.filter(
      name => !existsSync(`apps/web/public/home/stills/${name}.webp`)
    );
    expect(missing).toEqual([]);
  });
});

describe('a browser with no wall', () => {
  const options = (extra: Partial<WallOptions> = {}): WallOptions => ({
    caps: HIVE_CAPS,
    lang: () => 'uk',
    kind: () => '',
    labelMask: () => 1,
    ...extra
  });
  const place = () => {
    const canvas = document.createElement('canvas');
    const labels = document.createElement('div');
    document.body.append(canvas, labels);
    return { canvas, labels };
  };

  it('gets nothing, and no error, without WebGL2', () => {
    const { canvas, labels } = place();
    const asked = vi.spyOn(canvas, 'getContext').mockReturnValue(null);
    const onFail = vi.fn();
    expect(createWall(canvas, labels, options({ onFail }))).toBeNull();
    // A browser that would draw it without a graphics card says no as well.
    expect(asked).toHaveBeenCalledWith(
      'webgl2',
      expect.objectContaining({ failIfMajorPerformanceCaveat: true })
    );
    expect(onFail).not.toHaveBeenCalled();
    expect(labels.childElementCount).toBe(0);
    expect(requested).toEqual([]);
  });

  it('gets nothing, and no error, when asking for WebGL2 throws', () => {
    const { canvas, labels } = place();
    vi.spyOn(canvas, 'getContext').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(createWall(canvas, labels, options())).toBeNull();
  });

  /** A WebGL2 context whose shaders never link; `parallel` decides when that is found out. */
  const brokenContext = (canvas: HTMLCanvasElement, parallel: boolean, loseContext = () => {}) =>
    new Proxy({} as WebGL2RenderingContext, {
      get(_, key) {
        if (key === 'canvas') return canvas;
        if (key === 'isContextLost') return () => false;
        if (key === 'getExtension') {
          return (name: string) => {
            if (name === 'WEBGL_lose_context') return { loseContext };
            return parallel ? { COMPLETION_STATUS_KHR: 'done' } : null;
          };
        }
        if (key === 'getProgramParameter') return (_: unknown, what: unknown) => what === 'done';
        if (key === 'getProgramInfoLog') return () => 'no link';
        if (String(key).startsWith('create')) return () => ({});
        return String(key) === String(key).toUpperCase() ? key : () => undefined;
      }
    });

  it('gets nothing when the shaders fail at once', () => {
    const { canvas, labels } = place();
    vi.spyOn(canvas, 'getContext').mockReturnValue(brokenContext(canvas, false) as never);
    expect(createWall(canvas, labels, options())).toBeNull();
  });

  it('is told once when the shaders fail later', () => {
    const { canvas, labels } = place();
    vi.spyOn(canvas, 'getContext').mockReturnValue(brokenContext(canvas, true) as never);
    const onFail = vi.fn();
    const wall = createWall(canvas, labels, options({ onFail }));
    const rest = () => ({ live: 0, hover: 0, lift: 0, dim: 0, t: null });
    wall?.draw(0, 0.016, rest);
    wall?.draw(0.016, 0.016, rest);
    expect(wall?.dead).toBe(true);
    expect(wall?.pending).toBe(1);
    expect(onFail).toHaveBeenCalledTimes(1);
    expect(String(onFail.mock.calls[0][0])).toContain('no link');
  });

  it('is told once when the context is lost', () => {
    const { canvas, labels } = place();
    vi.spyOn(canvas, 'getContext').mockReturnValue(brokenContext(canvas, true) as never);
    const onFail = vi.fn();
    const wall = createWall(canvas, labels, options({ onFail }));
    canvas.dispatchEvent(new Event('webglcontextlost'));
    canvas.dispatchEvent(new Event('webglcontextlost'));
    expect(wall?.dead).toBe(true);
    expect(onFail).toHaveBeenCalledTimes(1);
  });

  it('gives its context back when disposed of, and is not told about that loss', () => {
    const { canvas, labels } = place();
    // A browser says the context is lost when asked to lose it.
    const loseContext = vi.fn(() => void canvas.dispatchEvent(new Event('webglcontextlost')));
    vi.spyOn(canvas, 'getContext').mockReturnValue(
      brokenContext(canvas, true, loseContext) as never
    );
    const onFail = vi.fn();
    const wall = createWall(canvas, labels, options({ onFail }));
    expect(loseContext).not.toHaveBeenCalled();
    wall?.dispose();
    expect(loseContext).toHaveBeenCalledTimes(1);
    expect(onFail).not.toHaveBeenCalled();
  });
});
