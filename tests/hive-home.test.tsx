// @vitest-environment jsdom
import { existsSync } from 'node:fs';
import React, { act } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HiveGate } from '../apps/web/src/hive/caps';
import { HIVE_CAPS } from '../apps/web/src/hive/caps';
import { HOME_TOOLS, destinationOf, homeSections } from '../apps/web/src/hive/destinations';
import { countCaps, readGates, visibleCaps, type HiveGates } from '../apps/web/src/hive/gates';
import { homeWords } from '../apps/web/src/hive/home-words';
import { SPACE_SHOWS, TOOL_SHOWS } from '../apps/web/src/hive/show/stories';
import type { SceneOptions } from '../apps/web/src/hive/wall-scene';
import PublicHomePage from '../apps/web/src/PublicHomePage';

vi.mock('../apps/web/src/auth/AuthContext', () => ({
  useAuth: () => ({ session: null }),
  useOptionalAuth: () => null
}));

const gate = vi.hoisted(() => ({
  shut: new Set<string>(),
  walls: [] as Array<{
    options: unknown;
    draws: number;
    raws: Array<number | null>;
    disposed: boolean;
  }>,
  wallFetched: 0,
  noWall: false
}));

vi.mock('../apps/web/src/lib/feature-flags', async original => ({
  ...(await original<object>()),
  isLocked: () => gate.shut.has('studio'),
  useFeatureLock: () => gate.shut.has('studio'),
  isInBuild: () => !gate.shut.has('landingEditor')
}));

/** The wall itself needs a real graphics card; here it only counts what it is asked for. */
vi.mock('../apps/web/src/hive/wall-scene', () => {
  gate.wallFetched += 1;
  return {
    createScene(options: SceneOptions) {
      if (gate.noWall) return null;
      const wall = { options, draws: 0, raws: [] as Array<number | null>, disposed: false };
      gate.walls.push(wall);
      return {
        pending: false,
        cell: null,
        draw(_seconds: number, _dt: number, raw: number | null) {
          wall.draws += 1;
          wall.raws.push(raw);
        },
        measure() {},
        filter() {},
        forget() {},
        dispose: () => void (wall.disposed = true)
      };
    }
  };
});

class Watcher {
  static all: Watcher[] = [];
  readonly targets = new Set<Element>();
  readonly margin: string;
  constructor(
    readonly tell: (entries: unknown[], self: unknown) => void,
    options?: { rootMargin?: string }
  ) {
    this.margin = options?.rootMargin ?? '';
    Watcher.all.push(this);
  }
  observe(target: Element) {
    this.targets.add(target);
  }
  unobserve(target: Element) {
    this.targets.delete(target);
  }
  disconnect() {
    this.targets.clear();
  }
}
/** Tells whoever watches `target` (with this margin, when given) that it came or left. */
function see(target: Element, isIntersecting: boolean, margin?: string) {
  act(() => {
    for (const watcher of Watcher.all)
      if (watcher.targets.has(target) && (margin === undefined || watcher.margin === margin))
        watcher.tell([{ target, isIntersecting }], watcher);
  });
}

/** The shows are chunks of their own: on a busy machine their first import takes its time. */
const CHUNK = { timeout: 20_000 };

let calm = false;
let hidden = false;
/** Frames are given by hand, so a loop that never stops cannot hang the test. */
let frames: Map<number, FrameRequestCallback>;
let frameId = 0;
let now = 0;
const frame = () =>
  act(() => {
    const due = [...frames.values()];
    frames.clear();
    now += 16;
    for (const run of due) run(now);
  });
/** Lets the timer after the first paint and the lazy import come through. */
const settle = async () => {
  for (let step = 0; step < 6; step += 1) {
    frame();
    await act(async () => {
      await new Promise(done => setTimeout(done, 5));
    });
  }
};

