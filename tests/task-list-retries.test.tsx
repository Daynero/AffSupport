// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { TeamTaskSummary } from '@video-compressor/shared';
import { useTasks } from '../apps/web/src/team/tasks/useTasks';

/*
 * 089: the board's list asks again by itself after a failed read. In production this read failing
 * in transport was the most frequent error of Tasks, and the board stood under «could not load»
 * until something else made it read.
 */

const fixture = vi.hoisted(() => ({ listTasks: vi.fn() }));
vi.mock('../apps/web/src/auth/AuthContext', () => ({
  useOptionalAuth: () => ({ user: { id: 'alice' } })
}));
vi.mock('../apps/web/src/team/TeamContext', () => ({
  useOptionalTeam: () => ({ permissions: { view: true } })
}));
vi.mock('../apps/web/src/lib/supabase', () => ({ getSupabaseClient: () => null }));
vi.mock('../apps/web/src/api/team', () => ({
  teamApi: { listTasks: fixture.listTasks, createTask: vi.fn(), updateTask: vi.fn() }
}));

const row = { id: 'one', title: 'Pro Caps TR', note: null, status: 'todo' } as TeamTaskSummary;
const transport = () => Promise.reject(new Error('TEAM_TRANSPORT_UNAVAILABLE'));

beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.useRealTimers();
  vi.resetAllMocks();
});

const pass = (milliseconds: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(milliseconds);
  });

it('asks again after a failed read, and never says it failed when the second answer comes', async () => {
  fixture.listTasks.mockImplementationOnce(transport).mockResolvedValue([row]);
  const view = renderHook(() => useTasks({ teamId: 'team' }));
  await waitFor(() => expect(fixture.listTasks).toHaveBeenCalledOnce());
  await pass(100);
  // Still waiting, not failed and not empty.
  expect(view.result.current.error).toBeNull();
  expect(view.result.current.loading).toBe(true);

  await pass(1_600);
  await waitFor(() => expect(view.result.current.tasks).toHaveLength(1));
  expect(view.result.current.error).toBeNull();
  expect(view.result.current.loading).toBe(false);
  expect(fixture.listTasks).toHaveBeenCalledTimes(2);
});

it('says the list failed once its quiet tries are spent, and reads when the network is back', async () => {
  fixture.listTasks.mockImplementation(transport);
  const view = renderHook(() => useTasks({ teamId: 'team' }));
  await waitFor(() => expect(fixture.listTasks).toHaveBeenCalledOnce());
  await pass(1_600);
  await waitFor(() => expect(fixture.listTasks).toHaveBeenCalledTimes(2));
  expect(view.result.current.error).toBeNull();
  await pass(5_100);
  await waitFor(() => expect(fixture.listTasks).toHaveBeenCalledTimes(3));
  await waitFor(() => expect(view.result.current.error).toBe('TEAM_TRANSPORT_UNAVAILABLE'));
  expect(view.result.current.loading).toBe(false);

  // No fourth try by the clock.
  await pass(20_000);
  expect(fixture.listTasks).toHaveBeenCalledTimes(3);

  fixture.listTasks.mockResolvedValue([row]);
  act(() => {
    window.dispatchEvent(new Event('online'));
  });
  await waitFor(() => expect(view.result.current.tasks).toHaveLength(1));
  expect(view.result.current.error).toBeNull();
});

it('does not ask again for an answer that would be the same', async () => {
  fixture.listTasks.mockImplementation(() => Promise.reject(new Error('PERMISSION_DENIED')));
  const view = renderHook(() => useTasks({ teamId: 'team' }));
  await waitFor(() => expect(view.result.current.error).toBe('PERMISSION_DENIED'));
  await pass(20_000);
  expect(fixture.listTasks).toHaveBeenCalledOnce();
});
