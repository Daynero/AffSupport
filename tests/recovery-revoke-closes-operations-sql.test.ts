import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * Prod 2026-12-21: a member pressed «Налаштувати заново» at 15:30:34 UTC; their agent 1.8.1 did not
 * answer. `public.revoke_team_recovery` only revoked the delegation, so operation 26bcd190 stayed
 * `running` and variation 0 of the catalog stood busy until the agent's `disconnect` reached
 * `private.retire_team_recovery_delegation` at 15:30:42. revoke now retires through that same
 * function (20270203110000): the open work closes at once, exactly as retire closes it.
 */
const MIGRATION = '20270203110000_recovery_revoke_closes_operations.sql';
const OWNER = '48000000-0000-4000-8000-0000000000a1';
const OTHER = '48000000-0000-4000-8000-0000000000a2';
let db: TeamTestDb;
let team: string;
let hashByte = 0x10;

async function replica<T>(run: () => Promise<T>): Promise<T> {
  await db.root('set session_replication_role = replica');
  try {
    return await run();
  } finally {
    await db.root('set session_replication_role = origin');
  }
}

beforeAll(async () => {
  db = await createTeamTestDb();
  await createUser(db, { id: OWNER, email: 'owner@revoke-closes.test' });
  await createUser(db, { id: OTHER, email: 'other@revoke-closes.test' });
  await db.root('insert into public.admin_users(user_id) values($1)', [OWNER]);
  team = (
    await db.asUser<{ id: string }>(OWNER, "select id from public.create_team('Synthetic revoke')")
  )[0]!.id;
  await replica(() =>
    db.root("update public.teams set storage_backend='r2',storage_pilot=false where id=$1", [team])
  );
}, 240_000);
afterAll(async () => {
  await db?.close();
});

/** A live delegation; its refresh handle is 32 bytes of one value, returned for `disconnect`. */
async function delegation(actor: string, installation: string) {
  const refresh = Buffer.alloc(32, hashByte++);
  const id = (
    await db.root<{ id: string }>(
      `insert into private.team_recovery_delegations(team_id,actor_id,installation_id,refresh_hash)
       values($1,$2,$3,$4) returning id`,
      [team, actor, installation, refresh]
    )
  )[0]!.id;
  return { id, refresh };
}
/** A background run: an open `process` operation with a transfer grant still usable. */
async function operation(actor: string, state: 'pending' | 'running' | 'succeeded') {
  const id = randomUUID();
  await replica(async () => {
    await db.root(
      `insert into public.team_operations(id,team_id,actor_id,kind,state,idempotency_key,request_nonce,finished_at)
       values($1::uuid,$2,$3,'process',$4::text,'space-variant:'||$1::text,'space-variant:'||$1::text,
              case when $4::text='succeeded' then clock_timestamp() end)`,
      [id, team, actor, state]
    );
    await db.root(
      `insert into private.team_transfer_grants(token_hash,team_id,actor_id,purpose,max_range_bytes,expires_at,operation_id)
       values($1,$2,$3,'process_output',1024,clock_timestamp()+interval '1 hour',$4)`,
      [Buffer.alloc(32, hashByte++), team, actor, id]
    );
  });
  return id;
}
/** The two ways a delegation names its work: a confirmed claim receipt, an execute credential. */
const byReceipt = (delegationId: string, op: string) =>
  db.root(
    `insert into private.team_recovery_claim_receipts(delegation_id,request_id,state,operation_id)
     values($1,gen_random_uuid(),'confirmed',$2)`,
    [delegationId, op]
  );
const byCredential = (delegationId: string, op: string) =>
  db.root(
    `insert into private.team_recovery_credentials(hash,delegation_id,version,audience,expires_at,operation_id,job_id)
     values($1,$2,(select version from private.team_recovery_delegations where id=$2),'execute',
            clock_timestamp()+interval '5 minutes',$3,gen_random_uuid())`,
    [Buffer.alloc(32, hashByte++), delegationId, op]
  );

const revoke = (installation: string, actor = OWNER) =>
  db.asUser<{ r: boolean }>(actor, 'select public.revoke_team_recovery($1,$2) r', [
    team,
    installation
  ]);
const disconnect = (refresh: Buffer) =>
  db.root("select public.service_team_recovery('disconnect',$1,'{}'::jsonb)", [refresh]);

