import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  applyMigrationsAfter,
  createTeamTestDb,
  createUser,
  type TeamTestDb
} from './support/team-db';

/**
 * Beta 2026-12-25 (Demo): a quick batch that had failed was deleted, and the server went on making
 * its catalogs every five minutes; the video could not be replaced («Створюється»).
 *
 * 20270330100000: deleting a batch, or a row, ends the creations that have made nothing yet — the
 * interrupted ones too, and one a worker holds — and leaves every other creation alone.
 */
const BEFORE = '20270329100000_credit_by_the_days_paid_for.sql';
/** Both exclusive: only 20270330100000 is applied, and applied again. */
const NEXT = '20270330110000';
const OWNER = 'c9610000-0000-4000-8000-000000000001';
let db: TeamTestDb, team: string;

async function replica<T>(run: () => Promise<T>): Promise<T> {
  await db.root('set session_replication_role = replica');
  try {
    return await run();
  } finally {
    await db.root('set session_replication_role = origin');
  }
}
type Kind = 'upload' | 'process';
async function operation(kind: Kind, state = 'running', progress = 0) {
  const id = crypto.randomUUID();
  await db.root(
    `insert into public.team_operations(id,team_id,actor_id,kind,state,stage,progress,idempotency_key,request_nonce,finished_at)
     values($1,$2,$3,$4,$5,'x',$6,$7,$7,case when $5='succeeded' then now() end)`,
    [id, team, OWNER, kind, state, progress, `op:${id}`]
  );
  return id;
}
interface Creation {
  state?: string;
  rowState?: string;
  checkpoint?: Record<string, unknown>;
  op?: string;
  opProgress?: number;
  leased?: boolean;
  videos?: boolean;
}
async function batch(creations: Creation[]) {
  const key = crypto.randomUUID();
  const attempt = (
    await db.root<{ id: string }>(
      'insert into private.quick_catalog_attempts(team_id,actor_id,attempt_key)values($1,$2,$3)returning id',
      [team, OWNER, key]
    )
  )[0]!.id;
  const made: Array<{ id: string; key: string; video: string; op: string | null; owner: string }> =
    [];
  for (const [index, one] of creations.entries()) {
    const child = crypto.randomUUID();
    const video = crypto.randomUUID();
    const owner = crypto.randomUUID();
    await db.root(
      "insert into private.quick_catalog_rows(attempt_id,team_id,ordinal,child_key,request,state)values($1,$2,$3,$4,'{}',$5)",
      [attempt, team, index + 1, child, one.rowState ?? 'failed']
    );
    await replica(async () => {
      const op = one.op ? await operation('upload', one.op, one.opProgress) : null;
      const id = (
        await db.root<{ id: string }>(
          `insert into private.catalog_generation_intents(team_id,actor_id,video_material_id,request_key,request_digest,
             request_payload,variant,state,checkpoint,operation_id,lease_owner,lease_expires_at,next_attempt_at)
           values($1,$2,$3,'product-catalog:'||$4,repeat('a',64),'{}',1,$5,$6,$7,$8::uuid,
             case when $9 then now()+interval '3 minutes' else now()-interval '1 minute' end,now()) returning id`,
          [
            team,
            OWNER,
            video,
            child,
            one.state ?? 'interrupted',
            JSON.stringify(one.checkpoint ?? {}),
            op,
            owner,
            one.leased ?? false
          ]
        )
      )[0]!.id;
      if (one.videos) {
        const set = crypto.randomUUID();
        const process = await operation('process', 'running', 40);
        await db.root(
          "insert into private.space_catalog_variant_sets(id,team_id,actor_id,catalog_intent_id,source_content_id,settings,settings_digest,variant_count)values($1,$2,$3,$4,repeat('b',64),'{}',repeat('c',64),1)",
          [set, team, OWNER, id]
        );
        await db.root(
          'insert into private.space_catalog_variants(set_id,ordinal,request_id,team_id,attempt,operation_id)values($1,0,gen_random_uuid(),$2,1,$3)',
          [set, team, process]
        );
      }
      made.push({ id, key: `product-catalog:${child}`, video, op, owner });
    });
  }
  return { key, attempt, made };
}
const states = async (made: Array<{ id: string }>) => {
  const rows = await db.root<{ id: string; state: string }>(
    'select id,state from private.catalog_generation_intents where id=any($1::uuid[])',
    [made.map(one => one.id)]
  );
  return made.map(one => rows.find(row => row.id === one.id)!.state);
};
const opState = async (id: string | null) =>
  (
    await db.root<{ state: string }>('select state from public.team_operations where id=$1', [id])
  )[0]!.state;
