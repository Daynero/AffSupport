import { readFileSync } from 'node:fs';
import { parseBillingOverview } from '@video-compressor/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { restoreClock, startClockAt } from './support/clock';
import {
  changes,
  snapshotDatabase,
  WORKING_STUBS,
  type Snapshot
} from './support/database-snapshot';
import { applyMigrationsAfter, createTeamTestDb, type TeamTestDb } from './support/team-db';
import { trialWorld } from './support/team-trial';

/**
 * 101 — the «Team» plan without money (20270423100000): one person pays with nothing and everything
 * else about it is real; nobody else gets anything, and nothing of it is income.
 * The providers' switches and the payments themselves stay closed the whole time, as in production.
 */

const BEFORE = '20270423000000';
const MIGRATION = '20270423100000_team_tariff_trial.sql';
const NEXT = '20270423100001';

let db: TeamTestDb;
let before: Snapshot;
const {
  staff,
  person,
  space,
  own,
  create,
  event,
  pay,
  refusal,
  tariff,
  count,
  value,
  asPerson,
  put,
  turn,
  head
} = trialWorld(() => db);

beforeAll(async () => {
  startClockAt('2026-12-26T10:00:00Z');
  db = await createTeamTestDb({ throughMigration: BEFORE });
  await db.db.exec(WORKING_STUBS);
  before = await snapshotDatabase(db);
  expect((await applyMigrationsAfter(db, BEFORE, NEXT)).map(step => step.file)).toEqual([
    MIGRATION
  ]);
  await turn(true);
}, 180_000);
afterAll(async () => {
  await db?.close();
  restoreClock();
});

describe('who it is for', () => {
  it('opens for the person on the trial and for nobody else', async () => {
    const { user } = await head();
    const other = await person();
    expect(await asPerson(null, 'public.billing_open()')).toEqual({ enabled: false });
    expect(await asPerson(other, 'public.billing_open()')).toEqual({ enabled: false });
    expect(await asPerson(other, 'public.billing_overview()')).toEqual({ enabled: false });
    expect(await asPerson(user, 'public.billing_open()')).toMatchObject({
      enabled: true,
      trial: true,
      referral: false
    });
    expect(await asPerson(user, 'public.billing_overview()')).toMatchObject({
      enabled: true,
      trial: true,
      bonusCents: 0,
      methods: [
        { kind: 'card', minCents: 100 },
        { kind: 'crypto', minCents: 100 }
      ]
    });
    expect(await value('private.billing_is_open()')).toBe(false);
  });

  it('calls the plan «paid», the word by which the screens know the trial', async () => {
    const { user, team } = await head();
    const made = await create(user, { team });
    await event('paid', made.invoice!.id, made.invoice!.dueCents);
    const overview = parseBillingOverview(await asPerson(user, 'public.billing_overview()'));
    expect(overview).toMatchObject({
      enabled: true,
      trial: true,
      spaces: [{ id: team, subscription: { source: 'paid', planCode: 'lead' } }]
    });
  });

  it('is given by a Soty administrator only', async () => {
    const user = await person();
    for (const call of [
      'public.admin_billing_trials()',
      'public.admin_set_billing_trial(true)',
      `public.admin_set_billing_trial_person('${user}', true)`
    ])
      expect(await refusal(asPerson(user, call))).toContain('PERMISSION_DENIED');
    expect(await value('private.billing_on_trial($1)', [user])).toBe(false);
  });

  it('lets nobody pay with nothing: not for a stranger, not after the person is off the list', async () => {
    const stranger = await person();
    const theirs = await space(stranger);
    expect(await create(stranger, { team: theirs })).toEqual({ ok: false, code: 'BILLING_OFF' });
    // An invoice written past the function: the event of the stand-in is still refused.
    const [real] = await db.root<{ id: string }>(
      `insert into private.billing_invoices (user_id, request_id, team_id, kind, plan_code, extra_seats, months, basis,
         starts, price_cents, amount_cents, provider, expires_at)
       values ($1, gen_random_uuid(), $2, 'plan', 'lead', 0, 1, 'none', 'new', 3900, 3900, 'sandbox', now() + interval '1 hour')
       returning id`,
      [stranger, theirs]
    );
    expect(await refusal(event('paid', real!.id, 3900))).toContain('PERMISSION_DENIED');

    const { user, team } = await head();
    const made = await create(user, { team });
    expect(await refusal(event('paid', made.invoice!.id, 100, 'paddle'))).toBe('no error');
    expect(await tariff(team)).toBeUndefined();
    await put(user, false);
    expect(await refusal(event('paid', made.invoice!.id, made.invoice!.dueCents))).toContain(
      'PERMISSION_DENIED'
    );
    expect(await tariff(team)).toBeUndefined();
    expect(await create(user, { team })).toEqual({ ok: false, code: 'BILLING_OFF' });
  });

  it('tells the edge function only of the own invoice of the one who presses', async () => {
    const { user, team } = await head();
    const other = await head();
    const made = await create(user, { team });
    const told = (who: string) =>
      value('public.service_billing_trial_invoice($1, $2)', [who, made.invoice!.id]);
    expect(await told(user)).toMatchObject({
      provider: 'sandbox',
      dueCents: made.invoice!.dueCents,
      status: 'open'
    });
    expect(await refusal(told(other.user))).toContain('PERMISSION_DENIED');
  });
});

