import { readFileSync } from 'node:fs';
import { beforeAll, afterAll, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * Production 2026-12-03..12-07: 112 variants still ended PROCESS_RESULT_UNCERTAIN after
 * 20261226810000, every one with `unstarted_requeues = 0`. Two people on agent 1.7.2 whose Macs
 * sleep: a dark wake admitted the run, the Mac slept, and the per-minute sweep (15 minutes of
 * silence, confirmed 2 minutes later) ended it through retry_failed_catalog_video_variant, which
 * always spent a retry. The free requeue lived only in the takeover path a sleeping Mac never
 * reaches. Two dark wakes later the variant was terminal and the scheduled round failed.
 */
const MIGRATION = '20261230600000_catalog_variant_sleep_requeue.sql';
let db: TeamTestDb, team: string, source: string, delegation: string;
const owner = 'c8200000-0000-4000-8000-000000000001',
  executor = 'c8200000-0000-4000-8000-000000000002',
  native = 'c8200000-0000-4000-8000-000000000003',
  hash = Buffer.alloc(32, 0xae);
beforeAll(async () => {
  // Through the presence helper too (20261230610000/630000), tested at the end of this file.
  db = await createTeamTestDb({
    throughMigration: '20261230670000_launch_videos_silent_week_stop.sql'
  });
  await createUser(db, { id: owner, email: 'variant-sleep@example.invalid' });
  await db.root('insert into public.admin_users(user_id)values($1)', [owner]);
  team = (await db.asUser<{ id: string }>(owner, "select id from public.create_team('Sleep')"))[0]!
    .id;
  const cred = (
    await db.root<{ id: string }>(
      "insert into private.google_drive_credentials(connected_by,google_permission_id,google_account_email,vault_secret_id,scope)values($1,'live','live@example.invalid',gen_random_uuid(),'https://www.googleapis.com/auth/drive.file')returning id",
      [owner]
    )
  )[0]!.id;
  const connection = (
    await db.root<{ id: string }>(
      "insert into public.team_drive_connections(team_id,credential_id,root_folder_id,root_folder_name,drive_kind,state)values($1,$2,'root','Root','my_drive','connected')returning id",
      [team, cred]
    )
  )[0]!.id;
  source = (
    await db.root<{ id: string }>(
      "insert into public.team_materials(team_id,connection_id,drive_file_id,name,kind,category,mime_type,size_bytes,checksum,drive_version)values($1,$2,'source','Source','file','video','video/mp4',4,repeat('a',32),'1')returning id",
      [team, connection]
    )
  )[0]!.id;
  delegation = (
    await db.root<{ id: string }>(
      'insert into private.team_recovery_delegations(team_id,actor_id,installation_id,refresh_hash)values($1,$2,$3,$4)returning id',
      [team, owner, executor, Buffer.alloc(32, 0xbe)]
    )
  )[0]!.id;
  await db.root(
    "insert into private.team_recovery_credentials(hash,delegation_id,version,audience,expires_at)values($1,$2,1,'claim',clock_timestamp()+interval '1 hour')",
    [hash, delegation]
  );
}, 240000);
afterAll(async () => {
  await db?.close();
});

const revisionOf = async (set: string) =>
  Number(
    (
      await db.root<{ revision: string }>(
        'select revision from private.catalog_video_sets where id=$1',
        [set]
      )
    )[0]!.revision
  );
const variant = async (set: string) =>
  (
    await db.root<{
      state: string;
      request_id: string;
      operation_id: string | null;
      retry_count: number;
      unstarted_requeues: number;
    }>(
      'select state,request_id,operation_id,retry_count,unstarted_requeues from private.catalog_video_variants where video_set_id=$1 and video_variant_index=0',
      [set]
    )
  )[0]!;
const setState = async (set: string) =>
  (
    await db.root<{ state: string }>('select state from private.catalog_video_sets where id=$1', [
      set
    ])
  )[0]!.state;
const operation = async (op: string) =>
  (
    await db.root<{ state: string; error_code: string | null }>(
      'select state,error_code from public.team_operations where id=$1',
      [op]
    )
  )[0]!;

/** A creation set with one variant whose run the server admitted and the computer recorded. */
async function fixture(options: { dispatched?: boolean; key?: string } = {}) {
  const set = crypto.randomUUID(),
    request = crypto.randomUUID(),
    key = options.key ?? 'sleep:' + set;
  const intent = (
    await db.root<{ v: { id: string } }>(
      'select public.service_begin_catalog_intent($1,$2,$3,$4,$5,$6)v',
      [team, source, owner, key, {}, executor]
    )
  )[0]!.v.id;
  await db.root('select public.service_accept_catalog_video_set($1,$2,$3,$4,$5,$6)', [
    team,
    owner,
    executor,
    {
      setId: set,
      catalogIntentId: intent,
      sourceMaterialId: source,
      sourceVersion: '1',
      settings: { configured: true, operation: 'restitch', sourceMode: 'legacy' },
      settingsDigest: 'a'.repeat(64),
      requestedCount: 1,
      productCount: 1,
      recipeRevision: 1,
      seed: 'b'.repeat(64)
    },
    [{ index: 0, requestId: request }],
    [{ recipeRowId: crypto.randomUUID(), videoVariantIndex: 0 }]
  ]);
  await db.root(
    "update private.catalog_generation_intents set checkpoint=checkpoint||jsonb_build_object('initialVideoPlan',jsonb_build_object('setId',$2::text)),request_payload=request_payload||'{\"catalogVideoProtocolVersion\":1}'::jsonb where id=$1",
    [intent, set]
  );
  const op = crypto.randomUUID();
  await db.root('select public.service_checkpoint_catalog_video_set($1,$2,$3,$4,1,$5,$6)', [
    set,
    team,
    owner,
    executor,
    await revisionOf(set),
    [{ index: 0, requestId: request, operationId: null, state: 'working', outputId: null }]
  ]);
  await db.root(
    "insert into public.team_operations(id,team_id,actor_id,kind,state,stage,source_material_id,idempotency_key,request_nonce)values($1,$2,$3,'process','running','awaiting_agent',$4,$5,$5)",
    [op, team, owner, source, 'catalog-variant:' + request]
  );
  await db.root(
    "insert into private.team_operation_intents(operation_id,team_id,tool_id,expected_source_version,expected_source_drive_file_id,expected_source_checksum,expected_name,expected_size,mime_type)values($1,$2,'restitch','1','source',repeat('a',32),'copy.mp4',4,'video/mp4')",
    [op, team]
  );
  await db.root('select public.service_checkpoint_catalog_video_set($1,$2,$3,$4,1,$5,$6)', [
    set,
    team,
    owner,
    executor,
    await revisionOf(set),
    [{ index: 0, requestId: request, operationId: op, state: 'working', outputId: null }]
  ]);
  if (options.dispatched)
    await db.root('select public.service_dispatch_catalog_video_variant($1,$2,$3,1,0,$4,$5)', [
      set,
      hash,
      native,
      request,
      op
    ]);
  return { set, request, op };
}

/**
 * The run was admitted `minutes` ago and nothing of it moved since; the sweep already saw the
 * silence once, three minutes ago (the 2-minute confirmation is then due). The operations table
 * stamps updated_at on every write, so its own trigger is bypassed for the ageing.
 */
async function asleep(f: { set: string; op: string }, minutes: number) {
  await db.root('set session_replication_role = replica');
  try {
    await db.root(
      'update public.team_operations set created_at=clock_timestamp()-make_interval(mins=>$2),updated_at=clock_timestamp()-make_interval(mins=>$2) where id=$1',
      [f.op, minutes]
    );
    await db.root(
      "update private.catalog_video_variants set silence_observed_at=clock_timestamp()-interval '3 minutes' where video_set_id=$1",
      [f.set]
    );
  } finally {
    await db.root('set session_replication_role = origin');
  }
}
const sweep = async () => db.root('select public.service_settle_catalog_video_cancellations(10)');
const retire = async (set: string) =>
  db.root("update private.catalog_video_sets set state='canceled' where id=$1", [set]);

it('requeues a run the computer slept through without spending a retry (the per-minute sweep)', async () => {
  const f = await fixture();
  await asleep(f, 18);
  await sweep();
  expect(await operation(f.op)).toEqual({
    state: 'failed',
    error_code: 'PROCESS_RESULT_UNCERTAIN'
  });
  const after = await variant(f.set);
  expect(after).toMatchObject({
    state: 'queued',
    operation_id: null,
    retry_count: 0,
    unstarted_requeues: 1
  });
  // A new identity: a late answer for the retired run cannot attach to the requeued one.
  expect(after.request_id).not.toBe(f.request);
  expect(await setState(f.set)).toBe('preparing');
  await retire(f.set);
});

it('does the same when the computer was handed the run and slept before it moved', async () => {
  const f = await fixture({ dispatched: true });
  await asleep(f, 18);
  await sweep();
  expect(await variant(f.set)).toMatchObject({
    state: 'queued',
    retry_count: 0,
    unstarted_requeues: 1
  });
  await retire(f.set);
});

it('answers requeued to the callers that count retries', async () => {
  const f = await fixture();
  await asleep(f, 18);
  const answer = (
    await db.root<{ v: { kind: string; attempt: number } }>(
      'select private.retry_failed_catalog_video_variant($1,0)v',
      [f.set]
    )
  )[0]!.v;
  expect(answer).toMatchObject({ kind: 'requeued', attempt: 0 });
  await retire(f.set);
});

it('leaves a run alone while its silence is not confirmed', async () => {
  const f = await fixture();
  await asleep(f, 5);
  await sweep();
  expect((await operation(f.op)).state).toBe('running');
  expect(await variant(f.set)).toMatchObject({ state: 'working', unstarted_requeues: 0 });
  await retire(f.set);
});

it('spends a retry for a run that made progress before it went silent', async () => {
  const f = await fixture({ dispatched: true });
  await db.root('set session_replication_role = replica');
  await db.root('update public.team_operations set progress=40,bytes_completed=1000 where id=$1', [
    f.op
  ]);
  await db.root('set session_replication_role = origin');
  await asleep(f, 30);
  await sweep();
  expect(await variant(f.set)).toMatchObject({
    state: 'queued',
    retry_count: 1,
    unstarted_requeues: 0
  });
  await retire(f.set);
});

it('spends a retry for a run that was alive well after its admission', async () => {
  const f = await fixture({ dispatched: true });
  await asleep(f, 40);
  // It beat for ten minutes, then nothing.
  await db.root(
    "update private.catalog_video_variants set heartbeat_at=clock_timestamp()-interval '30 minutes',silence_observed_at=clock_timestamp()-interval '3 minutes' where video_set_id=$1",
    [f.set]
  );
  await sweep();
  expect(await variant(f.set)).toMatchObject({ retry_count: 1, unstarted_requeues: 0 });
  await retire(f.set);
});

it('is bounded: past 24 requeues (a night of dark wakes) the ordinary retries apply', async () => {
  const f = await fixture();
  await db.root(
    'update private.catalog_video_variants set unstarted_requeues=24 where video_set_id=$1',
    [f.set]
  );
  await asleep(f, 18);
  await sweep();
  expect(await variant(f.set)).toMatchObject({
    state: 'queued',
    retry_count: 1,
    unstarted_requeues: 24
  });
  await expect(
    db.root(
      'update private.catalog_video_variants set unstarted_requeues=25 where video_set_id=$1',
      [f.set]
    )
  ).rejects.toThrow();
  await retire(f.set);
});

it('keeps requeuing past the takeover limit of eight while the computer still sleeps', async () => {
  const f = await fixture();
  await db.root(
    'update private.catalog_video_variants set unstarted_requeues=12 where video_set_id=$1',
    [f.set]
  );
  await asleep(f, 18);
  await sweep();
  expect(await variant(f.set)).toMatchObject({ retry_count: 0, unstarted_requeues: 13 });
  await retire(f.set);
});

it('never requeues a run that may have produced output', async () => {
  const f = await fixture({ dispatched: true });
  await asleep(f, 18);
  await db.root(
    "update private.team_operation_intents set provider_result_id='drive-file' where operation_id=$1",
    [f.op]
  );
  await sweep();
  expect((await operation(f.op)).state).toBe('running');
  expect(await variant(f.set)).toMatchObject({ state: 'working', unstarted_requeues: 0 });
  await retire(f.set);
});

it('applies twice without changing the function again', async () => {
  const definition = async () =>
    (
      await db.root<{ d: string }>(
        "select pg_get_functiondef('private.retry_failed_catalog_video_variant(uuid,integer)'::regprocedure) d"
      )
    )[0]!.d;
  const before = await definition();
  expect(before.split('sleep_requeue').length).toBe(2);
  await db.db.exec(readFileSync('supabase/migrations/' + MIGRATION, 'utf8'));
  expect(await definition()).toEqual(before);
});

/**
 * What the screens show for videos waiting on a computer (20261230610000, 20261230630000): since when
 * they wait and when that computer last talked to the server, read off the same rows.
 */
const presence = async (set: string) =>
  (
    await db.root<{ v: { waitingSince: string; seenAt: string | null; now: string } | null }>(
      'select private.video_sets_computer($1,array[$2::uuid])v',
      [team, set]
    )
  )[0]!.v;

it('says since when a set waits and when its computer was last seen', async () => {
  const f = await fixture();
  await db.root(
    "update private.team_recovery_delegations set last_claim_at=clock_timestamp()-interval '40 minutes',last_probe_at=null where id=$1",
    [delegation]
  );
  await asleep(f, 40);
  await db.root(
    "update private.catalog_video_variants set heartbeat_at=clock_timestamp()-interval '41 minutes' where video_set_id=$1",
    [f.set]
  );
  const slept = (await presence(f.set))!;
  expect(slept.waitingSince).toEqual(expect.any(String));
  expect(Date.parse(slept.now) - Date.parse(slept.seenAt!)).toBeGreaterThanOrEqual(39 * 60_000);
  // A heartbeat of its variant (an open page counts as much as background work) is a sign of life.
  await db.root(
    'update private.catalog_video_variants set heartbeat_at=clock_timestamp() where video_set_id=$1',
    [f.set]
  );
  const alive = (await presence(f.set))!;
  expect(Date.parse(alive.now) - Date.parse(alive.seenAt!)).toBeLessThan(60_000);
  await retire(f.set);
  expect(await presence(f.set)).toBeNull();
});

it('reports no sighting for a computer without background work and nothing moving', async () => {
  const f = await fixture();
  await db.root(
    "update private.catalog_video_variants set heartbeat_at=null,state='queued' where video_set_id=$1",
    [f.set]
  );
  await db.root(
    'update private.team_recovery_delegations set revoked_at=clock_timestamp() where id=$1',
    [delegation]
  );
  try {
    expect(await presence(f.set)).toMatchObject({ seenAt: null });
  } finally {
    await db.root('update private.team_recovery_delegations set revoked_at=null where id=$1', [
      delegation
    ]);
    await retire(f.set);
  }
});

/**
 * 20261230670000: a launch or quick catalog whose videos wait for a computer silent for a week
 * stops, and says why. Up to then it waits (the computer continues on waking).
 */
const STOP = '20261230670000_launch_videos_silent_week_stop.sql';
const stop = async () =>
  (await db.root<{ v: number }>('select private.stop_silent_launch_videos(5)v'))[0]!.v;
/** The computer was last seen `days` ago: its background work and every variant beat. */
async function silentFor(days: number) {
  await db.root(
    'update private.team_recovery_delegations set last_claim_at=clock_timestamp()-make_interval(days=>$2),last_probe_at=null where id=$1',
    [delegation, days]
  );
  await db.root(
    'update private.catalog_video_variants v set heartbeat_at=clock_timestamp()-make_interval(days=>$2) from private.catalog_video_sets s where s.id=v.video_set_id and s.team_id=$1',
    [team, days]
  );
}

it('stops a quick catalog row after a week without its computer, not after six days', async () => {
  const attempt = (
    await db.root<{ id: string }>(
      "insert into private.quick_catalog_attempts(team_id,actor_id,attempt_key,created_at)values($1,$2,gen_random_uuid(),clock_timestamp()-interval '8 days')returning id",
      [team, owner]
    )
  )[0]!.id;
  const child = crypto.randomUUID();
  await db.root(
    "insert into private.quick_catalog_rows(attempt_id,team_id,ordinal,child_key,request,state)values($1,$2,1,$3,'{}','pending')",
    [attempt, team, child]
  );
  const f = await fixture({ key: 'product-catalog:' + child });
  await silentFor(6);
  expect(await stop()).toBe(0);
  await silentFor(8);
  expect(await stop()).toBe(1);
  const row = (
    await db.root<{ state: string; canceled: boolean }>(
      'select state,canceled_at is not null canceled from private.quick_catalog_rows where attempt_id=$1',
      [attempt]
    )
  )[0]!;
  expect(row).toEqual({ state: 'canceled', canceled: true });
  const receipt = (
    await db.root<{ v: { rows: { stoppedFor: unknown }[] } }>(
      'select private.quick_catalog_receipt($1)v',
      [attempt]
    )
  )[0]!.v;
  expect(receipt.rows[0]!.stoppedFor).toMatchObject({ code: 'AGENT_STALLED', silentDays: 7 });
  expect(await stop()).toBe(0); // once
  await retire(f.set);
});

it('stops a launch generation after a week without its computer, and keeps the reason', async () => {
  const launch = crypto.randomUUID(),
    generation = crypto.randomUUID();
  await db.root('set session_replication_role = replica');
  try {
    await db.root('insert into public.team_launches(id,team_id,created_by)values($1,$2,$3)', [
      launch,
      team,
      owner
    ]);
    await db.root(
      "insert into public.team_launch_generations(id,team_id,launch_id,revision_id,actor_id,request_key,request_digest,input_version,state,created_at)values($1,$2,$3,gen_random_uuid(),$4,$5,'d','1','running',clock_timestamp()-interval '8 days')",
      [generation, team, launch, owner, 'silent-week-' + generation]
    );
  } finally {
    await db.root('set session_replication_role = origin');
  }
  const f = await fixture({ key: 'launch:' + generation + ':catalog' });
  await silentFor(6);
  expect(await stop()).toBe(0);
  await silentFor(8);
  expect(await stop()).toBe(1);
  const g = (
    await db.root<{ state: string; code: string | null }>(
      'select g.state,x.code from public.team_launch_generations g left join private.agent_silence_launch_stops x on x.generation_id=g.id where g.id=$1',
      [generation]
    )
  )[0]!;
  expect(g).toEqual({ state: 'canceled', code: 'AGENT_STALLED' });
  expect(await stop()).toBe(0);
  await retire(f.set);
});

it('applies the week stop twice without changing get_launch or the receipt again', async () => {
  const definition = () =>
    db
      .root<{ d: string }>(
        "select md5(pg_get_functiondef('public.get_launch(uuid,uuid,uuid)'::regprocedure)||pg_get_functiondef('private.quick_catalog_receipt(uuid)'::regprocedure)) d"
      )
      .then(rows => rows[0]!.d);
  const before = await definition();
  expect(before).toBeTruthy();
  await db.db.exec(readFileSync('supabase/migrations/' + STOP, 'utf8'));
  expect(await definition()).toBe(before);
});
