import { readFileSync } from 'node:fs';
import { beforeAll, afterAll, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * Production 2026-11-26..12-03: 229 variants ended PROCESS_RESULT_UNCERTAIN at 'awaiting_agent'.
 * The server had admitted each one; the computer never read the answer (it slept mid-request,
 * or lost its network) and nothing ran. The silence sweep requeued each as a *retry*, so a
 * laptop asleep overnight spent both retries on runs that never started, and the same computer
 * was handed fresh sets while its admitted one went silent.
 */
const MIGRATION = '20261226810000_catalog_variant_unstarted_requeue.sql';
let db: TeamTestDb, team: string, source: string, delegation: string;
const owner = 'c8100000-0000-4000-8000-000000000001',
  executor = 'c8100000-0000-4000-8000-000000000002',
  native = 'c8100000-0000-4000-8000-000000000003',
  hash = Buffer.alloc(32, 0xac);
beforeAll(async () => {
  db = await createTeamTestDb({ throughMigration: MIGRATION });
  await createUser(db, { id: owner, email: 'variant-unstarted@example.invalid' });
  await db.root('insert into public.admin_users(user_id)values($1)', [owner]);
  team = (
    await db.asUser<{ id: string }>(owner, "select id from public.create_team('Unstarted')")
  )[0]!.id;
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
      [team, owner, executor, Buffer.alloc(32, 0xbd)]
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
const operationState = async (op: string) =>
  (
    await db.root<{ state: string; error_code: string | null }>(
      'select state,error_code from public.team_operations where id=$1',
      [op]
    )
  )[0]!;

/**
 * A set with one variant. `admitted`: the server created its operation. `saved`: the computer
 * recorded that operation in the set (it read the admission's answer). `dispatched`: the
 * computer was authorised to run it — the execution fence is consumed.
 */
async function fixture(
  options: { admitted?: boolean; saved?: boolean; dispatched?: boolean } = {}
) {
  const { admitted = true, saved = false, dispatched = false } = options;
  const set = crypto.randomUUID(),
    request = crypto.randomUUID(),
    key = 'live:' + set;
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
  // The computer marks the variant 'working' before it asks for the admission.
  await db.root('select public.service_checkpoint_catalog_video_set($1,$2,$3,$4,1,$5,$6)', [
    set,
    team,
    owner,
    executor,
    await revisionOf(set),
    [{ index: 0, requestId: request, operationId: null, state: 'working', outputId: null }]
  ]);
  if (!admitted) return { set, request, op: null as string | null };
  await db.root(
    "insert into public.team_operations(id,team_id,actor_id,kind,state,source_material_id,idempotency_key,request_nonce)values($1,$2,$3,'process','pending',$4,$5,$5)",
    [op, team, owner, source, 'catalog-variant:' + request]
  );
  await db.root(
    "insert into private.team_operation_intents(operation_id,team_id,tool_id,expected_source_version,expected_source_drive_file_id,expected_source_checksum,expected_name,expected_size,mime_type)values($1,$2,'restitch','1','source',repeat('a',32),'copy.mp4',4,'video/mp4')",
    [op, team]
  );
  if (saved || dispatched)
    await db.root('select public.service_checkpoint_catalog_video_set($1,$2,$3,$4,1,$5,$6)', [
      set,
      team,
      owner,
      executor,
      await revisionOf(set),
      [{ index: 0, requestId: request, operationId: op, state: 'working', outputId: null }]
    ]);
  if (dispatched)
    await db.root('select public.service_dispatch_catalog_video_variant($1,$2,$3,1,0,$4,$5)', [
      set,
      hash,
      native,
      request,
      op
    ]);
  return { set, request, op: op as string | null };
}
/** The operations table stamps updated_at on every write; age it past that trigger. */
const silence = async (op: string, minutes: number) => {
  await db.root('set session_replication_role = replica');
  try {
    await db.root(
      'update public.team_operations set created_at=clock_timestamp()-make_interval(mins=>$2+1),updated_at=clock_timestamp()-make_interval(mins=>$2) where id=$1',
      [op, minutes]
    );
  } finally {
    await db.root('set session_replication_role = origin');
  }
};
const release = async (set: string) =>
  (
    await db.root<{ n: number }>(
      "select private.release_silent_catalog_video_variants($1,interval '2 minutes')n",
      [set]
    )
  )[0]!.n;
const claim = async () =>
  (
    await db.root<{ v: { setId: string | null } }>(
      'select public.service_claim_catalog_video_set($1,$2,1)v',
      [hash, native]
    )
  )[0]!.v.setId;
/** The set was claimed before and its cooldown is over (or still runs). */
const claimedBefore = async (set: string, cooldownOver = true) =>
  db.root(
    "insert into private.catalog_background_claim_schedule(set_id,next_attempt_at,last_claim_at)values($1,clock_timestamp()+$2::interval,clock_timestamp()-interval '5 minutes') on conflict(set_id) do update set next_attempt_at=excluded.next_attempt_at,last_claim_at=excluded.last_claim_at",
    [set, cooldownOver ? '-1 second' : '1 minute']
  );
const retire = async (set: string) =>
  db.root("update private.catalog_video_sets set state='canceled' where id=$1", [set]);

it.each([
  ['whose answer the computer never read', { saved: false }],
  ['the computer saved and then left', { saved: true }]
])('requeues an admitted run %s without spending a retry', async (_name, options) => {
  const f = await fixture(options);
  await silence(f.op!, 3);
  expect(await release(f.set)).toBe(1);
  expect(await operationState(f.op!)).toEqual({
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
  // A new identity: the retired operation keeps the old one, so a late answer cannot attach.
  expect(after.request_id).not.toBe(f.request);
  expect(await setState(f.set)).toBe('preparing');
  await retire(f.set);
});

it('leaves an admitted run alone while it is not silent yet', async () => {
  const f = await fixture();
  expect(await release(f.set)).toBe(0);
  expect((await operationState(f.op!)).state).toBe('pending');
  expect(await variant(f.set)).toMatchObject({ state: 'working', unstarted_requeues: 0 });
  await retire(f.set);
});

it('spends a retry once the computer was authorised to run the variant', async () => {
  const f = await fixture({ dispatched: true });
  await silence(f.op!, 3);
  expect(await release(f.set)).toBe(1);
  expect(await variant(f.set)).toMatchObject({
    state: 'queued',
    retry_count: 1,
    unstarted_requeues: 0
  });
  await retire(f.set);
});

it('spends a retry when the run showed life after its admission', async () => {
  const f = await fixture({ saved: true });
  await silence(f.op!, 30);
  await db.root(
    "update private.catalog_video_variants set heartbeat_at=clock_timestamp()-interval '20 minutes' where video_set_id=$1",
    [f.set]
  );
  expect(await release(f.set)).toBe(1);
  expect(await variant(f.set)).toMatchObject({ retry_count: 1, unstarted_requeues: 0 });
  await retire(f.set);
});

it('is bounded: past eight unstarted requeues the ordinary retries apply and the set ends', async () => {
  const f = await fixture();
  await db.root(
    'update private.catalog_video_variants set unstarted_requeues=8 where video_set_id=$1',
    [f.set]
  );
  await silence(f.op!, 3);
  expect(await release(f.set)).toBe(1);
  expect(await variant(f.set)).toMatchObject({
    state: 'queued',
    retry_count: 1,
    unstarted_requeues: 8
  });
  await expect(
    db.root(
      'update private.catalog_video_variants set unstarted_requeues=9 where video_set_id=$1',
      [f.set]
    )
  ).rejects.toThrow();
  await retire(f.set);
});

it('never requeues a run that may have produced output', async () => {
  const f = await fixture();
  await silence(f.op!, 30);
  await db.root(
    "update private.team_operation_intents set provider_result_id='drive-file' where operation_id=$1",
    [f.op]
  );
  expect(await release(f.set)).toBe(0);
  expect((await operationState(f.op!)).state).toBe('pending');
  expect(await variant(f.set)).toMatchObject({ state: 'working', unstarted_requeues: 0 });
  await retire(f.set);
});

it('hands the computer its interrupted set before a fresh one, and the fresh one next', async () => {
  const fresh = await fixture({ admitted: false });
  // Back to what a never-claimed set looks like: nothing in flight.
  await db.root("update private.catalog_video_variants set state='queued' where video_set_id=$1", [
    fresh.set
  ]);
  const interrupted = await fixture({ saved: true });
  await claimedBefore(interrupted.set);
  expect(await claim()).toBe(interrupted.set);
  // Its own cooldown runs again, so the next claim is the fresh set's.
  expect(await claim()).toBe(fresh.set);
  await retire(fresh.set);
  await retire(interrupted.set);
});

it('does not let an interrupted set inside its cooldown hold a fresh one', async () => {
  const interrupted = await fixture({ saved: true });
  await claimedBefore(interrupted.set, false);
  const fresh = await fixture({ admitted: false });
  await db.root("update private.catalog_video_variants set state='queued' where video_set_id=$1", [
    fresh.set
  ]);
  expect(await claim()).toBe(fresh.set);
  await retire(fresh.set);
  await retire(interrupted.set);
});

it('keeps the old order between sets that hold nothing admitted', async () => {
  const claimedOnce = await fixture({ admitted: false });
  await claimedBefore(claimedOnce.set);
  const fresh = await fixture({ admitted: false });
  expect(await claim()).toBe(fresh.set);
  await retire(fresh.set);
  await retire(claimedOnce.set);
});

it('applies twice without changing either function again', async () => {
  const definitions = async () =>
    (
      await db.root<{ d: string }>(
        "select pg_get_functiondef(p.oid) d from pg_proc p where p.proname in('release_silent_catalog_video_variants','service_claim_catalog_video_set') order by p.proname"
      )
    ).map(row => row.d);
  const before = await definitions();
  expect(before[0]!.split('unstarted_requeues<8').length).toBe(2);
  expect(before[1]!.split('interrupted_first').length).toBe(2);
  await db.db.exec(readFileSync('supabase/migrations/' + MIGRATION, 'utf8'));
  expect(await definitions()).toEqual(before);
});
