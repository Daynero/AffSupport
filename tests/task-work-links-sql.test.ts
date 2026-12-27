import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * 089 — the work started from a task is written down against it
 * (supabase/migrations/20270122300000_task_work_links.sql).
 */

const OWNER = '89300000-0000-4000-8000-000000000001';
const EDITOR = '89300000-0000-4000-8000-000000000002';
const STRANGER = '89300000-0000-4000-8000-000000000003';
const VIEWER = '89300000-0000-4000-8000-000000000004';
const KEY = '89300000-0000-4000-8000-0000000000a1';
const OWNER_KEY = '89300000-0000-4000-8000-0000000000a2';

let harness: TeamTestDb;
let teamId: string;

beforeAll(async () => {
  harness = await createTeamTestDb();
  await createUser(harness, { id: OWNER, email: 'owner@work.test', displayName: 'Owner' });
  await createUser(harness, { id: EDITOR, email: 'editor@work.test', displayName: 'Editor' });
  await createUser(harness, { id: STRANGER, email: 'stranger@work.test', displayName: 'Stranger' });
  await createUser(harness, { id: VIEWER, email: 'viewer@work.test', displayName: 'Viewer' });
  await harness.root(`insert into public.admin_users (user_id) values ($1)`, [OWNER]);
  const rows = await harness.asUser<{ id: string }>(
    OWNER,
    'select id from public.create_team($1)',
    ['work']
  );
  teamId = rows[0]!.id;
  await harness.root(
    `insert into public.team_members (team_id, user_id, base_role) values ($1, $2, 'editor'), ($1, $3, 'viewer')`,
    [teamId, EDITOR, VIEWER]
  );
}, 60_000);

afterAll(async () => {
  await harness?.close();
});

async function task(title: string) {
  const rows = await harness.asUser<{ id: string }>(
    OWNER,
    'select id from public.create_team_task($1, $2, null, $3)',
    [teamId, title, EDITOR]
  );
  return rows[0]!.id;
}

async function attempt(actor: string, key: string, states: string[]) {
  const rows = await harness.root<{ id: string }>(
    `insert into private.quick_catalog_attempts (team_id, actor_id, attempt_key)
     values ($1, $2, $3) returning id`,
    [teamId, actor, key]
  );
  const id = rows[0]!.id;
  for (const [index, state] of states.entries()) {
    await harness.root(
      `insert into private.quick_catalog_rows (attempt_id, team_id, ordinal, request, state)
       values ($1, $2, $3, '{}'::jsonb, $4)`,
      [id, teamId, index + 1, state]
    );
  }
  return id;
}

const link = (as: string, taskId: string, key: string | null, launch: string | null = null) =>
  harness.asUser<{ result: { status: string; moved: boolean } }>(
    as,
    'select public.link_team_task_work($1, $2, $3, $4) as result',
    [teamId, taskId, key, launch]
  );

interface Work {
  catalogs: {
    attemptId: string;
    ordinal: number;
    state: string;
    name: string | null;
    url: string | null;
    startedBy: string;
    startedByLabel: string;
  }[];
  launches: string[];
}

const work = async (as: string, taskId: string) =>
  (
    await harness.asUser<{ result: Work }>(
      as,
      'select public.list_team_task_work($1, $2) as result',
      [teamId, taskId]
    )
  )[0]!.result;