it('does not stop the search for files of finished tasks', async () => {
  expect(
    await count(
      "private.task_cleanup_inventory() as i where not i.fenced and i.table_name like 'billing%'"
    )
  ).toBe(0);
});

describe('what it is not', () => {
  it('is no income, no reward, no cells, no letter', async () => {
    const { user, team } = await head();
    await pay(user, { team, buyers: 5, helpers: 3, storage: 100 });
    await pay(user, { team, buyers: 5, helpers: 3, storage: 100 });
    expect(await tariff(team)).toMatchObject({
      plan_code: 'lead',
      extra_seats: 6,
      helper_seats: 3,
      extra_storage_gb: 100,
      source: 'paid',
      live: true
    });
    for (const table of [
      'public.tariff_payments as p join public.space_tariffs as t on t.id = p.tariff_id where t.owner_id = $1',
      'public.referral_accruals as a where a.referrer_id = $1',
      'public.referral_attributions as a where a.referred_id = $1',
      'private.ai_credit_boosts as b where b.user_id = $1',
      'private.ai_credit_bonuses as b where b.user_id = $1',
      'public.space_tariff_notices as n join public.space_tariffs as t on t.id = n.tariff_id where t.owner_id = $1'
    ])
      expect(await count(table, [user]), table).toBe(0);
    const waiting = await asPerson<{ id: string }[]>(
      await staff(),
      'public.admin_list_billing_invoices(true)'
    );
    expect(waiting).toEqual([]);
  });

  it('sells no cells, takes no code and no bonus', async () => {
    const { user, team } = await head();
    await pay(user, { team });
    expect(await create(user, { team, kind: 'cells', cells: 100 })).toEqual({
      ok: false,
      code: 'KIND_INVALID'
    });
    expect(await create(user, { team, referral: 'FRIEND-1' })).toEqual({
      ok: false,
      code: 'REFERRAL_NOT_FIRST'
    });
    const made = await create(user, { team, bonus: true });
    expect(made.invoice).toMatchObject({ bonusCents: 0 });
  });

  it('keeps its mark whatever is written over it', async () => {
    const { user, team } = await head();
    const id = await pay(user, { team });
    expect(
      await refusal(
        db.root('update private.billing_invoices set trial = false where id = $1', [id])
      )
    ).toContain('TRIAL_MARK_STAYS');
  });

  it('is one plan: another space is refused', async () => {
    const { user, team } = await head();
    await pay(user, { team });
    const second = await space(user);
    expect(await create(user, { team: second })).toEqual({ ok: false, code: 'SPACE_LIMIT' });
  });

  it('is worth nothing once payments open for everybody', async () => {
    const { user, team } = await head();
    await own(team, user, 'solo', 20);
    await pay(user, { team, period: 'year' });
    await put(user, false);
    const [plan] = await db.root<{ id: string }>(
      'select id from public.space_tariffs where team_id = $1',
      [team]
    );
    expect(await count('private.billing_unused($1)', [plan!.id])).toBe(0);
  });
});

