import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * What is left of the money an administrator wrote down does not depend on the order of the presses:
 * a sum is for the days given with it, each of them costs the same, and the days gone by are gone.
 * The clock is the test's own (`now()` of the database asks `Date`), so the lengths of the months are too.
 */

const DAY = 86_400_000;
const ADMIN = '98000000-0000-4000-8000-000000000001';
let harness: TeamTestDb;
let seq = 1;
let clock = 0;

const uuid = () => `98000000-0000-4000-8000-${String((seq += 1)).padStart(12, '0')}`;
const pass = (ms: number) => vi.setSystemTime((clock += ms));
const asAdmin = async <T>(call: string, params: unknown[]) =>
  (
    await harness.asUser<{ r: T }>(
      ADMIN,
      `select set_config('soty.tariff_mutation', 'on', true), ${call} as r`,
      params
    )
  )[0]!.r;

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-26T10:00:00Z') });
  harness = await createTeamTestDb();
  await createUser(harness, { id: ADMIN, email: 'admin@orders.test' });
  await harness.root('insert into public.admin_users (user_id) values ($1)', [ADMIN]);
}, 600_000);

afterAll(async () => {
  await harness?.close();
  vi.useRealTimers();
});

const daysLeft = async (id: string) =>
  (
    await harness.root<{ days: number }>(
      'select ends_on - private.kyiv_today() as days from public.space_tariffs where id = $1',
      [id]
    )
  )[0]!.days;

const left = async (id: string) =>
  (
    await harness.root<{ cents: number }>(
      'select coalesce(sum(cents), 0)::integer as cents from private.billing_unused($1)',
      [id]
    )
  )[0]!.cents;

/** A month nobody paid for that is over today, then the presses: `+` is «+1 month», a number is a sum. */
async function play(date: string, presses: (number | '+')[]) {
  clock = Date.parse(`${date}T10:00:00Z`);
  vi.setSystemTime(clock);
  const user = uuid();
  await createUser(harness, { id: user, email: `${user}@orders.test` });
  const [team] = await harness.root<{ id: string }>(
    `with made as (insert into public.teams (name, owner_id) values ('Orders', $1) returning id),
          member as (insert into public.team_members (team_id, user_id, base_role)
                     select id, $1, 'admin' from made)
     select id from made`,
    [user]
  );
  const { id } = await asAdmin<{ id: string }>(
    `public.admin_grant_space_tariff((select email from auth.users where id = $1), 'solo',
       (private.kyiv_today() + interval '1 month')::date, 0, $2)`,
    [user, team!.id]
  );
  pass((await daysLeft(id)) * DAY);
  for (const press of presses) {
    pass(60_000);
    if (press === '+') await asAdmin('public.admin_extend_space_tariff($1, 1)', [id]);
    else
      await asAdmin('public.admin_record_tariff_payment($1, $2, private.kyiv_today())', [
        id,
        press
      ]);
  }
  return id;
}

/** Each day from today until some time after the last one: what is left on it. */
async function dayByDay(date: string, presses: (number | '+')[]) {
  return watch(await play(date, presses));
}

async function watch(id: string) {
  const total = await daysLeft(id);
  const cents: number[] = [];
  for (let day = 0; day <= total + 2; day += 1) {
    cents.push(await left(id));
    pass(DAY);
  }
  return { total, cents };
}

/** Every place of the sum among `months` presses of «+1 month». */
const orders = (months: number, dollars: number) =>
  Array.from({ length: months + 1 }, (_, at) => [
    ...Array<'+'>(at).fill('+'),
    dollars,
    ...Array<'+'>(months - at).fill('+')
  ]);

