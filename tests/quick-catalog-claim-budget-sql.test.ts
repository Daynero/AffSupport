import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * Owner, 2026-12-05 («abc роби, базу не збільшуємо»): eight 2 500-product catalogs at once took
 * 2.5–10+ minutes each on next. The claim keeps the products in flight within a budget.
 */
const OWNER = '50000000-0000-4000-8000-000000000983';
let db: TeamTestDb, team: string;

beforeAll(async () => {
  db = await createTeamTestDb();
  await createUser(db, { id: OWNER, email: 'claim-budget@example.test' });
  await db.root('insert into public.admin_users(user_id) values($1)', [OWNER]);
  team = (await db.asUser<{ id: string }>(OWNER, "select id from public.create_team('Budget')"))[0]!
    .id;
}, 240_000);
afterAll(async () => {
  await db?.close();
});
beforeEach(async () => {
  await db.root(
    "update private.quick_catalog_rows set state='ready', lease_owner=null, lease_until=null"
  );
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

type Budgeted = { rows: { ordinal: number }[]; deferred: number };
const claim = async (attempt: string, budget: number | null, limit = 4) =>
  (
    await db.root<{ answer: Budgeted | { ordinal: number }[] }>(
      'select public.service_claim_quick_catalog_rows(gen_random_uuid(),$1,$2,$3) answer',
      [limit, attempt, budget]
    )
  )[0]!.answer;

it('takes a big row with the small ones but not a second big one, and says it held one back', async () => {
  const attempt = await batch([2_500, 2_500, 100, 100]);
  const first = (await claim(attempt, 4_000)) as Budgeted;
  expect(first.rows.map(row => row.ordinal)).toEqual([1, 3, 4]);
  expect(first.deferred).toBe(1);
  // Still no room while those are under lease, from any claimer.
  expect(await claim(attempt, 4_000)).toMatchObject({ rows: [], deferred: 1 });
  // The first big one is done: the second goes.
  await db.root(
    "update private.quick_catalog_rows set state='ready', lease_owner=null, lease_until=null where attempt_id=$1 and ordinal=1",
    [attempt]
  );
  const second = (await claim(attempt, 4_000)) as Budgeted;
  expect(second.rows.map(row => row.ordinal)).toEqual([2]);
  expect(second.deferred).toBe(0);
});

it('a row larger than the budget runs alone', async () => {
  const attempt = await batch([5_000, 100]);
  const answer = (await claim(attempt, 4_000)) as Budgeted;
  expect(answer.rows.map(row => row.ordinal)).toEqual([1]);
  expect(answer.deferred).toBe(1);
});

it('without a budget, claims as before and answers in the old shape', async () => {
  const attempt = await batch([2_500, 2_500, 2_500]);
  const answer = await claim(attempt, null);
  expect(Array.isArray(answer)).toBe(true);
  expect((answer as { ordinal: number }[]).map(row => row.ordinal)).toEqual([1, 2, 3]);
});

it('tells the drain when the next waiting row is due again', async () => {
  const attempt = await batch([100, 100]);
  await db.root(
    "update private.quick_catalog_rows set next_attempt_at=clock_timestamp()+interval '8 seconds' where attempt_id=$1 and ordinal=2",
    [attempt]
  );
  const answer = (await claim(attempt, 4_000)) as Budgeted & { nextDueInMs: number | null };
  expect(answer.rows.map(row => row.ordinal)).toEqual([1]);
  expect(answer.nextDueInMs).toBeGreaterThan(6_000);
  expect(answer.nextDueInMs).toBeLessThanOrEqual(8_000);
  await db.root(
    "update private.quick_catalog_rows set state='ready', lease_owner=null, lease_until=null where attempt_id=$1",
    [attempt]
  );
  expect(await claim(attempt, 4_000)).toMatchObject({ rows: [], nextDueInMs: null });
});

it('wakes the next request only when a row is near due, and at most once in 5 s', async () => {
  const wake = async () =>
    (await db.root<{ woken: boolean }>('select public.service_wake_quick_catalogs() woken'))[0]!
      .woken;
  await db.root('delete from private.quick_catalog_wakes');
  // Nothing due: no wake, so a chain of requests ends.
  expect(await wake()).toBe(false);
  const attempt = await batch([2_500]);
  expect(await wake()).toBe(true);
  expect(await wake()).toBe(false);
  await db.root(
    "update private.quick_catalog_wakes set woken_at=clock_timestamp()-interval '6 seconds'"
  );
  expect(await wake()).toBe(true);
  // A row under a live lease is someone's: that is no reason to wake.
  await db.root('delete from private.quick_catalog_wakes');
  await claim(attempt, 4_000);
  expect(await wake()).toBe(false);
});