describe('the work started from a task', () => {
  let taskId: string;
  let attemptId: string;

  it('is written against the task, and a task that was «to do» is now «in progress»', async () => {
    taskId = await task('запуск vid');
    attemptId = await attempt(EDITOR, KEY, ['running', 'pending', 'canceled']);
    const rows = await link(EDITOR, taskId, KEY);
    expect(rows[0]!.result).toEqual({ status: 'in_progress', moved: true });
    const stored = await harness.root<{ status: string }>(
      'select status from public.team_tasks where id = $1',
      [taskId]
    );
    expect(stored[0]!.status).toBe('in_progress');
  });

  it('shows the task its catalogs — to everyone who sees the task, without the canceled row', async () => {
    for (const reader of [OWNER, VIEWER]) {
      const found = await work(reader, taskId);
      expect(found.launches).toEqual([]);
      expect(found.catalogs.map(row => [row.attemptId, row.ordinal, row.state])).toEqual([
        [attemptId, 1, 'running'],
        [attemptId, 2, 'pending']
      ]);
      expect(found.catalogs[0]!.startedBy).toBe(EDITOR);
      expect(found.catalogs[0]!.startedByLabel).toBe('Editor');
      expect(found.catalogs[0]!.url).toBeNull();
    }
  });

  it('linking twice is one link, and never moves a task back', async () => {
    await harness.asUser(EDITOR, `select public.update_team_task($1, $2, $3::jsonb)`, [
      teamId,
      taskId,
      JSON.stringify({ status: 'done' })
    ]);
    const rows = await link(EDITOR, taskId, KEY);
    expect(rows[0]!.result).toEqual({ status: 'done', moved: false });
    expect((await work(OWNER, taskId)).catalogs).toHaveLength(2);
  });

  it('says which task an attempt belongs to', async () => {
    const rows = await harness.asUser<{ result: unknown[] }>(
      VIEWER,
      'select public.list_team_work_tasks($1, $2::uuid[]) as result',
      [teamId, `{${attemptId}}`]
    );
    expect(rows[0]!.result).toEqual([
      { attemptId, launchId: null, taskId, title: 'запуск vid', status: 'done' }
    ]);
  });

  it('refuses somebody else’s attempt, an unknown task, both or neither', async () => {
    const other = await task('other');
    await attempt(OWNER, OWNER_KEY, ['ready']);
    await expect(link(EDITOR, other, OWNER_KEY)).rejects.toThrow(/NOT_FOUND/u);
    await expect(link(EDITOR, STRANGER, KEY)).rejects.toThrow(/NOT_FOUND/u);
    await expect(link(EDITOR, other, null)).rejects.toThrow(/INVALID_INPUT/u);
    await expect(link(EDITOR, other, KEY, OWNER)).rejects.toThrow(/INVALID_INPUT/u);
    await expect(link(EDITOR, other, null, OWNER)).rejects.toThrow(/NOT_FOUND/u);
  });

  it('refuses a viewer to write and a stranger to read', async () => {
    await expect(link(VIEWER, taskId, KEY)).rejects.toThrow(/PERMISSION_DENIED/u);
    await expect(work(STRANGER, taskId)).rejects.toThrow(/PERMISSION_DENIED/u);
    await expect(
      harness.asUser(STRANGER, 'select public.list_team_work_tasks($1) as result', [teamId])
    ).rejects.toThrow(/PERMISSION_DENIED/u);
    // The tables answer only through the functions.
    const direct = await harness.root<{ quick: boolean; launches: boolean }>(
      `select has_table_privilege('authenticated', 'public.team_task_quick_catalogs', 'select') as quick,
              has_table_privilege('authenticated', 'public.team_task_launches', 'select') as launches`
    );
    expect(direct[0]).toEqual({ quick: false, launches: false });
  });

  it('a deleted task takes its links and leaves the attempt; the cleanup stays covered', async () => {
    await harness.root('delete from public.team_tasks where id = $1', [taskId]);
    const links = await harness.root<{ n: number }>(
      'select count(*)::int as n from public.team_task_quick_catalogs where attempt_id = $1',
      [attemptId]
    );
    expect(links[0]!.n).toBe(0);
    const attempts = await harness.root<{ n: number }>(
      'select count(*)::int as n from private.quick_catalog_attempts where id = $1',
      [attemptId]
    );
    expect(attempts[0]!.n).toBe(1);
    const covered = await harness.root<{ ok: boolean }>(
      'select private.task_cleanup_coverage_verified() as ok'
    );
    expect(covered[0]!.ok).toBe(true);
  });
});