beforeEach(() => {
  calm = false;
  hidden = false;
  frames = new Map();
  frameId = 0;
  now = 0;
  Object.assign(gate, { shut: new Set(), walls: [], noWall: false });
  Watcher.all = [];
  localStorage.setItem('language', 'uk');
  sessionStorage.clear();
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => {
    frames.set((frameId += 1), run);
    return frameId;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
  vi.stubGlobal('IntersectionObserver', Watcher);
  vi.stubGlobal('WebGL2RenderingContext', class {});
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: calm && query.includes('reduce'),
    addEventListener() {},
    removeEventListener() {}
  }));
  window.scrollTo = vi.fn() as typeof window.scrollTo;
  window.scrollBy = vi.fn() as typeof window.scrollBy;
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const GATES: readonly HiveGate[] = ['studio', 'landingEditor', 'endVideo', 'pilot'];
const everyGates = Array.from({ length: 2 ** GATES.length }, (_, mask) =>
  Object.fromEntries(GATES.map((name, bit) => [name, Boolean(mask & (1 << bit))]))
) as HiveGates[];

describe('what the home page shows of the product', () => {
  it.each(everyGates)('counts and leads only to what is open: %o', gates => {
    const caps = visibleCaps(gates);
    const sections = homeSections(gates);
    for (const cap of HIVE_CAPS)
      expect(caps.includes(cap), cap.id).toBe(!cap.gate || gates[cap.gate]);
    const counts = countCaps(caps);
    expect(counts.open + counts.space).toBe(caps.length);
    expect(sections.includes('studio')).toBe(gates.studio);
    expect(sections.includes('landings')).toBe(gates.landingEditor);
    for (const cap of caps) {
      const to = destinationOf(cap.id, sections);
      if (to) expect([...HOME_TOOLS, ...sections]).toContain(to);
    }
  });

  it('knows the same shows as the shows themselves', () => {
    expect(HOME_TOOLS).toEqual(TOOL_SHOWS);
    const all: HiveGates = { studio: true, landingEditor: true, endVideo: true, pilot: true };
    expect(homeSections(all)).toEqual(SPACE_SHOWS);
  });

  it.each([[[]], [['studio']], [['landingEditor']], [['studio', 'landingEditor']]])(
    'prints the numbers counted from the open features with %j shut',
    shut => {
      gate.shut = new Set(shut);
      const { container } = render(<PublicHomePage />);
      const { open, space } = countCaps(visibleCaps());
      const said = [...container.querySelectorAll('.hive-counts b')].map(node => node.textContent);
      expect(said).toEqual([String(open), String(space)]);
    }
  );
});

describe('the words of the home page', () => {
  it('has every line in both languages', () => {
    expect(Object.keys(homeWords.en)).toEqual(Object.keys(homeWords.uk));
    for (const words of [homeWords.uk, homeWords.en])
      for (const [key, value] of Object.entries(words)) expect(value.trim(), key).not.toBe('');
  });

  it.each(['uk', 'en'] as const)('stands in %s whole', language => {
    localStorage.setItem('language', language);
    render(<PublicHomePage />);
    const words = homeWords[language];
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(words.title);
    expect(screen.getByText(words.lead)).toBeTruthy();
    expect(screen.getByText(words.faqPayQ)).toBeTruthy();
  });
});

