import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * Review of 20261231910000. A round whose write began and then failed waits for a readback. An
 * inconclusive readback, or a settlement the database refuses, left it waiting for ever and the
 * catalog's schedule with it (20261231941000: a limit). And `unchanged` ran the round again on
 * every tick, tries reset, when the write kept failing while reading worked (20261231941500).
 */
const OWNER = '50000000-0000-4000-8000-000000000995';
const WORKER = 'catalog-updater:limit';
let db: TeamTestDb, team: string, connection: string;
let ordinal = 0;

beforeAll(async () => {
  db = await createTeamTestDb();
  await createUser(db, { id: OWNER, email: 'reconcile-limit@example.test' });
  await db.root('insert into public.admin_users(user_id) values($1)', [OWNER]);
  team = (
    await db.asUser<{ id: string }>(OWNER, "select id from public.create_team('Reconcile limit')")
  )[0]!.id;
  const credential = (
    await db.root<{ id: string }>(
      "insert into private.google_drive_credentials(google_permission_id,google_account_email,scope,vault_secret_id,connected_by) values('limit','limit@soty.invalid','https://www.googleapis.com/auth/drive.file',gen_random_uuid(),$1) returning id",
      [OWNER]
    )
  )[0]!.id;
  connection = (
    await db.root<{ id: string }>(
      "insert into public.team_drive_connections(team_id,credential_id,root_folder_id,root_folder_name,drive_kind,state) values($1,$2,'limit-root','Root','my_drive','connected') returning id",
      [team, credential]
    )
  )[0]!.id;
  await db.root(
    "insert into public.team_catalog_updaters(team_id,state,next_run_at) values($1,'running',clock_timestamp()+interval '1 hour')",
    [team]
  );
}, 240_000);
afterAll(async () => {
  await db?.close();
});

async function material(category: string, mime: string) {
  ordinal += 1;
  return (
    await db.root<{ id: string }>(
      "insert into public.team_materials(team_id,connection_id,drive_file_id,parent_folder_id,name,kind,category,mime_type,size_bytes,checksum) values($1,$2,$3,'limit-root',$3,'file',$4,$5,4,$6) returning id",
      [team, connection, `limit-${ordinal}`, category, mime, 'a'.repeat(32)]
    )
  )[0]!.id;
}

/** A Drive catalog whose round began its write and failed after it: «unknown», awaiting a readback. */
async function unknownRound(attempts = 1) {
  const video = await material('video', 'video/mp4');
  const id = await material('other', 'application/vnd.google-apps.spreadsheet');
  await db.root(
    "insert into public.team_product_catalogs(material_id,team_id,video_material_id,source_link,product_count,sheet_url,video_link,settings_snapshot,created_by,variant) values($1,$2,$3,'https://offer.test/?s=1',3,'https://docs.google.com/spreadsheets/d/x/edit','https://drive.google.com/file/d/x/view','{}',$4,1)",
    [id, team, video, OWNER]
  );
  await db.root(
    `insert into public.team_catalog_updater_items(catalog_material_id,team_id,round_due_at,next_attempt_at,update_interval,next_run_at,lease_owner,lease_expires_at,attempts)
     values($1,$2,clock_timestamp()-interval '1 minute',clock_timestamp()-interval '1 minute','1h',clock_timestamp()+interval '1 hour',$3,clock_timestamp()+interval '5 minutes',$4)`,
    [id, team, WORKER, attempts]
  );
  const marker = crypto.randomUUID();
  const began = await db.root<{ ok: boolean }>(
    `select public.service_begin_catalog_update_write($1,$2,$3,'7',1,null,3,'{"randomLinkVariation":true}'::jsonb) ok`,
    [id, WORKER, marker]
  );
  expect(began[0]!.ok).toBe(true);
  const unknown = await db.root<{ ok: boolean }>(
    "select public.service_mark_catalog_update_unknown($1,$2,'DRIVE_UNAVAILABLE') ok",
    [id, WORKER]
  );
  expect(unknown[0]!.ok).toBe(true);
  return { id, marker };
}

const item = async (id: string) =>
  (
    await db.root<{
      reconciliation_required: boolean;
      round_open: boolean;
      attempts: number;
      wait_s: number;
    }>(
      `select reconciliation_required, round_due_at is not null round_open, attempts,
              case when next_attempt_at='infinity' then -1 else round(extract(epoch from next_attempt_at-clock_timestamp()))::integer end wait_s
       from public.team_catalog_updater_items where catalog_material_id=$1`,
      [id]
    )
  )[0]!;
