import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * perf/catalog-big (20261230260000): the quick catalog receipt tells a running row's stage —
 * restitching, copying (a public R2 copy of its video in flight), registering — and nothing for
 * a row whose creation has not begun or has finished.
 */
const OWNER = '50000000-0000-4000-8000-000000000a26';
let db: TeamTestDb, team: string, video: string;

beforeAll(async () => {
  db = await createTeamTestDb({ throughMigration: '20261230260000_quick_catalog_row_stage.sql' });
  await createUser(db, { id: OWNER, email: 'row-stage@example.test' });
  await db.root('insert into public.admin_users(user_id) values($1)', [OWNER]);
  team = (await db.asUser<{ id: string }>(OWNER, "select id from public.create_team('Stage')"))[0]!
    .id;
  const credential = (
    await db.root<{ id: string }>(
      "insert into private.google_drive_credentials(google_permission_id,google_account_email,scope,vault_secret_id,connected_by) values('row-stage','stage@soty.invalid','https://www.googleapis.com/auth/drive.file',gen_random_uuid(),$1) returning id",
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
      "insert into public.team_materials(team_id,connection_id,drive_file_id,parent_folder_id,name,kind,category,mime_type,size_bytes) values($1,$2,'stage-clip','root','clip.mp4','file','video','video/mp4',4000) returning id",
      [team, connection]
    )
  )[0]!.id;
}, 240_000);
afterAll(async () => {
  await db?.close();
});

const receiptStages = async (attempt: string) =>
  (
    await db.root<{ r: { rows: Array<{ stage?: string | null }> } }>(
      'select private.quick_catalog_receipt($1) r',
      [attempt]
    )
  )[0]!.r.rows.map(row => row.stage ?? null);

it('names the stage of a running row from what the database already holds', async () => {
  const attempt = (
    await db.root<{ id: string }>(
      'insert into private.quick_catalog_attempts(team_id,actor_id,attempt_key) values($1,$2,gen_random_uuid()) returning id',
      [team, OWNER]
    )
  )[0]!.id;
  await db.root(
    `insert into private.quick_catalog_rows(attempt_id,team_id,ordinal,request)
       values($1,$2,1,jsonb_build_object('videoMaterialId',$3::text))`,
    [attempt, team, video]
  );
  const [{ child_key: childKey }] = await db.root<{ child_key: string }>(
    'select child_key from private.quick_catalog_rows where attempt_id=$1',
    [attempt]
  );
  await db.root("update private.quick_catalog_rows set state='running' where attempt_id=$1", [
    attempt
  ]);
  // Not begun: no intent yet.
  expect(await receiptStages(attempt)).toEqual([null]);

  const intent = crypto.randomUUID();
  await db.root(
    "insert into private.catalog_generation_intents(id,team_id,video_material_id,actor_id,request_key,request_digest,request_payload,variant,state,checkpoint) values($1,$2,$3,$4,'product-catalog:'||$5,'digest','{}'::jsonb,1,'planning','{}'::jsonb)",
    [intent, team, video, OWNER, childKey]
  );
  expect(await receiptStages(attempt)).toEqual(['registering']);

  const copy = (
    await db.root<{ id: string }>(
      "insert into private.catalog_video_r2_copies(team_id,source_material_id,source_version,size_bytes,part_bytes,state) values($1,$2,'strict-v1:stage',4000,16777216,'uploading') returning id",
      [team, video]
    )
  )[0]!.id;
  expect(await receiptStages(attempt)).toEqual(['copying']);

  await db.root("update private.catalog_video_r2_copies set state='ready' where id=$1", [copy]);
  expect(await receiptStages(attempt)).toEqual(['registering']);

  await db.root("update private.quick_catalog_rows set state='ready' where attempt_id=$1", [
    attempt
  ]);
  expect(await receiptStages(attempt)).toEqual([null]);
});

it('patched the live receipt beside its other fields', async () => {
  const [{ def }] = await db.root<{ def: string }>(
    "select pg_get_functiondef('private.quick_catalog_receipt(uuid)'::regprocedure) def"
  );
  expect(def).toContain('quick_catalog_row_stage');
  expect(def).toContain("'videoSets'");
});
