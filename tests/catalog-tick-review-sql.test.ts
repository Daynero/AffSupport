import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * Review of the tick hardening. A Drive round handed back by a tick without Drive is handed back
 * at most six times before DRIVE_UNAVAILABLE is recorded (20261231941600). A delivered readback
 * settles a native non-video write of a video round too, whatever its pictures' readiness now
 * (the fifth fragment of 20261231942000), and the attempt says its pictures were not checked
 * again (`_picturesUnverified`, 20261231942100).
 */
const OWNER = '50000000-0000-4000-8000-000000000996';
const WORKER = 'catalog-updater:review';
const PICTURE = '{"kind":"global","assignmentId":"20261231-0900-4000-8000-0000000000ee"}';
let db: TeamTestDb, team: string, connection: string;
let ordinal = 0;

beforeAll(async () => {
  db = await createTeamTestDb();
  await createUser(db, { id: OWNER, email: 'tick-review@example.test' });
  await db.root('insert into public.admin_users(user_id) values($1)', [OWNER]);
  team = (
    await db.asUser<{ id: string }>(OWNER, "select id from public.create_team('Tick review')")
  )[0]!.id;
  const credential = (
    await db.root<{ id: string }>(
      "insert into private.google_drive_credentials(google_permission_id,google_account_email,scope,vault_secret_id,connected_by) values('review','review@soty.invalid','https://www.googleapis.com/auth/drive.file',gen_random_uuid(),$1) returning id",
      [OWNER]
    )
  )[0]!.id;
  connection = (
    await db.root<{ id: string }>(
      "insert into public.team_drive_connections(team_id,credential_id,root_folder_id,root_folder_name,drive_kind,state) values($1,$2,'review-root','Root','my_drive','connected') returning id",
      [team, credential]
    )
  )[0]!.id;
  await db.root(
    "insert into public.team_catalog_updaters(team_id,state,next_run_at) values($1,'running',clock_timestamp()+interval '1 hour')",
    [team]
  );
  // The pool is on for this space, and its serving check is stale: no pool picture may be handed
  // out now (GLOBAL_IMAGE_READINESS_UNKNOWN).
  await db.root(
    'insert into private.catalog_global_pilot_teams(team_id) values($1) on conflict (team_id) do nothing',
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
      "insert into public.team_materials(team_id,connection_id,drive_file_id,parent_folder_id,name,kind,category,mime_type,size_bytes,checksum) values($1,$2,$3,'review-root',$3,'file',$4,$5,4,$6) returning id",
      [team, connection, `review-${ordinal}`, category, mime, 'a'.repeat(32)]
    )
  )[0]!.id;
}

/** A Drive catalog with a due round leased to WORKER. */
async function leasedRound() {
  const video = await material('video', 'video/mp4');
  const id = await material('other', 'application/vnd.google-apps.spreadsheet');
  await db.root(
    "insert into public.team_product_catalogs(material_id,team_id,video_material_id,source_link,product_count,sheet_url,video_link,settings_snapshot,created_by,variant) values($1,$2,$3,'https://offer.test/?s=1',3,'https://docs.google.com/spreadsheets/d/x/edit','https://drive.google.com/file/d/x/view','{}',$4,1)",
    [id, team, video, OWNER]
  );
  await db.root(
    `insert into public.team_catalog_updater_items(catalog_material_id,team_id,round_due_at,next_attempt_at,update_interval,next_run_at,lease_owner,lease_expires_at,attempts)
     values($1,$2,clock_timestamp()-interval '1 minute',clock_timestamp()-interval '1 minute','1h',clock_timestamp()+interval '1 hour',$3,clock_timestamp()+interval '5 minutes',1)`,
    [id, team, WORKER]
  );
  return id;
}

/** The round began a write carrying a pool picture, and failed after it: «unknown». */
async function unknownRound(snapshot: string) {
  const id = await leasedRound();
  const marker = crypto.randomUUID();
  const began = await db.root<{ ok: boolean }>(
    `select public.service_begin_catalog_update_write($1,$2,$3,'7',1,null,3,$4::jsonb) ok`,
    [id, WORKER, marker, snapshot]
  );
  expect(began[0]!.ok).toBe(true);
  await db.root("select public.service_mark_catalog_update_unknown($1,$2,'DRIVE_UNAVAILABLE')", [
    id,
    WORKER
  ]);
  const attempt = (
    await db.root<{ attempt_id: string }>(
      'select a.attempt_id from public.team_catalog_update_attempts a join public.team_catalog_updater_items i on i.catalog_material_id=a.catalog_material_id and i.round_due_at=a.round_due_at where i.catalog_material_id=$1',
      [id]
    )
  )[0]!.attempt_id;
  return { id, marker, attempt };
}

