import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  applyMigrationsAfter,
  createTeamTestDb,
  createUser,
  type TeamTestDb
} from './support/team-db';

/**
 * Vady 8c289605, production 2026-12-17 (casper, R2): scheduled rounds kept ending «partial». Every
 * catalog there has a publication policy, and the spare queue refused such a catalog outside an
 * open round (a Drive rule), so the next video could only be made during the round itself.
 */
const BEFORE = '20270106100000_launch_retry_renews_exhausted_r2_variations.sql';
const OWNER = '50000000-0000-4000-8000-000000000971';
let db: TeamTestDb, team: string, folder: string, catalog: string;
let ordinal = 0;

async function material(category: string, mime: string) {
  ordinal += 1;
  const content = String(ordinal).padStart(64, '0');
  const object = (
    await db.root<{ id: string }>(
      "insert into public.space_objects(team_id,content_id,byte_size,content_type,r2_key) values($1::uuid,$2::text,9000000,$3,'t/'||($1::uuid)::text||'/o/'||$2::text) returning id",
      [team, content, mime]
    )
  )[0]!.id;
  const id = (
    await db.root<{ id: string }>(
      "insert into public.team_materials(team_id,space_object_id,name,kind,category,mime_type,size_bytes,parent_folder_id) values($1,$2,$3,'file',$4,$5,9000000,$6) returning id",
      [team, object, `spare-${ordinal}`, category, mime, folder]
    )
  )[0]!.id;
  return { id, content };
}

const blockers = async () =>
  (
    await db.root<{ v: string[] }>('select private.catalog_restitch_job_blockers($1) v', [catalog])
  )[0]!.v;

beforeAll(async () => {
  db = await createTeamTestDb({ throughMigration: BEFORE });
  await createUser(db, { id: OWNER, email: 'spare-ahead@example.test' });
  await db.root('insert into public.admin_users(user_id) values($1)', [OWNER]);
  await db.root(
    'insert into public.storage_r2_pilots(user_id,max_space_bytes) values($1,100000000000)',
    [OWNER]
  );
  await db.root('begin');
  team = (
    await db.root<{ id: string }>(
      "insert into public.teams(name,owner_id,storage_backend,storage_pilot) values('Spare ahead',$1,'r2',true) returning id",
      [OWNER]
    )
  )[0]!.id;
  await db.root(
    "insert into public.team_members(team_id,user_id,base_role) values($1,$2,'admin')",
    [team, OWNER]
  );
  folder = (
    await db.root<{ id: string }>(
      "insert into public.team_materials(team_id,name,kind) values($1,'Spare ahead','folder') returning id",
      [team]
    )
  )[0]!.id;
  await db.root('update public.teams set storage_root_material_id=$2 where id=$1', [team, folder]);
  await db.root('commit');
  const video = await material('video', 'video/mp4');
  catalog = (await material('other', 'text/csv')).id;
  await db.root(
    "insert into public.team_product_catalogs(material_id,team_id,video_material_id,source_link,product_count,sheet_url,video_link,settings_snapshot,created_by,variant,feed_id) values($1,$2,$3,'https://example.test/source',3,'https://example.test/feed','https://videos.test/x.mp4','{}',$4,1,$5)",
    [catalog, team, video.id, OWNER, 'e'.repeat(32)]
  );
  // A catalog an R2 Launch made: one video, a settled publication policy, updated on a schedule.
  const target = (
    await db.root<{ id: string }>(
      "insert into private.catalog_publication_targets(team_id,kind,source_material_id,source_version) values($1,'source',$2,$3) returning id",
      [team, video.id, `space-v1:${video.content}`]
    )
  )[0]!.id;
  await db.root(
    "insert into private.catalog_video_publication_policies(catalog_material_id,team_id,actor_id,revision,mode,target_id,legacy_delivery_unverified) values($1,$2,$3,1,'immediate',$4,false)",
    [catalog, team, OWNER, target]
  );
  await db.root(
    'insert into public.team_catalog_update_profiles(catalog_material_id,team_id,refresh_images,refresh_texts,grow_products,random_link_variation,restitch,video_variant_count) values($1,$2,true,true,false,true,true,1) on conflict (catalog_material_id) do update set restitch=true, video_variant_count=1',
    [catalog, team]
  );
}, 240_000);
afterAll(async () => {
  await db?.close();
});

const setPolicy = (mode: 'immediate' | 'held') =>
  db.root(
    'update private.catalog_video_publication_policies set mode=$2 where catalog_material_id=$1',
    [catalog, mode]
  );

it('lets the next video of an R2 catalog with a publication be made before its round', async () => {
  expect(await blockers()).toContain('job_leased');

  await applyMigrationsAfter(db, BEFORE);

  expect(await blockers()).not.toContain('job_leased');
}, 240_000);

it('keeps refusing where no single spare can take the video', async () => {
  await setPolicy('held');
  expect(await blockers()).toContain('job_leased');
  await setPolicy('immediate');

  await db.root(
    'update public.team_catalog_update_profiles set video_variant_count=3 where catalog_material_id=$1',
    [catalog]
  );
  expect(await blockers()).toContain('job_leased');
  await db.root(
    'update public.team_catalog_update_profiles set video_variant_count=1 where catalog_material_id=$1',
    [catalog]
  );

  await db.root(
    'update public.team_product_catalogs set settings_snapshot=\'{"_catalogCreatives":[{},{}]}\' where material_id=$1',
    [catalog]
  );
  expect(await blockers()).toContain('job_leased');
  await db.root(
    "update public.team_product_catalogs set settings_snapshot='{}' where material_id=$1",
    [catalog]
  );
  expect(await blockers()).not.toContain('job_leased');
}, 240_000);
