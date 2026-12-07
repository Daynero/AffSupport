import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * perf/catalog-big (20261230250000): the large parts of a finished creation are pruned, a week
 * after it last changed, except those a reader can still ask for.
 */
const OWNER = '50000000-0000-4000-8000-0000000000b7';
let db: TeamTestDb, team: string, connection: string;
let seq = 0;

beforeAll(async () => {
  db = await createTeamTestDb({
    throughMigration: '20261230250000_catalog_intent_parts_retention.sql'
  });
  await createUser(db, { id: OWNER, email: 'parts-retention@example.invalid' });
  await db.root('insert into public.admin_users(user_id) values($1)', [OWNER]);
  team = (
    await db.asUser<{ id: string }>(OWNER, "select id from public.create_team('Parts retention')")
  )[0]!.id;
  const cred = (
    await db.root<{ id: string }>(
      "insert into private.google_drive_credentials(google_permission_id,google_account_email,scope,vault_secret_id,connected_by) values('parts-retention','parts-retention@example.invalid','https://www.googleapis.com/auth/drive.file',gen_random_uuid(),$1) returning id",
      [OWNER]
    )
  )[0]!.id;
  connection = (
    await db.root<{ id: string }>(
      "insert into public.team_drive_connections(team_id,credential_id,root_folder_id,root_folder_name,drive_kind,state,connected_at) values($1,$2,'root','Root','my_drive','connected',now()) returning id",
      [team, cred]
    )
  )[0]!.id;
}, 300_000);
afterAll(async () => {
  await db?.close();
});

const material = async (video: boolean) => {
  seq += 1;
  return (
    await db.root<{ id: string }>(
      "insert into public.team_materials(team_id,connection_id,drive_file_id,name,kind,category,mime_type,drive_version) values($1,$2,$3,$3,'file',$4,$5,'v1') returning id",
      [
        team,
        connection,
        `parts-${seq}`,
        video ? 'video' : 'other',
        video ? 'video/mp4' : 'application/vnd.google-apps.spreadsheet'
      ]
    )
  )[0]!.id;
};

const PARTS = ['sheetRows', 'rowRecipe', 'images', 'texts'] as const;

async function creation(options: {
  state?: 'registered' | 'canceled' | 'planning';
  ageDays?: number;
  catalog?: 'none' | 'fresh' | 'updated';
  videoPlan?: boolean;
  sharingPending?: boolean;
}) {
  const { state = 'registered', ageDays = 8, catalog = 'updated', videoPlan = false } = options;
  const video = await material(true);
  const catalogId = await material(false);
  if (catalog !== 'none')
    await db.root(
      "insert into public.team_product_catalogs(material_id,team_id,video_material_id,source_link,product_count,sheet_url,video_link,settings_snapshot,update_count) values($1,$2,$3,'https://offer.example.invalid/',2,'https://docs.google.com/spreadsheets/d/fixture/edit','https://drive.google.com/file/d/source/view','{}',$4)",
      [catalogId, team, video, catalog === 'updated' ? 1 : 0]
    );
  const intent = crypto.randomUUID();
  await db.root(
    "insert into private.catalog_generation_intents(id,team_id,video_material_id,actor_id,request_key,request_digest,request_payload,variant,state,checkpoint) values($1,$2,$3,$4,$5,'digest','{}'::jsonb,1,$6,$7::jsonb)",
    [
      intent,
      team,
      video,
      OWNER,
      'product-catalog:' + crypto.randomUUID(),
      state,
      JSON.stringify({
        materialId: catalogId,
        ...(videoPlan ? { initialVideoPlan: { setId: crypto.randomUUID() } } : {})
      })
    ]
  );
  for (const part of PARTS)
    await db.root(
      "insert into private.catalog_generation_intent_parts(intent_id,part,value) values($1,$2,'[[1]]')",
      [intent, part]
    );
  if (options.sharingPending)
    await db.root(
      "insert into private.catalog_generation_sharing(intent_id,file_id,credential_id,permission_id,prior_anyone,created_by_attempt,state) select $1::uuid,$2,id,null,false,true,'created' from private.google_drive_credentials limit 1",
      [intent, `f-${intent}`]
    );
  await db.root(
    'update private.catalog_generation_intents set updated_at=clock_timestamp()-make_interval(days=>$2) where id=$1',
    [intent, ageDays]
  );
  return intent;
}

const left = async (intent: string) =>
  (
    await db.root<{ part: string }>(
      'select part from private.catalog_generation_intent_parts where intent_id=$1 order by part',
      [intent]
    )
  ).map(row => row.part);
const prune = async (limit = 1000) =>
  (await db.root<{ n: number }>('select private.prune_catalog_intent_parts($1) n', [limit]))[0]!.n;

describe('catalog intent parts retention (perf/catalog-big)', () => {
  it('prunes only what no reader can still ask for', async () => {
    const updated = await creation({});
    const neverUpdated = await creation({ catalog: 'fresh' });
    const withVideoPlan = await creation({ videoPlan: true });
    const catalogGone = await creation({ catalog: 'none', videoPlan: true });
    const recent = await creation({ ageDays: 2 });
    const running = await creation({ state: 'planning', ageDays: 30 });
    const canceled = await creation({ state: 'canceled', catalog: 'fresh' });
    const cleanupPending = await creation({ state: 'canceled', sharingPending: true });

    await prune();
    expect(await left(updated)).toEqual([]);
    // kept_ids reads the creation's sheet rows while the catalog was never updated.
    expect(await left(neverUpdated)).toEqual(['sheetRows']);
    // The video baseline and the initial publication read them for a creation with a video plan.
    expect(await left(withVideoPlan)).toEqual(['sheetRows']);
    expect(await left(catalogGone)).toEqual([]);
    expect(await left(recent)).toEqual([...PARTS].sort());
    expect(await left(running)).toEqual([...PARTS].sort());
    expect(await left(canceled)).toEqual(['sheetRows']);
    expect(await left(cleanupPending)).toEqual([...PARTS].sort());
    expect(await prune()).toBe(0);
  });

  it('takes a bounded batch per tick', async () => {
    while ((await prune()) > 0);
    for (let i = 0; i < 3; i += 1) await creation({});
    expect(await prune(5)).toBe(5);
    expect(await prune(5)).toBe(5);
    expect(await prune(5)).toBe(2);
  });
});