const resolveDelivered = (f: { id: string; marker: string }) =>
  db.root<{ ok: boolean }>(
    "select public.service_resolve_catalog_reconciliation($1,$2,'delivered','catalog-updater:recon') ok",
    [f.id, f.marker]
  );
const changes = async (attempt: string) =>
  (
    await db.root<{ changes: Record<string, unknown> | null }>(
      'select actual_changes changes from public.team_catalog_update_attempts where attempt_id=$1',
      [attempt]
    )
  )[0]!.changes;

it('a Drive round is handed back six times, then the edge is told to record its failure', async () => {
  const id = await leasedRound();
  const handBack = async () =>
    (
      await db.root<{ answer: string }>(
        "select public.service_hand_back_catalog_update($1,$2,clock_timestamp()+interval '10 minutes',6) answer",
        [id, WORKER]
      )
    )[0]!.answer;
  const lease = () =>
    db.root(
      "update public.team_catalog_updater_items set lease_owner=$2,lease_expires_at=clock_timestamp()+interval '5 minutes',attempts=attempts+1 where catalog_material_id=$1",
      [id, WORKER]
    );
  for (let n = 0; n < 6; n += 1) {
    expect(await handBack()).toBe('deferred');
    await lease();
  }
  expect(await handBack()).toBe('exhausted');
  // The try is returned each time it is handed back; the lease stays with the worker that asked.
  const item = (
    await db.root<{ attempts: number; lease_owner: string | null; handbacks: number }>(
      'select attempts,lease_owner,drive_handbacks handbacks from public.team_catalog_updater_items where catalog_material_id=$1',
      [id]
    )
  )[0]!;
  expect(item).toEqual({ attempts: 1, lease_owner: WORKER, handbacks: 6 });
  // A new round counts from zero.
  await db.root(
    'update public.team_catalog_updater_items set round_due_at=clock_timestamp() where catalog_material_id=$1',
    [id]
  );
  expect(await handBack()).toBe('deferred');
  // Another worker's lease is not handed back.
  expect(
    (
      await db.root<{ answer: string }>(
        "select public.service_hand_back_catalog_update($1,'other',clock_timestamp(),6) answer",
        [id]
      )
    )[0]!.answer
  ).toBe('lost');
});

it('a delivered write of a video round settles though its pool pictures are not ready now', async () => {
  const f = await unknownRound(
    `{"_nativeNonVideoWrite":"1","_catalogPublicIds":["p1","p2","p3"],"rows":[{"pictureImage":${PICTURE}}]}`
  );
  // The video round this native write belongs to (its set's preparation is covered elsewhere).
  await db.root('set session_replication_role = replica');
  try {
    await db.root(
      `insert into private.catalog_variant_round_snapshots(attempt_id,team_id,actor_id,catalog_material_id,requested_count,product_count,profile_version,
         regular_released,settings_snapshot,recipe_row_ids,child_request_ids,assignment_seed)
       values($1,$2,$3,$4,1,3,1,true,'{}','[]','[]',repeat('a',64))`,
      [f.attempt, team, OWNER, f.id]
    );
  } finally {
    await db.root('set session_replication_role = origin');
  }
  await db.root(
    'update public.team_catalog_updater_items set lease_owner=null,lease_expires_at=null where catalog_material_id=$1',
    [f.id]
  );
  expect((await resolveDelivered(f))[0]!.ok).toBe(true);
  const count = await db.root<{ n: number }>(
    'select update_count n from public.team_product_catalogs where material_id=$1',
    [f.id]
  );
  expect(count[0]!.n).toBe(1);
  expect(await changes(f.attempt)).toMatchObject({ _picturesUnverified: true });
});

it('the attempt of a delivered round says its pictures were not checked again', async () => {
  const f = await unknownRound(`{"rows":[{"pictureImage":${PICTURE}}]}`);
  await db.root(
    'update public.team_catalog_updater_items set lease_owner=null,lease_expires_at=null where catalog_material_id=$1',
    [f.id]
  );
  expect((await resolveDelivered(f))[0]!.ok).toBe(true);
  const attempt = await db.root<{ result: string }>(
    'select result from public.team_catalog_update_attempts where attempt_id=$1',
    [f.attempt]
  );
  expect(attempt[0]!.result).toBe('success');
  expect(await changes(f.attempt)).toMatchObject({ _picturesUnverified: true });
});

it('a round whose pictures could be checked carries no such mark', async () => {
  const f = await unknownRound('{"randomLinkVariation":true}');
  await db.root(
    'update public.team_catalog_updater_items set lease_owner=null,lease_expires_at=null where catalog_material_id=$1',
    [f.id]
  );
  expect((await resolveDelivered(f))[0]!.ok).toBe(true);
  expect(await changes(f.attempt)).not.toHaveProperty('_picturesUnverified');
});
