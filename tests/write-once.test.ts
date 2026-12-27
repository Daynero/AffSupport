import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const seam = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('../apps/web/src/lib/supabase', () => ({
  requireSupabaseClient: () => ({ rpc: seam.rpc }),
  getSupabaseClient: () => null,
  withFreshSession: async (fn: () => unknown) => fn()
}));
import { teamApi } from '../apps/web/src/api/team';
import {
  WRITE_ONCE_KEEP_MS,
  WRITE_ONCE_PAUSES_MS,
  writeOnce
} from '../apps/web/src/api/write-once';

const ID = '60000000-0000-4000-8000-000000000191';
const TEAM = '60000000-0000-4000-8000-000000000192';
const row = {
  id: ID,
  team_id: TEAM,
  created_by: ID,
  title: 'Launch',
  note: null,
  assignee_id: null,
  assignee_label_snapshot: null,
  status: 'todo',
  progress_max: 100,
  progress_value: 0,
  progress_manually_set: false,
  created_at: '2026-10-01T10:00:00Z',
  updated_at: '2026-10-01T10:00:00Z',
  completed_at: null
};
const LOST = { data: null, error: { code: '', message: 'TypeError: Failed to fetch' } };
const MADE = { data: row, error: null };
const PAUSES = WRITE_ONCE_PAUSES_MS.reduce((sum, ms) => sum + ms, 0);
const requests = () =>
  seam.rpc.mock.calls.map(([name, args]) => [name, (args as { p_request?: string }).p_request]);

beforeEach(() => {
  vi.useFakeTimers();
  seam.rpc.mockReset();
});
afterEach(() => {
  // Nothing kept by one case is left for the next.
  vi.advanceTimersByTime(WRITE_ONCE_KEEP_MS + 1);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('asks for a lost answer again under the same request id, and nobody sees an error', async () => {
  seam.rpc.mockResolvedValueOnce(LOST).mockResolvedValueOnce(MADE);
  const made = teamApi.createTask({ teamId: TEAM, title: 'Launch' });
  await vi.advanceTimersByTimeAsync(PAUSES);
  await expect(made).resolves.toMatchObject({ id: ID });
  const [first, second] = requests();
  expect(first![0]).toBe('create_team_task_once');
  expect(first![1]).toMatch(/^[0-9a-f-]{36}$/u);
  expect(second).toEqual(first);
  expect(seam.rpc).toHaveBeenCalledTimes(2);
});

it('keeps the id for the person who presses again, and gives the next task its own', async () => {
  seam.rpc.mockResolvedValue(LOST);
  const lost = teamApi.createTask({ teamId: TEAM, title: 'Pressed again' });
  const refused = expect(lost).rejects.toMatchObject({ code: 'TEAM_TRANSPORT_UNAVAILABLE' });
  await vi.advanceTimersByTimeAsync(PAUSES);
  await refused;
  expect(seam.rpc).toHaveBeenCalledTimes(1 + WRITE_ONCE_PAUSES_MS.length);

  seam.rpc.mockResolvedValue(MADE);
  await teamApi.createTask({ teamId: TEAM, title: 'Pressed again' });
  await teamApi.createTask({ teamId: TEAM, title: 'Pressed again' });
  const ids = requests().map(([, id]) => id);
  expect(new Set(ids.slice(0, -1)).size).toBe(1);
  expect(ids.at(-1)).not.toBe(ids[0]);
});

it('does not take another task for the lost one', async () => {
  seam.rpc.mockResolvedValue(LOST);
  const lost = expect(teamApi.createTask({ teamId: TEAM, title: 'One' })).rejects.toThrow();
  await vi.advanceTimersByTimeAsync(PAUSES);
  await lost;
  const first = requests()[0]![1];
  seam.rpc.mockReset().mockResolvedValue(MADE);
  await teamApi.createTask({ teamId: TEAM, title: 'Two' });
  expect(requests()[0]![1]).not.toBe(first);
});

it('does not repeat a refusal', async () => {
  seam.rpc.mockResolvedValue({
    data: null,
    error: { code: '42501', message: 'PERMISSION_DENIED' }
  });
  await expect(teamApi.createTask({ teamId: TEAM, title: 'No' })).rejects.toMatchObject({
    code: 'PERMISSION_DENIED'
  });
  expect(seam.rpc).toHaveBeenCalledOnce();
});

it('asks a server without the function the old way, once, and does not repeat that', async () => {
  seam.rpc.mockImplementation(async (name: string) =>
    name === 'create_team_task_once'
      ? { data: null, error: { code: 'PGRST202', message: 'Could not find the function' } }
      : LOST
  );
  await expect(teamApi.createTask({ teamId: TEAM, title: 'Old' })).rejects.toMatchObject({
    code: 'TEAM_TRANSPORT_UNAVAILABLE'
  });
  expect(requests().map(([name]) => name)).toEqual(['create_team_task_once', 'create_team_task']);
});

it('forgets a lost request in time, and does not wait while the computer is offline', async () => {
  const seen: string[] = [];
  const gone = async (id: string) => {
    seen.push(id);
    throw new Error('lost');
  };
  vi.stubGlobal('navigator', { onLine: false });
  await expect(writeOnce('x', gone, () => true)).rejects.toThrow('lost');
  await expect(writeOnce('x', gone, () => true)).rejects.toThrow('lost');
  expect(seen[1]).toBe(seen[0]);
  vi.advanceTimersByTime(WRITE_ONCE_KEEP_MS + 1);
  await expect(writeOnce('x', gone, () => true)).rejects.toThrow('lost');
  expect(seen[2]).not.toBe(seen[0]);
});