const attempt = async (id: string) =>
  (
    await db.root<{ result: string; failure_code: string | null }>(
      'select result,failure_code from public.team_catalog_update_attempts where catalog_material_id=$1 order by started_at desc limit 1',
      [id]
    )
  )[0]!;
const pending = async (id: string) =>
  (
    await db.root<{ n: number }>(
      'select count(*)::integer n from private.catalog_update_reconciliations where catalog_material_id=$1',
      [id]
    )
  )[0]!.n;
const close = async () =>
  (await db.root<{ n: number }>('select private.close_overdue_catalog_reconciliations() n'))[0]!.n;
const age = (id: string, created: string, checks: number) =>
  db.root(
    `update private.catalog_update_reconciliations set created_at=clock_timestamp()-interval '${created}',readback_checks=$2 where catalog_material_id=$1`,
    [id, checks]
  );

it('every readback the claim hands out is counted', async () => {
  const f = await unknownRound();
  await db.root(
    "update private.catalog_update_reconciliations set next_check_at=clock_timestamp()-interval '1 second' where catalog_material_id=$1",
    [f.id]
  );
  const claimed = await db.root<{ catalog_material_id: string }>(
    'select catalog_material_id from public.service_claim_catalog_reconciliations_v2(10)'
  );
  expect(claimed.map(row => row.catalog_material_id)).toContain(f.id);
  const checks = await db.root<{ n: number }>(
    'select readback_checks n from private.catalog_update_reconciliations where catalog_material_id=$1',
    [f.id]
  );
  expect(checks[0]!.n).toBe(1);
});

it('a round nobody could confirm in a day of readbacks ends, and the schedule goes on', async () => {
  const f = await unknownRound();
  await age(f.id, '25 hours', 12);
  expect(await close()).toBeGreaterThanOrEqual(1);
  expect(await pending(f.id)).toBe(0);
  expect(await attempt(f.id)).toEqual({
    result: 'failed',
    failure_code: 'PROCESS_RESULT_UNCERTAIN'
  });
  expect(await item(f.id)).toMatchObject({ reconciliation_required: false, round_open: false });
});

it('is patient: under a day, under twelve readbacks, or a worker holding the round', async () => {
  const young = await unknownRound();
  await age(young.id, '23 hours', 40);
  const unread = await unknownRound();
  await age(unread.id, '3 days', 11);
  const leased = await unknownRound();
  await age(leased.id, '3 days', 40);
  await db.root(
    "update public.team_catalog_updater_items set lease_owner='other',lease_expires_at=clock_timestamp()+interval '1 minute' where catalog_material_id=$1",
    [leased.id]
  );
  await close();
  for (const f of [young, unread, leased]) {
    expect(await pending(f.id)).toBe(1);
    expect(await attempt(f.id)).toMatchObject({ result: 'unknown' });
    expect(await item(f.id)).toMatchObject({ reconciliation_required: true });
  }
});

it('unchanged runs the round again at once the first time, then after a failed round’s pauses', async () => {
  const first = await unknownRound(1);
  await db.root(
    'update public.team_catalog_updater_items set lease_owner=null,lease_expires_at=null where catalog_material_id=$1',
    [first.id]
  );
  const settled = await db.root<{ ok: boolean }>(
    "select public.service_resolve_catalog_reconciliation($1,$2,'unchanged',$3) ok",
    [first.id, first.marker, WORKER]
  );
  expect(settled[0]!.ok).toBe(true);
  expect(await item(first.id)).toMatchObject({
    reconciliation_required: false,
    round_open: true,
    attempts: 1,
    wait_s: 0
  });

  for (const [attempts, wait] of [
    [2, 60],
    [3, 300],
    [7, 900]
  ] as const) {
    const again = await unknownRound(attempts);
    await db.root(
      'update public.team_catalog_updater_items set lease_owner=null,lease_expires_at=null where catalog_material_id=$1',
      [again.id]
    );
    await db.root("select public.service_resolve_catalog_reconciliation($1,$2,'unchanged',$3)", [
      again.id,
      again.marker,
      WORKER
    ]);
    const state = await item(again.id);
    expect(state.attempts).toBe(attempts);
    expect(Math.abs(state.wait_s - wait)).toBeLessThanOrEqual(2);
  }
});
