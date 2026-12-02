import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * 079 US6: beta 2026-11-29 — a 3 MB copy took 3 s of work, yet the quick catalog
 * waiting on it resumed only on the next per-minute cron. A ready copy now opens the
 * retry gate of what waits in its space, and a due quick row counts as due recovery.
 */
const OWNER = '50000000-0000-4000-8000-000000000979';
let db: TeamTestDb, team: string, other: string;

beforeAll(async () => {
  db = await createTeamTestDb();
  await createUser(db, { id: OWNER, email: 'copy-wakes@example.test' });
  await db.root('insert into public.admin_users(user_id) values($1)', [OWNER]);
  team = (await db.asUser<{ id: string }>(OWNER, "select id from public.create_team('Wake')"))[0]!
    .id;
  other = (
    await db.asUser<{ id: string }>(OWNER, "select id from public.create_team('Elsewhere')")
  )[0]!.id;
}, 240_000);
afterAll(async () => {
  await db?.close();
});

async function waitingRow(teamId: string, wait = "interval '10 seconds'") {
  const attempt = (
    await db.root<{ id: string }>(
      'insert into private.quick_catalog_attempts(team_id,actor_id,attempt_key) values($1,$2,gen_random_uuid()) returning id',
      [teamId, OWNER]
    )
  )[0]!.id;
  await db.root(
    `insert into private.quick_catalog_rows(attempt_id,team_id,ordinal,request,state,next_attempt_at,claims) values($1,$2,1,'{}','running',clock_timestamp()+${wait},3)`,
    [attempt, teamId]
  );
  return attempt;
}
const gate = async (attempt: string) =>
  (
    await db.root<{ waiting: boolean }>(
      'select next_attempt_at>clock_timestamp() waiting from private.quick_catalog_rows where attempt_id=$1',
      [attempt]
    )
  )[0]!.waiting;
const due = async () =>
  (await db.root<{ due: boolean }>('select private.launch_catalog_recovery_due() due'))[0]!.due;

it('a copy turning ready wakes only the waiters of its own space', async () => {
  const here = await waitingRow(team);
  const there = await waitingRow(other);
  // Backing off after an error, not waiting for a copy: left alone.
  const backoff = await waitingRow(team, "interval '10 minutes'");
  const credential = (
    await db.root<{ id: string }>(
      "insert into private.google_drive_credentials(google_permission_id,google_account_email,scope,vault_secret_id,connected_by) values('copy-wakes','wakes@soty.invalid','https://www.googleapis.com/auth/drive.file',gen_random_uuid(),$1) returning id",
      [OWNER]
    )
  )[0]!.id;
  const connection = (
    await db.root<{ id: string }>(
      "insert into public.team_drive_connections(team_id,credential_id,root_folder_id,root_folder_name,drive_kind,state) values($1,$2,'root','Root','my_drive','connected') returning id",
      [team, credential]
    )
  )[0]!.id;
  const source = (
    await db.root<{ id: string }>(
      "insert into public.team_materials(team_id,connection_id,drive_file_id,parent_folder_id,name,kind,category,mime_type,size_bytes) values($1,$2,'wake-clip','root','clip.mp4','file','video','video/mp4',4000000) returning id",
      [team, connection]
    )
  )[0]!.id;
  const copy = (
    await db.root<{ id: string }>(
      "insert into private.catalog_video_r2_copies(team_id,source_material_id,source_version,size_bytes,part_bytes,state) values($1,$2,'v1',4000000,16777216,'verifying') returning id",
      [team, source]
    )
  )[0]!.id;
  expect(await gate(here)).toBe(true);
  await db.root(
    "update private.catalog_video_r2_copies set state='ready',ready_at=clock_timestamp() where id=$1",
    [copy]
  );
  expect(await gate(here)).toBe(false);
  expect(await gate(there)).toBe(true);
  expect(await gate(backoff)).toBe(true);
});

it('a due quick row is due recovery, so an early wake dispatches the worker', async () => {
  await db.root("update private.quick_catalog_rows set state='ready'");
  expect(await due()).toBe(false);
  const attempt = await waitingRow(team);
  expect(await due()).toBe(false);
  await db.root(
    'update private.quick_catalog_rows set next_attempt_at=clock_timestamp() where attempt_id=$1',
    [attempt]
  );
  expect(await due()).toBe(true);
});

it('a row that yields after a copy turned ready during its run resumes at once', async () => {
  await db.root("update private.quick_catalog_rows set state='ready'");
  const owner = '60000000-0000-4000-8000-000000000979';
  const claim = async (attempt: string) =>
    db.root(
      "update private.quick_catalog_rows set state='running',claims=1,lease_owner=$2,lease_until=clock_timestamp()+interval '180 seconds',updated_at=clock_timestamp() where attempt_id=$1",
      [attempt, owner]
    );
  const settleYield = async (attempt: string) =>
    (
      await db.root<{ settled: boolean }>(
        'select public.service_settle_quick_catalog_row($1,1,$2,null,true,true) settled',
        [attempt, owner]
      )
    )[0]!.settled;

  // Beta 2026-12-02: the copy turned ready while the row held its lease, so the wake skipped it.
  const missed = await waitingRow(team);
  await claim(missed);
  await db.root(
    "update private.catalog_video_r2_copies set state='verifying',ready_at=null where team_id=$1",
    [team]
  );
  await db.root(
    "update private.catalog_video_r2_copies set state='ready',ready_at=clock_timestamp() where team_id=$1",
    [team]
  );
  expect(await gate(missed)).toBe(true);
  expect(await settleYield(missed)).toBe(true);
  expect(await gate(missed)).toBe(false);

  // Nothing turned ready during the run: the ordinary 15 s gate.
  const quiet = await waitingRow(team);
  await claim(quiet);
  expect(await settleYield(quiet)).toBe(true);
  expect(await gate(quiet)).toBe(true);
});