const remove = (key: string) =>
  db.asUser(OWNER, 'select public.cancel_quick_catalog_attempt($1,$2,$3)', [team, key, OWNER]);

beforeAll(async () => {
  db = await createTeamTestDb({ throughMigration: BEFORE });
  await createUser(db, { id: OWNER, email: 'deleted-batch@example.invalid' });
  await db.root('insert into public.admin_users(user_id)values($1)', [OWNER]);
  team = (
    await db.asUser<{ id: string }>(OWNER, "select id from public.create_team('R2 deleted batch')")
  )[0]!.id;
  await replica(() =>
    db.root("update public.teams set storage_backend='r2',storage_pilot=false where id=$1", [team])
  );
}, 240_000);
afterAll(async () => {
  await db?.close();
});

it('frees what deleted batches left behind, once, and touches no other creation', async () => {
  const deleted = await batch([
    {},
    { state: 'create_started', op: 'running' },
    { op: 'succeeded', checkpoint: { materialId: crypto.randomUUID() } },
    { checkpoint: { createStarted: true } }
  ]);
  await remove(deleted.key);
  // The fault: the failed creation of a deleted batch is still there to be taken again.
  expect((await states(deleted.made))[0]).toBe('interrupted');
  const live = await batch([
    {},
    { state: 'planned', rowState: 'running' },
    { state: 'registered' }
  ]);
  const oneRow = await batch([{}, {}]);
  await db.root(
    'update private.quick_catalog_rows set canceled_at=now() where attempt_id=$1 and ordinal=1',
    [oneRow.attempt]
  );

  await applyMigrationsAfter(db, BEFORE, NEXT);

  expect(await states(deleted.made)).toEqual([
    'canceled',
    'create_started',
    'interrupted',
    'interrupted'
  ]);
  expect(await opState(deleted.made[1]!.op)).toBe('running');
  expect(await states(live.made)).toEqual(['interrupted', 'planned', 'registered']);
  expect(await states(oneRow.made)).toEqual(['canceled', 'interrupted']);
  // Run again, it finds nothing and changes nothing.
  await applyMigrationsAfter(db, BEFORE, NEXT);
  expect(await states(live.made)).toEqual(['interrupted', 'planned', 'registered']);
});

it('deleting a batch ends its failed creations, their videos and the wait of the video', async () => {
  const b = await batch([{}, { videos: true }, { state: 'planned', rowState: 'pending' }]);
  await remove(b.key);
  expect(await states(b.made)).toEqual(['canceled', 'canceled', 'canceled']);
  const videos = await db.root<{ set_state: string; op_state: string }>(
    `select s.state set_state,o.state op_state from private.space_catalog_variant_sets s
       join private.space_catalog_variants v on v.set_id=s.id
       join public.team_operations o on o.id=v.operation_id where s.catalog_intent_id=$1`,
    [b.made[1]!.id]
  );
  expect(videos).toEqual([{ set_state: 'canceled', op_state: 'canceled' }]);
  // Nothing is left for the recovery to take.
  const listed = await db.root<{ n: number }>(
    `select count(*)::int n from private.catalog_generation_intents
      where id=any($1::uuid[]) and (state not in('registered','canceled') or next_attempt_at is not null)`,
    [b.made.map(one => one.id)]
  );
  expect(listed[0]!.n).toBe(0);
});

