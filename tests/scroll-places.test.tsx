// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../apps/web/src/analytics/service.js', () => ({
  analytics: { track: vi.fn(), setLocale: vi.fn() }
}));

import {
  navigateTo,
  registerScrollPlaces,
  resetNavigationForTests,
  scrollPageToTop,
  useBrowserRoute
} from '../apps/web/src/lib/navigation';
import { parseTeamRoute } from '../apps/web/src/team/routes';
import { resetMotionQualityForTests } from '../apps/web/src/lib/motion-quality';

/*
 * 092 (US5): coming back to a section by its tab lands where it was left — keyed by the section
 * and, in the files, the open folder — and a route that names a file leaves the place to the file.
 */

function RouteProbe() {
  useBrowserRoute();
  return null;
}

let scrollTo: ReturnType<typeof vi.fn>;
const scrolledTo = (top: number) =>
  Object.defineProperty(window, 'scrollY', { configurable: true, value: top });

beforeEach(() => {
  resetNavigationForTests();
  resetMotionQualityForTests();
  history.replaceState(null, '', '/team/space-1/explorer');
  scrollTo = vi.fn((options: ScrollToOptions) => scrolledTo(options.top ?? 0));
  Object.defineProperty(window, 'scrollTo', { configurable: true, value: scrollTo });
  scrolledTo(0);
  registerScrollPlaces(route => {
    const parsed = parseTeamRoute(route);
    if (parsed?.kind !== 'space' || parsed.query.itemId) return null;
    return `${parsed.section}|${parsed.section === 'explorer' ? (parsed.query.folderId ?? '') : ''}`;
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('scroll by place', () => {
  it('returns to where a section was left when its tab is pressed again', () => {
    render(<RouteProbe />);
    scrolledTo(640);
    act(() => navigateTo('/team/space-1/tasks'));
    expect(scrollTo).toHaveBeenLastCalledWith(expect.objectContaining({ top: 0 }));
    act(() => navigateTo('/team/space-1/explorer'));
    expect(scrollTo).toHaveBeenLastCalledWith(expect.objectContaining({ top: 640 }));
  });

  it('keeps one place per folder', () => {
    history.replaceState(null, '', '/team/space-1/explorer?folder=a');
    render(<RouteProbe />);
    scrolledTo(300);
    act(() => navigateTo('/team/space-1/tasks'));
    act(() => navigateTo('/team/space-1/explorer?folder=b'));
    expect(scrollTo).toHaveBeenLastCalledWith(expect.objectContaining({ top: 0 }));
    scrolledTo(90);
    act(() => navigateTo('/team/space-1/tasks'));
    act(() => navigateTo('/team/space-1/explorer?folder=a'));
    expect(scrollTo).toHaveBeenLastCalledWith(expect.objectContaining({ top: 300 }));
    act(() => navigateTo('/team/space-1/tasks'));
    act(() => navigateTo('/team/space-1/explorer?folder=b'));
    expect(scrollTo).toHaveBeenLastCalledWith(expect.objectContaining({ top: 90 }));
  });

  it('leaves a route that names a file to the file', () => {
    render(<RouteProbe />);
    scrolledTo(640);
    act(() => navigateTo('/team/space-1/tasks'));
    scrollTo.mockClear();
    act(() => navigateTo('/team/space-1/explorer?item=file-1'));
    expect(scrollTo).not.toHaveBeenCalledWith(expect.objectContaining({ top: 640 }));
  });

  it('does not move a page that stays in its place', () => {
    render(<RouteProbe />);
    scrolledTo(640);
    act(() => navigateTo('/team/space-1/explorer?q=ab', { replace: true }));
    expect(scrollTo).not.toHaveBeenCalledWith(expect.objectContaining({ top: 640 }));
  });
});

describe('the tab pressed again', () => {
  it('goes to the top at once under reduced motion', () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
    );
    scrolledTo(500);
    scrollPageToTop();
    expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ top: 0 }));
    expect(window.scrollY).toBe(0);
  });

  it('does nothing at the top already', () => {
    scrollPageToTop();
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('travels over frames when motion is welcome', () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
    );
    document.documentElement.style.setProperty('--motion-base', '200ms');
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) =>
      frames.push(callback)
    );
    scrolledTo(400);
    scrollPageToTop();
    expect(window.scrollY).toBe(400);
    expect(frames.length).toBe(1);
    document.documentElement.style.removeProperty('--motion-base');
  });
});