/** Everything retire writes when it closes an operation. */
async function closure(op: string) {
  return (
    await db.root<Record<string, unknown>>(
      `select o.state,o.stage,o.error_code,o.retryable,
              o.reservation_released_at is not null released,o.finished_at is not null finished,
              (select bool_and(g.revoked_at is not null) from private.team_transfer_grants g
                where g.operation_id=o.id) grants_revoked,
              (select count(*)::int from public.team_audit_events e
                where e.team_id=o.team_id and e.actor_id=o.actor_id and e.action='operation.canceled'
                  and e.target->>'operation_id'=o.id::text and e.result='canceled') audits
         from public.team_operations o where o.id=$1`,
      [op]
    )
  )[0]!;
}
const delegationRow = async (id: string) =>
  (
    await db.root<{ version: number; revoked: boolean }>(
      'select version::int,revoked_at is not null revoked from private.team_recovery_delegations where id=$1',
      [id]
    )
  )[0]!;

it('closes the open operations of the revoked delegation with the state and code retire gives', async () => {
  const revokedInstallation = randomUUID();
  const retiredInstallation = randomUUID();
  const revoked = await delegation(OWNER, revokedInstallation);
  const retired = await delegation(OWNER, retiredInstallation);
  const running = await operation(OWNER, 'running');
  const pending = await operation(OWNER, 'pending');
  const twin = await operation(OWNER, 'running');
  await byReceipt(revoked.id, running);
  await byCredential(revoked.id, pending);
  await byReceipt(retired.id, twin);

  expect(await revoke(revokedInstallation)).toEqual([{ r: true }]);
  await disconnect(retired.refresh); // the agent's own disconnect: retire, the reference

  const reference = await closure(twin);
  expect(reference).toEqual({
    state: 'canceled',
    stage: 'canceled',
    error_code: null,
    retryable: false,
    released: true,
    finished: true,
    grants_revoked: true,
    audits: 1
  });
  expect(await closure(running)).toEqual(reference);
  expect(await closure(pending)).toEqual(reference);
  expect(await delegationRow(revoked.id)).toEqual(await delegationRow(retired.id));
  expect(await delegationRow(revoked.id)).toEqual({ version: 2, revoked: true });
});

it('frees the variation at once: it is no longer working, and the next claim takes it', async () => {
  const installation = randomUUID();
  const live = await delegation(OWNER, installation);
  const op = await operation(OWNER, 'running');
  await byReceipt(live.id, op);
  const content = 'b'.repeat(64);
  const set = randomUUID();
  await replica(async () => {
    const object = (
      await db.root<{ id: string }>(
        `insert into public.space_objects(team_id,kind,content_id,byte_size,content_type,r2_key,state)
         values($1::uuid,'original',$2::text,1,'video/mp4','t/'||$1::text||'/o/'||$2::text,'committed') returning id`,
        [team, content]
      )
    )[0]!.id;
    const material = (
      await db.root<{ id: string }>(
        `insert into public.team_materials(team_id,name,kind,space_object_id,parent_folder_id)
         values($1::uuid,'source.mp4','file',$2,(select root.id from public.team_materials root
           where root.team_id=$1::uuid and root.connection_id is null and root.parent_folder_id is null))
         returning id`,
        [team, object]
      )
    )[0]!.id;
    const intent = (
      await db.root<{ id: string }>(
        `insert into private.catalog_generation_intents(team_id,actor_id,video_material_id,request_key,request_digest,request_payload,variant)
         values($1,$2,$3,'product-catalog:'||gen_random_uuid(),repeat('a',64),'{}',1) returning id`,
        [team, OWNER, material]
      )
    )[0]!.id;
    await db.root(
      `insert into private.space_catalog_variant_sets(id,team_id,actor_id,catalog_intent_id,source_material_id,source_content_id,settings,settings_digest,variant_count)
       values($1,$2,$3,$4,$5,$6,'{}',repeat('c',64),1)`,
      [set, team, OWNER, intent, material, content]
    );
    // Variation 0 on its first run, leased to the computer that stopped answering.
    await db.root(
      `insert into private.space_catalog_variants(set_id,ordinal,request_id,team_id,attempt,operation_id,job_id,lease_hash,lease_expires_at)
       values($1,0,gen_random_uuid(),$2,1,$3,gen_random_uuid(),$4,clock_timestamp()+interval '2 minutes')`,
      [set, team, op, Buffer.alloc(32, 0xee)]
    );
  });
  const variantState = async () =>
    (
      await db.root<{ s: string }>(
        'select private.space_catalog_variant_state(v) s from private.space_catalog_variants v where set_id=$1',
        [set]
      )
    )[0]!.s;
  expect(await variantState()).toBe('working');

  await revoke(installation);
  expect(await variantState()).toBe('pending');
  expect((await closure(op)).state).toBe('canceled');

  // Once the dead computer's lease is gone, the member's next claim hands the variation out again
  // without spending another attempt on the closed run.
  await db.root(
    "update private.space_catalog_variants set lease_expires_at=clock_timestamp()-interval '1 second' where set_id=$1",
    [set]
  );
  const claimed = (
    await db.root<{ v: { setId: string; index: number; attempt: number } | null }>(
      'select public.service_claim_space_catalog_variant($1,$2,$3,120) v',
      [team, OWNER, Buffer.alloc(32, 0xef)]
    )
  )[0]!.v;
  expect(claimed).toMatchObject({ setId: set, index: 0, attempt: 2 });
  expect((await closure(op)).state).toBe('canceled'); // not re-failed as PROCESS_FAILED
});

