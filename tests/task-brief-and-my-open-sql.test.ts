import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * 089 — a brief of 10 000 characters, and a person's open tasks counted
 * (supabase/migrations/20270122100000_task_brief_limit_and_my_open_count.sql).
 *
 * A brief is a launch order with a tracking address of 600–800 characters in it; two creatives'
 * worth did not fit 2 000. The count is what the Tasks tab shows the person the work is given to.
 */

const OWNER = '89100000-0000-4000-8000-000000000001';
const EDITOR = '89100000-0000-4000-8000-000000000002';
const STRANGER = '89100000-0000-4000-8000-000000000003';
const VIEWER = '89100000-0000-4000-8000-000000000004';

let harness: TeamTestDb;
let teamId: string;

beforeAll(async () => {
  harness = await createTeamTestDb();
  await createUser(harness, { id: OWNER, email: 'owner@brief.test', displayName: 'Owner' });
  await createUser(harness, { id: EDITOR, email: 'editor@brief.test', displayName: 'Editor' });
  await createUser(harness, {
    id: STRANGER,
    email: 'stranger@brief.test',
    displayName: 'Stranger'
  });
  await createUser(harness, { id: VIEWER, email: 'viewer@brief.test', displayName: 'Viewer' });
  await harness.root(`insert into public.admin_users (user_id) values ($1)`, [OWNER]);
  const rows = await harness.asUser<{ id: string }>(
    OWNER,
    'select id from public.create_team($1)',
    ['brief']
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

async function create(as: string, title: string, note: string | null, assignee: string | null) {
  const rows = await harness.asUser<{ id: string; note: string | null }>(
    as,
    'select id, note from public.create_team_task($1, $2, $3, $4)',
    [teamId, title, note, assignee]
  );
  return rows[0]!;
}

const count = async (as: string) =>
  Number(
    (
      await harness.asUser<{ n: number }>(as, 'select public.count_my_open_team_tasks($1) as n', [
        teamId
      ])
    )[0]!.n
  );

describe('a brief', () => {
  it('is kept whole at 10 000 characters and refused one character over, on create', async () => {
    const made = await create(OWNER, 'Long brief', 'б'.repeat(10_000), null);
    expect(made.note).toHaveLength(10_000);
    await expect(create(OWNER, 'Too long', 'б'.repeat(10_001), null)).rejects.toThrow(
      /INVALID_INPUT/
    );
  });

  it('is kept whole at 10 000 characters and refused one character over, on update', async () => {
    const made = await create(OWNER, 'Grows', 'short', null);
    const updated = await harness.asUser<{ note: string }>(
      OWNER,
      'select note from public.update_team_task($1, $2, $3::jsonb)',
      [teamId, made.id, JSON.stringify({ note: 'x'.repeat(10_000) })]
    );
    expect(updated[0]!.note).toHaveLength(10_000);
    await expect(
      harness.asUser(OWNER, 'select note from public.update_team_task($1, $2, $3::jsonb)', [
        teamId,
        made.id,
        JSON.stringify({ note: 'x'.repeat(10_001) })
      ])
    ).rejects.toThrow(/INVALID_INPUT/);
  });

  it('goes whole into a copy of the task', async () => {
    const made = await create(OWNER, 'Copied', 'y'.repeat(9_000), null);
    const copies = await harness.asUser<{ id: string }>(
      OWNER,
      'select unnest(public.copy_team_tasks($1, $2::uuid[])) as id',
      [teamId, [made.id]]
    );
    const copy = await harness.root<{ n: number }>(
      'select char_length(note) as n from public.team_tasks where id = $1',
      [copies[0]!.id]
    );
    expect(Number(copy[0]!.n)).toBe(9_000);
  });
});

describe('my open tasks', () => {
  it('counts the tasks given to me that are not done, and nobody else’s', async () => {
    const before = await count(EDITOR);
    const first = await create(OWNER, 'For the editor', null, EDITOR);
    const second = await create(OWNER, 'For the editor too', null, EDITOR);
    const third = await create(OWNER, 'Done already', null, EDITOR);
    await create(OWNER, 'Nobody’s', null, null);
    await create(OWNER, 'The owner’s own', null, OWNER);
    await harness.asUser(OWNER, 'select public.update_team_task($1, $2, $3::jsonb)', [
      teamId,
      second.id,
      JSON.stringify({ status: 'in_progress' })
    ]);
    await harness.asUser(EDITOR, 'select public.update_team_task($1, $2, $3::jsonb)', [
      teamId,
      third.id,
      JSON.stringify({ status: 'done' })
    ]);

    expect(await count(EDITOR)).toBe(before + 2);
    expect(await count(VIEWER)).toBe(0);

    await harness.asUser(EDITOR, 'select public.update_team_task($1, $2, $3::jsonb)', [
      teamId,
      first.id,
      JSON.stringify({ status: 'done' })
    ]);
    expect(await count(EDITOR)).toBe(before + 1);
  });

  it('is not told to someone outside the space', async () => {
    await expect(count(STRANGER)).rejects.toThrow(/PERMISSION_DENIED/);
  });
});
