import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * catalog-flow plan 2.6 (20261231940000). Production 2026-12-10: four active catalogs of one space
 * had a scheduled link publication `blocked / stale_job` since 03.12, and one job stayed `waiting`
 * from 25.11. Only «Опублікувати ще раз» ever moved a `stale_job`. Now the server puts such a job
 * back into the queue itself when its target, read again, can be published — at most three times —
 * and the day-old sweep also closes a job whose payload was prepared ahead of time.
 */
const OWNER = '50000000-0000-4000-8000-000000000994';
let db: TeamTestDb, team: string, connection: string;
let ordinal = 0;

beforeAll(async () => {
  db = await createTeamTestDb();
  await createUser(db, { id: OWNER, email: 'stale-retry@example.test' });
  await db.root('insert into public.admin_users(user_id) values($1)', [OWNER]);
  team = (
    await db.asUser<{ id: string }>(OWNER, "select id from public.create_team('Stale retry')")
  )[0]!.id;
  const credential = (
    await db.root<{ id: string }>(
      "insert into private.google_drive_credentials(google_permission_id,google_account_email,scope,vault_secret_id,connected_by) values('stale-retry','stale-retry@soty.invalid','https://www.googleapis.com/auth/drive.file',gen_random_uuid(),$1) returning id",
      [OWNER]
    )
  )[0]!.id;
  connection = (
    await db.root<{ id: string }>(
      "insert into public.team_drive_connections(team_id,credential_id,root_folder_id,root_folder_name,drive_kind,state) values($1,$2,'synthetic-root','Synthetic','my_drive','connected') returning id",
      [team, credential]
    )
  )[0]!.id;
}, 240_000);
afterAll(async () => {
  await db?.close();
});

async function material(category: string, mime: string) {
  ordinal += 1;
  return (
    await db.root<{ id: string }>(
      "insert into public.team_materials(team_id,connection_id,drive_file_id,parent_folder_id,name,kind,category,mime_type,size_bytes,checksum) values($1,$2,$3,'synthetic-root',$3,'file',$4,$5,4,$6) returning id",
      [team, connection, `stale-retry-${ordinal}`, category, mime, 'a'.repeat(32)]
    )
  )[0]!.id;
}

interface Shape {
  /** What the job publishes: the source video as it is, one that changed, or a set. */
  target?: 'source' | 'source-changed' | 'set-ready' | 'set-canceled' | 'set-preparing';
  state?: 'blocked' | 'waiting';
  reason?: string | null;
  dispatched?: boolean;
  prepared?: boolean;
  retries?: number;
  dueAgo?: string;
}

/** A catalog with a scheduled publication policy and its job, in the shape asked for. */
async function publication(shape: Shape = {}) {
  const kind = shape.target ?? 'source';
  const video = await material('video', 'video/mp4');
  const id = await material('other', 'application/vnd.google-apps.spreadsheet');
  await db.root(
    "insert into public.team_product_catalogs(material_id,team_id,video_material_id,source_link,product_count,sheet_url,video_link,settings_snapshot,created_by,variant) values($1,$2,$3,'https://example.test/source',3,'https://example.test/sheet','https://drive.google.com/file/d/x/view','{}',$4,1)",
    [id, team, video, OWNER]
  );
  let target: string;
  if (kind === 'source' || kind === 'source-changed') {
    target = (
      await db.root<{ id: string }>(
        `insert into private.catalog_publication_targets(team_id,kind,source_material_id,source_version)
         values($1,'source',$2,${kind === 'source' ? 'private.catalog_publication_source_version($2,$1)' : "'content-v1:gone'"}) returning id`,
        [team, video]
      )
    )[0]!.id;
  } else {
    // The set's own preparation is covered elsewhere: here only its state is read.
    await db.root('set session_replication_role = replica');
    try {
      const set = (
        await db.root<{ id: string }>(
          `insert into private.catalog_video_sets(id,team_id,actor_id,update_attempt_id,source_material_id,source_version,
             settings_snapshot,settings_digest,requested_count,product_count,recipe_revision,assignment_seed,assignment_version,state)
           values(gen_random_uuid(),$1,$2,gen_random_uuid(),$3,'v1','{}',repeat('a',64),1,3,1,repeat('b',64),1,$4) returning id`,
          [
            team,
            OWNER,
            video,
            kind === 'set-ready' ? 'ready' : kind === 'set-canceled' ? 'canceled' : 'preparing'
          ]
        )
      )[0]!.id;
      target = (
        await db.root<{ id: string }>(
          "insert into private.catalog_publication_targets(team_id,kind,video_set_id,recipe_revision) values($1,'video_set',$2,1) returning id",
          [team, set]
        )
      )[0]!.id;
    } finally {
      await db.root('set session_replication_role = origin');
    }
  }
  await db.root(
    `insert into private.catalog_video_publication_policies(catalog_material_id,team_id,actor_id,revision,mode,due_at,time_zone,target_id,legacy_delivery_unverified)
     values($1,$2,$3,1,'scheduled',clock_timestamp()-interval '${shape.dueAgo ?? '3 days'}','Europe/Kiev',$4,false)`,
    [id, team, OWNER, target]
  );
  const command = (
    await db.root<{ id: string }>(
      "insert into private.catalog_publication_commands(request_id,team_id,actor_id,payload,receipt) values(gen_random_uuid(),$1,$2,'{}','{}') returning request_id id",
      [team, OWNER]
    )
  )[0]!.id;
  const state = shape.state ?? 'blocked';
  const reason =
    shape.reason === undefined ? (state === 'blocked' ? 'stale_job' : null) : shape.reason;
  const job = (
    await db.root<{ id: string }>(
      `insert into private.catalog_video_publication_jobs(catalog_material_id,team_id,actor_id,revision,command_id,target_id,state,blocked_reason,writer_fence,dispatched_at,stale_retries,next_attempt_at,created_at)
       values($1,$2,$3,1,$4,$5,$6,$7,$8,$9,$10,clock_timestamp()-interval '3 days',clock_timestamp()-interval '4 days') returning id`,
      [
        id,
        team,
        OWNER,
        command,
        target,
        state,
        reason,
        shape.dispatched ? crypto.randomUUID() : null,
        shape.dispatched ? new Date(Date.now() - 3 * 86_400_000).toISOString() : null,
        shape.retries ?? 0
      ]
    )
  )[0]!.id;
  if (shape.prepared)
    await db.root(
      "insert into private.catalog_publication_cell_writes(job_id,team_id,catalog_material_id,target_id,connection_id,file_id,payload) values($1,$2,$3,$4,$5,'sheet','{}')",
      [job, team, id, target, connection]
    );
  return { id, job };
}