it('leaves other delegations and operations alone', async () => {
  const installation = randomUUID();
  const otherInstallation = randomUUID();
  const mine = await delegation(OWNER, installation);
  const mySecond = await delegation(OWNER, otherInstallation);
  const theirs = await delegation(OTHER, installation); // another member, the same installation id
  const closing = await operation(OWNER, 'running');
  const done = await operation(OWNER, 'succeeded');
  const onSecond = await operation(OWNER, 'running');
  const foreground = await operation(OWNER, 'running'); // no delegation names it
  const theirOp = await operation(OTHER, 'running');
  await byReceipt(mine.id, closing);
  await byReceipt(mine.id, done);
  await byCredential(mySecond.id, onSecond);
  await byReceipt(theirs.id, theirOp);
  const untouched = { state: 'running', released: false, grants_revoked: false, audits: 0 };

  await revoke(installation);
  expect((await closure(closing)).state).toBe('canceled');
  expect(await closure(done)).toMatchObject({ state: 'succeeded', audits: 0 });
  for (const op of [onSecond, foreground, theirOp])
    expect(await closure(op)).toMatchObject(untouched);
  expect(await delegationRow(mySecond.id)).toEqual({ version: 1, revoked: false });
  expect(await delegationRow(theirs.id)).toEqual({ version: 1, revoked: false });

  // The other member's revoke closes their own run and never this member's second computer.
  await revoke(installation, OTHER);
  expect(await delegationRow(theirs.id)).toEqual({ version: 2, revoked: true });
  expect((await closure(theirOp)).state).toBe('canceled');
  expect(await closure(onSecond)).toMatchObject(untouched);
  expect(await delegationRow(mySecond.id)).toEqual({ version: 1, revoked: false });
  await expect(
    db.asUser(null, 'select public.revoke_team_recovery($1,$2)', [team, installation])
  ).rejects.toThrow(/PERMISSION_DENIED/u);
});

it('a second revoke and a second application change nothing', async () => {
  const installation = randomUUID();
  const live = await delegation(OWNER, installation);
  const op = await operation(OWNER, 'running');
  await byReceipt(live.id, op);
  await revoke(installation);
  const snapshot = async () => ({
    delegations: await db.root(
      'select id,version,revoked_at from private.team_recovery_delegations order by id'
    ),
    operations: await db.root(
      'select id,state,stage,error_code,finished_at,updated_at from public.team_operations order by id'
    ),
    audits: await db.root('select count(*)::int n from public.team_audit_events')
  });
  const before = await snapshot();
  expect(await revoke(installation)).toEqual([{ r: true }]);
  expect(await snapshot()).toEqual(before);

  const definition = async () =>
    (
      await db.root<{ d: string; acl: string }>(
        `select md5(pg_get_functiondef(p.oid)) d,p.proacl::text acl from pg_proc p
          where p.oid='public.revoke_team_recovery(uuid,uuid)'::regprocedure`
      )
    )[0]!;
  const applied = await definition();
  expect(
    (
      await db.root<{ d: string }>(
        "select pg_get_functiondef('public.revoke_team_recovery(uuid,uuid)'::regprocedure) d"
      )
    )[0]!.d
  ).toContain('retire_team_recovery_delegation');
  await db.db.exec(readFileSync('supabase/migrations/' + MIGRATION, 'utf8'));
  expect(await definition()).toEqual(applied);
  expect(
    (
      await db.root<{ anon_allowed: boolean; member_allowed: boolean }>(
        `select has_function_privilege('anon','public.revoke_team_recovery(uuid,uuid)','EXECUTE') anon_allowed,
                has_function_privilege('authenticated','public.revoke_team_recovery(uuid,uuid)','EXECUTE') member_allowed`
      )
    )[0]
  ).toEqual({ anon_allowed: false, member_allowed: true });
});
