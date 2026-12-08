import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * perf-pickup (20261230650000): production 2026-12-05, one space's spare-video job was taken 60
 * times in a night, every 5 minutes, each run failing at its lease's 300 s (an agent that kept
 * losing its secret). A job whose lease keeps lapsing is now taken again after 0, 1, 2, 4 …
 * minutes (30 at most), and counts from zero again once it leaves its lease.
 */
const MIGRATION = '20261230650000_catalog_restitch_lapse_backoff.sql';
const OWNER = '23900000-0000-4000-8000-000000000001';
const SHEET_MIME = 'application/vnd.google-apps.spreadsheet';
let db: TeamTestDb, team: string, connection: string;
let seq = 0;
const token = () => createHash('sha256').update(randomBytes(16)).digest();

async function material(name: string, category: string | null, mime: string) {
  seq += 1;
  return (
    await db.root<{ id: string }>(
      `insert into public.team_materials(team_id,connection_id,drive_file_id,parent_folder_id,name,kind,category,mime_type,drive_version)
       values($1,$2,$3,'folder-l',$4,'file',$5,$6,'7') returning id`,
      [team, connection, `drive-l-${seq}`, name, category, mime]
    )
  )[0]!.id;
}

beforeAll(async () => {
  db = await createTeamTestDb({
    throughMigration: MIGRATION,
    supabaseServiceDefaultPrivileges: true
  });
  await createUser(db, { id: OWNER, email: 'owner@lapse.test', displayName: 'Owner' });
  await db.root('insert into public.admin_users(user_id) values($1)', [OWNER]);
  team = (await db.asUser<{ id: string }>(OWNER, "select id from public.create_team('Lapse')"))[0]!
    .id;
  const credential = (
    await db.root<{ id: string }>(
      `insert into private.google_drive_credentials(google_permission_id,google_account_email,scope,vault_secret_id,connected_by)
       values('perm-lapse','owner@example.test','https://www.googleapis.com/auth/drive.file',gen_random_uuid(),$1) returning id`,
      [OWNER]
    )
  )[0]!.id;
  connection = (
    await db.root<{ id: string }>(
      `insert into public.team_drive_connections(team_id,credential_id,root_folder_id,root_folder_name,drive_kind,state,connected_at)
       values($1,$2,'root','Root','my_drive','connected',now()) returning id`,
      [team, credential]
    )
  )[0]!.id;
  await db.root(
    `insert into public.team_materials(team_id,connection_id,drive_file_id,parent_folder_id,name,kind,category,mime_type)
     values($1,$2,'folder-l','root','Offers','folder',null,'application/vnd.google-apps.folder')`,
    [team, connection]
  );
  await db.root(
    "insert into public.team_restitch_defaults(team_id,operation,start_image_ids,configured) values($1,'restitch',array[gen_random_uuid()],true)",
    [team]
  );
}, 240_000);
afterAll(async () => {
  await db?.close();
});

async function catalogWithJob() {
  const video = await material('lapse.mp4', 'video', 'video/mp4');
  const sheet = await material('lapse catalog', 'other', SHEET_MIME);
  await db.root('select public.service_link_product_catalog_companion($1,$2,$3,null,$4)', [
    team,
    video,
    sheet,
    JSON.stringify({
      sourceLink: 'https://offer.example.test/?sub=1',
      productCount: 3,
      sheetUrl: `https://docs.google.com/spreadsheets/d/${sheet}/edit`,
      videoLink: 'https://drive.google.com/file/d/video/view?usp=sharing',
      settingsSnapshot: {
        title: 'T',
        description: 'D',
        price: 10,
        imageLink: 'https://i.test/a.png'
      },
      createdBy: OWNER
    })
  ]);
  await db.asUser(OWNER, 'select public.save_team_catalog_updater($1,$2,$3,$4)', [
    team,
    [sheet],
    '1h',
    true
  ]);
  await db.asUser(
    OWNER,
    `select public.patch_team_catalog_update_profile($1,p.catalog_material_id,p.version,jsonb_build_object('restitch',true))
       from public.team_catalog_update_profiles p where p.team_id=$1 and p.catalog_material_id=$2`,
    [team, sheet]
  );
  return sheet;
}

