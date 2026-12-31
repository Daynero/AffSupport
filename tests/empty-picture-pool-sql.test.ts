import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { classifyCatalogImageName } from '../packages/shared/src/team/catalog-images';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

const FILE = '20270428100000_empty_picture_pool_is_final.sql';
const EDITED = [
  'public.service_plan_catalog_resources(uuid, uuid, uuid, uuid, text)',
  'private.freeze_launch_catalog_resources(uuid, uuid, uuid)',
  'private.catalog_intent_variants_failed_park()',
  'public.retry_quick_catalog_row(uuid, uuid, integer, uuid)',
  'private.quick_catalog_receipt(uuid)',
  'public.service_retry_catalog_update(uuid, text, text, timestamptz)',
  'public.analytics_properties_are_safe_v2(jsonb)'
];
const ACTOR = '28100000-0000-4000-8000-000000000001';
const EMPTY = 'CATALOG_IMAGE_POOL_EMPTY';
let db: TeamTestDb, team: string, connection: string, video: string;
const bodies = async () =>
  Promise.all(
    EDITED.map(
      async name =>
        (await db.root<{ b: string }>('select pg_get_functiondef($1::regprocedure) b', [name]))[0]!
          .b
    )
  );
beforeAll(async () => {
  db = await createTeamTestDb();
  await createUser(db, { id: ACTOR, email: 'empty-pool@example.test' });
  await db.root('insert into public.admin_users(user_id) values($1)', [ACTOR]);
  team = (
    await db.asUser<{ id: string }>(ACTOR, "select id from public.create_team('Empty pool')")
  )[0]!.id;
  const credential = (
    await db.root<{ id: string }>(
      "insert into private.google_drive_credentials(google_permission_id,google_account_email,scope,vault_secret_id,connected_by) values('empty-pool','empty-pool@example.test','https://www.googleapis.com/auth/drive.file',gen_random_uuid(),$1) returning id",
      [ACTOR]
    )
  )[0]!.id;
  connection = (
    await db.root<{ id: string }>(
      "insert into public.team_drive_connections(team_id,credential_id,root_folder_id,root_folder_name,drive_kind,state,connected_at) values($1,$2,'root','Root','my_drive','connected',now()) returning id",
      [team, credential]
    )
  )[0]!.id;
  video = await material('video.mp4', 'video', 'video/mp4');
  await db.root(
    "insert into private.catalog_image_config(team_id,mode) values($1,'v2') on conflict(team_id) do update set mode='v2'",
    [team]
  );
  // The pool had a picture and it was revoked, as on the beta.
  const publication = (
    await db.root<{ id: string }>(
      "insert into private.catalog_image_publications(team_id,sha256,size_bytes,mime,width,height,classification,state) values($1,repeat('a',64),3,'image/png',1,1,$2::jsonb,'ready') returning id",
      [team, JSON.stringify(classifyCatalogImageName('IMG_1.png'))]
    )
  )[0]!.id;
  await db.root(
    "update private.catalog_image_publications set public_url='https://media.test/'||object_key where id=$1",
    [publication]
  );
  await db.root(
    'insert into public.team_catalog_image_pool_entries(team_id,publication_id,public_url,classification,active) select team_id,id,public_url,classification,false from private.catalog_image_publications where id=$1',
    [publication]
  );
}, 480_000);
afterAll(async () => {
  await db?.close();
});

it('names the empty pool in every function it edits, and its rollback takes all of it back', async () => {
  const after = await bodies();
  for (const body of after) expect(body).toMatch(/CATALOG_IMAGE_POOL_EMPTY|catalog_images_empty/u);
  await db.db.exec(readFileSync(`supabase/rollback/${FILE}`, 'utf8'));
  for (const body of await bodies())
    expect(body).not.toMatch(/CATALOG_IMAGE_POOL_EMPTY|catalog_images_empty/u);
  await db.db.exec(`begin; ${readFileSync(`supabase/migrations/${FILE}`, 'utf8')} commit;`);
  expect(await bodies()).toEqual(after);
});

