import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  applyMigrationsAfter,
  createTeamTestDb,
  createUser,
  type TeamTestDb
} from './support/team-db';

/**
 * Vady a78c4de6, production 2026-12-14: an R2 catalog re-stitched by a round grew while the
 * computer was silent, and the publication of the new rows' links answered 'blocked' for good:
 * a round's set has no creation plan, which the context asked for.
 */
const BEFORE = '20270103100000_space_derivative_queue_remaining.sql';
const OWNER = '50000000-0000-4000-8000-000000000961';
const WORKER = '50000000-0000-4000-8000-000000000962';
let db: TeamTestDb, team: string, folder: string, video: string, catalog: string, job: string;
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
      [team, object, `round-${ordinal}`, category, mime, folder]
    )
  )[0]!.id;
  return { id, content };
}

const context = async () => {
  await db.root(
    "update private.catalog_video_publication_jobs set worker_id=$2,lease_until=clock_timestamp()+interval '5 minutes' where id=$1",
    [job, WORKER]
  );
  return (
    await db.root<{ v: Record<string, unknown> }>(
      'select public.service_space_catalog_publication_context($1,$2) v',
      [job, WORKER]
    )
  )[0]!.v;
};

beforeAll(async () => {
  db = await createTeamTestDb({ throughMigration: BEFORE });
  await createUser(db, { id: OWNER, email: 'round-restitch@example.test' });
  await db.root('insert into public.admin_users(user_id) values($1)', [OWNER]);
  await db.root(
    'insert into public.storage_r2_pilots(user_id,max_space_bytes) values($1,100000000000)',
    [OWNER]
  );
  // A space is R2 from the start: its backend cannot be changed later.
  await db.root('begin');
  team = (
    await db.root<{ id: string }>(
      "insert into public.teams(name,owner_id,storage_backend,storage_pilot) values('Round restitch',$1,'r2',true) returning id",
      [OWNER]
    )
  )[0]!.id;
  await db.root(
    "insert into public.team_members(team_id,user_id,base_role) values($1,$2,'admin')",
    [team, OWNER]
  );
  folder = (
    await db.root<{ id: string }>(
      "insert into public.team_materials(team_id,name,kind) values($1,'Round restitch','folder') returning id",
      [team]
    )
  )[0]!.id;
  await db.root('update public.teams set storage_root_material_id=$2 where id=$1', [team, folder]);
  await db.root('commit');
  await db.root(
    "update private.catalog_video_r2_config set enabled=true,public_origin='https://videos.test',policy_confirmed_at=clock_timestamp()"
  );
  const source = await material('video', 'video/mp4');
  video = source.id;
  catalog = (await material('other', 'text/csv')).id;
  await db.root(
    "insert into public.team_product_catalogs(material_id,team_id,video_material_id,source_link,product_count,sheet_url,video_link,settings_snapshot,created_by,variant,feed_id) values($1,$2,$3,'https://example.test/source',3,'https://example.test/feed','https://videos.test/x.mp4','{}',$4,1,$5)",
    [catalog, team, video, OWNER, 'f'.repeat(32)]
  );
  const target = (
    await db.root<{ id: string }>(
      "insert into private.catalog_publication_targets(team_id,kind,source_material_id,source_version) values($1,'source',$2,$3) returning id",
      [team, video, `space-v1:${source.content}`]
    )
  )[0]!.id;
  await db.root(
    "insert into private.catalog_video_publication_policies(catalog_material_id,team_id,actor_id,revision,mode,target_id,legacy_delivery_unverified) values($1,$2,$3,1,'immediate',$4,false)",
    [catalog, team, OWNER, target]
  );
  const command = (
    await db.root<{ id: string }>(
      "insert into private.catalog_publication_commands(request_id,team_id,actor_id,payload,receipt) values(gen_random_uuid(),$1,$2,'{}','{}') returning request_id id",
      [team, OWNER]
    )
  )[0]!.id;
  job = (
    await db.root<{ id: string }>(
      "insert into private.catalog_video_publication_jobs(catalog_material_id,team_id,actor_id,revision,command_id,target_id,state) values($1,$2,$3,1,$4,$5,'waiting') returning id",
      [catalog, team, OWNER, command, target]
    )
  )[0]!.id;
  const set = (
    await db.root<{ id: string }>(
      "insert into private.space_catalog_variant_sets(id,team_id,actor_id,source_material_id,source_content_id,settings,settings_digest,variant_count,state,catalog_material_id,round_catalog_id,round_segment) values(gen_random_uuid(),$1,$2,$3,$4,'{}',$4,2,'ready',$5,$5,0) returning id",
      [team, OWNER, video, source.content, catalog]
    )
  )[0]!.id;
  for (const index of [0, 1]) {
    const output = await material('video', 'video/mp4');
    await db.root(
      'insert into private.space_catalog_variants(set_id,ordinal,request_id,team_id,output_material_id) values($1,$2,gen_random_uuid(),$3,$4)',
      [set, index, team, output.id]
    );
  }
}, 240_000);
afterAll(async () => {
  await db?.close();
});

it('answers a round’s variations and lets the blocked job wait again', async () => {
  expect(await context()).toEqual({ state: 'blocked' });
  await db.root(
    "update private.catalog_video_publication_jobs set state='blocked',worker_id=null,lease_until=null where id=$1",
    [job]
  );

  await applyMigrationsAfter(db, BEFORE);

  expect(
    await db.root(
      'select state,blocked_reason from private.catalog_video_publication_jobs where id=$1',
      [job]
    )
  ).toEqual([{ state: 'waiting', blocked_reason: null }]);
  const answer = await context();
  expect(answer).toMatchObject({ state: 'waiting', productCount: 3, keepLinked: true });
  expect(answer.sources).toHaveLength(2);
  expect(answer).not.toHaveProperty('recipeRowIds');
}, 240_000);

it('keeps the reason of a blocked job, and only of a blocked one', async () => {
  const note = async () =>
    (
      await db.root<{ v: boolean }>(
        "select public.service_note_catalog_publication_block($1,'target_unavailable') v",
        [job]
      )
    )[0]!.v;
  expect(await note()).toBe(false);
  await db.root(
    "update private.catalog_video_publication_jobs set state='blocked',worker_id=null,lease_until=null where id=$1",
    [job]
  );
  expect(await note()).toBe(true);
  expect(
    await db.root('select blocked_reason from private.catalog_video_publication_jobs where id=$1', [
      job
    ])
  ).toEqual([{ blocked_reason: 'target_unavailable' }]);
});
