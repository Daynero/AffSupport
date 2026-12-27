// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const seam = vi.hoisted(() => ({ track: vi.fn() }));
vi.mock('../apps/web/src/analytics/service', () => ({
  analytics: { track: seam.track, journalContext: () => ({ userId: 'actor' }) }
}));
import { withReadDeadline } from '../apps/web/src/team/readCoordinator';

let visibility: DocumentVisibilityState = 'visible';
const show = (state: DocumentVisibilityState) => {
  visibility = state;
  document.dispatchEvent(new Event('visibilitychange'));
};
const timeouts = () => seam.track.mock.calls.filter(([event]) => event === 'error_occurred');

beforeEach(() => {
  vi.useFakeTimers();
  seam.track.mockReset();
  visibility = 'visible';
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('counts the term only while the tab is on screen (092, FR-003)', async () => {
  let outcome: unknown = 'pending';
  void withReadDeadline(() => new Promise<never>(() => {}), new AbortController().signal).catch(
    cause => (outcome = cause)
  );
  await vi.advanceTimersByTimeAsync(5_000);
  show('hidden');
  // A whole minute in the background: the read is still waiting, nothing is reported.
  await vi.advanceTimersByTimeAsync(60_000);
  expect(outcome).toBe('pending');
  show('visible');
  await vi.advanceTimersByTimeAsync(9_999);
  expect(outcome).toBe('pending');
  await vi.advanceTimersByTimeAsync(1);
  expect(outcome).toMatchObject({ code: 'WORKSPACE_READ_TIMEOUT' });
  expect(timeouts()).toHaveLength(1);
  expect(timeouts()[0]![1]).toMatchObject({ flow_step: 'read_visible_online' });
});

it('a read started in a hidden tab begins its term when the tab is shown', async () => {
  visibility = 'hidden';
  let outcome: unknown = 'pending';
  void withReadDeadline(() => new Promise<never>(() => {}), new AbortController().signal).catch(
    cause => (outcome = cause)
  );
  await vi.advanceTimersByTimeAsync(120_000);
  expect(outcome).toBe('pending');
  show('visible');
  await vi.advanceTimersByTimeAsync(15_000);
  expect(outcome).toMatchObject({ code: 'WORKSPACE_READ_TIMEOUT' });
});

it('a term that ends long past its time (the computer slept) still ends the read, unreported', async () => {
  let outcome: unknown = 'pending';
  void withReadDeadline(() => new Promise<never>(() => {}), new AbortController().signal).catch(
    cause => (outcome = cause)
  );
  // Asleep: the wall clock moves on, the timer does not.
  vi.setSystemTime(Date.now() + 3_600_000);
  await vi.advanceTimersByTimeAsync(15_000);
  expect(outcome).toMatchObject({ code: 'WORKSPACE_READ_TIMEOUT' });
  expect(timeouts()).toHaveLength(0);
});

it('a read that answers in time leaves nothing behind', async () => {
  const listeners = vi.spyOn(document, 'removeEventListener');
  await expect(withReadDeadline(async () => 'rows', new AbortController().signal)).resolves.toBe(
    'rows'
  );
  expect(listeners).toHaveBeenCalledWith('visibilitychange', expect.any(Function));
  await vi.advanceTimersByTimeAsync(30_000);
  expect(timeouts()).toHaveLength(0);
});