describe('what the home page fetches and when', () => {
  it('has its words and a picture at once, and the wall only after the first paint', async () => {
    const { container } = render(<PublicHomePage />);
    expect(container.querySelector('.hive-poster')?.getAttribute('src')).toBe(
      '/home/poster-soft.jpg'
    );
    expect(gate.walls).toHaveLength(0);
    await settle();
    expect(gate.walls).toHaveLength(1);
    expect(container.querySelector<HTMLElement>('.hive-stage')?.dataset.on).toBe('true');
  });

  const marginsAt = (target: Element) =>
    Watcher.all.filter(watcher => watcher.targets.has(target)).map(watcher => watcher.margin);

  it('looks far ahead for the sections of a space under a moving wall', async () => {
    const { container } = render(<PublicHomePage />);
    await settle();
    expect(marginsAt(container.querySelector('#space')!)).toEqual(['100% 0px 200%']);
  });

  it.each(['less motion', 'no WebGL2'])(
    'fetches the sections of a still page only when they are nearly on screen: %s',
    async why => {
      if (why === 'less motion') calm = true;
      else vi.stubGlobal('WebGL2RenderingContext', undefined);
      const { container } = render(<PublicHomePage />);
      await settle();
      const space = container.querySelector('#space')!;
      expect(marginsAt(space)).toEqual(['100% 0px 50%']);
      expect(container.querySelector('article')).toBeNull();
      see(space, true);
      await vi.waitFor(() => expect(container.querySelector('article')).not.toBeNull(), CHUNK);
      // And the block itself looks no further ahead for each of them.
      expect(marginsAt(container.querySelector('article')!)).toEqual(['100% 0px 50%']);
    },
    30_000
  );

  it.each(['#%', '#%E0%A4%A'])('stays whole at a mangled fragment: %s', hash => {
    history.replaceState(null, '', `/${hash}`);
    try {
      render(<PublicHomePage />);
      expect(screen.getByRole('heading', { level: 1 })).toBeTruthy();
    } finally {
      history.replaceState(null, '', '/');
    }
  });

  it('leaves the shows until their place is near', async () => {
    const { container } = render(<PublicHomePage />);
    await settle();
    expect(container.querySelector('.hive-show')).toBeNull();
    see(container.querySelector('#tools')!, true);
    // Fetched, and hidden behind the wall until a cell opens into it.
    await vi.waitFor(
      () => expect(container.querySelector('[role="tablist"]')).not.toBeNull(),
      CHUNK
    );
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(container.querySelector('article')).toBeNull();
    see(container.querySelector('#space')!, true);
    await vi.waitFor(() => expect(container.querySelector('article')).not.toBeNull(), CHUNK);
  }, 30_000);
});

describe('the wall at rest', () => {
  const drawn = () => gate.walls[0]!.draws;

  it('stops off screen and goes on when it is back', async () => {
    const { container } = render(<PublicHomePage />);
    await settle();
    const stage = container.querySelector('.hive-stage')!;
    expect(drawn()).toBeGreaterThan(0);
    see(stage, false, '');
    frame();
    const before = drawn();
    expect(frames.size).toBe(0);
    see(stage, true, '');
    frame();
    expect(drawn()).toBe(before + 1);
  });

  it('stops in a hidden tab and goes on when it is looked at', async () => {
    render(<PublicHomePage />);
    await settle();
    hidden = true;
    frame();
    const before = drawn();
    expect(frames.size).toBe(0);
    hidden = false;
    fireEvent(document, new Event('visibilitychange'));
    frame();
    expect(drawn()).toBe(before + 1);
  });

  it('halves its pace when nobody is there and takes it back at the first sign', async () => {
    render(<PublicHomePage />);
    await settle();
    const drawnIn = (count: number) => {
      const before = drawn();
      for (let step = 0; step < count; step += 1) frame();
      return drawn() - before;
    };
    expect(drawnIn(60)).toBe(60);
    now += 10_000;
    frame();
    expect(drawnIn(60)).toBe(30);
    // A frame held back on purpose is no slow frame.
    expect(gate.walls[0]!.raws.slice(-10).every(raw => raw === null)).toBe(true);
    for (const sign of ['pointermove', 'pointerdown', 'wheel', 'keydown', 'scroll']) {
      fireEvent(window, new Event(sign));
      expect(drawnIn(10), sign).toBe(10);
      now += 10_000;
      frame();
    }
  });

  it('gets the first show ready, unseen, before a cell opens into it', async () => {
    const scrollTo = (y: number) => {
      Object.defineProperty(window, 'scrollY', { configurable: true, value: y });
      fireEvent.scroll(window);
    };
    try {
      const { container } = render(<PublicHomePage />);
      await settle();
      see(container.querySelector('#tools')!, true);
      await vi.waitFor(
        () => expect(container.querySelector('[role="tablist"]')).not.toBeNull(),
        CHUNK
      );
      const shows = container.querySelector<HTMLElement>('.hive-shows')!;
      const section = container.querySelector<HTMLElement>('.hs-tools')!;
      frame();
      // The scene is one pixel high in jsdom: at 1 the wall faces the reader and nothing opens.
      scrollTo(1);
      frame();
      expect(shows.style.visibility).toBe('hidden');
      frame();
      expect(shows.style.visibility).toBe('visible');
      expect(shows.style.opacity).toBe('0');
      expect(section.style.visibility).toBe('visible');
      expect(section.inert).toBe(true);
      scrollTo(1.5);
      expect(shows.style.visibility).toBe('visible');
      expect(shows.style.opacity).toBe('');
      scrollTo(0);
      expect(shows.style.visibility).toBe('hidden');
    } finally {
      Object.defineProperty(window, 'scrollY', { configurable: true, value: 0 });
    }
  }, 30_000);

  it('lets everything go with the page', async () => {
    const { unmount } = render(<PublicHomePage />);
    await settle();
    unmount();
    expect(gate.walls.every(wall => wall.disposed)).toBe(true);
    expect(frames.size).toBe(0);
  });
});