describe('its end', () => {
  it('gives the plan of before back with the days it had left', async () => {
    const { user, team } = await head();
    await own(team, user, 'solo', 6);
    const was = await tariff(team);
    await pay(user, { team, buyers: 4, storage: 200, period: 'year' });
    expect(await tariff(team)).toMatchObject({ plan_code: 'lead', source: 'paid' });
    startClockAt('2027-01-16T10:00:00Z');
    await put(user, false);
    expect(await tariff(team)).toEqual(was);
    expect(
      await count(
        `private.billing_invoices where user_id = $1 and period_to > private.kyiv_today()`,
        [user]
      )
    ).toBe(0);
    startClockAt('2026-12-26T10:00:00Z');
  });

  it.each([
    ['whose last day passed meanwhile', 6, '2027-01-08', '2027-01-14'],
    ['with days left yet', 41, '2026-12-27', '2027-02-06']
  ])('comes with the «money» given back, for a plan of before %s', async (_, days, day, until) => {
    const { user, team } = await head();
    await own(team, user, 'solo', days);
    const was = await tariff(team);
    const first = await pay(user, { team, buyers: 4 });
    const more = await pay(user, { team, kind: 'adjust', storage: 100 });
    startClockAt(`${day}T10:00:00Z`);
    expect(await event('refunded', first)).toBe('refunded');
    // The same days are left as on the first day, and they go on from here.
    expect(await tariff(team)).toEqual(was);
    // What was added to the plan of the trial went with it: its money too, and nothing else changes.
    expect(await event('refunded', more)).toBe('refunded');
    expect(await tariff(team)).toEqual(was);
    startClockAt('2027-03-30T10:00:00Z');
    await put(user, false);
    expect(
      await value('(select ends_on::text from public.space_tariffs where team_id = $1)', [team])
    ).toBe(until);
    startClockAt('2026-12-26T10:00:00Z');
  });

  it('waits for the last invoice that holds the plan', async () => {
    const { user, team } = await head();
    await own(team, user, 'solo', 30);
    const was = await tariff(team);
    const first = await pay(user, { team, buyers: 4 });
    const second = await pay(user, { team, buyers: 4 });
    expect(await event('refunded', first)).toBe('refunded');
    expect(await tariff(team)).toMatchObject({ plan_code: 'lead', source: 'paid', live: true });
    expect(await event('refunded', second)).toBe('refunded');
    expect(await tariff(team)).toEqual(was);
    // A bigger plan bought on top of the first: its «money» back leaves the first.
    const solo = await pay(user, { team, plan: 'lead', buyers: 3 });
    const bigger = await pay(user, { team, plan: 'lead', buyers: 9 });
    expect(await event('refunded', bigger)).toBe('refunded');
    expect(await tariff(team)).toMatchObject({ plan_code: 'lead', source: 'paid', extra_seats: 1 });
    expect(await event('refunded', solo)).toBe('refunded');
    expect(await tariff(team)).toEqual(was);
  });

  it('gives back every day also when it comes long after the plan of the trial was over', async () => {
    const { user, team } = await head();
    await own(team, user, 'solo', 40);
    const was = await tariff(team);
    await pay(user, { team });
    startClockAt('2027-03-20T10:00:00Z');
    expect(await value('private.team_workspace_allowed($1)', [team])).toBe(false);
    await put(user, false);
    expect(await tariff(team)).toEqual(was);
    startClockAt('2026-12-26T10:00:00Z');
  });

  it('says that no day of the plan of before is lost, and spends no code meanwhile', async () => {
    const { user, team } = await head();
    await own(team, user, 'solo', 30);
    const lost = () =>
      value<number>(
        `(select lost_days from private.billing_terms($1, $2, 'plan', 'lead', 4, null, null, 'month', null))`,
        [user, team]
      );
    expect(await lost()).toBe(0);
    await pay(user, { team, buyers: 3 });
    await db.root(
      `insert into public.promo_codes (code, plan_code, days, max_redemptions, created_by)
       values ('TRIALCODE', 'lead', 30, 5, $1)`,
      [await staff()]
    );
    const was = await tariff(team);
    expect(await asPerson(user, `public.redeem_promo_code('TRIALCODE')`)).toMatchObject({
      ok: false
    });
    expect(await tariff(team)).toEqual(was);
    expect(await count('public.promo_redemptions where user_id = $1', [user])).toBe(0);
  });

  it('closes a plan that was not there before, and what waits to be paid', async () => {
    const { user, team } = await head();
    await pay(user, { team });
    const open = await create(user, { team });
    await put(user, false);
    expect(await tariff(team)).toMatchObject({ live: false });
    expect(
      await value('(select status from private.billing_invoices where id = $1)', [open.invoice!.id])
    ).toBe('canceled');
  });

  it('starts anew after the switch was off and on again', async () => {
    const { user, team } = await head();
    await own(team, user, 'solo', 10);
    await pay(user, { team });
    await turn(false);
    expect(await tariff(team)).toMatchObject({ plan_code: 'solo', days: 10, source: 'manual' });
    expect(await asPerson(user, 'public.billing_open()')).toEqual({ enabled: false });
    await turn(true);
    await pay(user, { team, buyers: 3 });
    expect(await tariff(team)).toMatchObject({ plan_code: 'lead', extra_seats: 1 });
  });

  it('leaves the recorded payments of the plan reading as if it had not been', async () => {
    const { user, team } = await head();
    await own(team, user, 'solo', 0);
    const [plan] = await db.root<{ id: string }>(
      'select id from public.space_tariffs where team_id = $1',
      [team]
    );
    await asPerson(
      await staff(),
      `public.admin_mutate_space_tariff($1, gen_random_uuid(),
         (select updated_at from public.space_tariffs where id = $1), 'extend',
         jsonb_build_object('months', 1, 'paid', false))`,
      [plan!.id]
    );
    const days = () =>
      db.root<{ covers_from: string; covers_until: string }>(
        `select covers_from - private.kyiv_today() as covers_from, covers_until - private.kyiv_today() as covers_until
           from private.tariff_payment_days($1)`,
        [plan!.id]
      );
    const was = await days();
    await pay(user, { team });
    await put(user, false);
    expect(await days()).toEqual(was);
    const left = () =>
      value<number>('(select sum(unused)::int from private.tariff_payment_left($1))', [plan!.id]);
    await db.root(
      `select private.record_tariff_payment($1, 20, private.kyiv_today(), 'by hand', null, null, null,
         (select covers_from from private.tariff_payment_days($1)))`,
      [plan!.id]
    );
    const whole = await left();
    await put(user);
    await pay(user, { team });
    startClockAt('2027-01-05T10:00:00Z');
    await put(user, false);
    expect(await left()).toBe(whole);
    startClockAt('2026-12-26T10:00:00Z');
  });
});