async function material(name: string, category: string, mime: string) {
  return (
    await db.root<{ id: string }>(
      "insert into public.team_materials(team_id,connection_id,drive_file_id,parent_folder_id,name,kind,category,mime_type,drive_version) values($1,$2,'drive-'||$3,'root',$3,'file',$4,$5,'1') returning id",
      [team, connection, name, category, mime]
    )
  )[0]!.id;
}
const pictures = (active: boolean) =>
  db.root('update public.team_catalog_image_pool_entries set active=$2 where team_id=$1', [
    team,
    active
  ]);

/** One executor's turn at a creation. */
async function begin(child: string) {
  const owner = crypto.randomUUID();
  const intent = (
    await db.root<{ v: { id: string; fence: string } }>(
      'select public.service_begin_catalog_intent($1,$2,$3,$4,$5::jsonb,$6) v',
      [
        team,
        video,
        ACTOR,
        `product-catalog:${child}`,
        JSON.stringify({
          teamId: team,
          videoMaterialId: video,
          sourceLink: 'https://example.test/offer',
          productCount: 2,
          replacesMaterialId: null,
          catalogImageContractVersion: 3
        }),
        owner
      ]
    )
  )[0]!.v;
  return {
    plan: async () =>
      (
        await db.root<{ v: { images: unknown[] } }>(
          'select public.service_plan_catalog_resources($1,$2,$3,$4,$5) v',
          [team, intent.id, ACTOR, owner, intent.fence]
        )
      )[0]!.v,
    stop: (code: string) =>
      db.root(
        "select public.service_checkpoint_catalog_intent($1,$2,$3,$4,$5,'interrupted',$6::jsonb)",
        [team, intent.id, ACTOR, owner, intent.fence, JSON.stringify({ safeErrorCode: code })]
      ),
    /** Seconds until the recovery pass may take it; null when it never will. */
    due: async () =>
      (
        await db.root<{ s: number | null }>(
          "select case when next_attempt_at='infinity' then null else extract(epoch from next_attempt_at-clock_timestamp())::float8 end s from private.catalog_generation_intents where id=$1",
          [intent.id]
        )
      )[0]!.s
  };
}

/** A batch of one row, and the server's passes over it. */
async function batch() {
  const key = crypto.randomUUID();
  const child = crypto.randomUUID();
  const attempt = (
    await db.root<{ id: string }>(
      'insert into private.quick_catalog_attempts(team_id,actor_id,attempt_key) values($1,$2,$3) returning id',
      [team, ACTOR, key]
    )
  )[0]!.id;
  await db.root(
    'insert into private.quick_catalog_rows(attempt_id,team_id,ordinal,child_key,request) values($1,$2,1,$3,\'{"productCount":2}\')',
    [attempt, team, child]
  );
  return {
    child,
    /** Claims the row and ends the pass as the function does; false when there was no row to claim. */
    pass: async (code: string, retry: boolean) => {
      await db.root(
        "update private.quick_catalog_rows set next_attempt_at=clock_timestamp()-interval '1 second' where attempt_id=$1",
        [attempt]
      );
      const owner = crypto.randomUUID();
      const rows = (
        await db.root<{ v: unknown[] }>(
          'select public.service_claim_quick_catalog_rows($1,1,$2) v',
          [owner, attempt]
        )
      )[0]!.v;
      if (rows.length === 0) return false;
      await db.root('select public.service_settle_quick_catalog_row($1,1,$2,$3,$4)', [
        attempt,
        owner,
        code,
        retry
      ]);
      return true;
    },
    row: async () =>
      (
        await db.root<{ v: { rows: Record<string, unknown>[] } }>(
          'select private.quick_catalog_receipt($1) v',
          [attempt]
        )
      )[0]!.v.rows[0]!,
    retry: () =>
      db.asUser(ACTOR, 'select public.retry_quick_catalog_row($1,$2,1,$3)', [team, key, ACTOR])
  };
}

