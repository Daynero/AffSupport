// @vitest-environment jsdom
import { StrictMode } from 'react';
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useWaits } from '../apps/web/src/team/explorer/useWaits';

/*
 * A finished placeholder waits a moment for its real row. The wait outlived the explorer: on a
 * slow Mac it fired into a closed page («window is not defined», CI run 51331306487).
 */
beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it('runs what waits while the screen is open', () => {
  const { result } = renderHook(() => useWaits(), { wrapper: StrictMode });
  const run = vi.fn();
  result.current(run, 500);
  vi.advanceTimersByTime(499);
  expect(run).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(run).toHaveBeenCalledTimes(1);
});

it('leaves nothing waiting once the screen is closed, nor starts anything new', () => {
  const { result, unmount } = renderHook(() => useWaits());
  const run = vi.fn();
  result.current(run, 500);
  unmount();
  result.current(run, 500);
  expect(vi.getTimerCount()).toBe(0);
  vi.advanceTimersByTime(1_000);
  expect(run).not.toHaveBeenCalled();
});