describe('an administrator who tries it', () => {
  it('has the seats that were bought in that space and none to count in another', async () => {
    const { user, team } = await head(true);
    const goor = await space(user);
    const limits = (id: string) =>
      db.root(
        `select private.team_seat_limit($1) as seats, private.team_buyer_limit($1) as buyers,
                (select state from private.space_tariff_state($1)) as state, private.team_workspace_allowed($1) as works`,
        [id]
      );
    const free = [{ seats: null, buyers: null, state: 'internal', works: true }];
    expect(await limits(team)).toEqual(free);
    await pay(user, { team, buyers: 6, helpers: 4 });
    expect(await limits(team)).toEqual([{ seats: 10, buyers: 6, state: 'active', works: true }]);
    expect(await limits(goor)).toEqual(free);
    await turn(false);
    expect(await limits(team)).toEqual(free);
    await turn(true);
  });

  it('sees the last days, the days off the plan and the end without waiting for them', async () => {
    const { user, team } = await head();
    await pay(user, { team });
    const rewind = (days: number) => asPerson(user, 'public.billing_trial_rewind($1)', [days]);
    const state = () => value('(select state from private.space_tariff_state($1))', [team]);
    for (let week = 0; week < 4; week += 1) await rewind(7);
    expect(await state()).toBe('expiring');
    for (let day = 0; day < 4; day += 1) await rewind(1);
    expect(await state()).toBe('grace');
    for (let day = 0; day < 3; day += 1) await rewind(1);
    expect(await state()).toBe('blocked');
    expect(await refusal(rewind(1))).toContain('NO_ACTIVE_PLAN');
    await pay(user, { team });
    expect(await state()).toBe('active');
    expect(await refusal(rewind(30))).toContain('INVALID_INPUT');
    expect(await refusal(asPerson(await person(), 'public.billing_trial_rewind(1)'))).toContain(
      'PERMISSION_DENIED'
    );
  });
});

describe('the way back', () => {
  it('returns every plan and leaves the database as it was, but for the mark', async () => {
    const { user, team } = await head();
    await own(team, user, 'solo', 9);
    await pay(user, { team });
    await db.db.exec(
      readFileSync('supabase/rollback/20270423100000_team_tariff_trial.sql', 'utf8')
    );
    expect(await tariff(team)).toMatchObject({ plan_code: 'solo', days: 9, source: 'manual' });
    const left = changes(before, await snapshotDatabase(db));
    // The rows are this file's own; the mark of the trial is kept on purpose.
    expect(
      left.filter(
        line => !/^\+ (tariffs|members|events|payments): |billing_invoices.*trial/.test(line)
      )
    ).toEqual([]);
    await applyMigrationsAfter(db, BEFORE, NEXT);
  });
});
