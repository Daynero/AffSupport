import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * perf-pickup, R2 lane (coordinator 2026-12-08: «нічого не зависає» for R2 spaces too).
 * * 20261230630000/670000: an R2 creation's videos (space_catalog_variant_sets) say when they wait
 *   for a computer, and stop after a week of its silence, as Drive sets do.
 * * 20261230610000: an R2 catalog's round waiting for its spare video says when the space's
 *   computers were last seen.
 * * 20261230680000: a variation whose computer slept mid-run keeps its attempt.
 */
const REQUEUE = '20261230680000_space_variant_silent_run_requeue.sql';
const LISTED = '20261230690000_quick_silent_stop_stays_listed.sql';
const OWNER = 'c8300000-0000-4000-8000-000000000001';
let db: TeamTestDb, team: string, delegation: string;

async function replica<T>(run: () => Promise<T>): Promise<T> {
  await db.root('set session_replication_role = replica');
  try {
    return await run();
  } finally {
    await db.root('set session_replication_role = origin');
  }
}

beforeAll(async () => {
  db = await createTeamTestDb({ throughMigration: LISTED });
  await createUser(db, { id: OWNER, email: 'space-sleep@example.invalid' });
  await db.root('insert into public.admin_users(user_id)values($1)', [OWNER]);
  team = (
    await db.asUser<{ id: string }>(OWNER, "select id from public.create_team('R2 sleep')")
  )[0]!.id;
  await replica(() =>
    db.root("update public.teams set storage_backend='r2',storage_pilot=false where id=$1", [team])
  );
  delegation = (
    await db.root<{ id: string }>(
      'insert into private.team_recovery_delegations(team_id,actor_id,installation_id,refresh_hash)values($1,$2,gen_random_uuid(),$3)returning id',
      [team, OWNER, Buffer.alloc(32, 0xc3)]
    )
  )[0]!.id;
}, 240_000);
afterAll(async () => {
  await db?.close();
});

/** A quick-catalog row whose R2 set waits with one variation (created `days` ago). */
async function quickRow(days = 0) {
  const attempt = (
    await db.root<{ id: string }>(
      'insert into private.quick_catalog_attempts(team_id,actor_id,attempt_key,created_at)values($1,$2,gen_random_uuid(),clock_timestamp()-make_interval(days=>$3))returning id',
      [team, OWNER, days]
    )
  )[0]!.id;
  const child = crypto.randomUUID();
  await db.root(
    "insert into private.quick_catalog_rows(attempt_id,team_id,ordinal,child_key,request,state)values($1,$2,1,$3,'{}','pending')",
    [attempt, team, child]
  );
  const set = crypto.randomUUID();
  await replica(async () => {
    const intent = (
      await db.root<{ id: string }>(
        "insert into private.catalog_generation_intents(team_id,actor_id,video_material_id,request_key,request_digest,request_payload,variant)values($1,$2,gen_random_uuid(),'product-catalog:'||$3,repeat('a',64),'{}',1)returning id",
        [team, OWNER, child]
      )
    )[0]!.id;
    await db.root(
      "insert into private.space_catalog_variant_sets(id,team_id,actor_id,catalog_intent_id,source_content_id,settings,settings_digest,variant_count,created_at)values($1,$2,$3,$4,repeat('b',64),'{}',repeat('c',64),1,clock_timestamp()-make_interval(days=>$5))",
      [set, team, OWNER, intent, days]
    );
    await db.root(
      'insert into private.space_catalog_variants(set_id,ordinal,request_id,team_id)values($1,0,gen_random_uuid(),$2)',
      [set, team]
    );
  });
  return { attempt, set };
}
const seen = (minutesAgo: number | null) =>
  db.root(
    'update private.team_recovery_delegations set last_claim_at=clock_timestamp()-make_interval(mins=>$2::int),last_probe_at=null where id=$1',
    [delegation, minutesAgo]
  );
const receiptRow = async (attempt: string) =>
  (
    await db.root<{
      v: {
        rows: {
          computer?: { waitingSince: string; seenAt: string | null } | null;
          stoppedFor?: unknown;
        }[];
      };
    }>('select private.quick_catalog_receipt($1)v', [attempt])
  )[0]!.v.rows[0]!;
const settle = (attempt: string) =>
  db.root("update private.quick_catalog_rows set state='ready' where attempt_id=$1", [attempt]);

it('says since when an R2 quick catalog waits and when its computer was last seen', async () => {
  const { attempt } = await quickRow();
  await seen(null);
  const silent = (await receiptRow(attempt)).computer!;
  expect(silent.waitingSince).toEqual(expect.any(String));
  expect(silent.seenAt).toBeNull();
  await seen(3);
  const back = (await receiptRow(attempt)).computer!;
  expect(Date.parse(back.seenAt!)).toBeGreaterThan(Date.now() - 5 * 60_000);
  await settle(attempt);
  expect((await receiptRow(attempt)).computer ?? null).toBeNull();
});

