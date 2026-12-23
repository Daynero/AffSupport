import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/** 20270215100000 — a repeated request answers with what the first one made. */
let db: TeamTestDb;
let team: string;
let agent: string;
const OWNER = '27021500-0000-4000-8000-000000000001';
const STRANGER = '27021500-0000-4000-8000-000000000002';

type AgentJson = { id: string; runs: { id: string; note: string }[] };

const makeTask = async (request: string | null, title: string, user: string | null = OWNER) =>
  (
    await db.asUser<{ id: string; title: string }>(
      user,
      'select id, title from public.create_team_task_once($1, $2, $3, $4)',
      [team, request, title, 'Brief']
    )
  )[0]!;
const makeRun = async (request: string, note: string, user: string | null = OWNER) =>
  (
    await db.asUser<{ agent: AgentJson }>(
      user,
      'select public.add_team_agent_run_once($1, $2, $3, $4) as agent',
      [team, request, agent, note]
    )
  )[0]!.agent;
const tasksNamed = async (title: string) =>
  (
    await db.root('select 1 from public.team_tasks where team_id = $1 and title = $2', [
      team,
      title
    ])
  ).length;

beforeAll(async () => {
  db = await createTeamTestDb();
  await createUser(db, { id: OWNER, email: 'owner@once.test' });
  await createUser(db, { id: STRANGER, email: 'stranger@once.test' });
  await db.root('insert into public.admin_users(user_id) values ($1)', [OWNER]);
  team = (await db.asUser<{ id: string }>(OWNER, "select id from public.create_team('Once')"))[0]!
    .id;
  const account = (
    await db.asUser<{ id: string }>(OWNER, 'select id from public.create_team_account($1, $2)', [
      team,
      'v31'
    ])
  )[0]!.id;
  agent = (
    await db.asUser<{ id: string }>(
      OWNER,
      "select public.add_team_account_agent($1, $2, $3)->>'id' as id",
      [team, account, '1000098765434']
    )
  )[0]!.id;
}, 120_000);
afterAll(async () => {
  await db?.close();
});

it('makes one task for one request, however often it is sent', async () => {
  const request = crypto.randomUUID();
  const first = await makeTask(request, 'Sent twice');
  expect(await makeTask(request, 'Sent twice')).toEqual(first);
  expect(await tasksNamed('Sent twice')).toBe(1);
  // The same words under another id are another task.
  await makeTask(crypto.randomUUID(), 'Sent twice');
  expect(await tasksNamed('Sent twice')).toBe(2);
});

it('makes the task again when the first one was deleted since', async () => {
  const request = crypto.randomUUID();
  const first = await makeTask(request, 'Deleted since');
  await db.asUser(OWNER, 'select * from public.delete_team_task($1, $2)', [team, first.id]);
  const second = await makeTask(request, 'Deleted since');
  expect(second.id).not.toBe(first.id);
  expect((await makeTask(request, 'Deleted since')).id).toBe(second.id);
});

it('makes one run for one request, and two for two with the same words', async () => {
  const request = crypto.randomUUID();
  const first = await makeRun(request, 'Pro Caps');
  const again = await makeRun(request, 'Pro Caps');
  expect(first.runs).toHaveLength(1);
  expect(again.runs.map(run => run.id)).toEqual(first.runs.map(run => run.id));
  const other = await makeRun(crypto.randomUUID(), 'Pro Caps');
  expect(other.runs).toHaveLength(2);

  await db.asUser(OWNER, 'select public.delete_team_agent_run($1, $2)', [team, first.runs[0]!.id]);
  expect((await makeRun(request, 'Pro Caps')).runs).toHaveLength(2);
  expect((await makeRun(request, 'Pro Caps')).runs).toHaveLength(2);
});

it('refuses one id for two different requests, an empty id, and anyone who may not edit', async () => {
  const request = crypto.randomUUID();
  await makeTask(request, 'First words');
  await expect(makeTask(request, 'Other words')).rejects.toThrow('INVALID_INPUT');
  await expect(makeRun(request, 'First words')).rejects.toThrow('INVALID_INPUT');
  await expect(makeTask(null, 'No id')).rejects.toThrow('INVALID_INPUT');
  await expect(makeTask(request, 'First words', STRANGER)).rejects.toThrow('PERMISSION_DENIED');
  await expect(makeTask(request, 'First words', null)).rejects.toThrow('PERMISSION_DENIED');
  await expect(makeRun(request, 'First words', STRANGER)).rejects.toThrow('PERMISSION_DENIED');
});

it('leaves no receipt behind a refusal, and drops a day-old one at the next write', async () => {
  const refused = crypto.randomUUID();
  await expect(makeTask(refused, '   ')).rejects.toThrow('INVALID_INPUT');
  const receipts = () =>
    db.root<{ request_id: string }>('select request_id from private.write_once_receipts');
  expect((await receipts()).map(row => row.request_id)).not.toContain(refused);
  await db.root("update private.write_once_receipts set created_at = now() - interval '2 days'");
  const last = crypto.randomUUID();
  await makeTask(last, 'Newest');
  expect((await receipts()).map(row => row.request_id)).toEqual([last]);
});

it('keeps the receipts closed and out of the attachment-cleanup inventory', async () => {
  const [table] = await db.root<{ enabled: boolean; forced: boolean }>(
    `select relrowsecurity as enabled, relforcerowsecurity as forced from pg_class
     where oid = 'private.write_once_receipts'::regclass`
  );
  expect(table).toEqual({ enabled: true, forced: true });
  const [state] = await db.root<{ verified: boolean }>(
    'select private.task_cleanup_coverage_verified() as verified'
  );
  expect(state!.verified).toBe(true);
});
