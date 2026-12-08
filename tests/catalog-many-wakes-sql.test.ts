import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * perf/catalog-many (2026-12-07): nothing between two stages waits for a clock.
 * - 20261230300000: a recovery pass that stops with Launch catalogs left wakes the next one; a
 *   Launch just accepted wakes the route (production: the executor started p50 31 s after
 *   acceptance, the per-minute cron's wait).
 * - 20261230330000: a quick row's lease is 90 s and renewed by its owner while it is made.
 * - 20261230320000: in an R2 space the last registered variation of a creation wakes the quick
 *   row (or creation) waiting for it; a creation registered by another pass wakes its quick row;
 *   a row that yields after a variation landed during its pass is due again at once.
 */
const OWNER = '50000000-0000-4000-8000-000000000301';
let db: TeamTestDb, team: string, connection: string;
let serial = 0;

beforeAll(async () => {
  db = await createTeamTestDb();
  await createUser(db, { id: OWNER, email: 'catalog-many@example.test' });
  await db.root('insert into public.admin_users(user_id) values($1)', [OWNER]);
  team = (await db.asUser<{ id: string }>(OWNER, "select id from public.create_team('Many')"))[0]!
    .id;
  const credential = (
    await db.root<{ id: string }>(
      "insert into private.google_drive_credentials(google_permission_id,google_account_email,scope,vault_secret_id,connected_by) values('catalog-many','many@soty.invalid','https://www.googleapis.com/auth/drive.file',gen_random_uuid(),$1) returning id",
      [OWNER]
    )
  )[0]!.id;
  connection = (
    await db.root<{ id: string }>(
      "insert into public.team_drive_connections(team_id,credential_id,root_folder_id,root_folder_name,drive_kind,state) values($1,$2,'root','Root','my_drive','connected') returning id",
      [team, credential]
    )
  )[0]!.id;
  // Count each route's wakes instead of dispatching them.
  await db.root('create table public.test_wakes(route text not null)');
  await db.root(
    "create or replace function private.wake_launch_recovery() returns void language sql security definer set search_path='' as $$ insert into public.test_wakes values ('launch') $$"
  );
  await db.root(
    "create or replace function private.wake_quick_catalog_drain() returns void language sql security definer set search_path='' as $$ insert into public.test_wakes values ('quick') $$"
  );
  await db.root(
    "create or replace function private.invoke_catalog_updater_worker() returns bigint language sql security definer set search_path='' as $$ insert into public.test_wakes values ('updater'); select 1::bigint $$"
  );
}, 240_000);
afterAll(async () => {
  await db?.close();
});
beforeEach(async () => {
  await db.root('delete from public.test_wakes');
  await db.root("update private.quick_catalog_rows set state='ready'");
});

const wakes = async (route: 'launch' | 'quick' | 'updater') =>
  Number(
    (
      await db.root<{ n: string }>('select count(*) n from public.test_wakes where route=$1', [
        route
      ])
    )[0]!.n
  );

async function material(name: string) {
  serial++;
  return (
    await db.root<{ id: string }>(
      "insert into public.team_materials(team_id,connection_id,drive_file_id,parent_folder_id,name,kind,category,mime_type,size_bytes) values($1,$2,$3,'root',$4,'file','video','video/mp4',4000000) returning id",
      [team, connection, `many-${serial}`, name]
    )
  )[0]!.id;
}

/** A quick row waiting for its variations: pending, parked 15 s, as a yield leaves it. */
async function waitingQuickRow() {
  const attempt = (
    await db.root<{ id: string }>(
      'insert into private.quick_catalog_attempts(team_id,actor_id,attempt_key) values($1,$2,gen_random_uuid()) returning id',
      [team, OWNER]
    )
  )[0]!.id;
  const childKey = (
    await db.root<{ child_key: string }>(
      "insert into private.quick_catalog_rows(attempt_id,team_id,ordinal,request,state,next_attempt_at,claims) values($1,$2,1,'{}','pending',clock_timestamp()+interval '15 seconds',1) returning child_key",
      [attempt, team]
    )
  )[0]!.child_key;
  return { attempt, key: `product-catalog:${childKey}` };
}

async function creation(requestKey: string, state = 'interrupted', gate = "interval '15 seconds'") {
  const video = await material('source.mp4');
  return (
    await db.root<{ id: string }>(
      `insert into private.catalog_generation_intents(team_id,actor_id,video_material_id,request_key,request_digest,request_payload,variant,state,next_attempt_at) values($1,$2,$3,$4,repeat('a',64),'{}',1,$5,clock_timestamp()+${gate}) returning id`,
      [team, OWNER, video, requestKey, state]
    )
  )[0]!.id;
}

async function variantSet(intent: string, count: number) {
  const set = (
    await db.root<{ id: string }>(
      "insert into private.space_catalog_variant_sets(id,team_id,actor_id,catalog_intent_id,source_material_id,source_content_id,settings,settings_digest,variant_count) values(gen_random_uuid(),$1,$2,$3,$4,repeat('b',64),'{}',repeat('c',64),$5) returning id",
      [team, OWNER, intent, await material('video.mp4'), count]
    )
  )[0]!.id;
  for (let ordinal = 0; ordinal < count; ordinal++)
    await db.root(
      'insert into private.space_catalog_variants(set_id,ordinal,request_id,team_id) values($1,$2,gen_random_uuid(),$3)',
      [set, ordinal, team]
    );
  return set;
}

/** What private.space_catalog_variant_finalized does when a variation's output lands. */
async function register(set: string, ordinal: number) {
  const output = await material(`variation-${ordinal}.mp4`);
  await db.root(
    'update private.space_catalog_variants set output_material_id=$3,updated_at=clock_timestamp() where set_id=$1 and ordinal=$2',
    [set, ordinal, output]
  );
}

const rowWaits = async (attempt: string) =>
  (
    await db.root<{ waiting: boolean }>(
      'select next_attempt_at>clock_timestamp() waiting from private.quick_catalog_rows where attempt_id=$1',
      [attempt]
    )
  )[0]!.waiting;

it('the last variation of every video wakes the quick row, not one before', async () => {
  const row = await waitingQuickRow();
  const intent = await creation(row.key);
  const first = await variantSet(intent, 2);
  const second = await variantSet(intent, 1);

  await register(first, 0);
  await register(first, 1);
  // The second video's variation is still being made.
  expect(await rowWaits(row.attempt)).toBe(true);
  expect(await wakes('quick')).toBe(0);

  await register(second, 0);
  expect(await rowWaits(row.attempt)).toBe(false);
  expect(await wakes('quick')).toBe(1);
  expect(await wakes('launch')).toBe(0);
  // The creation itself is left to the row's pass, so two passes never race for it.
  const gate = (
    await db.root<{ waiting: boolean }>(
      'select next_attempt_at>clock_timestamp() waiting from private.catalog_generation_intents where id=$1',
      [intent]
    )
  )[0]!.waiting;
  expect(gate).toBe(true);
});

it('a creation that is no quick row is woken through its own gate', async () => {
  const intent = await creation(`product-catalog:${crypto.randomUUID()}`);
  const set = await variantSet(intent, 1);
  await register(set, 0);
  const gate = (
    await db.root<{ waiting: boolean }>(
      'select next_attempt_at>clock_timestamp() waiting from private.catalog_generation_intents where id=$1',
      [intent]
    )
  )[0]!.waiting;
  expect(gate).toBe(false);
  expect(await wakes('launch')).toBe(1);
  expect(await wakes('quick')).toBe(0);
});

/**
 * perf-bench `launch` on beta (2f6ac66a, 2026-12-07): an R2 Launch with re-stitch had its three
 * variations at 70.9 s and planned its R2 copies at 106 s, the next minute's pass — 35 s idle.
 */
it('the last variation of a Launch catalog makes its generation due and wakes the route', async () => {
  const generation = crypto.randomUUID();
  // The generation's launch and revision are not what this is about: insert it bare.
  await db.root('set session_replication_role = replica');
  try {
    await db.root(
      "insert into public.team_launch_generations(id,team_id,launch_id,revision_id,actor_id,request_key,request_digest,input_version,state,next_attempt_at) values($1,$2,gen_random_uuid(),gen_random_uuid(),$3,$4,repeat('d',64),'1','accepted',clock_timestamp()+interval '60 seconds')",
      [generation, team, OWNER, `launch-request:${generation}`]
    );
  } finally {
    await db.root('set session_replication_role = origin');
  }
  const intent = await creation(`launch:${generation}:catalog`);
  const set = await variantSet(intent, 2);
  const due = async () =>
    (
      await db.root<{ due: boolean }>(
        'select next_attempt_at<=clock_timestamp() due from public.team_launch_generations where id=$1',
        [generation]
      )
    )[0]!.due;
  await register(set, 0);
  expect(await due()).toBe(false);
  expect(await wakes('launch')).toBe(0);
  await register(set, 1);
  expect(await due()).toBe(true);
  expect(await wakes('launch')).toBe(1);
  expect(await wakes('quick')).toBe(0);
});

it('a row held by a pass is not touched, and a finished creation wakes nobody', async () => {
  const held = await waitingQuickRow();
  await db.root(
    "update private.quick_catalog_rows set state='running',lease_owner=gen_random_uuid(),lease_until=clock_timestamp()+interval '180 seconds' where attempt_id=$1",
    [held.attempt]
  );
  const heldSet = await variantSet(await creation(held.key), 1);
  await register(heldSet, 0);
  expect(await wakes('quick')).toBe(0);

  const done = await waitingQuickRow();
  const doneSet = await variantSet(await creation(done.key, 'registered'), 1);
  await register(doneSet, 0);
  expect(await rowWaits(done.attempt)).toBe(true);
  expect(await wakes('quick')).toBe(0);
  expect(await wakes('launch')).toBe(0);
});

it('a creation registered by another pass wakes its quick row at once', async () => {
  const row = await waitingQuickRow();
  const intent = await creation(row.key);
  await db.root("update private.catalog_generation_intents set state='registered' where id=$1", [
    intent
  ]);
  expect(await rowWaits(row.attempt)).toBe(false);
  expect(await wakes('quick')).toBe(1);
});

it('a row that yields after its variation landed during its pass is due again at once', async () => {
  const owner = '60000000-0000-4000-8000-000000000301';
  const settleYield = async (attempt: string) =>
    (
      await db.root<{ settled: boolean }>(
        'select public.service_settle_quick_catalog_row($1,1,$2,null,true,true,false) settled',
        [attempt, owner]
      )
    )[0]!.settled;
  const claim = (attempt: string) =>
    db.root(
      "update private.quick_catalog_rows set state='running',lease_owner=$2,lease_until=clock_timestamp()+interval '180 seconds',updated_at=clock_timestamp() where attempt_id=$1",
      [attempt, owner]
    );

  const landed = await waitingQuickRow();
  const set = await variantSet(await creation(landed.key), 2);
  await claim(landed.attempt);
  await register(set, 0);
  expect(await settleYield(landed.attempt)).toBe(true);
  expect(await rowWaits(landed.attempt)).toBe(false);

  // Nothing landed during the pass: the usual 15 s.
  const quiet = await waitingQuickRow();
  await variantSet(await creation(quiet.key), 1);
  await claim(quiet.attempt);
  expect(await settleYield(quiet.attempt)).toBe(true);
  expect(await rowWaits(quiet.attempt)).toBe(true);
});

const launchWake = async (args = '') =>
  (
    await db.root<{ woke: boolean }>(`select public.service_wake_launch_recovery(${args}) woke`)
  )[0]!.woke;
/** What every /launches/recover pass does first, before it lists the queue (20261230390000). */
const passStarts = () => db.root('select public.service_settle_launch_authority_losses(3)');

it('wakes the next Launch pass only when a catalog is due, one wake on its way at a time', async () => {
  const listing = async (due: boolean) =>
    db.root(
      `create or replace function public.service_list_launch_catalog_recovery(p_limit integer default 3) returns jsonb language sql stable set search_path='' as $$ select ${due ? `jsonb_build_array(jsonb_build_object('generationId', gen_random_uuid()))` : `'[]'::jsonb`} $$`
    );
  await db.root("delete from private.recovery_route_wakes where route='launch'");

  await listing(false);
  expect(await launchWake()).toBe(false);
  expect(await launchWake('p_accepted => true')).toBe(false);
  expect(await wakes('launch')).toBe(0);

  await listing(true);
  expect(await launchWake()).toBe(true);
  // Passes ending together: one wake, and none more while it is on its way.
  expect(await launchWake()).toBe(false);
  expect(await launchWake('p_fan_out => true')).toBe(false);
  // A Launch just accepted is never left to the cron.
  expect(await launchWake('p_accepted => true')).toBe(true);
  expect(await launchWake()).toBe(false);
  expect(await wakes('launch')).toBe(2);

  // The pass begins: the next wake goes out at once, however soon after the last one.
  await passStarts();
  expect(await launchWake('p_fan_out => true')).toBe(true);
  expect(await wakes('launch')).toBe(3);

  // A wake lost on its way (no pass began after it) holds the route back for 10 s, not until
  // the safety net.
  await db.root(
    "update private.recovery_route_wakes set woken_at=clock_timestamp()-interval '9 seconds', pass_started_at=clock_timestamp()-interval '30 seconds' where route='launch'"
  );
  expect(await launchWake()).toBe(false);
  await db.root(
    "update private.recovery_route_wakes set woken_at=clock_timestamp()-interval '11 seconds' where route='launch'"
  );
  expect(await launchWake()).toBe(true);
  expect(await wakes('launch')).toBe(4);
  await listing(false);
});

async function batch(products: number[]) {
  const attempt = (
    await db.root<{ id: string }>(
      'insert into private.quick_catalog_attempts(team_id,actor_id,attempt_key) values($1,$2,gen_random_uuid()) returning id',
      [team, OWNER]
    )
  )[0]!.id;
  for (const [index, count] of products.entries())
    await db.root(
      "insert into private.quick_catalog_rows(attempt_id,team_id,ordinal,request) values($1,$2,$3,jsonb_build_object('productCount',$4::int))",
      [attempt, team, index + 1, count]
    );
  return attempt;
}
type Claim = {
  rows: { ordinal: number }[];
  deferred: number;
  roomDeferred: number;
  dueLeft: number;
};
const claim = async (attempt: string, room: number | null, budget = 10_000) =>
  (
    await db.root<{ answer: Claim }>(
      'select public.service_claim_quick_catalog_rows(gen_random_uuid(),1,$1,$2,$3) answer',
      [attempt, budget, room]
    )
  )[0]!.answer;

it('an invocation takes only what fits in its room; one holding nothing takes a big row', async () => {
  const attempt = await batch([2_500, 2_500, 300]);
  // Holding nothing: the first big row, whatever its size.
  const first = await claim(attempt, null);
  expect(first.rows.map(row => row.ordinal)).toEqual([1]);
  // Both others are due and fit the budget: past the caller's lanes, another invocation's.
  expect(first.dueLeft).toBe(2);
  // Holding 2 500 of 2 500: the second big row is another invocation's, the small one is not.
  // Full: one row another invocation can take is enough to say so.
  const full = await claim(attempt, 0);
  expect(full.rows).toEqual([]);
  expect(full.roomDeferred).toBe(1);
  const some = await claim(attempt, 500);
  expect(some.rows.map(row => row.ordinal)).toEqual([3]);
  expect(some.roomDeferred).toBe(1);
  // The products budget across invocations still holds: 2 800 in flight, 2 500 more is over
  // 4 000. A row nobody may take now is not another invocation's either: no fan-out for it.
  const budgeted = await claim(attempt, null, 4_000);
  expect(budgeted.rows).toEqual([]);
  expect(budgeted.deferred).toBe(1);
  const fullBudget = await claim(attempt, 0, 4_000);
  expect(fullBudget.deferred).toBe(1);
  expect(fullBudget.roomDeferred).toBe(0);
});

it('a fan-out wakes the quick drain at most once a second, apart from the hand-off', async () => {
  await batch([100]);
  const wake = async (fanOut: boolean) =>
    (
      await db.root<{ woke: boolean }>('select public.service_wake_quick_catalogs($1) woke', [
        fanOut
      ])
    )[0]!.woke;
  await db.root('delete from private.quick_catalog_wakes');
  await db.root("delete from private.recovery_route_wakes where route='quick-fan-out'");
  expect(await wake(true)).toBe(true);
  expect(await wake(true)).toBe(false);
  // The hand-off has its own throttle.
  expect(await wake(false)).toBe(true);
  expect(await wake(false)).toBe(false);
  await db.root(
    "update private.recovery_route_wakes set woken_at=clock_timestamp()-interval '2 seconds' where route='quick-fan-out'"
  );
  expect(await wake(true)).toBe(true);
  expect(await wakes('quick')).toBe(3);
  expect(await wakes('launch')).toBe(0);
  // One fan-out may start several invocations, never more than four.
  await db.root(
    "update private.recovery_route_wakes set woken_at=clock_timestamp()-interval '2 seconds' where route='quick-fan-out'"
  );
  await db.root('select public.service_wake_quick_catalogs(true, 9)');
  expect(await wakes('quick')).toBe(7);
});

/** Pipeline map #12: a dead invocation held its quick row (and its budget) for 180 s. */
it('a quick row is leased for 90 s and renewed only by its owner while the lease lives', async () => {
  const attempt = await batch([100]);
  const owner = crypto.randomUUID();
  await db.root('select public.service_claim_quick_catalog_rows($1,1,$2,10000,null)', [
    owner,
    attempt
  ]);
  const seconds = async () =>
    Number(
      (
        await db.root<{ s: string }>(
          'select round(extract(epoch from lease_until - clock_timestamp())) s from private.quick_catalog_rows where attempt_id=$1',
          [attempt]
        )
      )[0]!.s
    );
  expect(await seconds()).toBeGreaterThan(85);
  expect(await seconds()).toBeLessThanOrEqual(90);
  const renew = async (who: string) =>
    (
      await db.root<{ ok: boolean }>('select public.service_renew_quick_catalog_row($1,$2,1) ok', [
        who,
        attempt
      ])
    )[0]!.ok;
  await db.root(
    "update private.quick_catalog_rows set lease_until=clock_timestamp()+interval '5 seconds' where attempt_id=$1",
    [attempt]
  );
  expect(await renew(crypto.randomUUID())).toBe(false);
  expect(await renew(owner)).toBe(true);
  expect(await seconds()).toBeGreaterThan(85);
  // Lapsed: someone else may hold it by now.
  await db.root(
    "update private.quick_catalog_rows set lease_until=clock_timestamp()-interval '1 second' where attempt_id=$1",
    [attempt]
  );
  expect(await renew(owner)).toBe(false);
});

/** A generation row alone (no launch, revision or catalog): the listing is stubbed. */
async function bareGeneration(state: string, extra = '') {
  const id = crypto.randomUUID();
  await db.root('set session_replication_role = replica');
  try {
    await db.root(
      `insert into public.team_launch_generations(id,team_id,launch_id,revision_id,actor_id,request_key,request_digest,input_version,state${extra ? ',lease_expires_at' : ''}) values($1,$2,gen_random_uuid(),gen_random_uuid(),$3,$4,repeat('d',64),'1',$5${extra ? `,${extra}` : ''})`,
      [id, team, OWNER, `launch-request:${id}`, state]
    );
  } finally {
    await db.root('set session_replication_role = origin');
  }
  return id;
}

/** Pipeline map #6: a lost wake cost up to the per-minute cron's 60 s. */
it('every 10 s wakes only due work that waited and that nothing is doing', async () => {
  const net = async () =>
    (await db.root<{ woke: string }>('select private.recovery_safety_net() woke'))[0]!.woke;
  const listing = async (generation: string | null) =>
    db.root(
      `create or replace function public.service_list_launch_catalog_recovery(p_limit integer default 3) returns jsonb language sql stable set search_path='' as $$ select ${generation ? `jsonb_build_array(jsonb_build_object('generationId', '${generation}'::uuid))` : `'[]'::jsonb`} $$`
    );
  await db.root('delete from private.quick_catalog_wakes');
  await listing(null);
  expect(await net()).toBe('');

  // Quick: due 1 s ago — a running drain's poll takes it.
  const attempt = await batch([100]);
  const dueFor = (seconds: number) =>
    db.root(
      `update private.quick_catalog_rows set next_attempt_at=clock_timestamp()-interval '${seconds} seconds' where attempt_id=$1`,
      [attempt]
    );
  await dueFor(1);
  expect(await net()).toBe('');
  // Due 6 s, but another row runs: its drain takes this one as a lane frees, or hands it on.
  await dueFor(6);
  const busy = await batch([100]);
  await db.root(
    "update private.quick_catalog_rows set state='running',lease_owner=gen_random_uuid(),lease_until=clock_timestamp()+interval '60 seconds' where attempt_id=$1",
    [busy]
  );
  expect(await net()).toBe('');
  // Nothing runs: nobody else will.
  await db.root(
    "update private.quick_catalog_rows set state='ready',lease_owner=null,lease_until=null where attempt_id=$1",
    [busy]
  );
  expect(await net()).toBe('quick');
  expect(await wakes('quick')).toBe(1);
  await db.root("update private.quick_catalog_rows set state='ready' where attempt_id=$1", [
    attempt
  ]);

  // Launch: the oldest due generation waited 12 s.
  const generation = await bareGeneration('accepted');
  await listing(generation);
  const waited = (interval: string) =>
    db.root(
      `update public.team_launch_generations set next_attempt_at=clock_timestamp()-interval '${interval}' where id=$1`,
      [generation]
    );
  await waited('12 seconds');
  expect(await net()).toBe('launch');
  expect(await wakes('launch')).toBe(1);
  // Due 3 s: the pass that made it due is still on its way.
  await waited('3 seconds');
  expect(await net()).toBe('');
  // Due 20 min: not a lost wake but one the route cannot move; the minute cron keeps it.
  await waited('20 minutes');
  expect(await net()).toBe('');
  // Six generations at work: they hand on what they leave.
  await waited('12 seconds');
  const running: string[] = [];
  for (let i = 0; i < 6; i++)
    running.push(await bareGeneration('running', "clock_timestamp()+interval '60 seconds'"));
  expect(await net()).toBe('');
  expect(await wakes('launch')).toBe(1);
  await db.root('delete from public.team_launch_generations where id = any($1::uuid[])', [
    [...running, generation]
  ]);
  await listing(null);
});

it('every 10 s starts the catalog update rounds that came due, not at the next minute', async () => {
  const net = async () =>
    (await db.root<{ woke: string }>('select private.recovery_safety_net() woke'))[0]!.woke;
  // A Launch catalog due for 12 s, which the launch branch alone would wake.
  const generation = await bareGeneration('accepted');
  await db.root(
    "update public.team_launch_generations set next_attempt_at=clock_timestamp()-interval '12 seconds' where id=$1",
    [generation]
  );
  await db.root(
    `create or replace function public.service_list_launch_catalog_recovery(p_limit integer default 3) returns jsonb language sql stable set search_path='' as $$ select jsonb_build_array(jsonb_build_object('generationId', '${generation}'::uuid)) $$`
  );
  const items: string[] = [];
  const item = async (columns: string, values: string) => {
    const id = crypto.randomUUID();
    await db.root('set session_replication_role = replica');
    try {
      await db.root(
        `insert into public.team_catalog_updater_items(catalog_material_id,team_id,${columns}) values($1,$2,${values})`,
        [id, team]
      );
    } finally {
      await db.root('set session_replication_role = origin');
    }
    items.push(id);
    return id;
  };
  expect(await net()).toBe('launch');
  await db.root('delete from public.test_wakes');

  // A schedule that came due 2 s ago: only an updater tick opens its round.
  const scheduled = await item(
    'update_interval,next_run_at',
    "'1h',clock_timestamp()-interval '2 seconds'"
  );
  expect(await net()).toBe('updater');
  // The updater's invoker sends the recovery route itself when that is due: no second wake.
  expect(await wakes('launch')).toBe(0);
  // Due for an hour: not a lost wake; the minute's tick keeps it.
  await db.root(
    "update public.team_catalog_updater_items set next_run_at=clock_timestamp()-interval '1 hour' where catalog_material_id=$1",
    [scheduled]
  );
  expect(await net()).toBe('launch');

  // An open round due 1 s: the tick that made it due is on it. Due 6 s and free: nobody is.
  const round = await item(
    'round_due_at,next_attempt_at',
    "clock_timestamp(),clock_timestamp()-interval '1 second'"
  );
  expect(await net()).toBe('launch');
  await db.root(
    "update public.team_catalog_updater_items set next_attempt_at=clock_timestamp()-interval '6 seconds' where catalog_material_id=$1",
    [round]
  );
  expect(await net()).toBe('updater');
  // Its video is being re-stitched: the landed copy wakes the updater, not the 10 s net.
  await db.root('set session_replication_role = replica');
  await db.root(
    "insert into private.catalog_restitch_jobs(catalog_material_id,team_id,state) values($1,$2,'queued')",
    [round, team]
  );
  await db.root('set session_replication_role = origin');
  expect(await net()).toBe('launch');
  await db.root('delete from private.catalog_restitch_jobs where catalog_material_id=$1', [round]);
  // Leased: its tick has it.
  await db.root(
    "update public.team_catalog_updater_items set lease_owner='w',lease_expires_at=clock_timestamp()+interval '60 seconds' where catalog_material_id=$1",
    [round]
  );
  expect(await net()).toBe('launch');
  // Free again, but twelve rounds hold a lease: the claim would give nothing.
  await db.root(
    'update public.team_catalog_updater_items set lease_owner=null,lease_expires_at=null where catalog_material_id=$1',
    [round]
  );
  for (let i = 0; i < 12; i++)
    await item(
      'round_due_at,next_attempt_at,lease_owner,lease_expires_at',
      "clock_timestamp(),clock_timestamp(),'w',clock_timestamp()+interval '60 seconds'"
    );
  expect(await net()).toBe('launch');
  expect(await wakes('updater')).toBe(2);
  await db.root('delete from public.team_launch_generations where id=$1', [generation]);
  await db.root(
    'delete from public.team_catalog_updater_items where catalog_material_id = any($1::uuid[])',
    [items]
  );
  await db.root(
    "create or replace function public.service_list_launch_catalog_recovery(p_limit integer default 3) returns jsonb language sql stable set search_path='' as $$ select '[]'::jsonb $$"
  );
});

// One live copy per source version in a space: each copy here is of a video of its own.
async function copy(state: 'planned' | 'verifying' = 'verifying') {
  const id = crypto.randomUUID();
  const video = await material(`copied-${id}.mp4`);
  await db.root('set session_replication_role = replica');
  try {
    await db.root(
      'insert into private.catalog_video_r2_copies(id,team_id,source_material_id,source_version,size_bytes,part_bytes,state) values($1,$2,$3,$4,4000000,8388608,$5)',
      [id, team, video, `v-${id}`, state]
    );
  } finally {
    await db.root('set session_replication_role = origin');
  }
  return id;
}
const ready = (id: string) =>
  db.root(
    "update private.catalog_video_r2_copies set state='ready',ready_at=clock_timestamp() where id=$1",
    [id]
  );
const listRecovery = (generation: string | null) =>
  db.root(
    `create or replace function public.service_list_launch_catalog_recovery(p_limit integer default 3) returns jsonb language sql stable set search_path='' as $$ select ${
      generation
        ? `jsonb_build_array(jsonb_build_object('generationId', '${generation}'::uuid))`
        : "'[]'::jsonb"
    } $$`
  );

/** Only the ready trigger is under test; the copy's other bookkeeping has its own tests. */
async function onlyTheWakeTrigger(run: () => Promise<void>) {
  const others = [
    'catalog_video_r2_copy_became_ready',
    'space_storage_wake_for_catalog',
    'space_catalog_copy_ledger_update',
    'space_catalog_spare_copy_ready'
  ];
  for (const name of others)
    await db.root(`alter table private.catalog_video_r2_copies disable trigger ${name}`);
  // Generations other tests left behind are not what these wait for.
  await db.root('set session_replication_role = replica');
  try {
    await db.root('delete from public.team_launch_generations where team_id=$1', [team]);
  } finally {
    await db.root('set session_replication_role = origin');
  }
  try {
    await run();
  } finally {
    for (const name of others)
      await db.root(`alter table private.catalog_video_r2_copies enable trigger ${name}`);
  }
}

/** 20261230350000: a copy turning ready wakes the route of what waits for it, once a second. */
it('wakes the drain and the Launch route when a video copy turns ready, not the updater', async () => {
  await onlyTheWakeTrigger(async () => {
    await db.root(
      "delete from private.recovery_route_wakes where route in ('quick-fan-out','launch')"
    );

    // Nothing waits: nothing is woken.
    await ready(await copy());
    expect([await wakes('quick'), await wakes('launch'), await wakes('updater')]).toEqual([
      0, 0, 0
    ]);

    // A quick row parked 3 s for its copy and a Launch re-checking in 15 s.
    const attempt = await batch([1000]);
    await db.root(
      "update private.quick_catalog_rows set next_attempt_at=clock_timestamp()+interval '3 seconds' where attempt_id=$1",
      [attempt]
    );
    const generation = await bareGeneration('running');
    await db.root(
      "update public.team_launch_generations set next_attempt_at=clock_timestamp()+interval '15 seconds' where id=$1",
      [generation]
    );
    await listRecovery(generation);
    await ready(await copy());
    const due = await db.root<{ quick: boolean; launch: boolean }>(
      'select (select bool_and(next_attempt_at<=clock_timestamp()) from private.quick_catalog_rows where attempt_id=$1) quick, (select next_attempt_at<=clock_timestamp() from public.team_launch_generations where id=$2) launch',
      [attempt, generation]
    );
    expect(due[0]).toEqual({ quick: true, launch: true });
    expect([await wakes('quick'), await wakes('launch'), await wakes('updater')]).toEqual([
      1, 1, 0
    ]);

    // Eight copies of one batch turning ready together: the drain at most once a second, and the
    // Launch route (still due here, no pass begins) not again while its wake is on its way, up
    // to 10 s (20261230390000), not eight times each. The bounds follow how long this loop
    // took, so a slow machine cannot fail them.
    const started = Date.now();
    for (let i = 0; i < 8; i++) await ready(await copy());
    const seconds = (Date.now() - started) / 1000;
    expect((await wakes('quick')) - 1).toBeLessThanOrEqual(Math.min(8, Math.floor(seconds) + 1));
    expect((await wakes('launch')) - 1).toBeLessThanOrEqual(
      Math.min(8, Math.floor(seconds / 10))
    );

    // An update round of the space waiting (its spare's public copy): the updater, as before.
    const round = crypto.randomUUID();
    await db.root('set session_replication_role = replica');
    await db.root(
      'insert into public.team_catalog_updater_items(catalog_material_id,team_id,round_due_at,next_attempt_at) values($1,$2,clock_timestamp(),clock_timestamp())',
      [round, team]
    );
    await db.root('set session_replication_role = origin');
    await ready(await copy());
    expect(await wakes('updater')).toBe(1);

    await db.root('delete from public.team_catalog_updater_items where catalog_material_id=$1', [
      round
    ]);
    await db.root('delete from public.team_launch_generations where id=$1', [generation]);
    await listRecovery(null);
  });
});

/**
 * 20261230360000. perf-bench on beta (782664f3): copies ready at 177.7 and 206.4 s, Launch passes
 * at 197.1 and 225.9 s. A Launch waiting for its videos parks through
 * service_wait_launch_catalog_video as accepted/catalog_planning (+15 s), which 350000 never opened.
 */
it('a Launch parked accepted for its videos is made due and woken when its copy turns ready', async () => {
  await onlyTheWakeTrigger(async () => {
    await db.root("delete from private.recovery_route_wakes where route='launch'");
    const waiting = await bareGeneration('accepted', 'clock_timestamp()');
    // One in its back-off after a failure, one a pass holds: neither is the copy's to open.
    const backingOff = await bareGeneration('interrupted', 'clock_timestamp()');
    const held = await bareGeneration('running', "clock_timestamp()+interval '3 minutes'");
    const all = [waiting, backingOff, held];
    await db.root('set session_replication_role = replica');
    try {
      await db.root(
        "update public.team_launch_generations set stage='catalog_planning',next_attempt_at=clock_timestamp()+interval '15 seconds' where id=any($1::uuid[])",
        [all]
      );
    } finally {
      await db.root('set session_replication_role = origin');
    }
    await listRecovery(waiting);
    const due = async () =>
      Object.fromEntries(
        (
          await db.root<{ id: string; due: boolean }>(
            'select id,next_attempt_at<=clock_timestamp() due from public.team_launch_generations where id=any($1::uuid[])',
            [all]
          )
        ).map(row => [row.id, row.due])
      );

    await ready(await copy());
    expect(await due()).toEqual({ [waiting]: true, [backingOff]: false, [held]: false });
    expect(await wakes('launch')).toBe(1);

    // Due and free already (the wake was lost): the next copy wakes the route again, and the
    // one after it not while that wake is on its way (20261230390000: up to 10 s, or until a
    // pass begins).
    await db.root("delete from private.recovery_route_wakes where route='launch'");
    await ready(await copy());
    expect(await wakes('launch')).toBe(2);
    const started = Date.now();
    await ready(await copy());
    if (Date.now() - started < 9_000) expect(await wakes('launch')).toBe(2);

    // Nothing of the space waits: nothing is woken.
    await db.root('set session_replication_role = replica');
    try {
      await db.root('delete from public.team_launch_generations where id=any($1::uuid[])', [all]);
    } finally {
      await db.root('set session_replication_role = origin');
    }
    await db.root("delete from private.recovery_route_wakes where route='launch'");
    await ready(await copy());
    expect(await wakes('launch')).toBe(2);
    await listRecovery(null);
  });
});

/**
 * 20261230390000. perf-bench on beta (pair a4b7da5c / 397b83cd, launch ab4): the pass woken for
 * a launch's second copy (drive-ops 05:58:09.66) found the third still copying and parked the
 * generation accepted for 15 s. The third turned ready at 05:58:11.289, 1.6 s after that wake,
 * inside the route's 2 s throttle. The wake was dropped, and the next pass came from the 10 s
 * safety net at 05:58:24.26: 13.1 s idle in a 92.6 s launch.
 */
it('a copy ready 1.6 s after the last Launch wake wakes the route when that pass has begun (ab4)', async () => {
  await onlyTheWakeTrigger(async () => {
    await db.root("delete from private.recovery_route_wakes where route='launch'");
    const generation = await bareGeneration('accepted');
    const park = async () => {
      await db.root('set session_replication_role = replica');
      try {
        await db.root(
          "update public.team_launch_generations set stage='catalog_planning',next_attempt_at=clock_timestamp()+interval '15 seconds' where id=$1",
          [generation]
        );
      } finally {
        await db.root('set session_replication_role = origin');
      }
    };
    const due = async () =>
      (
        await db.root<{ due: boolean }>(
          'select next_attempt_at<=clock_timestamp() due from public.team_launch_generations where id=$1',
          [generation]
        )
      )[0]!.due;
    await listRecovery(generation);

    // The second copy turns ready: the parked Launch is made due and the route woken.
    await park();
    await ready(await copy());
    expect(await due()).toBe(true);
    expect(await wakes('launch')).toBe(1);

    // Before its pass begins, another copy holds back: the pass on its way lists after it.
    await park();
    await ready(await copy());
    expect(await due()).toBe(true);
    expect(await wakes('launch')).toBe(1);

    // 1.6 s later the pass has begun, found a copy still copying and parked the Launch again.
    await db.root(
      "update private.recovery_route_wakes set woken_at=clock_timestamp()-interval '1.6 seconds' where route='launch'"
    );
    await passStarts();
    await park();

    // The third copy turns ready: a pass now, not the safety net's 10-20 s later.
    await ready(await copy());
    expect(await due()).toBe(true);
    expect(await wakes('launch')).toBe(2);

    await db.root('set session_replication_role = replica');
    try {
      await db.root('delete from public.team_launch_generations where id=$1', [generation]);
    } finally {
      await db.root('set session_replication_role = origin');
    }
    await listRecovery(null);
  });
});

/**
 * 20261230370000. perf-bench on beta (joint-d2850e0e): the pass that planned a launch's three
 * copies kicked the worker once, and the copies ran one at a time (77 s of a 104.8 s launch).
 */
it('a copy-worker kick starts an invocation for each copy waiting, up to four in flight', async () => {
  await db.root(
    "create or replace function private.invoke_catalog_video_r2_worker(p_route text) returns bigint language sql security definer set search_path='' as $$ insert into public.test_wakes values ('copy-' || p_route); select 1::bigint $$"
  );
  const asRoot = async (sql: string, params: unknown[] = []) => {
    await db.root('set session_replication_role = replica');
    try {
      await db.root(sql, params);
    } finally {
      await db.root('set session_replication_role = origin');
    }
  };
  // Copies other tests left unfinished are not what this counts.
  await asRoot(
    "update private.catalog_video_r2_copies set state='failed' where state in ('planned','uploading','verifying')"
  );
  const kick = async (route = 'claim', throttled = false) => {
    if (!throttled)
      await db.root("delete from private.recovery_route_wakes where route='copy-fan-out'");
    await db.root('delete from public.test_wakes');
    await db.root('select public.service_catalog_video_r2_kick($1)', [route]);
    return Number(
      (
        await db.root<{ n: string }>('select count(*) n from public.test_wakes where route=$1', [
          `copy-${route}`
        ])
      )[0]!.n
    );
  };
  const lease = (ids: string[]) =>
    asRoot(
      "update private.catalog_video_r2_copies set lease_owner='worker-under-test',lease_until=clock_timestamp()+interval '90 seconds' where id=any($1::uuid[])",
      [ids]
    );

  // Nothing waits: one invocation, as before (it finds nothing and stops).
  expect(await kick()).toBe(1);

  // A launch planned three copies: three invocations, one for each.
  const first = [await copy('planned'), await copy('planned'), await copy('planned')];
  expect(await kick()).toBe(3);
  // Within 2 s of that: one, as before, whoever kicks.
  expect(await kick('claim', true)).toBe(1);

  // Three of them taken, three more planned: one more, four in flight.
  await lease(first);
  const second = [await copy('planned'), await copy('planned'), await copy('planned')];
  expect(await kick()).toBe(1);
  // One taken copy yielded (its lease handed back): two may start.
  await asRoot(
    'update private.catalog_video_r2_copies set lease_owner=null,lease_until=null where id=$1',
    [first[0]]
  );
  expect(await kick()).toBe(2);

  // Four in flight: one (the claim's cap answers it), never zero.
  await lease([first[0]!, second[0]!]);
  expect(await kick()).toBe(1);

  // A copy in its back-off is not waiting.
  await asRoot(
    "update private.catalog_video_r2_copies set next_attempt_at=clock_timestamp()+interval '1 minute',lease_owner=null,lease_until=null where id=any($1::uuid[])",
    [[...first, ...second]]
  );
  expect(await kick()).toBe(1);

  // The sweep is one invocation, as before.
  await asRoot(
    'update private.catalog_video_r2_copies set next_attempt_at=clock_timestamp() where id=any($1::uuid[])',
    [[...first, ...second]]
  );
  expect(await kick('sweep')).toBe(1);

  await asRoot(
    "update private.catalog_video_r2_copies set state='failed' where id=any($1::uuid[])",
    [[...first, ...second]]
  );
});