it('stops an R2 quick catalog after a week without its computer, not after six days', async () => {
  const { attempt } = await quickRow(8);
  const stop = async () =>
    (await db.root<{ v: number }>('select private.stop_silent_launch_videos(5)v'))[0]!.v;
  await seen(6 * 24 * 60);
  expect(await stop()).toBe(0);
  await seen(8 * 24 * 60);
  expect(await stop()).toBe(1);
  const row = await receiptRow(attempt);
  expect(row.stoppedFor).toMatchObject({ code: 'AGENT_STALLED', silentDays: 7 });
  expect(await stop()).toBe(0);
  // Every row of the batch was stopped: its card stays in the history and says so (beta, 08.12).
  expect(await listed(attempt)).toMatchObject({ total: 1, ready: 0, active: 0, stopped: 1 });
  // A batch the person canceled whole is still left out.
  const { attempt: canceled } = await quickRow();
  await db.root(
    "update private.quick_catalog_rows set state='canceled',canceled_at=clock_timestamp() where attempt_id=$1",
    [canceled]
  );
  expect(await listed(canceled)).toBeUndefined();
  await seen(1);
});

/** The history item of a quick batch, as its creator's page reads it. */
const listed = async (attempt: string) =>
  (
    await db.asUser<{ v: { items: { id: string }[] } }>(
      OWNER,
      'select public.list_quick_catalog_attempts($1,50) v',
      [team]
    )
  )[0]!.v.items.find(item => item.id === attempt);

it('tells an R2 catalog round waiting for its spare video when the space was last seen', async () => {
  const catalog = crypto.randomUUID();
  const seenAt = async () =>
    (
      await db.root<{ v: number | null }>(
        'select (extract(epoch from private.catalog_executor_seen_at($1,$2,null))*1000)::float8 v',
        [team, catalog]
      )
    )[0]!.v;
  expect(await seenAt()).toBeNull(); // no spare video waits
  await replica(() =>
    db.root(
      "insert into private.catalog_restitch_jobs(catalog_material_id,team_id,state)values($1,$2,'queued')",
      [catalog, team]
    )
  );
  await seen(40);
  expect(await seenAt()).toBeLessThan(Date.now() - 39 * 60_000);
  await replica(() =>
    db.root(
      "update private.catalog_restitch_jobs set state='leased',lease_owner=$2,lease_token_hash=$3,lease_expires_at=clock_timestamp()+interval '5 minutes' where catalog_material_id=$1",
      [catalog, OWNER, Buffer.alloc(32, 0xc6)]
    )
  );
  expect(await seenAt()).toBeGreaterThan(Date.now() - 60_000); // a copy is running
});

/** A variation on attempt 1 whose run the computer began, then slept through for `minutes`. */
async function sleptRun(minutes: number, lease: 'none' | 'lapsed') {
  const { attempt, set } = await quickRow();
  const op = crypto.randomUUID();
  await replica(async () => {
    await db.root(
      "insert into public.team_operations(id,team_id,actor_id,kind,state,idempotency_key,request_nonce,created_at,updated_at)values($1,$2,$3,'process','running',$5,$5,clock_timestamp()-make_interval(mins=>$4),clock_timestamp()-make_interval(mins=>$4))",
      [op, team, OWNER, minutes, 'space-variant:' + op]
    );
    await db.root(
      `update private.space_catalog_variants set attempt=1,operation_id=$2,
         job_id=case when $3 then gen_random_uuid() end,lease_hash=case when $3 then $4::bytea end,
         lease_expires_at=case when $3 then clock_timestamp()-make_interval(mins=>$5) end
       where set_id=$1`,
      [set, op, lease === 'lapsed', Buffer.alloc(32, 0xc4), minutes]
    );
  });
  const variant = async () =>
    (
      await db.root<{
        attempt: number;
        request_id: string;
        silent_requeues: number;
        op_state: string;
        op_error: string | null;
        pause: number | null;
      }>(
        `select v.attempt,v.request_id,v.silent_requeues,o.state op_state,o.error_code op_error,
                round(extract(epoch from v.silent_retry_at-clock_timestamp())/60)::int pause
           from private.space_catalog_variants v join public.team_operations o on o.id=$2
          where v.set_id=$1`,
        [set, op]
      )
    )[0]!;
  return { attempt, set, op, variant, before: (await variant()).request_id };
}
const sweep = () =>
  db.root(
    "select private.sweep_space_catalog_variant_runs(interval '2 hours',interval '10 minutes',50)"
  );

it('a run the computer slept through is failed, and its variation keeps its attempt (sweep)', async () => {
  const run = await sleptRun(150, 'none');
  await sweep();
  const after = await run.variant();
  expect(after).toMatchObject({
    attempt: 0,
    silent_requeues: 1,
    op_state: 'failed',
    op_error: 'AGENT_STALLED',
    pause: 0 // the first time, taken again at once
  });
  expect(after.request_id).not.toBe(run.before); // the next run is a new one
  await settle(run.attempt);
});

