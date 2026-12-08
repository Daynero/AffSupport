import { readFileSync } from 'node:fs';
import { beforeAll, afterAll, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * perf-pickup, owner 2026-12-07: «якщо агента нема або комп вимкнули, оновлення має пройти просто
 * без перезашивки». A scheduled round with re-stitch no longer holds the catalog for hours while a
 * computer sleeps: after 10 minutes with no sign of the computer working on it (45 at most), the
 * catalog is updated without re-stitching and the round ends «partial» («Відео попереднє»).
 * Production, 14 days: 110 such rounds failed after p50 4 h, 344 succeeded after more than 10 min.
 */
const MIGRATION = '20261230620000_catalog_round_video_deadline.sql';
const CATCHUP = '20261230640000_catalog_round_video_catchup.sql';
const owner = 'c2300000-0000-4000-8000-000000000001';
let db: TeamTestDb, team: string, connection: string;

beforeAll(async () => {
  db = await createTeamTestDb({ throughMigration: CATCHUP });
  await createUser(db, { id: owner, email: 'round-deadline@example.invalid' });
  await db.root('insert into public.admin_users(user_id)values($1)', [owner]);
  team = (
    await db.asUser<{ id: string }>(owner, "select id from public.create_team('Deadline')")
  )[0]!.id;
  const cred = (
    await db.root<{ id: string }>(
      "insert into private.google_drive_credentials(connected_by,google_permission_id,google_account_email,vault_secret_id,scope)values($1,'deadline','deadline@example.invalid',gen_random_uuid(),'https://www.googleapis.com/auth/drive.file')returning id",
      [owner]
    )
  )[0]!.id;
  connection = (
    await db.root<{ id: string }>(
      "insert into public.team_drive_connections(team_id,credential_id,root_folder_id,root_folder_name,drive_kind,state)values($1,$2,'root','Root','my_drive','connected')returning id",
      [team, cred]
    )
  )[0]!.id;
  await db.root(
    "insert into public.team_restitch_defaults(team_id,operation,start_image_ids,configured)values($1,'restitch',array[gen_random_uuid()],true)",
    [team]
  );
  await db.root(
    'insert into private.team_recovery_delegations(team_id,actor_id,installation_id,refresh_hash)values($1,$2,gen_random_uuid(),$3)',
    [team, owner, Buffer.alloc(32, 0xab)]
  );
}, 240000);
afterAll(async () => {
  await db?.close();
});

/** A catalog with re-stitch on and a publication policy, as every production variant round has. */
async function scheduledRound(opts: { minutesAgo: number; trigger?: string }) {
  const source = (
    await db.root<{ id: string }>(
      "insert into public.team_materials(team_id,connection_id,drive_file_id,name,kind,category,mime_type,size_bytes,checksum,drive_version)values($1,$2,gen_random_uuid()::text,'source','file','video','video/mp4',4,repeat('a',32),'1')returning id",
      [team, connection]
    )
  )[0]!.id;
  const catalog = (
    await db.root<{ id: string }>(
      "insert into public.team_materials(team_id,connection_id,drive_file_id,name,kind,category,mime_type,size_bytes,checksum,drive_version,companion_of,companion_kind)values($1,$2,gen_random_uuid()::text,'sheet','file','other','application/vnd.google-apps.spreadsheet',4,repeat('a',32),'1',$3,'product_catalog')returning id",
      [team, connection, source]
    )
  )[0]!.id;
  await db.root(
    "insert into public.team_product_catalogs(material_id,team_id,video_material_id,source_link,product_count,sheet_url,video_link,settings_snapshot)values($1,$2,$3,'https://example.invalid/',3,'https://docs.google.com/spreadsheets/d/fixture/edit','https://drive.google.com/file/d/source/view','{}')",
    [catalog, team, source]
  );
  await db.root(
    'insert into public.team_catalog_update_profiles(catalog_material_id,team_id,refresh_images,refresh_texts,grow_products,random_link_variation,restitch,video_variant_count)values($1,$2,true,true,false,false,true,2)on conflict(catalog_material_id)do update set restitch=true,video_variant_count=2',
    [catalog, team]
  );
  const target = (
    await db.root<{ id: string }>(
      "insert into private.catalog_publication_targets(team_id,kind,source_material_id,source_version) values($1,'source',$2,'1') returning id",
      [team, source]
    )
  )[0]!.id;
  await db.root(
    "insert into private.catalog_video_publication_policies(catalog_material_id,team_id,actor_id,revision,mode,target_id,legacy_delivery_unverified) values($1,$2,$3,1,'immediate',$4,false)",
    [catalog, team, owner, target]
  );
  await db.asUser(owner, 'select public.run_team_catalog_update_now($1,array[$2]::uuid[])', [
    team,
    catalog
  ]);
  const attempt = (
    await db.root<{ attempt_id: string }>(
      'select attempt_id from private.catalog_variant_round_snapshots where catalog_material_id=$1',
      [catalog]
    )
  )[0]!.attempt_id;
  // The cron opens scheduled rounds; here the attempt is made to look like one, opened a while ago.
  await db.root('set session_replication_role = replica');
  try {
    await db.root(
      'update public.team_catalog_update_attempts set trigger_kind=$2,started_at=clock_timestamp()-make_interval(mins=>$3::int) where attempt_id=$1',
      [attempt, opts.trigger ?? 'schedule', opts.minutesAgo]
    );
  } finally {
    await db.root('set session_replication_role = origin');
  }
  return { catalog, attempt };
}

const adopt = (catalog: string, attempt: string) =>
  db.root('select public.service_adopt_catalog_variant_round($1,$2,$3,$4)', [
    team,
    owner,
    catalog,
    attempt
  ]);
const traced = async <T>(label: string, run: () => Promise<T>): Promise<T> => {
  try {
    return await run();
  } catch (error) {
    const e = error as { message?: string; where?: string };
    // Names the SQL function and line a raise came from, which PGlite keeps in `where`.
    throw new Error(`${label}: ${e.message} @ ${e.where ?? ''}`, { cause: error });
  }
};
const defer = async () =>
  (await db.root<{ v: number }>('select private.defer_catalog_round_videos(10)v'))[0]!.v;
const state = async (catalog: string, attempt: string) =>
  (
    await db.root<{
      result: string;
      released: boolean;
      deferred: boolean;
      lease_owner: string | null;
      round_due_at: string | null;
      canceled: boolean | null;
    }>(
      `select a.result,s.regular_released released,s.video_deferred_at is not null deferred,
              i.lease_owner,i.round_due_at,(select q.canceled_at is not null from private.catalog_updater_variant_requests q where q.attempt_id=a.attempt_id) canceled
         from public.team_catalog_update_attempts a
         join private.catalog_variant_round_snapshots s on s.attempt_id=a.attempt_id
         -- A catalog outside the schedule leaves the updater once its round ends.
         left join public.team_catalog_updater_items i on i.catalog_material_id=s.catalog_material_id
        where a.attempt_id=$1 and s.catalog_material_id=$2`,
      [attempt, catalog]
    )
  )[0]!;

it('a round adopted for a computer that never moves is released without its video after 10 minutes', async () => {
  const { catalog, attempt } = await scheduledRound({ minutesAgo: 11 });
  await traced('adopt', () => adopt(catalog, attempt));
  expect((await state(catalog, attempt)).lease_owner).toBe('catalog-variants:' + attempt);
  expect(await traced('defer', defer)).toBe(1);
  expect(await state(catalog, attempt)).toMatchObject({
    result: 'running',
    released: true,
    deferred: true,
    lease_owner: null,
    canceled: true
  });
  expect((await state(catalog, attempt)).round_due_at).not.toBeNull();
  // Once only.
  expect(await defer()).toBe(0);

  // The regular worker writes texts and images and leaves the video cells: the round ends partial.
  await traced('lease', () =>
    db.root(
      "update public.team_catalog_updater_items set lease_owner='w',lease_expires_at=clock_timestamp()+interval '5 minutes' where catalog_material_id=$1",
      [catalog]
    )
  );
  await traced('reconcile', () =>
    db.root(
      `insert into private.catalog_update_reconciliations(catalog_material_id,marker,expected_count,product_count,settings_snapshot)
     select $1,gen_random_uuid(),c.update_count+1,3,'{"_nativeNonVideoWrite":"1"}' from public.team_product_catalogs c where c.material_id=$1`,
      [catalog]
    )
  );
  const count = (
    await db.root<{ n: number }>(
      'select update_count+1 n from public.team_product_catalogs where material_id=$1',
      [catalog]
    )
  )[0]!.n;
  const done = (
    await traced('complete', () =>
      db.root<{ v: boolean }>(
        'select public.service_complete_catalog_update($1,\'w\',$2,null,3,\'{"_catalogPublicIds":["p1","p2","p3"]}\'::jsonb)v',
        [catalog, count]
      )
    )
  )[0]!.v;
  expect(done).toBe(true);
  const after = await state(catalog, attempt);
  expect(after).toMatchObject({ result: 'partial', lease_owner: null, round_due_at: null });
  const changes = (
    await db.root<{ v: { videoReplaced?: boolean } | null }>(
      'select actual_changes v from public.team_catalog_update_attempts where attempt_id=$1',
      [attempt]
    )
  )[0]!.v;
  // What the history and the row read as «the sheet was updated, the video stayed».
  expect(changes?.videoReplaced).toBe(false);
  const catalogRow = (
    await db.root<{ update_count: number; last_update_error: string | null }>(
      'select update_count,last_update_error from public.team_product_catalogs where material_id=$1',
      [catalog]
    )
  )[0]!;
  expect(catalogRow).toEqual({ update_count: count, last_update_error: null });
});

it('a round with no computer to adopt it is released too, and never adopted afterwards', async () => {
  const { catalog, attempt } = await scheduledRound({ minutesAgo: 12 });
  await db.root(
    "update private.catalog_variant_round_snapshots set failure_code='AGENT_REQUIRED' where attempt_id=$1",
    [attempt]
  );
  expect(await defer()).toBe(1);
  expect(await state(catalog, attempt)).toMatchObject({
    result: 'running',
    released: true,
    deferred: true,
    canceled: null
  });
  const listed = (
    await db.root<{ v: { attemptId: string }[] }>(
      'select public.service_list_catalog_variant_rounds(3)v'
    )
  )[0]!.v;
  expect(listed.map(row => row.attemptId)).not.toContain(attempt);
  await expect(adopt(catalog, attempt)).rejects.toThrow(/WRONG_STATE/u);
});

it('waits the first 10 minutes, and does not touch manual rounds', async () => {
  const fresh = await scheduledRound({ minutesAgo: 5 });
  await adopt(fresh.catalog, fresh.attempt);
  const manual = await scheduledRound({ minutesAgo: 30, trigger: 'manual' });
  await adopt(manual.catalog, manual.attempt);
  expect(await defer()).toBe(0);
  expect(await state(fresh.catalog, fresh.attempt)).toMatchObject({
    released: false,
    lease_owner: 'catalog-variants:' + fresh.attempt
  });
  expect(await state(manual.catalog, manual.attempt)).toMatchObject({ released: false });
});

it('does not release a round that waits for something other than a computer', async () => {
  const { catalog, attempt } = await scheduledRound({ minutesAgo: 20 });
  await db.root(
    "update private.catalog_variant_round_snapshots set failure_code='SOURCE_CHANGED' where attempt_id=$1",
    [attempt]
  );
  expect(await defer()).toBe(0);
  expect((await state(catalog, attempt)).released).toBe(false);
});

it('applying the migration twice changes nothing', async () => {
  const before = (
    await db.root<{ d: string }>(
      "select md5(string_agg(pg_get_functiondef(p.oid),'' order by p.proname)) d from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in('service_complete_catalog_update','service_list_catalog_variant_rounds','service_adopt_catalog_variant_round')"
    )
  )[0]!.d;
  await db.db.exec(readFileSync('supabase/migrations/' + MIGRATION, 'utf8'));
  const after = (
    await db.root<{ d: string }>(
      "select md5(string_agg(pg_get_functiondef(p.oid),'' order by p.proname)) d from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in('service_complete_catalog_update','service_list_catalog_variant_rounds','service_adopt_catalog_variant_round')"
    )
  )[0]!.d;
  expect(after).toBe(before);
});

/**
 * The video a round deferred catches up once the computer is back (20261230640000): one round that
 * replaces only the video, not more than once per deferral, and not when the next scheduled round
 * is near anyway.
 */
async function deferredPartial() {
  const { catalog, attempt } = await scheduledRound({ minutesAgo: 11 });
  await adopt(catalog, attempt);
  await defer();
  await db.root(
    "update public.team_catalog_updater_items set lease_owner='w',lease_expires_at=clock_timestamp()+interval '5 minutes',update_interval='1d',next_run_at=clock_timestamp()+interval '20 hours' where catalog_material_id=$1",
    [catalog]
  );
  await db.root(
    `insert into private.catalog_update_reconciliations(catalog_material_id,marker,expected_count,product_count,settings_snapshot)
     select $1,gen_random_uuid(),c.update_count+1,3,'{"_nativeNonVideoWrite":"1"}' from public.team_product_catalogs c where c.material_id=$1`,
    [catalog]
  );
  await db.root(
    'select public.service_complete_catalog_update($1,\'w\',(select update_count+1 from public.team_product_catalogs where material_id=$1),null,3,\'{"_catalogPublicIds":["p1","p2","p3"]}\'::jsonb)',
    [catalog]
  );
  await db.root('delete from private.catalog_update_reconciliations where catalog_material_id=$1', [
    catalog
  ]);
  expect((await state(catalog, attempt)).result).toBe('partial');
  return { catalog, attempt };
}
const seen = (minutesAgo: number) =>
  db.root(
    'update private.team_recovery_delegations set last_claim_at=clock_timestamp()-make_interval(mins=>$2::int) where team_id=$1',
    [team, minutesAgo]
  );
const catchups = async () =>
  (await db.root<{ v: number }>('select private.open_catalog_video_catchups(20)v'))[0]!.v;
const rounds = async (catalog: string) =>
  db.root<{ attempt_id: string; trigger_kind: string; profile_snapshot: Record<string, unknown> }>(
    'select attempt_id,trigger_kind,profile_snapshot from public.team_catalog_update_attempts where catalog_material_id=$1 order by started_at',
    [catalog]
  );

it('opens one video-only round when the computer is back, and only one', async () => {
  const { catalog, attempt } = await deferredPartial();
  await seen(30);
  expect(await catchups()).toBe(0);
  await seen(0);
  expect(await catchups()).toBe(1);
  const all = await rounds(catalog);
  expect(all).toHaveLength(2);
  const catchup = all[1]!;
  expect(catchup.trigger_kind).toBe('schedule');
  expect(catchup.profile_snapshot).toMatchObject({
    restitch: true,
    refreshImages: false,
    refreshTexts: false,
    growProducts: false,
    randomLinkVariation: false,
    changeIds: false,
    videoCatchup: true
  });
  const snap = (
    await db.root<{ catchup_of: string | null; source_kind: string }>(
      'select catchup_of,source_kind from private.catalog_variant_round_snapshots where attempt_id=$1',
      [catchup.attempt_id]
    )
  )[0]!;
  expect(snap).toEqual({ catchup_of: attempt, source_kind: 'updater' });
  // The computer sleeps again: the catch-up is deferred in turn, and no third round follows.
  await db.root('set session_replication_role = replica');
  try {
    await db.root(
      "update public.team_catalog_update_attempts set started_at=clock_timestamp()-interval '11 minutes' where attempt_id=$1",
      [catchup.attempt_id]
    );
  } finally {
    await db.root('set session_replication_role = origin');
  }
  await adopt(catalog, catchup.attempt_id);
  expect(await defer()).toBe(1);
  await db.root(
    'update private.catalog_variant_round_snapshots set regular_verified_at=clock_timestamp() where attempt_id=$1',
    [catchup.attempt_id]
  );
  await db.root(
    "update public.team_catalog_update_attempts set result='partial',ended_at=clock_timestamp() where attempt_id=$1",
    [catchup.attempt_id]
  );
  await db.root(
    'update public.team_catalog_updater_items set round_due_at=null,lease_owner=null where catalog_material_id=$1',
    [catalog]
  );
  await seen(0);
  expect(await catchups()).toBe(0);
});

it('leaves the video to the next scheduled round when that round is within the hour', async () => {
  const { catalog } = await deferredPartial();
  await db.root(
    "update public.team_catalog_updater_items set next_run_at=clock_timestamp()+interval '40 minutes' where catalog_material_id=$1",
    [catalog]
  );
  await seen(0);
  expect(await catchups()).toBe(0);
  expect(await rounds(catalog)).toHaveLength(1);
});

it('leaves ordinary rounds as they were', async () => {
  const { catalog } = await scheduledRound({ minutesAgo: 1 });
  const first = (await rounds(catalog))[0]!;
  expect(first.profile_snapshot.videoCatchup).toBeUndefined();
  expect(first.profile_snapshot.refreshTexts).toBe(true);
});

/**
 * 20261230660000: a manual or retry round gets the same «Відео попереднє», with longer limits — 30
 * minutes with no sign of the computer working, or 2 hours whatever moves. Applied here, after the
 * tests above that pin 620000's own limits.
 */
const MANUAL = '20261230660000_catalog_manual_round_video_deadline.sql';
/**
 * The computer admitted the round's set and one variant beats now. Adoption alone makes no set, so
 * the test writes one (run under replica role: the set's references are not the point here).
 */
const beat = async (attempt: string) => {
  const hex = 'a'.repeat(64);
  const set = (
    await db.root<{ id: string }>(
      `insert into private.catalog_video_sets(id,team_id,actor_id,catalog_material_id,update_attempt_id,
         source_material_id,source_version,settings_snapshot,settings_digest,requested_count,product_count,
         recipe_revision,assignment_seed,assignment_version,state)
       select gen_random_uuid(),q.team_id,q.actor_id,q.catalog_material_id,q.attempt_id,
         coalesce(q.source_material_id,q.catalog_material_id),'1','{}'::jsonb,$2,2,2,1,$2,1,'preparing'
         from private.catalog_updater_variant_requests q where q.attempt_id=$1 returning id`,
      [attempt, hex]
    )
  )[0]!.id;
  await db.root(
    'update private.catalog_updater_variant_requests set set_id=$2 where attempt_id=$1',
    [attempt, set]
  );
  await db.root(
    `insert into private.catalog_video_variants(video_set_id,team_id,video_variant_index,request_id,state,heartbeat_at)
     select id,team_id,0,gen_random_uuid(),'working',clock_timestamp() from private.catalog_video_sets where id=$1`,
    [set]
  );
};

it('releases a manual round after 30 minutes with no sign of the computer, not before', async () => {
  await db.db.exec(readFileSync('supabase/migrations/' + MANUAL, 'utf8'));
  const early = await scheduledRound({ minutesAgo: 20, trigger: 'manual' });
  await adopt(early.catalog, early.attempt);
  const late = await scheduledRound({ minutesAgo: 31, trigger: 'retry' });
  await adopt(late.catalog, late.attempt);
  await traced('defer', defer);
  expect(await state(early.catalog, early.attempt)).toMatchObject({ released: false });
  expect(await state(late.catalog, late.attempt)).toMatchObject({
    released: true,
    deferred: true,
    canceled: true
  });
});

it('lets a manual round whose computer works run to 2 hours, then releases it', async () => {
  const working = await scheduledRound({ minutesAgo: 90, trigger: 'manual' });
  await adopt(working.catalog, working.attempt);
  await db.root('set session_replication_role = replica');
  try {
    await beat(working.attempt);
  } finally {
    await db.root('set session_replication_role = origin');
  }
  await defer();
  expect(await state(working.catalog, working.attempt)).toMatchObject({ released: false });
  await db.root('set session_replication_role = replica');
  try {
    await db.root(
      "update public.team_catalog_update_attempts set started_at=clock_timestamp()-interval '121 minutes' where attempt_id=$1",
      [working.attempt]
    );
  } finally {
    await db.root('set session_replication_role = origin');
  }
  await defer();
  expect(await state(working.catalog, working.attempt)).toMatchObject({
    released: true,
    deferred: true
  });
});

it('keeps the schedule at 10 minutes after the manual limits, and applies twice unchanged', async () => {
  const scheduled = await scheduledRound({ minutesAgo: 11 });
  await adopt(scheduled.catalog, scheduled.attempt);
  await defer();
  expect(await state(scheduled.catalog, scheduled.attempt)).toMatchObject({ released: true });
  const definition = () =>
    db
      .root<{ d: string }>(
        "select md5(pg_get_functiondef('private.claim_catalog_updater_items(text,integer,integer)'::regprocedure)||pg_get_functiondef('private.defer_catalog_round_videos(integer)'::regprocedure)) d"
      )
      .then(rows => rows[0]!.d);
  const before = await definition();
  await db.db.exec(readFileSync('supabase/migrations/' + MANUAL, 'utf8'));
  expect(await definition()).toBe(before);
});
