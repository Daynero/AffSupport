// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  QuickCatalogTimer,
  batchDurationMs,
  formatBatchDuration
} from '../apps/web/src/team/launches/QuickCatalogTimer';

/* Owner, 2026-12-05: a quick catalog batch shows how long it has been making, then how long it took. */

beforeEach(() => localStorage.setItem('language', 'en'));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it('writes minutes and seconds, and hours past an hour', () => {
  expect(formatBatchDuration(128_000)).toBe('2:08');
  expect(formatBatchDuration(5_000)).toBe('0:05');
  expect(formatBatchDuration(3_728_000)).toBe('1:02:08');
  expect(formatBatchDuration(-1)).toBe('0:00');
});

it('knows how long a batch took only once it finished', () => {
  expect(batchDurationMs('2026-12-05T14:00:00Z', '2026-12-05T14:02:08Z')).toBe(128_000);
  expect(batchDurationMs('2026-12-05T14:00:00Z', null)).toBeNull();
  expect(batchDurationMs(undefined, '2026-12-05T14:02:08Z')).toBeNull();
});

it('counts up while the batch works and says how long it took when done', () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-05T14:00:10Z'));
  const { rerender } = render(
    <QuickCatalogTimer createdAt="2026-12-05T14:00:00Z" finishedAt={null} />
  );
  expect(screen.getByRole('timer').textContent).toBe('0:10');
  act(() => {
    vi.advanceTimersByTime(5_000);
  });
  expect(screen.getByRole('timer').textContent).toBe('0:15');
  rerender(
    <QuickCatalogTimer createdAt="2026-12-05T14:00:00Z" finishedAt="2026-12-05T14:02:08Z" />
  );
  expect(screen.getByRole('timer').textContent).toBe('in 2:08');
});

it('shows nothing for a server that does not say when the batch started', () => {
  render(<QuickCatalogTimer createdAt={undefined} finishedAt={null} />);
  expect(screen.queryByRole('timer')).toBeNull();
});
