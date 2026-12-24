import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * 20270311120000 (О5): the settings a restore writes over stay in the launch's history.
 */
let db: TeamTestDb, team: string, launch: string;
const ACTOR = '75000000-0000-4000-8000-000000000001',
  STRANGER = '75000000-0000-4000-8000-000000000002';

const draft = (config: Record<string, unknown>) =>
  db.root('update public.team_launches set draft_config=$2::jsonb where id=$1', [
    launch,
    JSON.stringify(config)
  ]);
const keep = async (actor = ACTOR, notes = false) =>
  (
    await db.asUser<{ v: { kept: boolean } }>(
      actor,
      'select public.keep_launch_draft($1,$2,$3) v',
      [team, launch, notes]
    )
  )[0]!.v.kept;
const list = async (actor = ACTOR) =>
  (
    await db.asUser<{ v: Array<{ id: string; createdAt: string; config: { age: number } }> }>(
      actor,
      'select public.list_launch_draft_snapshots($1,$2) v',
      [team, launch]
    )
  )[0]!.v;

beforeAll(async () => {
  db = await createTeamTestDb();
  await createUser(db, { id: ACTOR, email: 'launch-draft@example.invalid' });
  await createUser(db, { id: STRANGER, email: 'launch-draft-stranger@example.invalid' });
  await db.root('insert into public.admin_users(user_id) values ($1)', [ACTOR]);
  team = (
    await db.asUser<{ id: string }>(ACTOR, "select id from public.create_team('Draft history')")
  )[0]!.id;
  launch = (
    await db.root<{ id: string }>(
      'insert into public.team_launches(team_id,created_by) values($1,$2) returning id',
      [team, ACTOR]
    )
  )[0]!.id;
}, 240_000);
afterAll(async () => {
  await db?.close();
});

it('keeps nothing of an empty draft', async () => {
  expect(await keep()).toBe(false);
  expect(await list()).toEqual([]);
});

it('keeps each draft once, the newest first', async () => {
  for (const age of [21, 22, 21]) {
    await draft({ age });
    expect(await keep()).toBe(true);
  }
  expect((await list()).map(row => row.config.age)).toEqual([21, 22]);
});

it('keeps no copy of settings a version already holds', async () => {
  await db.root(
    `insert into public.team_launch_revisions(team_id,launch_id,revision_no,result_kind,config,sources,original_url,generated_url,sub_values,created_by)
     values($1,$2,1,'generated','{"age":30}','{}','https://a.invalid','https://a.invalid','{}',$3)`,
    [team, launch, ACTOR]
  );
  await draft({ age: 30 });
  expect(await keep()).toBe(false);
  // A restore does not touch notes, so they do not make other settings of these.
  await draft({
    age: 30,
    notes: [{ id: '75000000-0000-4000-8000-00000000000a', title: '', text: 'n' }]
  });
  expect(await keep()).toBe(false);
  expect((await list()).map(row => row.config.age)).toEqual([21, 22]);
  // One that writes the person's own notes over them does: they are kept, once.
  expect(await keep(ACTOR, true)).toBe(true);
  expect(await keep(ACTOR, true)).toBe(true);
  expect((await list()).map(row => row.config.age)).toEqual([30, 21, 22]);
  await db.root('delete from private.launch_draft_snapshots where launch_id=$1 and config ? $2', [
    launch,
    'notes'
  ]);
});

it('keeps a copy of settings whose version the history no longer lists', async () => {
  await db.root(
    `insert into public.team_launch_revisions(team_id,launch_id,revision_no,result_kind,config,sources,original_url,generated_url,sub_values,created_by)
     select $1,$2,n,'generated',jsonb_build_object('age',1000+n),'{}','https://a.invalid','https://a.invalid','{}',$3
       from generate_series(2,51) n`,
    [team, launch, ACTOR]
  );
  await draft({ age: 1002 });
  expect(await keep()).toBe(false);
  await draft({ age: 30 });
  expect(await keep()).toBe(true);
  expect((await list())[0]!.config.age).toBe(30);
});

it('keeps the newest twenty', async () => {
  for (let age = 40; age < 62; age += 1) {
    await draft({ age });
    await keep();
  }
  const ages = (await list()).map(row => row.config.age);
  expect(ages).toHaveLength(20);
  expect(ages[0]).toBe(61);
  expect(ages.at(-1)).toBe(42);
});

it('answers neither a stranger nor a direct read', async () => {
  await expect(keep(STRANGER)).rejects.toThrow(/PERMISSION_DENIED/u);
  await expect(list(STRANGER)).rejects.toThrow(/PERMISSION_DENIED/u);
  // The harness never leaves the superuser, so the grants are read, not tried.
  expect(
    await db.root(
      `select has_table_privilege('authenticated','private.launch_draft_snapshots','select,insert,update,delete') "table",
         has_function_privilege('anon','public.keep_launch_draft(uuid,uuid)','execute') keep,
         has_function_privilege('anon','public.list_launch_draft_snapshots(uuid,uuid)','execute') list,
         has_function_privilege('authenticated','public.keep_launch_draft(uuid,uuid)','execute') member`
    )
  ).toEqual([{ table: false, keep: false, list: false, member: true }]);
});

it('goes with its launch', async () => {
  await db.root('delete from public.team_launch_revisions where launch_id=$1', [launch]);
  await db.root('delete from public.team_launches where id=$1', [launch]);
  expect(
    await db.root('select 1 from private.launch_draft_snapshots where launch_id=$1', [launch])
  ).toEqual([]);
});
