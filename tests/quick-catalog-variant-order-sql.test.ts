import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * Beta 2026-12-05: eight lanes made a batch at once and each row took its variant number when
 * its catalog intent began, so «Каталог 3» became bc-clip-b_v3 and «Каталог 4» bc-clip-b_v2.
 * The number is now reserved at admission in ordinal order and the intent takes it.
 */
const OWNER = '50000000-0000-4000-8000-000000000981';
let db: TeamTestDb, team: string, video: string;

beforeAll(async () => {
  db = await createTeamTestDb();
  await createUser(db, { id: OWNER, email: 'variant-order@example.test' });
  await db.root('insert into public.admin_users(user_id) values($1)', [OWNER]);
  team = (await db.asUser<{ id: string }>(OWNER, "select id from public.create_team('Order')"))[0]!
    .id;
  const credential = (
    await db.root<{ id: string }>(
      "insert into private.google_drive_credentials(google_permission_id,google_account_email,scope,vault_secret_id,connected_by) values('variant-order','order@soty.invalid','https://www.googleapis.com/auth/drive.file',gen_random_uuid(),$1) returning id",
      [OWNER]
    )
  )[0]!.id;
  const connection = (
    await db.root<{ id: string }>(
      "insert into public.team_drive_connections(team_id,credential_id,root_folder_id,root_folder_name,drive_kind,state) values($1,$2,'root','Root','my_drive','connected') returning id",
      [team, credential]
    )
  )[0]!.id;
  video = (
    await db.root<{ id: string }>(
      "insert into public.team_materials(team_id,connection_id,drive_file_id,parent_folder_id,name,kind,category,mime_type,size_bytes) values($1,$2,'order-clip','root','clip.mp4','file','video','video/mp4',4000) returning id",
      [team, connection]
    )
  )[0]!.id;
}, 240_000);
afterAll(async () => {
  await db?.close();
});

/** A batch of `count` rows of the one video, inserted last row first in one statement. */
async function admit(count: number) {
  const attempt = (
    await db.root<{ id: string }>(
      'insert into private.quick_catalog_attempts(team_id,actor_id,attempt_key) values($1,$2,gen_random_uuid()) returning id',
      [team, OWNER]
    )
  )[0]!.id;
  await db.root(
    `insert into private.quick_catalog_rows(attempt_id,team_id,ordinal,request)
       select $1,$2,n,jsonb_build_object('videoMaterialId',$3::text) from generate_series($4::int,1,-1) n`,
    [attempt, team, video, count]
  );
  return db.root<{ ordinal: number; child_key: string; variant: number | null }>(
    `select r.ordinal, r.child_key, q.variant from private.quick_catalog_rows r
       left join private.quick_catalog_variant_reservations q
         on q.attempt_id=r.attempt_id and q.ordinal=r.ordinal
      where r.attempt_id=$1 order by r.ordinal`,
    [attempt]
  );
}

const begin = async (childKey: string) =>
  (
    await db.root<{ intent: { variant: number } }>(
      "select private.catalog_image_begin_intent_legacy($1,$2,$3,'product-catalog:'||$4,'{}'::jsonb,gen_random_uuid()) intent",
      [team, video, OWNER, childKey]
    )
  )[0]!.intent.variant;

it('reserves the numbers in row order, and each row’s catalog takes its own whatever runs first', async () => {
  const rows = await admit(4);
  expect(rows.map(row => row.variant)).toEqual([1, 2, 3, 4]);
  // The lanes reach the rows out of order.
  for (const index of [3, 1, 2, 0]) {
    expect(await begin(rows[index]!.child_key)).toBe(rows[index]!.variant);
  }
});

it('a later batch counts the earlier one, and a failed row frees its number', async () => {
  const rows = await admit(2);
  expect(rows.map(row => row.variant)).toEqual([5, 6]);
  await db.root("update private.quick_catalog_rows set state='failed' where child_key=$1", [
    rows[1]!.child_key
  ]);
  const next = (
    await db.root<{ v: number }>('select private.next_catalog_variant($1,$2) v', [team, video])
  )[0]!.v;
  expect(next).toBe(6);
});
