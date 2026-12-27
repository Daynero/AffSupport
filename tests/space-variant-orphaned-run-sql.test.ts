import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * Vady b83e5bc4 (DreamTeam R2, 2026-12-18). The computer's Soty was started again while the runs
 * its page had handed it were open; nothing took them for two hours and a half. And «Cancel» left
 * the videos of a creation that already waited for them in the queue.
 *
 * 20270118300000: a run that never left `awaiting_agent` (no lease, no fence, no output) and has
 * been silent for thirty minutes is taken again by the sweep; a run that works is not.
 */
const MIGRATION = '20270118400000_page_run_is_marked_when_its_source_is_read.sql';
const OWNER = 'c8400000-0000-4000-8000-000000000001';
let db: TeamTestDb, team: string;

async function replica<T>(run: () => Promise<T>): Promise<T> {
  await db.root('set session_replication_role = replica');
  try {
    return await run();
  } finally {
    await db.root('set session_replication_role = origin');
  }
}

beforeAll(async () => {
  db = await createTeamTestDb({ throughMigration: MIGRATION });
  await createUser(db, { id: OWNER, email: 'orphaned-run@example.invalid' });
  await db.root('insert into public.admin_users(user_id)values($1)', [OWNER]);
  team = (
    await db.asUser<{ id: string }>(OWNER, "select id from public.create_team('R2 orphan')")
  )[0]!.id;
  await replica(() =>
    db.root("update public.teams set storage_backend='r2',storage_pilot=false where id=$1", [team])
  );
}, 240_000);
afterAll(async () => {
  await db?.close();
});

/** A creation waiting for its one variation: attempt, row, intent, set, and an open run. */
async function waiting(options: {
  silentMinutes: number;
  stage?: string;
  lease?: 'live';
  fence?: boolean;
  intentState?: string;
}) {
  const attemptKey = crypto.randomUUID();
  const attempt = (
    await db.root<{ id: string }>(
      'insert into private.quick_catalog_attempts(team_id,actor_id,attempt_key)values($1,$2,$3)returning id',
      [team, OWNER, attemptKey]
    )
  )[0]!.id;
  const child = crypto.randomUUID();
  await db.root(
    "insert into private.quick_catalog_rows(attempt_id,team_id,ordinal,child_key,request,state)values($1,$2,1,$3,'{}','pending')",
    [attempt, team, child]
  );
  const set = crypto.randomUUID();
  const op = crypto.randomUUID();
  let intent = '';
  await replica(async () => {
    intent = (
      await db.root<{ id: string }>(
        "insert into private.catalog_generation_intents(team_id,actor_id,video_material_id,request_key,request_digest,request_payload,variant,state)values($1,$2,gen_random_uuid(),'product-catalog:'||$3,repeat('a',64),'{}',1,$4)returning id",
        [team, OWNER, child, options.intentState ?? 'interrupted']
      )
    )[0]!.id;
    await db.root(
      "insert into private.space_catalog_variant_sets(id,team_id,actor_id,catalog_intent_id,source_content_id,settings,settings_digest,variant_count)values($1,$2,$3,$4,repeat('b',64),'{}',repeat('c',64),1)",
      [set, team, OWNER, intent]
    );
    await db.root(
      'insert into private.space_catalog_variants(set_id,ordinal,request_id,team_id)values($1,0,gen_random_uuid(),$2)',
      [set, team]
    );
    await db.root(
      "insert into public.team_operations(id,team_id,actor_id,kind,state,stage,idempotency_key,request_nonce,created_at,updated_at)values($1,$2,$3,'process','running',$6,$5,$5,clock_timestamp()-make_interval(mins=>$4),clock_timestamp()-make_interval(mins=>$4))",
      [
        op,
        team,
        OWNER,
        options.silentMinutes,
        'space-variant:' + op,
        options.stage ?? 'awaiting_agent'
      ]
    );
    await db.root(
      `update private.space_catalog_variants set attempt=1,operation_id=$2,
         job_id=case when $3 then gen_random_uuid() end,lease_hash=case when $3 then $4::bytea end,
         lease_expires_at=case when $3 then clock_timestamp()+interval '5 minutes' end
       where set_id=$1`,
      [set, op, options.lease === 'live', Buffer.alloc(32, 0xd4)]
    );
    if (options.fence)
      await db.root(
        'insert into private.team_recovery_execution_fences(operation_id,team_id,actor_id,job_id)values($1,$2,$3,gen_random_uuid())',
        [op, team, OWNER]
      );
  });
  const read = async () =>
    (
      await db.root<{
        attempt: number;
        silent_requeues: number;
        op_state: string;
        op_error: string | null;
        set_state: string;
        intent_state: string;
      }>(
        `select v.attempt,v.silent_requeues,o.state op_state,o.error_code op_error,s.state set_state,i.state intent_state
           from private.space_catalog_variants v
           join public.team_operations o on o.id=$2
           join private.space_catalog_variant_sets s on s.id=v.set_id
           join private.catalog_generation_intents i on i.id=s.catalog_intent_id
          where v.set_id=$1`,
        [set, op]
      )
    )[0]!;
  // The computer reads the source with the run's ticket (20270118400000).
  const readSource = async () => {
    const token = Buffer.alloc(32, Math.floor(Math.random() * 255));
    await db.root(
      "insert into private.team_transfer_grants(token_hash,operation_id,team_id,actor_id,purpose,max_range_bytes,expires_at,max_uses,created_at)values($1,$2,$3,$4,'process_input',1048576,clock_timestamp()+interval '1 hour',64,clock_timestamp()-interval '45 minutes')",
      [token, op, team, OWNER]
    );
    return (
      await db.root<{ operation_id: string | null }>(
        "select * from private.consume_team_transfer_grant($1,'process_input')",
        [token]
      )
    ).length;
  };
  return { attempt, attemptKey, set, op, read, readSource };
}
const sweep = () => db.root('select private.sweep_space_catalog_variant_runs()');
const cancel = (attemptKey: string) =>
  db.asUser(OWNER, 'select public.cancel_quick_catalog_attempt($1,$2,$3)', [
    team,
    attemptKey,
    OWNER
  ]);

