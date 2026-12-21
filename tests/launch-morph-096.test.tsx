// @vitest-environment jsdom
import React from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LaunchSummary } from '@video-compressor/shared';
import { LaunchCard } from '../apps/web/src/team/launches/LaunchCard';
import {
  morph,
  still,
  transformBetween,
  usableRect
} from '../apps/web/src/team/launches/launchMorph';
import {
  reportAnimatedTransition,
  resetMotionQualityForTests
} from '../apps/web/src/lib/motion-quality';

const nativeAnimate = Element.prototype.animate;
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Element.prototype.animate = nativeAnimate;
  resetMotionQualityForTests();
  document.body.innerHTML = '';
});

const rect = (x: number, y: number, width: number, height: number) =>
  ({ x, y, left: x, top: y, width, height, right: x + width, bottom: y + height }) as DOMRect;

const played: Array<{ node: Element; keyframes: Keyframe[]; options: KeyframeAnimationOptions }> =
  [];
function stubAnimate() {
  played.length = 0;
  Element.prototype.animate = vi.fn(function (
    this: Element,
    keyframes: Keyframe[],
    options?: number | KeyframeAnimationOptions
  ) {
    played.push({ node: this, keyframes, options: options as KeyframeAnimationOptions });
    return { cancel: vi.fn(), finished: Promise.resolve() } as unknown as Animation;
  }) as typeof Element.prototype.animate;
}

describe('card ↔ window motion (096)', () => {
  it('is still under reduced motion, when lite and without Web Animations', () => {
    expect(still()).toBe(true); // jsdom has no Web Animations
    stubAnimate();
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    expect(still()).toBe(false);
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    expect(still()).toBe(true);
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    for (let i = 0; i < 4; i++) reportAnimatedTransition(5);
    expect(still()).toBe(true);
  });

  it('grows from a card only while some of it is on screen', () => {
    expect(usableRect(rect(10, 100, 330, 300))).toBe(true);
    expect(usableRect(rect(10, -250, 330, 300))).toBe(true);
    expect(usableRect(rect(10, -300, 330, 300))).toBe(false);
    expect(usableRect(rect(10, innerHeight, 330, 300))).toBe(false);
    expect(usableRect(rect(10, 100, 0, 300))).toBe(false);
    expect(usableRect(undefined)).toBe(false);
  });

  it('lays the window over the card with one transform about the centre', () => {
    // Centres (250, 300) and (720, 400); sizes 300/1100 and 200/750.
    expect(transformBetween(rect(100, 200, 300, 200), rect(170, 25, 1100, 750))).toBe(
      `translate(-470px,-100px) scale(${300 / 1100},${200 / 750})`
    );
  });
});

function stage(tileTop: number) {
  const overlay = document.createElement('div');
  const surface = document.createElement('div');
  const body = document.createElement('div');
  body.className = 'ui-modal-body';
  surface.append(body);
  overlay.append(surface);
  const tile = document.createElement('article');
  document.body.append(tile, overlay);
  let top = tileTop;
  tile.getBoundingClientRect = () => rect(100, top, 300, 200);
  tile.scrollIntoView = vi.fn(() => {
    top = 100;
  });
  surface.getBoundingClientRect = () => rect(170, 25, 1100, 750);
  for (const node of [surface, overlay]) node.getAnimations = () => [];
  stubAnimate();
  return { overlay, surface, body, tile };
}

describe('the fold on the live window (096)', () => {
  it('grows the plate from the card, hides the card and shows the content late', () => {
    const { surface, overlay, body, tile } = stage(100);
    morph(surface, tile);
    const on = (node: Element) => played.find(entry => entry.node === node)!;
    expect(on(tile).keyframes).toEqual([{ opacity: 0 }]);
    expect(on(surface).keyframes).toEqual([
      {
        transform: transformBetween(tile.getBoundingClientRect(), surface.getBoundingClientRect())
      },
      {}
    ]);
    expect(on(overlay).options.pseudoElement).toBe('::before');
    expect(on(body).options.fill).toBe('backwards');
  });

  it('enters the usual way when the card is off screen', () => {
    const { surface, tile } = stage(-900);
    expect(morph(surface, tile)).toEqual([]);
    expect(played).toHaveLength(0);
  });

  it('folds into the card as it stands at closing, scrolled into view first, copying nothing', () => {
    const { surface, overlay, tile } = stage(-900);
    morph(surface, tile, true);
    expect(tile.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
    const fold = played.find(entry => entry.node === surface)!;
    expect(fold.keyframes).toEqual([
      {},
      { transform: transformBetween(rect(100, 100, 300, 200), surface.getBoundingClientRect()) }
    ]);
    expect(fold.options.fill).toBe('forwards');
    expect(overlay.style.pointerEvents).toBe('none');
    // A surface holding a canvas is not copied by the inventory's exit (Overlay.tsx).
    expect(surface.querySelector('canvas[hidden]')).toBeTruthy();
  });
});

function summary(): LaunchSummary {
  return {
    id: 'launch-one',
    version: '1',
    launchDate: null,
    offer: 'Offer',
    social: 'g1',
    creativeAlias: 'v5',
    method: 'catalog',
    workStatus: 'todo',
    assigneeId: null,
    budgets: [],
    generationState: 'running'
  };
}

describe('the card whose window closed last (096)', () => {
  it('carries the mark only when told, motion or not', () => {
    const card = () => document.querySelector('[data-launch-id="launch-one"]');
    const view = render(<LaunchCard value={summary()} onOpen={() => {}} recent />);
    expect(card()?.hasAttribute('data-recent')).toBe(true);
    view.rerender(<LaunchCard value={summary()} onOpen={() => {}} />);
    expect(card()?.hasAttribute('data-recent')).toBe(false);
  });
});