const claim = async () =>
  (
    await db.root<{ job: { jobId: string } | null }>(
      'select public.service_claim_restitch_job($1,$2,$3,300) job',
      [team, OWNER, token()]
    )
  )[0]!.job;
/** The lease lapsed `seconds` ago (the claim fence is a trigger; ageing bypasses it). */
async function lapsed(job: string, seconds: number) {
  await db.root('set session_replication_role = replica');
  try {
    await db.root(
      'update private.catalog_restitch_jobs set lease_expires_at=clock_timestamp()-make_interval(secs=>$2::int) where catalog_material_id=$1',
      [job, seconds]
    );
  } finally {
    await db.root('set session_replication_role = origin');
  }
}
/** Out of the next test's way: a member holding a live lease is refused another (member_busy). */
const park = (job: string) =>
  db.root(
    "update private.catalog_restitch_jobs set state='queued',lease_owner=null,lease_token_hash=null,lease_expires_at=null,next_attempt_at='infinity' where catalog_material_id=$1",
    [job]
  );
const lapses = async (job: string) =>
  (
    await db.root<{ n: number }>(
      'select lease_lapses n from private.catalog_restitch_jobs where catalog_material_id=$1',
      [job]
    )
  )[0]!.n;

it('takes a lapsed lease back at once the first time, then after a growing pause', async () => {
  const job = await catalogWithJob();
  expect((await claim())?.jobId).toBe(job);
  expect(await lapses(job)).toBe(0);

  // First lapse: a crash or a restart. Taken back at once.
  await lapsed(job, 1);
  expect((await claim())?.jobId).toBe(job);
  expect(await lapses(job)).toBe(1);

  // Second lapse in a row: one minute.
  await lapsed(job, 30);
  expect(await claim()).toBeNull();
  await lapsed(job, 61);
  expect((await claim())?.jobId).toBe(job);
  expect(await lapses(job)).toBe(2);

  // Third: two minutes.
  await lapsed(job, 90);
  expect(await claim()).toBeNull();
  await lapsed(job, 121);
  expect((await claim())?.jobId).toBe(job);
  expect(await lapses(job)).toBe(3);

  // A heartbeat under the same lease is not a lapse.
  await db.root(
    "update private.catalog_restitch_jobs set lease_expires_at=clock_timestamp()+interval '5 minutes' where catalog_material_id=$1",
    [job]
  );
  expect(await lapses(job)).toBe(3);

  // Leaving the lease (done, deferred, failed, requeued) starts the count again.
  await db.root(
    "update private.catalog_restitch_jobs set state='queued',lease_owner=null,lease_token_hash=null,lease_expires_at=null,next_attempt_at=clock_timestamp() where catalog_material_id=$1",
    [job]
  );
  expect(await lapses(job)).toBe(0);
  expect((await claim())?.jobId).toBe(job);
  await park(job);
});

it('never holds a round past its own wait: a job in its pause is not a copy in progress', async () => {
  const job = await catalogWithJob();
  await db.asUser(OWNER, 'select public.run_team_catalog_update_now($1,$2)', [team, [job]]);
  expect((await claim())?.jobId).toBe(job);
  await lapsed(job, 1);
  expect((await claim())?.jobId).toBe(job);
  await lapsed(job, 1);
  expect(await claim()).toBeNull(); // in its one-minute pause

  // The one-off update waits 30 minutes for a copy that is running; a paused job is not one,
  // so after its wait the round takes the catalog with the video it has.
  await db.root(
    "update public.team_catalog_updater_items set round_due_at=now()-interval '31 minutes' where catalog_material_id=$1",
    [job]
  );
  const claimed = await db.root<{ catalog_material_id: string; spare_material_id: string | null }>(
    'select catalog_material_id,spare_material_id from public.service_claim_catalog_updater_items($1,10,60)',
    ['worker-l']
  );
  expect(claimed).toEqual([{ catalog_material_id: job, spare_material_id: null }]);
  await park(job);
});

