// @vitest-environment jsdom
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { TeamTaskSummary } from '@video-compressor/shared';
import { useTasks } from '../apps/web/src/team/tasks/useTasks';

/** A task a teammate deleted leaves the board by itself, told by the signal of the space. */
type Heard = {
  filter: { event: string; table: string; filter?: string };
  tell: () => void;
};
const fixture = vi.hoisted(() => ({
  listTasks: vi.fn(),
  heard: [] as Heard[],
  status: (_value: string): void => undefined
}));
vi.mock('../apps/web/src/auth/AuthContext', () => ({
  useOptionalAuth: () => ({ user: { id: 'alice' } })
}));
vi.mock('../apps/web/src/team/TeamContext', () => ({
  useOptionalTeam: () => ({ permissions: { view: true } })
}));
vi.mock('../apps/web/src/lib/supabase', () => {
  const channel = {
    on: (_: string, filter: Heard['filter'], tell: Heard['tell']) => {
      fixture.heard.push({ filter, tell });
      return channel;
    },
    subscribe: (status: (value: string) => void) => {
      fixture.status = status;
      return channel;
    }
  };
  const client = { channel: () => channel, removeChannel: async () => undefined };
  return { getSupabaseClient: () => client };
});
vi.mock('../apps/web/src/api/team', () => ({
  teamApi: { listTasks: fixture.listTasks, createTask: vi.fn(), updateTask: vi.fn() }
}));

afterEach(() => {
  cleanup();
  localStorage.clear();
  fixture.heard.length = 0;
  fixture.listTasks.mockReset();
});

const row = (id: string) => ({ id, title: id, note: null, status: 'todo' }) as TeamTaskSummary;
const settle = () => act(() => new Promise<void>(done => setTimeout(done, 400)));

it('reads the board again on the signal of its space, once for a burst', async () => {
  fixture.listTasks.mockResolvedValue([row('one'), row('two')]);
  const { result } = renderHook(() => useTasks({ teamId: 'team', revision: 0 }));
  await waitFor(() => expect(result.current.tasks).toHaveLength(2));
  const reads = fixture.listTasks.mock.calls.length;
  // Heard by everyone online, whatever their space, if any of these came without the filter.
  expect(fixture.heard.every(({ filter }) => filter.filter === 'team_id=eq.team')).toBe(true);
  const signal = fixture.heard.find(
    ({ filter }) => filter.table === 'team_account_workspace_signals'
  )!;

  fixture.listTasks.mockResolvedValue([row('two')]);
  act(() => {
    signal.tell();
    signal.tell();
  });
  await waitFor(() => expect(result.current.tasks.map(task => task.id)).toEqual(['two']));
  await settle();
  expect(fixture.listTasks).toHaveBeenCalledTimes(reads + 1);

  // A stream of changes right after it is one more read, a moment later, and not one each.
  for (let i = 0; i < 4; i++) {
    act(() => signal.tell());
    await act(() => new Promise<void>(done => setTimeout(done, 100)));
  }
  expect(fixture.listTasks).toHaveBeenCalledTimes(reads + 1);
  await waitFor(() => expect(fixture.listTasks).toHaveBeenCalledTimes(reads + 2), {
    timeout: 2_500
  });
  await settle();
  expect(fixture.listTasks).toHaveBeenCalledTimes(reads + 2);
});

it('reads again once the channel is back, since what it missed is not replayed', async () => {
  fixture.listTasks.mockResolvedValue([row('one')]);
  const { result } = renderHook(() => useTasks({ teamId: 'team', revision: 0 }));
  await waitFor(() => expect(result.current.tasks).toHaveLength(1));
  act(() => fixture.status('SUBSCRIBED'));
  await settle();
  const reads = fixture.listTasks.mock.calls.length;
  act(() => fixture.status('CHANNEL_ERROR'));
  act(() => fixture.status('SUBSCRIBED'));
  await waitFor(() => expect(fixture.listTasks.mock.calls.length).toBeGreaterThan(reads));
});

it('moves the signal with every table a card is drawn from', () => {
  const folder = path.resolve(import.meta.dirname, '../supabase/migrations');
  const sql = readdirSync(folder)
    .filter(name => name.endsWith('.sql'))
    .map(name => readFileSync(path.join(folder, name), 'utf8'))
    .join('\n');
  const listed = /foreach t in array array\[([^\]]+)\] loop[^;]*trigger account_workspace_signal/iu;
  const tables = listed.exec(sql)?.[1] ?? '';
  for (const table of ['team_task_agents', 'team_account_agents', 'team_task_label_links'])
    expect(tables).toContain(`'${table}'`);
  expect(tables).toContain("'team_labels'");
  expect(sql).toMatch(
    /trigger account_workspace_signal after insert or update or delete on public\.team_tasks\b/iu
  );
});
