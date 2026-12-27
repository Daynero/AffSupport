import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * Beta 2026-12-19: «Cancel» of one row of a quick-catalog batch showed the row canceled, and the
 * computer went on stitching its variations — the row's variation set stayed `preparing` and its
 * operation `running`. 20270118300000 had taken the sets down only for the whole-batch cancel.
 *
 * 20270119600000: the per-row cancel takes down the set of that row's creation, and of no other.
 */
const MIGRATION = '20270119600000_quick_catalog_row_cancel_takes_its_videos.sql';
const OWNER = 'c9600000-0000-4000-8000-000000000001';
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
  await createUser(db, { id: OWNER, email: 'row-cancel@example.invalid' });
  await db.root('insert into public.admin_users(user_id)values($1)', [OWNER]);
  team = (
    await db.asUser<{ id: string }>(OWNER, "select id from public.create_team('R2 row cancel')")
  )[0]!.id;
  await replica(() =>
    db.root("update public.teams set storage_backend='r2',storage_pilot=false where id=$1", [team])
  );
}, 240_000);
afterAll(async () => {
  await db?.close();
});

/** One row of an attempt whose creation waits for its one variation, with a running operation. */
async function row(attempt: string, ordinal: number) {
  const child = crypto.randomUUID();
  await db.root(
    "insert into private.quick_catalog_rows(attempt_id,team_id,ordinal,child_key,request,state)values($1,$2,$3,$4,'{}','running')",
    [attempt, team, ordinal, child]
  );
  const set = crypto.randomUUID();
  const op = crypto.randomUUID();
  await replica(async () => {
    const intent = (
      await db.root<{ id: string }>(
        "insert into private.catalog_generation_intents(team_id,actor_id,video_material_id,request_key,request_digest,request_payload,variant,state)values($1,$2,gen_random_uuid(),'product-catalog:'||$3,repeat('a',64),'{}',1,'interrupted')returning id",
        [team, OWNER, child]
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
      "insert into public.team_operations(id,team_id,actor_id,kind,state,stage,idempotency_key,request_nonce)values($1,$2,$3,'process','running','awaiting_agent',$4,$4)",
      [op, team, OWNER, 'space-variant:' + op]
    );
    await db.root(
      'update private.space_catalog_variants set attempt=1,operation_id=$2 where set_id=$1',
      [set, op]
    );
  });
  const read = async () =>
    (
      await db.root<{ set_state: string; op_state: string }>(
        'select s.state set_state,o.state op_state from private.space_catalog_variant_sets s,public.team_operations o where s.id=$1 and o.id=$2',
        [set, op]
      )
    )[0]!;
  return { read };
}

it('«Cancel» of one row takes down the videos of that row, and of no other row', async () => {
  const attemptKey = crypto.randomUUID();
  const attempt = (
    await db.root<{ id: string }>(
      'insert into private.quick_catalog_attempts(team_id,actor_id,attempt_key)values($1,$2,$3)returning id',
      [team, OWNER, attemptKey]
    )
  )[0]!.id;
  const first = await row(attempt, 1);
  const second = await row(attempt, 2);
  await db.asUser(OWNER, 'select public.cancel_quick_catalog_row($1,$2,$3,$4)', [
    team,
    attemptKey,
    1,
    OWNER
  ]);
  expect(await first.read()).toEqual({ set_state: 'canceled', op_state: 'canceled' });
  expect(await second.read()).toEqual({ set_state: 'preparing', op_state: 'running' });
});