describe('a page without its wall', () => {
  const isStill = (container: Element) => {
    expect(container.querySelector('.hive-hero.is-still')).not.toBeNull();
    // The picture has words in it: each language has its own.
    const poster = `/home/poster.${localStorage.getItem('language')}.webp`;
    expect(container.querySelector('.hive-poster')?.getAttribute('src')).toBe(poster);
    expect(existsSync(`apps/web/public${poster}`)).toBe(true);
    // The tools stand below the first screen and the bar's link still finds them.
    expect(container.querySelector('.hive-stage #tools')).toBeNull();
    expect(container.querySelectorAll('#tools')).toHaveLength(1);
  };

  it('stands still when less motion is asked for, and fetches no wall', async () => {
    calm = true;
    const { container } = render(<PublicHomePage />);
    await settle();
    isStill(container);
    expect(gate.walls).toHaveLength(0);
    expect(frames.size).toBe(0);
  });

  it('stands still in a browser that cannot draw it', async () => {
    localStorage.setItem('language', 'en');
    vi.stubGlobal('WebGL2RenderingContext', undefined);
    const { container } = render(<PublicHomePage />);
    await settle();
    isStill(container);
    expect(gate.walls).toHaveLength(0);
  });

  it('stands still when the wall could not be made', async () => {
    gate.noWall = true;
    const { container } = render(<PublicHomePage />);
    await settle();
    isStill(container);
  });

  it('goes still in place when a working wall fails later, and the shows go on', async () => {
    const { container } = render(<PublicHomePage />);
    await settle();
    expect(container.querySelector('.is-still')).toBeNull();
    const wall = gate.walls[0]!;
    act(() => (wall.options as SceneOptions).onFail(new Error('context lost')));
    isStill(container);
    expect(wall.disposed).toBe(true);
    await settle();
    expect(gate.walls).toHaveLength(1);
    see(container.querySelector('#tools')!, true);
    const tabs = await screen.findAllByRole('tab');
    fireEvent.click(tabs[1]!);
    expect(tabs[1]!.getAttribute('aria-selected')).toBe('true');
  }, 30_000);

  describe('on a machine too slow for it', () => {
    const slow = async () => {
      act(() => void (gate.walls[0]!.options as SceneOptions).onSlow());
      await settle();
    };
    afterEach(() => {
      Reflect.deleteProperty(document, 'startViewTransition');
      Reflect.deleteProperty(HTMLImageElement.prototype, 'decode');
    });

    it('melts into the still page once its picture is here, and stays there', async () => {
      let arrive = () => {};
      HTMLImageElement.prototype.decode = () => new Promise(done => (arrive = done));
      let ended = () => {};
      const melted: boolean[] = [];
      const { container, unmount } = render(<PublicHomePage />);
      Object.assign(document, {
        startViewTransition(change: () => void) {
          change();
          // The browser takes its second picture right here: the page has to be ready.
          melted.push(container.querySelector('.is-still') !== null);
          return {
            ready: Promise.resolve(),
            finished: new Promise<void>(done => (ended = done))
          };
        }
      });
      await settle();
      await slow();
      expect(container.querySelector('.is-still')).toBeNull();
      arrive();
      await settle();
      expect(melted).toEqual([true]);
      isStill(container);
      expect(gate.walls[0]!.disposed).toBe(true);
      expect(document.documentElement.dataset.hiveMelt).toBe('');
      ended();
      await settle();
      expect(document.documentElement.dataset.hiveMelt).toBeUndefined();

      unmount();
      const again = render(<PublicHomePage />);
      await settle();
      isStill(again.container);
      expect(gate.walls).toHaveLength(1);
    });

    it('waits for the picture in the language it will stand in', async () => {
      const asked: string[] = [];
      const arrive: Array<() => void> = [];
      HTMLImageElement.prototype.decode = function () {
        asked.push(this.src);
        return new Promise(done => arrive.push(done));
      };
      const { container } = render(<PublicHomePage />);
      await settle();
      await slow();
      fireEvent.click(screen.getByText('EN'));
      await vi.waitFor(() => screen.getByRole('heading', { name: homeWords.en.listOpen }), CHUNK);
      arrive[0]!();
      await settle();
      expect(container.querySelector('.is-still')).toBeNull();
      expect(asked.map(src => src.match(/poster\.(\w+)/u)?.[1])).toEqual(['uk', 'en']);
      arrive[1]!();
      await settle();
      isStill(container);
    });

    it('keeps the tool a person has chosen, and the focus in it', async () => {
      const { container } = render(<PublicHomePage />);
      await settle();
      fireEvent.click(screen.getByRole('link', { name: 'Транскрибація' }));
      const tab = () => container.querySelector<HTMLElement>('#tab-transcribe');
      await vi.waitFor(() => expect(tab()).not.toBeNull(), CHUNK);
      act(() => tab()!.focus());
      await slow();
      isStill(container);
      expect(tab()!.getAttribute('aria-selected')).toBe('true');
      expect(document.activeElement).toBe(tab());
    }, 30_000);

    it('goes still at once where the browser has no transitions', async () => {
      const { container } = render(<PublicHomePage />);
      await settle();
      await slow();
      isStill(container);
    });
  });
});

