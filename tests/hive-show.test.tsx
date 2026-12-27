// @vitest-environment jsdom
import React, { createRef } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HiveSpace } from '../apps/web/src/hive/show/HiveSpace';
import { HiveStage } from '../apps/web/src/hive/show/HiveStage';
import { showWords } from '../apps/web/src/hive/show/show-words';
import type { SpaceHandle } from '../apps/web/src/hive/show/space';
import type { StageHandle } from '../apps/web/src/hive/show/stage';
import { SPACE_SHOWS, STORIES, TOOL_SHOWS } from '../apps/web/src/hive/show/stories';

/** The browser's word on what is on screen, given by the test. */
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

/** Says that `target` came on screen or left it, to the watchers with this margin. */
function see(target: Element, margin: string, isIntersecting = true) {
  act(() => {
    for (const watcher of Watcher.all)
      if (watcher.margin === margin && watcher.targets.has(target))
        watcher.tell([{ target, isIntersecting }], watcher);
  });
}
const NEAR = '200% 0px';
const SEEN = '-22% 0px -22% 0px';

let calm = false;
let hidden = false;
/** Who asked to hear that the motion setting changed. */
let motionListeners = new Set<() => void>();
const play = vi.fn(() => Promise.resolve());
const pause = vi.fn();
const load = vi.fn();