it('waits 30 minutes at most', async () => {
  const pause = (n: number) =>
    db
      .root<{ v: string }>('select private.catalog_restitch_lapse_pause($1::smallint)::text v', [n])
      .then(rows => rows[0]!.v);
  expect(await pause(0)).toBe('00:00:00');
  expect(await pause(5)).toBe('00:16:00');
  expect(await pause(6)).toBe('00:30:00');
  expect(await pause(10)).toBe('00:30:00');
});

it('applies twice without changing the claim again', async () => {
  const before = (
    await db.root<{ d: string }>(
      "select md5(pg_get_functiondef('public.service_claim_restitch_job(uuid,uuid,bytea,integer)'::regprocedure)) d"
    )
  )[0]!.d;
  await db.db.exec(readFileSync('supabase/migrations/' + MIGRATION, 'utf8'));
  const after = (
    await db.root<{ d: string }>(
      "select md5(pg_get_functiondef('public.service_claim_restitch_job(uuid,uuid,bytea,integer)'::regprocedure)) d"
    )
  )[0]!.d;
  expect(after).toBe(before);
});

/**
 * 20261230660000: a manual round of the legacy model (one spare per catalog) waited for its copy
 * with no limit of its own. It now takes the video it has after 30 minutes when no copy is running,
 * and after 2 hours even when one is.
 */
it('a manual legacy round takes the video it has: 30 minutes without a copy, 2 hours with one', async () => {
  await db.db.exec(
    readFileSync(
      'supabase/migrations/20261230660000_catalog_manual_round_video_deadline.sql',
      'utf8'
    )
  );
  const due = async (catalog: string, minutes: number) => {
    const at = new Date(Date.now() - minutes * 60_000).toISOString();
    await db.root('set session_replication_role = replica');
    try {
      await db.root(
        `update public.team_catalog_update_attempts a set round_due_at=$2 from public.team_catalog_updater_items i
          where i.catalog_material_id=$1 and a.catalog_material_id=$1 and a.round_due_at=i.round_due_at`,
        [catalog, at]
      );
      await db.root(
        'update public.team_catalog_updater_items set round_due_at=$2 where catalog_material_id=$1',
        [catalog, at]
      );
    } finally {
      await db.root('set session_replication_role = origin');
    }
  };
  const taken = async (catalog: string) =>
    (
      await db.root<{ catalog_material_id: string }>(
        'select catalog_material_id from public.service_claim_catalog_updater_items($1,10,60)',
        ['worker-m']
      )
    ).some(row => row.catalog_material_id === catalog);

  const copying = await catalogWithJob();
  await db.asUser(OWNER, 'select public.run_team_catalog_update_now($1,$2)', [team, [copying]]);
  const kind = await db.root<{ trigger_kind: string }>(
    "select trigger_kind from public.team_catalog_update_attempts where catalog_material_id=$1 and result='running'",
    [copying]
  );
  expect(kind).toEqual([{ trigger_kind: 'manual' }]);
  expect((await claim())?.jobId).toBe(copying); // a copy runs under a live lease
  await due(copying, 31);
  expect(await taken(copying)).toBe(false);
  await due(copying, 121);
  expect(await taken(copying)).toBe(true);
  await park(copying);

  const idle = await catalogWithJob();
  await db.asUser(OWNER, 'select public.run_team_catalog_update_now($1,$2)', [team, [idle]]);
  expect((await claim())?.jobId).toBe(idle);
  await lapsed(idle, 1); // the computer went to sleep: no copy is running
  await due(idle, 20);
  expect(await taken(idle)).toBe(false);
  await due(idle, 31);
  expect(await taken(idle)).toBe(true);
});