it('one deleted row ends its own creation and no other', async () => {
  const b = await batch([{}, {}]);
  await db.asUser(OWNER, 'select public.cancel_quick_catalog_row($1,$2,1,$3)', [
    team,
    b.key,
    OWNER
  ]);
  expect(await states(b.made)).toEqual(['canceled', 'interrupted']);
});

it('a step a worker holds cannot make the catalog after the delete', async () => {
  const b = await batch([{ leased: true, op: 'running', opProgress: 30, rowState: 'running' }]);
  const [one] = b.made;
  await remove(b.key);
  expect(await states(b.made)).toEqual(['canceled']);
  // Its next checkpoint is refused, and so is taking it again.
  await expect(
    db.root(
      "select public.service_checkpoint_catalog_intent($1,$2,$3,$4,(select fence::text from private.catalog_generation_intents where id=$2),'planning','{}')",
      [team, one!.id, OWNER, one!.owner]
    )
  ).rejects.toThrow('LEASE_MISMATCH');
  await expect(
    db.root(
      "select private.catalog_image_begin_intent_legacy($1,$2,$3,$4,'{}'::jsonb,gen_random_uuid())",
      [team, one!.video, OWNER, one!.key]
    )
  ).rejects.toThrow();
  // The commit of its feed takes the operation's lock, and finds it canceled.
  expect(await opState(one!.op)).toBe('canceled');
  await expect(
    db.root("select public.service_commit_space_catalog_feed($1,$2,'late',10)", [one!.op, OWNER])
  ).rejects.toThrow('WRONG_STATE');
});

it('a catalog made before the delete is kept for the clean-up', async () => {
  const b = await batch([
    { op: 'succeeded', leased: true },
    { state: 'finalized', op: 'succeeded' }
  ]);
  await remove(b.key);
  expect(await states(b.made)).toEqual(['interrupted', 'finalized']);
});

it('a catalog made and not yet written down is finished, not left without an owner', async () => {
  const b = await batch([
    { state: 'planned', op: 'succeeded', leased: true, rowState: 'running' },
    { state: 'planning', op: 'succeeded', rowState: 'running' },
    { state: 'planning', checkpoint: { createStarted: true }, op: 'running', rowState: 'running' }
  ]);
  await remove(b.key);
  expect(await states(b.made)).toEqual(['interrupted', 'interrupted', 'interrupted']);
  expect(await opState(b.made[2]!.op)).toBe('running');
  // The worker that holds it writes its next step.
  const checkpoint = (state: string) =>
    db.root(
      "select public.service_checkpoint_catalog_intent($1,$2,$3,$4,(select fence::text from private.catalog_generation_intents where id=$2),$5,'{}')",
      [team, b.made[0]!.id, OWNER, b.made[0]!.owner, state]
    );
  await checkpoint('planned');
  expect((await states(b.made))[0]).toBe('planned');
  // It died there: the guard of a deleted batch refuses a new pass, and the recovery reopens it.
  await db.root(
    "update private.catalog_generation_intents set lease_expires_at=now()-interval '1 second' where id=$1",
    [b.made[0]!.id]
  );
  const open = (one: { key: string }) =>
    db.root(
      'update private.catalog_generation_intents set fence=fence+1 where request_key=$1 returning id',
      [one.key]
    );
  await expect(open(b.made[0]!)).rejects.toThrow('PROCESS_CANCELED');
  await db.root(
    "select public.service_defer_initial_catalog_recovery($1,$2,$3,'PROCESS_CANCELED')",
    [team, OWNER, b.made[0]!.key]
  );
  expect((await states(b.made))[0]).toBe('interrupted');
  expect(await open(b.made[0]!)).toHaveLength(1);
});