describe('the wall in words', () => {
  const lists = () => screen.getAllByRole('list').filter(list => list.closest('.hive-list'));
  const said = () =>
    lists().map(list => [...list.querySelectorAll('li')].map(item => item.textContent));

  it.each([
    ['uk', [], 'wall'],
    ['en', [], 'wall'],
    ['uk', ['studio', 'landingEditor'], 'wall'],
    ['uk', ['studio'], 'still']
  ] as const)(
    'names in %s with %j shut every feature of the wall: %s',
    async (lang, shut, kind) => {
      localStorage.setItem('language', lang);
      gate.shut = new Set(shut);
      calm = kind === 'still';
      render(<PublicHomePage />);
      await settle();
      const caps = visibleCaps();
      expect(said()).toEqual([
        caps.filter(cap => cap.open).map(cap => cap[lang]),
        caps.filter(cap => !cap.open).map(cap => cap[lang])
      ]);
      for (const name of [homeWords[lang].listOpen, homeWords[lang].listSpace])
        expect(screen.getByRole('heading', { level: 2, name })).toBeTruthy();
    }
  );

  it('has one link to each show the page has, and no other', () => {
    render(<PublicHomePage />);
    const links = lists().flatMap(list => [...list.querySelectorAll('a')]);
    const sections = homeSections(readGates());
    expect(links).toHaveLength(HOME_TOOLS.length + sections.length);
  });

  it('opens a tool by its name and leaves the focus at it', async () => {
    const { container } = render(<PublicHomePage />);
    await settle();
    fireEvent.click(screen.getByRole('link', { name: 'Транскрибація' }));
    await vi.waitFor(
      () => expect(container.querySelector('[role="tablist"]')).not.toBeNull(),
      CHUNK
    );
    expect(document.activeElement?.id).toBe('tools');
    const tab = container.querySelector('[role="tab"][aria-selected="true"]');
    expect(tab?.id).toBe('tab-transcribe');
  }, 30_000);

  it('opens a section of a space by its name and leaves the focus at it', async () => {
    const { container } = render(<PublicHomePage />);
    await settle();
    fireEvent.click(screen.getByRole('link', { name: 'Каталоги товарів' }));
    await vi.waitFor(() => expect(container.querySelector('article')).not.toBeNull(), CHUNK);
    await vi.waitFor(() =>
      expect((document.activeElement as HTMLElement).dataset.section).toBe('catalogs')
    );
  }, 30_000);
});