describe('one sum and «+1 month», in any order', () => {
  // The day of the grant; the presses come when its month is over.
  it.each([
    ['31 and 31 days, over the new year', '2026-11-25', 62],
    ['31 and 31 days, in the summer', '2027-06-10', 62],
    ['31 and 28 days', '2026-12-26', 59],
    ['28 and 31 days', '2027-01-15', 59],
    ['31 and 29 days, a leap year', '2027-12-20', 60],
    ['29 and 31 days, a leap year', '2028-01-10', 60],
    ['30 and 31 days', '2027-03-10', 61],
    ['31 and 30 days', '2027-04-12', 61],
    ['from the 31st of January', '2026-12-31', null],
    ['from the 29th of February', '2028-01-31', null]
  ])(
    '%s',
    async (_name, date, days) => {
      for (const dollars of [20, 30, 40, 45]) {
        const seen = [];
        for (const presses of orders(2, dollars)) seen.push(await dayByDay(date, presses));
        const [first, ...others] = seen;
        if (days) expect(first!.total).toBe(days);
        const { total, cents } = first!;
        expect(cents).toEqual(
          cents.map((_, day) => Math.floor((dollars * 100 * Math.max(0, total - day)) / total))
        );
        for (const other of others) expect(other).toEqual(first);
      }
    },
    120_000
  );
});

describe('more than one month of money', () => {
  it.each([100, 200])(
    '$%i leaves the same for later in any order',
    async dollars => {
      const after: number[] = [];
      for (const presses of orders(1, dollars))
        after.push((await dayByDay('2026-12-26', presses)).cents.at(-1)!);
      // The unpaid month before is taken off; the rest waits for the months that are given next.
      for (const cents of after) {
        expect(cents).toBeGreaterThan((dollars - 45) * 100);
        expect(cents).toBeLessThan((dollars - 30) * 100);
      }
    },
    60_000
  );

  it.each<[string, (number | '+')[]]>([
    ['after both months', ['+', '+', 20, 20.01]],
    ['each after its month', ['+', 20, '+', 20.01]],
    ['around the months', [20, '+', '+', 20.01]],
    ['before both months', [20, 20.01, '+', '+']],
    ['between the months', ['+', 20, 20.01, '+']]
  ])(
    'two sums for two months, written down %s: whole at first, gone at the end',
    async (_name, presses) => {
      const { total, cents } = await dayByDay('2026-12-26', presses);
      expect(cents[0]).toBe(4001);
      expect(cents[total]).toBe(0);
      cents.forEach((left, day) => {
        expect(left).toBeGreaterThanOrEqual(0);
        if (day) expect(left).toBeLessThanOrEqual(cents[day - 1]!);
        // Half of the money for half of the days, give or take the lengths of the months.
        expect(Math.abs(left - (4001 * Math.max(0, total - day)) / total)).toBeLessThan(120);
      });
    },
    60_000
  );

  it.each<[string, (number | '+')[], number]>([
    ['$40 and $20', ['+', '+', 40, 20], 2000],
    ['$20 and $40', ['+', '+', 20, 40], 2000],
    ['$60 and $40', ['+', '+', 60, 40], 4000]
  ])(
    'two months given, more of them paid by %s: the rest waits for the next one',
    async (_name, presses, waits) => {
      const id = await play('2026-12-26', presses);
      pass(((await daysLeft(id)) - 1) * DAY);
      await asAdmin('public.admin_extend_space_tariff($1, 1)', [id]);
      const cents = await left(id);
      expect(cents).toBeGreaterThan(waits * 0.95);
      expect(cents).toBeLessThan(waits * 1.05 + 100);
    },
    60_000
  );

  it('money that comes in another week does not land on the days that are gone', async () => {
    const id = await play('2026-12-26', ['+', '+', 40]);
    pass(45 * DAY);
    await asAdmin('public.admin_record_tariff_payment($1, 20, private.kyiv_today())', [id]);
    const { cents } = await watch(id);
    expect(cents[0]).toBe(2000 + Math.floor((4000 * 14) / 59));
    // Nothing was given for it yet: it waits whole.
    expect(cents.at(-1)).toBe(2000);
  }, 60_000);
});