beforeEach(() => {
  calm = false;
  hidden = false;
  Watcher.all = [];
  localStorage.setItem('language', 'uk');
  for (const spy of [play, pause, load]) spy.mockClear();
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(play);
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(pause);
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(load);
  vi.stubGlobal('IntersectionObserver', Watcher);
  motionListeners = new Set();
  vi.stubGlobal('matchMedia', (query: string) => ({
    get matches() {
      return calm && query.includes('reduce');
    },
    addEventListener(_: string, listener: () => void) {
      motionListeners.add(listener);
    },
    removeEventListener(_: string, listener: () => void) {
      motionListeners.delete(listener);
    }
  }));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function showSpace(sections: React.ComponentProps<typeof HiveSpace>['sections'] = SPACE_SHOWS) {
  const ref = createRef<SpaceHandle>();
  const { container } = render(<HiveSpace ref={ref} sections={sections} />);
  return { container, space: ref.current! };
}
function showStage(props: Partial<React.ComponentProps<typeof HiveStage>> = {}) {
  const ref = createRef<StageHandle>();
  const { container } = render(<HiveStage ref={ref} tools={TOOL_SHOWS} {...props} />);
  return { container, stage: ref.current! };
}
const panelOf = (container: Element, id: string) =>
  container.querySelector(`.hs-panel[data-show="${id}"]`)!;
const tabs = () => screen.getAllByRole('tab');
const chosen = () => tabs().find(tab => tab.getAttribute('aria-selected') === 'true')!.textContent;

describe('the sections of a space', () => {
  it.each([[SPACE_SHOWS], [['launches', 'catalogs', 'files'] as const]])(
    'shows the sections it was given, each with its name, line and description',
    sections => {
      const { container, space } = showSpace(sections);
      expect(container.querySelectorAll('article')).toHaveLength(sections.length);
      for (const id of sections) {
        expect(screen.getByRole('heading', { name: showWords.uk[id] })).toBeTruthy();
        expect(screen.getByText(showWords.uk[`${id}Line`])).toBeTruthy();
        expect(screen.getByRole('img', { name: showWords.uk[`${id}Alt`] })).toBeTruthy();
        expect(space.article(id)).toBeTruthy();
      }
    }
  );

  it('has no section it was not given', () => {
    const { space } = showSpace(['launches', 'catalogs', 'files']);
    expect(space.article('studio')).toBeNull();
    expect(document.querySelector('video')).toBeNull();
  });

  it('asks for the clips only when their section is near, one after another', async () => {
    const { container, space } = showSpace();
    const article = space.article('studio')!;
    const videos = [...container.querySelectorAll('video')];
    const asked = () => videos.filter(video => video.getAttribute('src')).length;
    expect(videos).toHaveLength(4);
    see(space.article('launches')!, NEAR);
    expect(asked()).toBe(0);
    expect(article.classList.contains('is-near')).toBe(false);

    see(article, NEAR);
    expect(article.classList.contains('is-near')).toBe(true);
    expect(asked()).toBe(1);
    expect(videos[0]!.getAttribute('src')).toBe('/home/clips/coffee.mp4');
    await act(async () => fireEvent(videos[0]!, new Event('canplaythrough')));
    expect(asked()).toBe(2);
  });

  it('plays a clip on screen and stops it off screen and in a hidden tab', () => {
    const { container, space } = showSpace();
    see(space.article('studio')!, NEAR);
    const panel = panelOf(container, 'studio');
    // No layout here, so every word stands at the start of the track and is said as it starts;
    // only the first clip has its file so far.
    const said = 0.361;
    space.seek('studio', said);
    expect(play).not.toHaveBeenCalled();

    see(panel, SEEN);
    expect(space.busy).toBe(true);
    space.seek('studio', said);
    expect(play).toHaveBeenCalledTimes(1);

    see(panel, SEEN, false);
    expect(pause).toHaveBeenCalledTimes(1);
    expect(space.busy).toBe(false);

    see(panel, SEEN);
    space.seek('studio', said);
    expect(play).toHaveBeenCalledTimes(2);
    hidden = true;
    fireEvent(document, new Event('visibilitychange'));
    expect(pause).toHaveBeenCalledTimes(2);
    expect(space.busy).toBe(false);
    space.seek('studio', said);
    expect(play).toHaveBeenCalledTimes(2);
  });

  it('moves only the section on screen', () => {
    const { container, space } = showSpace();
    const clock = container.querySelector('[data-part="clock"]')!;
    const picked = () => container.querySelector<HTMLElement>('[data-part="link"]')!.style.opacity;
    see(panelOf(container, 'catalogs'), SEEN);
    space.frame(STORIES.catalogs.seconds * 0.5);
    expect(clock.textContent).toBe('09:00');
    expect(picked()).toBe('0');
  });

  it('opens a panel out of a cell as the page is scrolled to it', () => {
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1000);
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(600);
    let top = 5_000;
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(
      () => new DOMRect(0, top, 1000, 600)
    );
    const { container, space } = showSpace(['files']);
    const panel = panelOf(container, 'files') as HTMLElement;
    const body = panel.querySelector<HTMLElement>('.hs-body')!;
    expect(panel.style.clipPath).toContain('polygon');
    expect(body.style.opacity).toBe('0');
    top = 0;
    act(() => space.size());
    expect(panel.style.clipPath).toBe('');
    expect(panel.style.willChange).toBe('');
    expect(body.style.opacity).toBe('1');
  });

  it('stands at the calm moment with reduced motion and has no videos at all', () => {
    calm = true;
    const { container, space } = showSpace();
    expect(container.querySelector('video')).toBeNull();
    see(space.article('studio')!, NEAR);
    see(panelOf(container, 'catalogs'), SEEN);
    expect(space.busy).toBe(false);
    const before = container.innerHTML;
    space.frame(5);
    space.scroll();
    expect(container.innerHTML).toBe(before);
    expect(container.querySelector<HTMLElement>('[data-part="link"]')!.style.opacity).toBe('1');
    expect(load).not.toHaveBeenCalled();
  });

  it('opens every panel when less motion is asked for on an open page', () => {
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1000);
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(600);
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 5_000, 1000, 600)
    );
    const { container } = showSpace();
    const panels = [...container.querySelectorAll<HTMLElement>('.hs-panel')];
    const shut = () =>
      panels.filter(
        panel =>
          panel.style.clipPath !== '' ||
          panel.querySelector<HTMLElement>('.hs-body')!.style.opacity !== '1'
      ).length;
    expect(shut()).toBe(panels.length);
    calm = true;
    act(() => motionListeners.forEach(listener => listener()));
    expect(shut()).toBe(0);
  });

  it.each([
    [false, NEAR],
    [true, '100% 0px 50%']
  ])('looks ahead for its sections by the page it is in (still: %s)', (still, margin) => {
    render(<HiveSpace sections={SPACE_SHOWS} still={still} />);
    const watching = Watcher.all.filter(watcher =>
      [...watcher.targets].some(target => target.matches('.hs-section'))
    );
    expect(watching.map(watcher => watcher.margin)).toEqual([margin]);
  });

  it('changes its language in place', () => {
    const { container } = showSpace();
    localStorage.setItem('language', 'en');
    act(() => {
      window.dispatchEvent(new CustomEvent('wishly-language-changed', { detail: 'en' }));
    });
    expect(screen.getByRole('heading', { name: showWords.en.launches })).toBeTruthy();
    expect(container.textContent).not.toMatch(/[а-яіїєґ]/iu);
  });
});