it('takes an orphaned page run again after thirty minutes, and the variation keeps its attempt', async () => {
  const run = await waiting({ silentMinutes: 45 });
  await sweep();
  expect(await run.read()).toMatchObject({
    attempt: 0,
    silent_requeues: 1,
    op_state: 'failed',
    op_error: 'AGENT_STALLED'
  });
});

it('leaves a run that may still be working: young, past awaiting_agent, fenced, or leased', async () => {
  const cases = {
    young: await waiting({ silentMinutes: 10 }),
    // a run that went on (it began its upload, stage `uploading`) keeps the two hours
    went_on: await waiting({ silentMinutes: 45, stage: 'uploading' }),
    fenced: await waiting({ silentMinutes: 45, fence: true }),
    leased: await waiting({ silentMinutes: 45, lease: 'live' })
  };
  await sweep();
  for (const [name, run] of Object.entries(cases))
    expect(await run.read(), name).toMatchObject({
      attempt: 1,
      silent_requeues: 0,
      op_state: 'running'
    });
});

it('still gives up on a run that went on after the two hours', async () => {
  const run = await waiting({ silentMinutes: 150, stage: 'uploading' });
  await sweep();
  expect(await run.read()).toMatchObject({ attempt: 0, op_state: 'failed' });
});

it('«Cancel» takes down the videos of a creation that already waits for them', async () => {
  const run = await waiting({ silentMinutes: 5 });
  await cancel(run.attemptKey);
  expect(await run.read()).toMatchObject({
    set_state: 'canceled',
    intent_state: 'canceled',
    op_state: 'canceled'
  });
});

it('«Cancel» leaves a creation whose catalog is already being made, and others of the space', async () => {
  const made = await waiting({ silentMinutes: 5, intentState: 'created' });
  const other = await waiting({ silentMinutes: 5 });
  await cancel(made.attemptKey);
  expect(await made.read()).toMatchObject({ set_state: 'preparing', intent_state: 'created' });
  expect(await other.read()).toMatchObject({ set_state: 'preparing', intent_state: 'interrupted' });
});

it('a run whose computer reads its source is alive, and is not taken again for thirty minutes after', async () => {
  const reading = await waiting({ silentMinutes: 45 });
  const silent = await waiting({ silentMinutes: 45 });
  expect(await reading.readSource()).toBe(1);
  await sweep();
  expect(await reading.read()).toMatchObject({ attempt: 1, op_state: 'running' });
  expect(await silent.read()).toMatchObject({ attempt: 0, op_state: 'failed' });
});
