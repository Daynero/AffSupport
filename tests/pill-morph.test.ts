// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { morphPills, rememberPills } from '../apps/web/src/lib/pill-morph';

interface Run {
  node: HTMLElement;
  frames: Keyframe[];
  progress: number;
  cancelled: boolean;
  finish: () => void;
}
let runs: Run[] = [];
let calm = false;
/** Where every element stands: jsdom lays nothing out. */
const places = new Map<Element, [left: number, width: number]>();

const live = () => runs.filter(run => !run.cancelled);
const of = (node: Element) => live().filter(run => run.node === node);

beforeEach(() => {
  runs = [];
  calm = false;
  places.clear();
  const rect = function (this: Element) {
    const [left, width] = places.get(this) ?? [0, 0];
    return new DOMRect(left, 0, width, 20);
  };
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(rect);
  vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
    return (places.has(this) ? [{}] : []) as unknown as DOMRectList;
  });
  vi.stubGlobal('matchMedia', () => ({ matches: calm }));
  Element.prototype.animate = function (this: HTMLElement, frames) {
    let finish = () => {};
    const finished = new Promise<void>(resolve => (finish = resolve));
    const run: Run = {
      node: this,
      frames: frames as Keyframe[],
      progress: 0,
      cancelled: false,
      finish
    };
    runs.push(run);
    return {
      finished,
      cancel: () => (run.cancelled = true),
      effect: { getComputedTiming: () => ({ progress: run.progress }) }
    } as unknown as Animation;
  };
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(Element.prototype, 'animate');
  document.body.innerHTML = '';
});

/** One pill of the row: its place and its parts, each `[key, left, width]`. */
function say(pill: HTMLElement, left: number, width: number, parts: [string, number, number][]) {
  places.set(pill, [left, width]);
  const words = pill.querySelector('p')!;
  words.innerHTML = '';
  for (const [key, at, wide] of parts) {
    const part = document.createElement('span');
    part.dataset.piece = key;
    part.textContent = key;
    places.set(part, [at, wide]);
    words.append(part);
  }
}
function row(count: number) {
  const bar = document.createElement('div');
  bar.innerHTML = '<div data-pill><i data-pill-plate></i><p></p></div>'.repeat(count);
  document.body.append(bar);
  return { bar, pills: [...bar.querySelectorAll<HTMLElement>('[data-pill]')] };
}
const plate = (pill: HTMLElement) => pill.querySelector<HTMLElement>('[data-pill-plate]')!;
const part = (pill: HTMLElement, key: string) =>
  pill.querySelector<HTMLElement>(`p [data-piece="${key}"]`)!;

/** «Soty 5» → «Update 5»: the second pill grows to the left and pushes the first one. */
function update(bar: HTMLElement, [first, second]: HTMLElement[]) {
  say(first!, 0, 50, [['cells', 10, 30]]);
  say(second!, 100, 60, [
    ['mark:dot', 105, 10],
    ['Soty', 120, 20],
    ['5', 145, 10]
  ]);
  rememberPills(bar);
  say(first!, -40, 50, [['cells', -30, 30]]);
  say(second!, 60, 100, [
    ['mark:download', 65, 10],
    ['Update', 80, 60],
    ['5', 145, 10]
  ]);
  morphPills(bar);
}

describe('a pill that says something else', () => {
  it('opens from the old outline to the new one and slides its neighbour', () => {
    const { bar, pills } = row(2);
    update(bar, pills);
    const [outline] = of(pills[1]!);
    expect(outline!.frames[0]!.clipPath).toContain('inset(0 0px 0 40px');
    expect(outline!.frames[1]!.clipPath).toContain('inset(0 0px 0 0px');
    expect(of(pills[0]!)[0]!.frames).toEqual([{ translate: '40px 0' }, { translate: '0 0' }]);
  });

  it('leaves a shared part alone, and shows a new word only once there is room', () => {
    const { bar, pills } = row(2);
    update(bar, pills);
    expect(of(part(pills[1]!, '5'))).toEqual([]);
    const [word] = of(part(pills[1]!, 'Update'));
    expect(word!.frames.map(frame => frame.opacity)).toEqual([0, 0, 1]);
    expect(word!.frames[1]!.offset).toBeGreaterThan(0);
  });

  it('fades out what left on the plate, then clears everything away', async () => {
    const { bar, pills } = row(2);
    update(bar, pills);
    const ghosts = [...plate(pills[1]!).querySelectorAll<HTMLElement>('[data-piece]')];
    expect(ghosts.map(ghost => ghost.dataset.piece)).toEqual(['mark:dot', 'Soty']);
    // The old mark goes where the new one goes: 105 → 65.
    expect(of(ghosts[0]!).at(-1)!.frames[1]!.translate).toBe('-40px 0');
    live().forEach(run => run.finish());
    await vi.waitFor(() => expect(plate(pills[1]!).children).toHaveLength(0));
    expect(plate(pills[1]!).getAttribute('style') ?? '').toBe('');
    expect(live()).toEqual([]);
  });

  it('starts from what is seen when it is interrupted', () => {
    const { bar, pills } = row(2);
    update(bar, pills);
    of(pills[1]!)[0]!.progress = 0.5;
    rememberPills(bar);
    say(pills[1]!, 100, 60, [
      ['mark:dot', 105, 10],
      ['Soty', 120, 20],
      ['5', 145, 10]
    ]);
    morphPills(bar);
    // Halfway from 100 to 60 the outline stood at 80; the pill now begins at 100.
    expect(of(pills[1]!)[0]!.frames[0]!.clipPath).toContain('inset(0 0px 0 -20px');
    // «Soty» was still fading out: it comes back, and no second one is left behind.
    const ghosts = [...plate(pills[1]!).querySelectorAll<HTMLElement>('[data-piece]')];
    expect(ghosts.map(ghost => ghost.dataset.piece)).toEqual(['mark:download', 'Update']);
  });

  it('only fades when less motion is asked for', () => {
    calm = true;
    const { bar, pills } = row(2);
    update(bar, pills);
    expect(of(pills[0]!)).toEqual([]);
    expect(of(pills[1]!)).toEqual([]);
    const moves = live().flatMap(run => run.frames.map(frame => frame.translate ?? '0 0'));
    expect(new Set(moves.map(move => String(move).replaceAll('px', '')))).toEqual(new Set(['0 0']));
  });

  it('does nothing without a look at what was there', () => {
    const { bar, pills } = row(1);
    say(pills[0]!, 0, 10, [['a', 0, 5]]);
    morphPills(bar);
    expect(runs).toEqual([]);
  });
});