describe('the tools at work', () => {
  it('has a tab and a panel for each tool, and only the chosen panel is open', () => {
    const { container } = showStage();
    expect(tabs()).toHaveLength(5);
    expect(chosen()).toBe(showWords.uk.compress);
    const panels = [...container.querySelectorAll<HTMLElement>('[role="tabpanel"]')];
    const shut = () => panels.map(panel => panel.hasAttribute('inert'));
    expect(shut()).toEqual([false, true, true, true, true]);
    fireEvent.click(tabs()[2]!);
    expect(chosen()).toBe(showWords.uk.transcribe);
    expect(shut()).toEqual([true, true, false, true, true]);
    for (const tab of tabs())
      expect(document.getElementById(tab.getAttribute('aria-controls')!)).toBeTruthy();
  });

  it('walks on by itself until a person picks a tab', () => {
    const { container, stage } = showStage();
    see(container.querySelector('section')!, '');
    expect(stage.busy).toBe(true);
    act(() => stage.frame(STORIES.compress.seconds));
    expect(stage.tool).toBe('cover');
    expect(chosen()).toBe(showWords.uk.cover);
    fireEvent.click(tabs()[4]!);
    act(() => stage.frame(STORIES.landview.seconds));
    expect(stage.tool).toBe('landview');
  });

  it('waits under the pointer', () => {
    const { container, stage } = showStage();
    see(container.querySelector('section')!, '');
    const over = new Event('pointerenter');
    Object.defineProperty(over, 'pointerType', { value: 'mouse' });
    container.querySelector('.hs-panels')!.dispatchEvent(over);
    act(() => stage.frame(STORIES.compress.seconds));
    expect(stage.tool).toBe('compress');
  });

  it('waits while the keyboard is inside', () => {
    const { container, stage } = showStage();
    see(container.querySelector('section')!, '');
    act(() => tabs()[0]!.focus());
    act(() => stage.frame(STORIES.compress.seconds));
    expect(stage.tool).toBe('compress');
    act(() => tabs()[0]!.blur());
    act(() => stage.frame(STORIES.compress.seconds));
    expect(stage.tool).toBe('cover');
  });

  it('stays with the show a finger has touched', () => {
    const { container, stage } = showStage();
    see(container.querySelector('section')!, '');
    const panel = panelOf(container, 'compress');
    const touch = (type: string) => {
      const event = new Event(type, { bubbles: type === 'pointerdown' });
      Object.defineProperty(event, 'pointerType', { value: 'touch' });
      (type === 'pointerdown' ? panel : container.querySelector('.hs-panels')!).dispatchEvent(
        event
      );
    };
    for (const type of ['pointerenter', 'pointerdown', 'pointerleave']) touch(type);
    act(() => stage.frame(STORIES.compress.seconds));
    expect(stage.tool).toBe('compress');
  });

  it('keeps still off screen and while the panel is still a cell', () => {
    const { container, stage } = showStage({ pinned: true });
    const section = container.querySelector('section')!;
    expect(stage.ready).toBe(false);
    expect(stage.busy).toBe(false);
    see(section, '');
    act(() => stage.pick('landopt'));
    expect(stage.ready).toBe(true);
    expect(section.classList.contains('is-near')).toBe(false);
    act(() => stage.setOpen(0.4, { x: 300, y: 200, rp: 90 }));
    expect(section.classList.contains('is-near')).toBe(true);
    expect(stage.busy).toBe(false);
    act(() => stage.setOpen(1));
    expect(stage.busy).toBe(true);
    see(section, '', false);
    expect(stage.busy).toBe(false);
  });

  it('gets its first show ready, pictures and all, without choosing it', () => {
    const { container, stage } = showStage({ pinned: true });
    const section = container.querySelector('section')!;
    expect(section.classList.contains('is-near')).toBe(false);
    act(() => stage.prepare());
    expect(section.classList.contains('is-near')).toBe(true);
    expect(stage.ready).toBe(false);
    act(() => stage.pick('landopt'));
    act(() => stage.prepare());
    expect(stage.tool).toBe('landopt');
  });

  it('is drawn and reachable only when the page says so', () => {
    const { container, stage } = showStage({ pinned: true });
    const section = container.querySelector('section')!;
    stage.setShown(true, false);
    expect(section.style.visibility).toBe('visible');
    expect(section.inert).toBe(true);
    stage.setShown(true, true);
    expect(section.inert).toBe(false);
    stage.setHeads(0.5);
    expect(
      container.querySelector<HTMLElement>('.hs-head')!.style.getPropertyValue('--hive-head')
    ).toBe('0.500');
  });

  it('stands at the calm moment with reduced motion', () => {
    calm = true;
    const { container, stage } = showStage();
    see(container.querySelector('section')!, '');
    expect(stage.busy).toBe(false);
    act(() => stage.frame(60));
    expect(stage.tool).toBe('compress');
    const ready = panelOf(container, 'compress').querySelector('[data-part="ready"]')!;
    expect(ready.textContent).not.toBe('0');
    fireEvent.click(tabs()[1]!);
    expect(chosen()).toBe(showWords.uk.cover);
  });
});
