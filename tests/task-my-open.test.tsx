// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { MyOpenTeamTasks } from '@video-compressor/shared';
import { parseMyOpenTeamTasks } from '@video-compressor/shared';
import { useMyOpenTasks } from '../apps/web/src/team/tasks/useMyOpenTasks';
import { announceTasksWritten } from '../apps/web/src/team/tasks/taskChangeEvents';

/**
 * 089, US4 — the Tasks tab says how much is on me, and a task given to me is said once.
 */

const TEAM = '89200000-0000-4000-8000-000000000001';
const ME = '89200000-0000-4000-8000-000000000002';
const TASK = '89200000-0000-4000-8000-000000000003';
const KEY = `soty.tasks.announced.${TEAM}.${ME}`;

const given = (assignedAt: string, over: Partial<NonNullable<MyOpenTeamTasks['latest']>> = {}) => ({
  id: TASK,
  title: 'Pro Caps TR (104tr)',
  assignedAt,
  assignedBy: '89200000-0000-4000-8000-000000000004',
  assignedByLabel: 'Author',
  ...over
});

function mount(answers: MyOpenTeamTasks[]) {
  const myOpenTasks = vi.fn(async () => answers[Math.min(calls++, answers.length - 1)]!);
  let calls = 0;
  const onArrived = vi.fn();
  const hook = renderHook(() =>
    useMyOpenTasks({ teamId: TEAM, userId: ME, client: { myOpenTasks }, live: false, onArrived })
  );
  return { ...hook, myOpenTasks, onArrived };
}

/** The person comes back to the tab; the watch asks again after its pause. */
const becomeVisible = async (read: { mock: { calls: unknown[] } }) => {
  const before = read.mock.calls.length;
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await waitFor(() => expect(read.mock.calls.length).toBe(before + 1), { timeout: 4_000 });
};

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('gives the count of what is on me', async () => {
  const { result } = mount([{ count: 3, latest: null }]);
  await waitFor(() => expect(result.current).toBe(3));
});

it('does not greet a browser that has never seen the space with an old task', async () => {
  const { result, onArrived } = mount([{ count: 1, latest: given('2026-12-01T10:00:00.000Z') }]);
  await waitFor(() => expect(result.current).toBe(1));
  expect(onArrived).not.toHaveBeenCalled();
  expect(localStorage.getItem(KEY)).not.toBeNull();
});

it('says a task given since the last one it said, once', async () => {
  localStorage.setItem(KEY, '2026-12-20T09:00:00.000Z');
  const newer = given('2026-12-20T10:00:00.000Z');
  const { result, onArrived, myOpenTasks } = mount([{ count: 2, latest: newer }]);
  await waitFor(() => expect(result.current).toBe(2));
  expect(onArrived).toHaveBeenCalledOnce();
  expect(onArrived).toHaveBeenCalledWith(newer);

  await becomeVisible(myOpenTasks);
  await waitFor(() => expect(result.current).toBe(2));
  expect(onArrived).toHaveBeenCalledOnce();
});

it('says a task given while the space was open', async () => {
  localStorage.setItem(KEY, '2026-12-20T09:00:00.000Z');
  const { result, onArrived, myOpenTasks } = mount([
    { count: 0, latest: null },
    { count: 1, latest: given('2026-12-20T11:00:00.000Z') }
  ]);
  await waitFor(() => expect(myOpenTasks).toHaveBeenCalledOnce());
  expect(onArrived).not.toHaveBeenCalled();

  await becomeVisible(myOpenTasks);
  await waitFor(() => expect(result.current).toBe(1));
  expect(onArrived).toHaveBeenCalledOnce();
});

it('counts again after a task is written in this browser', async () => {
  localStorage.setItem(KEY, '2026-12-20T09:00:00.000Z');
  const { result, myOpenTasks } = mount([
    { count: 3, latest: null },
    { count: 2, latest: null }
  ]);
  await waitFor(() => expect(result.current).toBe(3));
  act(() => announceTasksWritten());
  await waitFor(() => expect(result.current).toBe(2), { timeout: 4_000 });
  expect(myOpenTasks).toHaveBeenCalledTimes(2);
});

it('keeps the last count when a read fails', async () => {
  const myOpenTasks = vi
    .fn()
    .mockResolvedValueOnce({ count: 4, latest: null })
    .mockRejectedValue(new Error('TEAM_TRANSPORT_UNAVAILABLE'));
  const { result } = renderHook(() =>
    useMyOpenTasks({
      teamId: TEAM,
      userId: ME,
      client: { myOpenTasks },
      live: false,
      onArrived: vi.fn()
    })
  );
  await waitFor(() => expect(result.current).toBe(4));
  await becomeVisible(myOpenTasks);
  // The refusal is swallowed a tick after the call; the figure must still be the last one.
  await act(async () => {
    await Promise.resolve();
  });
  expect(result.current).toBe(4);
});

it('reads the answer of the database, and refuses one that is not it', () => {
  expect(parseMyOpenTeamTasks({ count: 2, latest: null })).toEqual({ count: 2, latest: null });
  expect(parseMyOpenTeamTasks({ count: 1, latest: given('2026-12-20T10:00:00+00:00') })).toEqual({
    count: 1,
    latest: given('2026-12-20T10:00:00+00:00')
  });
  expect(
    parseMyOpenTeamTasks({
      count: 1,
      latest: given('2026-12-20T10:00:00Z', { assignedByLabel: null })
    })?.latest?.assignedByLabel
  ).toBeNull();
  expect(parseMyOpenTeamTasks({ count: -1, latest: null })).toBeNull();
  expect(parseMyOpenTeamTasks({ count: 1, latest: { id: 'x' } })).toBeNull();
  expect(parseMyOpenTeamTasks(3)).toBeNull();
});