it('parks a creation without pictures for good, and lets a person continue it', async () => {
  const child = crypto.randomUUID();
  const first = await begin(child);
  await expect(first.plan()).rejects.toMatchObject({
    // The words of old functions stay; the new ones read the detail.
    message: expect.stringContaining('WRONG_STATE'),
    detail: 'catalog_images_empty'
  });
  await first.stop(EMPTY);
  expect(await first.due()).toBeNull();
  await db.root('select public.service_defer_initial_catalog_recovery($1,$2,$3,$4)', [
    team,
    ACTOR,
    `product-catalog:${child}`,
    EMPTY
  ]);
  expect(await first.due()).toBeNull();
  // The answer before: due again in half a minute, for ever.
  const before = await begin(crypto.randomUUID());
  await before.stop('WRONG_STATE');
  expect(await before.due()).toBeGreaterThan(0);

  await pictures(true);
  const again = await begin(child);
  expect((await again.plan()).images).toHaveLength(2);
  await pictures(false);
});

it('ends the row at once and takes it up by «Retry»; a passing failure still goes round 24 times', async () => {
  const old = await batch();
  let passes = 0;
  while (await old.pass('WRONG_STATE', true)) passes += 1;
  expect(passes).toBe(24);
  expect(await old.row()).toMatchObject({
    state: 'failed',
    errorCode: 'WRONG_STATE',
    retryPictures: false
  });

  const row = await batch();
  await (await begin(row.child)).stop(EMPTY);
  expect(await row.pass(EMPTY, false)).toBe(true);
  expect(await row.row()).toMatchObject({ state: 'failed', errorCode: EMPTY, retryPictures: true });
  expect(await row.pass(EMPTY, false)).toBe(false);
  await pictures(true);
  await row.retry();
  expect(await row.row()).toMatchObject({
    state: 'pending',
    errorCode: null,
    retryPictures: false
  });
  expect((await (await begin(row.child)).plan()).images).toHaveLength(2);
  await pictures(false);
});

it('does not take up a row that failed for another reason', async () => {
  const row = await batch();
  await (await begin(row.child)).stop('NOT_FOUND');
  await row.pass('NOT_FOUND', false);
  await expect(row.retry()).rejects.toThrow('WRONG_STATE');
});

it('ends an update round on the first such answer, and a passing one not', async () => {
  const round = async (name: string, code: string) => {
    const owner = await material(`${name}.mp4`, 'video', 'video/mp4');
    const sheet = await material(name, 'other', 'application/vnd.google-apps.spreadsheet');
    await db.root('select public.service_link_product_catalog_companion($1,$2,$3,null,$4)', [
      team,
      owner,
      sheet,
      JSON.stringify({
        sourceLink: 'https://offer.example.test/?sub=1',
        productCount: 3,
        sheetUrl: `https://docs.google.com/spreadsheets/d/${sheet}/edit`,
        videoLink: 'https://drive.google.com/file/d/video/view?usp=sharing',
        settingsSnapshot: { title: 'T', description: 'D', price: 10, imageLink: null },
        createdBy: ACTOR
      })
    ]);
    await db.asUser(ACTOR, 'select public.run_team_catalog_update_now($1,$2)', [team, [sheet]]);
    await db.root('select * from public.service_claim_catalog_updater_items($1,10,60)', [name]);
    await db.root(
      "select public.service_retry_catalog_update($1,$2,$3,now()+interval '1 minute')",
      [sheet, name, code]
    );
    return (
      await db.root<{ result: string; code: string | null }>(
        'select result, failure_code code from public.team_catalog_update_attempts where catalog_material_id=$1',
        [sheet]
      )
    )[0]!;
  };
  expect(await round('no-pictures', EMPTY)).toMatchObject({ result: 'failed', code: EMPTY });
  expect(await round('passing', 'DRIVE_UNAVAILABLE')).toMatchObject({ result: 'running' });
});
