// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { Tabs } from '../apps/web/src/components/ui/Navigation';

/**
 * A tab strip narrower than its tabs keeps the chosen one on screen, by scrolling itself and
 * nothing else. jsdom lays nothing out, so the geometry is given: four tabs of 100px.
 */

const IDS = ['one', 'two', 'three', 'four'] as const;
type Id = (typeof IDS)[number];

let room = 200;
let reduced = false;
let resized: Array<() => void> = [];
const scrolls: Array<{ target: Element; left: number; behavior: string }> = [];
const pageScroll = vi.fn();
const intoView = vi.fn();

const isTab = (node: Element) => node.classList.contains('ui-tab');
const define = (name: string, get: (node: HTMLElement) => number) =>
  Object.defineProperty(HTMLElement.prototype, name, {
    configurable: true,
    get() {
      return get(this as HTMLElement);
    }
  });

beforeEach(() => {
  room = 200;
  reduced = false;
  resized = [];
  scrolls.length = 0;
  define('offsetWidth', node => (isTab(node) ? 100 : room));
  define('offsetLeft', node => (isTab(node) ? IDS.indexOf(node.id.slice(4) as Id) * 100 : 0));
  define('clientWidth', () => room);
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', {
    configurable: true,
    value(this: HTMLElement, to: ScrollToOptions) {
      scrolls.push({ target: this, left: to.left!, behavior: to.behavior! });
      this.scrollLeft = to.left!;
    }
  });
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: intoView
  });
  vi.stubGlobal('scrollTo', pageScroll);
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: reduced && /reduce/.test(query) }));
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resized.push(callback);
      }
      observe() {}
      disconnect() {}
    }
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  for (const name of ['offsetWidth', 'offsetLeft', 'clientWidth', 'scrollTo', 'scrollIntoView'])
    delete (HTMLElement.prototype as unknown as Record<string, unknown>)[name];
  pageScroll.mockClear();
  intoView.mockClear();
});

const strip = (value: Id, label = 'Sections') => (
  <Tabs
    label={label}
    value={value}
    onChange={() => {}}
    items={IDS.map(id => ({ id, label: id }))}
  />
);
const moves = () => scrolls.map(({ left, behavior }) => [left, behavior]);

describe('Tabs on a narrow screen', () => {
  it('opens already scrolled to a chosen tab beyond the edge, without a journey', () => {
    const view = render(strip('four'));
    expect(moves()).toEqual([[200, 'instant']]);
    expect(scrolls[0]!.target).toBe(view.getByRole('tablist'));
  });

  it('travels to a newly chosen tab, in either direction', () => {
    const view = render(strip('one'));
    expect(moves()).toEqual([]);
    view.rerender(strip('three'));
    view.rerender(strip('one'));
    expect(moves()).toEqual([
      [100, 'smooth'],
      [0, 'smooth']
    ]);
  });

  it('does not animate when the reader asked for less motion', () => {
    reduced = true;
    const view = render(strip('one'));
    view.rerender(strip('four'));
    expect(moves()).toEqual([[200, 'instant']]);
  });

  it('leaves a strip scrolled by hand alone until the choice or the room changes', () => {
    const view = render(strip('four'));
    view.getByRole('tablist').scrollLeft = 0;
    view.rerender(strip('four', 'Розділи'));
    act(() => resized.forEach(callback => callback()));
    expect(moves()).toHaveLength(1);
    room = 150;
    act(() => resized.at(-1)!());
    expect(moves().at(-1)).toEqual([250, 'instant']);
  });

  it('never scrolls the page', () => {
    const view = render(strip('four'));
    view.rerender(strip('one'));
    expect(scrolls.every(call => call.target === view.getByRole('tablist'))).toBe(true);
    expect(intoView).not.toHaveBeenCalled();
    expect(pageScroll).not.toHaveBeenCalled();
  });

  it('scrolls nothing when every tab fits', () => {
    room = 400;
    const view = render(strip('one'));
    view.rerender(strip('four'));
    expect(moves()).toEqual([]);
  });
});