const job = async (f: { job: string }) =>
  (
    await db.root<{
      state: string;
      blocked_reason: string | null;
      stale_retries: number;
      due_now: boolean;
    }>(
      'select state,blocked_reason,stale_retries,next_attempt_at<=clock_timestamp() due_now from private.catalog_video_publication_jobs where id=$1',
      [f.job]
    )
  )[0]!;
const retry = async () =>
  (await db.root<{ n: number }>('select private.retry_stale_catalog_publications() n'))[0]!.n;
const sweep = () => db.root('select private.settle_catalog_stuck_shapes(100)');

it('a stale publication whose video can be published goes back into the queue by itself', async () => {
  const source = await publication({ target: 'source' });
  const set = await publication({ target: 'set-ready' });
  expect(await retry()).toBeGreaterThanOrEqual(2);
  for (const f of [source, set])
    expect(await job(f)).toEqual({
      state: 'retry_wait',
      blocked_reason: null,
      stale_retries: 1,
      due_now: true
    });
  // The catalog's page is told, as for a manual retry.
  const events = await db.root<{ n: number }>(
    "select count(*)::integer n from public.team_catalog_events where material_id=$1 and event_kind='upserted'",
    [source.id]
  );
  expect(events[0]!.n).toBeGreaterThan(0);
});

it('reads the target again: a changed source or a set not ready or cancelled is left alone', async () => {
  const changed = await publication({ target: 'source-changed' });
  const canceled = await publication({ target: 'set-canceled' });
  const preparing = await publication({ target: 'set-preparing' });
  await retry();
  for (const f of [changed, canceled, preparing])
    expect(await job(f)).toMatchObject({
      state: 'blocked',
      blocked_reason: 'stale_job',
      stale_retries: 0
    });
});

it('never touches a job a writer dispatched, another blocked reason, or a catalog in the bin', async () => {
  const dispatched = await publication({ dispatched: true });
  const unavailable = await publication({ reason: 'target_unavailable' });
  const binned = await publication();
  await db.root(
    "update public.team_materials set lifecycle='trashed',trashed_at=now() where id=$1",
    [binned.id]
  );
  await retry();
  expect(await job(dispatched)).toMatchObject({ state: 'blocked', blocked_reason: 'stale_job' });
  expect(await job(unavailable)).toMatchObject({
    state: 'blocked',
    blocked_reason: 'target_unavailable'
  });
  expect(await job(binned)).toMatchObject({ state: 'blocked', blocked_reason: 'stale_job' });
});

it('tries at most three times', async () => {
  const spent = await publication({ retries: 3 });
  const last = await publication({ retries: 2 });
  await retry();
  expect(await job(spent)).toMatchObject({ state: 'blocked', stale_retries: 3 });
  expect(await job(last)).toMatchObject({ state: 'retry_wait', stale_retries: 3 });
});

it('a retried job gets a new day before the sweep closes it again', async () => {
  const f = await publication();
  await retry();
  await sweep();
  expect(await job(f)).toMatchObject({ state: 'retry_wait', stale_retries: 1 });
  await db.root(
    "update private.catalog_video_publication_jobs set stale_retried_at=clock_timestamp()-interval '25 hours' where id=$1",
    [f.job]
  );
  await sweep();
  expect(await job(f)).toMatchObject({ state: 'blocked', blocked_reason: 'stale_job' });
  // ... and the next pass may try once more, up to the limit.
  await retry();
  expect(await job(f)).toMatchObject({ state: 'retry_wait', stale_retries: 2 });
});

it('25.11: a job prepared ahead of time that nobody dispatched is closed a day after it was due', async () => {
  const prepared = await publication({ state: 'waiting', prepared: true, dueAgo: '15 days' });
  const recent = await publication({ state: 'waiting', prepared: true, dueAgo: '2 hours' });
  await db.root(
    "update private.catalog_video_publication_jobs set created_at=clock_timestamp()-interval '3 hours' where id=$1",
    [recent.job]
  );
  await sweep();
  expect(await job(prepared)).toMatchObject({ state: 'blocked', blocked_reason: 'stale_job' });
  expect(await job(recent)).toMatchObject({ state: 'waiting' });
});

it('runs on the database alone: neither the browser nor the worker may call it', async () => {
  const granted = await db.root<{ any: boolean }>(
    "select has_function_privilege('service_role','private.retry_stale_catalog_publications(integer)','execute') or has_function_privilege('authenticated','private.retry_stale_catalog_publications(integer)','execute') or has_function_privilege('anon','private.retry_stale_catalog_publications(integer)','execute') any"
  );
  expect(granted[0]!.any).toBe(false);
});