it('one creation that cannot be ended does not keep the batch in the list', async () => {
  const b = await batch([{}, {}]);
  await db.root(`create function private.refuse_one() returns trigger language plpgsql as $f$
    begin if new.id='${b.made[0]!.id}' and new.state='canceled' then raise exception 'BUSY'; end if; return new; end $f$`);
  await db.root(
    'create trigger refuse_one before update on private.catalog_generation_intents for each row execute function private.refuse_one()'
  );
  try {
    await remove(b.key);
    expect(await states(b.made)).toEqual(['interrupted', 'canceled']);
  } finally {
    await db.root('drop function private.refuse_one() cascade');
  }
  await db.root("select public.service_defer_initial_catalog_recovery($1,$2,$3,'UNKNOWN')", [
    team,
    OWNER,
    b.made[0]!.key
  ]);
  expect(await states(b.made)).toEqual(['canceled', 'canceled']);
});

it('the recovery ends a deleted creation that comes back empty, and only that one', async () => {
  const b = await batch([{ checkpoint: { createStarted: true } }]);
  const live = await batch([{}]);
  await remove(b.key);
  expect(await states(b.made)).toEqual(['interrupted']);
  const defer = async (one: { key: string }) =>
    (
      await db.root<{ v: string }>(
        "select public.service_defer_initial_catalog_recovery($1,$2,$3,'UNKNOWN') v",
        [team, OWNER, one.key]
      )
    )[0]!.v;
  // The sheet may exist: it waits as before.
  expect(await defer(b.made[0]!)).toBe('deferred');
  await replica(() =>
    db.root(
      `update private.catalog_generation_intents set checkpoint='{"createStarted":false}' where id=$1`,
      [b.made[0]!.id]
    )
  );
  expect(await defer(b.made[0]!)).toBe('canceled');
  expect(await states(b.made)).toEqual(['canceled']);
  expect(await defer(live.made[0]!)).toBe('deferred');
  expect(await states(live.made)).toEqual(['interrupted']);
});

describe('the sweep of what a delete could not end', () => {
  const sweep = async () =>
    (await db.root<{ n: number }>('select private.sweep_deleted_quick_creations() n'))[0]!.n;
  const nextTry = async (id: string) =>
    (
      await db.root<{ v: string }>(
        `select case when next_attempt_at='infinity' then 'parked' when next_attempt_at>now() then 'soon' else 'due' end v
           from private.catalog_generation_intents where id=$1`,
        [id]
      )
    )[0]!.v;

  it('ends what a deadlock left, reopens a made one its worker died with, leaves a held one', async () => {
    const b = await batch([
      {},
      { state: 'planned', op: 'succeeded' },
      { state: 'planned', leased: true }
    ]);
    const live = await batch([{}, { state: 'planned' }]);
    // The batch is deleted and none of its creations could be ended at that moment.
    await db.root('update private.quick_catalog_attempts set canceled_at=now() where id=$1', [
      b.attempt
    ]);
    expect(await sweep()).toBe(1);
    expect(await states(b.made)).toEqual(['canceled', 'interrupted', 'planned']);
    expect(await nextTry(b.made[1]!.id)).toBe('soon');
    expect(await states(live.made)).toEqual(['interrupted', 'planned']);
    // Its worker is gone: the lease is over, and the next pass ends it.
    await db.root(
      "update private.catalog_generation_intents set lease_expires_at=now()-interval '1 second' where id=$1",
      [b.made[2]!.id]
    );
    expect(await sweep()).toBe(1);
    expect((await states(b.made))[2]).toBe('canceled');
    expect(await sweep()).toBe(0);
  });

  it('a made catalog given up on before the delete is tried once more, and only once', async () => {
    const b = await batch([{ op: 'succeeded' }]);
    const park = () =>
      db.root(
        "update private.catalog_generation_intents set next_attempt_at='infinity',updated_at=clock_timestamp() where id=$1",
        [b.made[0]!.id]
      );
    await park();
    await remove(b.key);
    expect(await nextTry(b.made[0]!.id)).toBe('soon');
    await park();
    await sweep();
    expect(await nextTry(b.made[0]!.id)).toBe('parked');
  });
});