it('waits longer each time: 1, 2, 4 … 30 minutes, not 24 requeues in a minute', async () => {
  for (const [before, pause] of [
    [1, 1],
    [3, 4],
    [5, 16],
    [12, 30]
  ] as const) {
    const run = await sleptRun(150, 'none');
    await db.root('update private.space_catalog_variants set silent_requeues=$2 where set_id=$1', [
      run.set,
      before
    ]);
    await sweep();
    expect(await run.variant()).toMatchObject({ silent_requeues: before + 1, pause });
    await settle(run.attempt);
  }
  // The member's claim does not pick a variation inside its pause.
  const claim = (
    await db.root<{ d: string }>(
      "select pg_get_functiondef('public.service_claim_space_catalog_variant(uuid,uuid,bytea,integer)'::regprocedure) d"
    )
  )[0]!.d;
  expect(claim).toContain(
    'and (v2.silent_retry_at is null or v2.silent_retry_at <= clock_timestamp())'
  );
});

it('does the same when the computer wakes and asks for work (the lapsed-lease loop)', async () => {
  const run = await sleptRun(30, 'lapsed');
  await db.root('select public.service_claim_space_catalog_variant($1,$2,$3,120)', [
    team,
    OWNER,
    Buffer.alloc(32, 0xc5)
  ]);
  const after = await run.variant();
  expect(after).toMatchObject({ attempt: 0, silent_requeues: 1, op_state: 'failed' });
  expect(after.request_id).not.toBe(run.before);
  await settle(run.attempt);
});

it('a resumed creation still admits its set after the requeue (beta R2-C)', async () => {
  const run = await sleptRun(150, 'none');
  // The creation as drive-ops resumes it: its intent says restitch, its set names the source.
  await replica(async () => {
    await db.root(
      `update private.catalog_generation_intents i
          set request_payload='{"catalogVideoProtocolVersion":"1","restitchEnabled":"true"}'
         from private.space_catalog_variant_sets s where s.id=$1 and i.id=s.catalog_intent_id`,
      [run.set]
    );
    await db.root(
      `update private.space_catalog_variant_sets s set source_material_id=i.video_material_id
         from private.catalog_generation_intents i where s.id=$1 and i.id=s.catalog_intent_id`,
      [run.set]
    );
  });
  const admit = async () => {
    const { intent, source } = (
      await db.root<{ intent: string; source: string }>(
        'select catalog_intent_id intent,source_material_id source from private.space_catalog_variant_sets where id=$1',
        [run.set]
      )
    )[0]!;
    return (
      await db.root<{ v: { requestedCount: number } }>(
        'select public.service_admit_space_catalog_variants($1,$2,$3,$4,$5,$6::uuid[],null,null) v',
        [team, OWNER, intent, run.set, source, [run.before]]
      )
    )[0]!.v;
  };
  expect(await admit()).toMatchObject({ requestedCount: 1 });
  await sweep();
  const after = await run.variant();
  expect(after.request_id).not.toBe(run.before);
  // The plan still names the variation by its first id: answered, not PROCESS_RESULT_UNCERTAIN.
  expect(await admit()).toMatchObject({ requestedCount: 1 });
  await settle(run.attempt);
});

it('is bounded: past 24 requeues the attempt is spent as before', async () => {
  const run = await sleptRun(150, 'none');
  await db.root('update private.space_catalog_variants set silent_requeues=24 where set_id=$1', [
    run.set
  ]);
  await sweep();
  expect(await run.variant()).toMatchObject({
    attempt: 1,
    silent_requeues: 24,
    op_state: 'failed',
    pause: null
  });
  expect((await run.variant()).request_id).toBe(run.before);
  await settle(run.attempt);
});

it('applies twice without changing the sweep, the claim or the presence again', async () => {
  const definition = async () =>
    (
      await db.root<{ d: string }>(
        `select md5(pg_get_functiondef('private.sweep_space_catalog_variant_runs(interval,interval,integer)'::regprocedure)
          ||pg_get_functiondef('public.service_claim_space_catalog_variant(uuid,uuid,bytea,integer)'::regprocedure)
          ||pg_get_functiondef('public.get_launch(uuid,uuid,uuid)'::regprocedure)
          ||pg_get_functiondef('private.quick_catalog_receipt(uuid)'::regprocedure)
          ||pg_get_functiondef('public.service_admit_space_catalog_variants(uuid,uuid,uuid,uuid,uuid,uuid[],jsonb,text)'::regprocedure)
          ||pg_get_functiondef('public.list_quick_catalog_attempts(uuid,integer,timestamptz,uuid)'::regprocedure)) d`
      )
    )[0]!.d;
  const before = await definition();
  for (const file of [
    '20261230630000_launch_computer_presence.sql',
    '20261230670000_launch_videos_silent_week_stop.sql',
    REQUEUE,
    LISTED
  ])
    await db.db.exec(readFileSync('supabase/migrations/' + file, 'utf8'));
  expect(await definition()).toBe(before);
  // The new columns hold no jsonb and no material: task cleanup still covers the database.
  expect(
    (await db.root<{ v: boolean }>('select private.task_cleanup_coverage_verified() v'))[0]!.v
  ).toBe(true);
});
