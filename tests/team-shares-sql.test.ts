import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { restoreClock, startClockAt } from './support/clock';
import {
  changes,
  snapshotDatabase,
  WORKING_STUBS,
  type Snapshot
} from './support/database-snapshot';
import { applyMigrationsAfter, createTeamTestDb, type TeamTestDb } from './support/team-db';
import { trialWorld } from './support/team-trial';
import { parseBillingOpen } from '../packages/shared/src/team/billing';
import {
  parseBillingOverview,
  parseBillingQuote
} from '../packages/shared/src/team/billing-replies';
import {
  parseAdminTariffEvents,
  parseAdminTariffRows,
  parseSpaceAccess,
  parseTeamTariff
} from '../packages/shared/src/team/tariffs';

/**
 * 101 — the spaces of a team live on the head's plan (20270423110000). Each has a share of it, and the
 * days of its own plan stand meanwhile. The table of dates is the one of the spec, line by line.
 */

const BEFORE = '20270423100001';
const MIGRATION = '20270423110000_team_shares.sql';
const NEXT = '20270423110001';
const GB = 1_000_000_000;

let db: TeamTestDb;
let before: Snapshot;
const {
  staff,
  person,
  space,
  bought,
  create,
  event,
  pay,
  refusal,
  count,
  value,
  asPerson,
  put,
  turn
} = trialWorld(() => db, 5000);

const at = (day: string) => startClockAt(`${day}T10:00:00Z`);
interface Plan {
  plan?: string;
  until: string;
  extra?: number;
  helpers?: number;
  storage?: number;
}
const plan = (team: string, owner: string, p: Plan) =>
  db.root(
    `insert into public.space_tariffs (owner_email, owner_id, team_id, plan_code, ends_on, source, claimed_at, bound_at,
                                       extra_seats, helper_seats, extra_storage_gb)
     select u.email, u.id, $1, $3, $4::date, 'manual', now(), now(), $5, $6, $7 from auth.users as u where u.id = $2`,
    [team, owner, p.plan ?? 'solo', p.until, p.extra ?? 0, p.helpers ?? 0, p.storage ?? 0]
  );
/** A head with a «Team» plan of the trial; places for twenty and what comes with them. */
async function headWith(p: Partial<Plan> = {}) {
  const user = await person();
  const team = await space(user);
  await put(user);
  await plan(team, user, { plan: 'lead', until: '2027-06-30', extra: 18, ...p });
  await bought(user, team);
  return { user, team };
}
async function buyer(p?: Plan) {
  const user = await person();
  const team = await space(user);
  if (p) await plan(team, user, p);
  return { user, team };
}
const join = (home: string, team: string) =>
  db.root('select private.crew_put($1, $2, null)', [home, team]);
const leave = (team: string) => db.root('select private.crew_drop($1, null)', [team]);
const until = (team: string) =>
  value<string>(
    `(select ends_on::text from public.space_tariffs where team_id = $1 and revoked_at is null)`,
    [team]
  );
const allowed = (team: string) => value<boolean>('private.team_workspace_allowed($1)', [team]);
const held = (team: string) => value<boolean>('private.crew_held($1)', [team]);
const limits = async (team: string) => ({
  gb: (await value<number>('private.space_capacity_bytes($1)', [team])) / GB,
  seats: await value<number | null>('private.team_seat_limit($1)', [team]),
  buyers: await value<number | null>('private.team_buyer_limit($1)', [team])
});
const fill = (team: string, gb: number) =>
  db.root(
    "insert into public.space_storage_usage (team_id, category, bytes, objects) values ($1, 'materials', $2, 1)",
    [team, gb * GB]
  );
const hire = async (team: string, n: number, kind = 'buyer') => {
  for (let i = 0; i < n; i += 1)
    await db.root(
      `insert into public.team_members (team_id, user_id, base_role, seat_kind) values ($1, $2, 'editor', $3)`,
      [team, await person(), kind]
    );
};
const set = (user: string, home: string, team: string, gb: number, buyers: number, helpers = 0) =>
  asPerson(user, 'public.crew_share_set($1, $2, $3, $4, $5)', [home, team, gb, buyers, helpers]);

beforeAll(async () => {
  at('2026-12-30');
  db = await createTeamTestDb({ throughMigration: BEFORE });
  await db.db.exec(WORKING_STUBS);
  before = await snapshotDatabase(db);
  expect((await applyMigrationsAfter(db, BEFORE, NEXT)).map(step => step.file)).toEqual([
    MIGRATION
  ]);
  await turn(true);
}, 180_000);
beforeEach(() => at('2026-12-30'));
afterAll(async () => {
  await db?.close();
  restoreClock();
});

describe('the days of a plan of one’s own', () => {
  it.each([
    ['would have ended meanwhile', '2027-01-05', '2027-01-20', '2027-01-26'],
    ['is longer than the team', '2027-03-01', '2027-01-20', '2027-03-22'],
    ['was in its extra days', '2026-12-28', '2027-01-20', '2027-01-18'],
    ['was over', '2026-12-10', '2027-01-20', '2026-12-31'],
    ['left the same day', '2027-01-05', '2026-12-30', '2027-01-05']
  ])('stand: %s', async (_, own, exit, becomes) => {
    const { team: home } = await headWith();
    const { team } = await buyer({ until: own });
    const could = await allowed(team);
    await join(home, team);
    expect(await until(team)).toBe(own);
    at(exit);
    expect(await allowed(team)).toBe(true);
    await leave(team);
    expect(await until(team)).toBe(becomes);
    expect(await allowed(team)).toBe(could);
    expect(await count('private.crew_shares where team_id = $1', [team])).toBe(0);
  });

  it.each(['2027-02-03', '2027-02-20'])(
    'stand until the head’s plan and its three days are over, when the job comes on %s',
    async day => {
      const { team: home } = await headWith({ until: '2027-01-30' });
      const { team } = await buyer({ until: '2027-01-05' });
      await join(home, team);
      at('2027-02-02');
      expect(await value('private.crew_sync_due()')).toBe(0);
      expect(await held(team)).toBe(true);
      at(day);
      expect(await allowed(team)).toBe(true);
      expect(await value('private.crew_sync_due()')).toBe(1);
      expect(await until(team)).toBe('2027-02-09');
      expect(await held(team)).toBe(false);
      expect(await value('private.crew_sync_due()')).toBe(0);
      // The head paid again: the space is back on the team, with the share it had.
      await db.root("update public.space_tariffs set ends_on = '2027-04-30' where team_id = $1", [
        home
      ]);
      expect(await held(team)).toBe(true);
    }
  );

  it('go by when the owner says so', async () => {
    const { team: home } = await headWith();
    const { team } = await buyer({ until: '2027-01-05' });
    await db.root('update private.billing_settings set crew_days_stand = false');
    try {
      await join(home, team);
      at('2027-01-20');
      expect(await allowed(team)).toBe(true);
      await leave(team);
      expect(await until(team)).toBe('2027-01-05');
      expect(await allowed(team)).toBe(false);
    } finally {
      await db.root('update private.billing_settings set crew_days_stand = true');
    }
  });

  it('are counted anew from the day the owner says otherwise', async () => {
    const { team: home } = await headWith();
    const [stood, went] = [
      await buyer({ until: '2027-01-05' }),
      await buyer({ until: '2027-01-05' })
    ];
    const say = (on: boolean) =>
      db.root('update private.billing_settings set crew_days_stand = $1', [on]);
    try {
      await join(home, stood.team);
      at('2027-01-09');
      await say(false);
      // Ten days stood until now, and are given back; from now on they go by.
      expect(await until(stood.team)).toBe('2027-01-15');
      await join(home, went.team);
      at('2027-01-12');
      await say(true);
      at('2027-01-14');
      for (const { team } of [stood, went]) await leave(team);
      expect(await until(stood.team)).toBe('2027-01-17');
      expect(await until(went.team)).toBe('2027-01-07');
    } finally {
      await say(true);
    }
  });

  const mutate = async (team: string, action: string, input: object) =>
    asPerson(
      await staff(),
      `public.admin_mutate_space_tariff((select id from public.space_tariffs where team_id = $1), gen_random_uuid(),
         (select updated_at from public.space_tariffs where team_id = $1), $2, $3::jsonb)`,
      [team, action, JSON.stringify(input)]
    );
  const terms = { plan: 'solo', extraSeats: 0, note: null, externalRef: null };

  it('are counted from the day an administrator named another one', async () => {
    const { team: home } = await headWith();
    const [named, ended] = [
      await buyer({ until: '2027-01-05' }),
      await buyer({ until: '2027-02-05' })
    ];
    for (const { team } of [named, ended]) await join(home, team);
    at('2027-01-15');
    await mutate(named.team, 'update', { ...terms, endsOn: '2027-02-10' });
    expect(await until(named.team)).toBe('2027-02-10');
    // «Ends today» is today, not today and the days it stood.
    await mutate(ended.team, 'end', { now: false });
    expect(await until(ended.team)).toBe('2027-01-15');
    at('2027-01-20');
    for (const { team } of [named, ended]) await leave(team);
    expect(await until(named.team)).toBe('2027-02-15');
    expect(await until(ended.team)).toBe('2027-01-20');
  });

  it('are the same whatever is done to that plan meanwhile', async () => {
    const { team: home } = await headWith();
    const longer = await buyer({ until: '2027-01-05' });
    const over = await buyer({ until: '2026-12-10' });
    const noted = await buyer({ until: '2027-01-05' });
    const none = await buyer();
    for (const { team } of [longer, over, noted, none]) await join(home, team);
    at('2027-01-10');
    // Six days were left; a month more is a month more. A plan that was over begins today.
    await mutate(longer.team, 'extend', { months: 1 });
    await mutate(over.team, 'extend', { months: 1 });
    await mutate(noted.team, 'update', { ...terms, endsOn: '2027-01-05', note: 'x' });
    await plan(none.team, none.user, { until: '2027-01-31' });
    at('2027-01-20');
    for (const { team } of [longer, over, noted, none]) await leave(team);
    expect(await until(longer.team)).toBe('2027-02-26');
    expect(await until(over.team)).toBe('2027-02-20');
    expect(await until(noted.team)).toBe('2027-01-26');
    expect(await until(none.team)).toBe('2027-02-10');
  });

  it('leave the recorded payments reading as if there had been no team', async () => {
    const { team: home } = await headWith();
    const paid = async () => {
      const made = await buyer({ until: '2027-01-14' });
      await db.root(
        `insert into public.tariff_payments (tariff_id, payer_id, amount_usd, paid_on)
         select id, owner_id, 39, '2026-12-15' from public.space_tariffs where team_id = $1`,
        [made.team]
      );
      return made.team;
    };
    const left = (team: string) =>
      db.root(
        `select u.cents, u.days from public.space_tariffs as t cross join lateral private.billing_unused(t.id) as u where t.team_id = $1`,
        [team]
      );
    const team = await paid();
    const same = await left(await paid());
    expect(same).toHaveLength(1);
    await join(home, team);
    at('2027-01-20');
    await leave(team);
    expect(await left(team)).toEqual(same);
  });
});

describe('a plan on the old Google Drive space, and the work in a new one', () => {
  /** What most who pay have: the plan on the old space, the new one open to a storage pilot. */
  async function moved(p: Plan, spaces = 1) {
    const { user, team: old } = await buyer(p);
    await db.root('set session_replication_role = replica');
    await db.root("update public.teams set storage_backend = 'drive' where id = $1", [old]);
    await db.root('set session_replication_role = origin');
    await db.root(
      'insert into public.storage_r2_pilots (user_id, max_space_bytes, max_spaces) values ($1, 25000000000, 5)',
      [user]
    );
    const teams: string[] = [];
    for (let i = 0; i < spaces; i += 1) {
      const team = await space(user);
      await db.root(`update public.teams set storage_pilot = true, name = $2 where id = $1`, [
        team,
        `New ${i}`
      ]);
      teams.push(team);
    }
    return { user, old, team: teams[0]!, teams };
  }
  const plans = (user: string) =>
    db.root(
      'select id, team_id, plan_code, ends_on::text, revoked_at from public.space_tariffs where owner_id = $1 order by id',
      [user]
    );
  const drop = (user: string, team: string) =>
    asPerson(user, 'public.delete_space($1)', [team]).then(
      () => undefined,
      (error: Error) => error.message
    );

  it.each([
    ['would have ended meanwhile', '2027-01-05', '2027-01-20', '2027-01-26'],
    ['is longer than the team', '2027-03-01', '2027-01-20', '2027-03-22'],
    ['left the same day', '2027-01-05', '2026-12-30', '2027-01-05']
  ])('stands and is given back once: %s', async (_, own, exit, becomes) => {
    const { team: home } = await headWith({ helpers: 4 });
    const { user, old, team } = await moved({ until: own, extra: 2, helpers: 1 });
    const before = await plans(user);
    await join(home, team);
    // It came with the places of that plan.
    expect(await limits(team)).toMatchObject({ seats: 3, buyers: 2 });
    expect(await plans(user)).toEqual(before);
    at(exit);
    const said = await value<Record<string, unknown>>('private.team_tariff_json($1, $2)', [
      old,
      user
    ]);
    const first = Math.round((Date.parse(own) - Date.parse('2026-12-30')) / 86_400_000);
    expect(said).toMatchObject({ planCode: 'solo', daysLeft: first, current: true });
    expect(await value('private.team_tariff_json($1, $2)', [team, user])).toMatchObject({
      onTeam: { stands: true, ownDaysLeft: first }
    });
    expect(await allowed(old)).toBe(true);
    await leave(team);
    await leave(team);
    await value('private.crew_sync_due()');
    expect(await until(old)).toBe(becomes);
    expect(await until(team)).toBeNull();
    expect([await allowed(old), await allowed(team)]).toEqual([true, true]);
    // And once more in and out on one day gives nothing.
    await join(home, team);
    await leave(team);
    expect(await until(old)).toBe(becomes);
  });

  it('is given back when the head’s plan is over, and stands again with it', async () => {
    const { team: home } = await headWith({ until: '2027-01-30' });
    const { old, team } = await moved({ until: '2027-01-05' });
    await join(home, team);
    at('2027-02-20');
    expect(await value('private.crew_sync_due()')).toBe(1);
    expect(await until(old)).toBe('2027-02-09');
    await db.root("update public.space_tariffs set ends_on = '2027-04-30' where team_id = $1", [
      home
    ]);
    expect(await held(team)).toBe(true);
    at('2027-02-25');
    await leave(team);
    expect(await until(old)).toBe('2027-02-14');
  });

  it('stands for one of two new spaces only', async () => {
    const { team: home } = await headWith();
    const { old, teams } = await moved({ until: '2027-01-05', extra: 2 }, 2);
    await join(home, teams[1]!);
    await join(home, teams[0]!);
    expect((await limits(teams[1]!)).seats).toBe(3);
    expect((await limits(teams[0]!)).seats).toBe(1);
    at('2027-01-20');
    await leave(teams[0]!);
    expect(await until(old)).toBe('2027-01-05');
    await leave(teams[1]!);
    expect(await until(old)).toBe('2027-01-26');
  });

  it('is not sold a second time, warned of, or lost with the old space', async () => {
    const { team: home } = await headWith();
    const { user, old, team } = await moved({ until: '2027-01-02' });
    const [before] = await plans(user);
    await join(home, team);
    await put(user);
    const quote = parseBillingQuote(
      await asPerson(
        user,
        `public.billing_quote($1, 'plan', 'solo', null, null, null, 'month', null)`,
        [old]
      )
    );
    expect(quote).toMatchObject({ ok: false });
    at('2027-01-20');
    await db.root('select private.queue_tariff_notices(now())');
    expect(
      await count(
        `public.space_tariff_notices as n where n.tariff_id = $1 and n.kind in ('grace', 'blocked')`,
        [before!.id]
      )
    ).toBe(0);
    // The old space is deleted: the plan goes where the work is, and stands on.
    expect(await drop(user, old)).toBeUndefined();
    expect(await plans(user)).toEqual([{ ...before, team_id: team }]);
    at('2027-01-25');
    await leave(team);
    expect(await until(team)).toBe('2027-01-28');
  });

  it('gives way to a plan of the new space itself', async () => {
    const { team: home } = await headWith();
    const { user, old, team } = await moved({ until: '2027-01-05' });
    await join(home, team);
    at('2027-01-10');
    await plan(team, user, { until: '2027-02-10' });
    at('2027-01-20');
    await leave(team);
    // Eleven days stood for the first, ten for the second.
    expect([await until(old), await until(team)]).toEqual(['2027-01-16', '2027-02-20']);
  });

  it('stands on in the new space when the plan itself is moved there', async () => {
    const { team: home } = await headWith();
    const { old, team } = await moved({ until: '2027-01-05' });
    await join(home, team);
    at('2027-01-10');
    await db.root('update public.space_tariffs set team_id = $2 where team_id = $1', [old, team]);
    expect([await until(old), await until(team)]).toEqual([null, '2027-01-05']);
    expect(await value('private.crew_plan_of($1)', [old])).toBeNull();
    expect(await value('private.crew_plan_of($1)', [team])).toBe(team);
    at('2027-01-20');
    await leave(team);
    expect(await until(team)).toBe('2027-01-26');
  });

  it('takes money that was on its way, and gives back only what that money brought', async () => {
    const { team: home } = await headWith();
    const { user, old, team } = await moved({ until: '2027-01-05' });
    await put(user);
    await pay(user, { team: old, plan: 'solo' });
    const first = await until(old);
    const more = await create(user, { team: old, plan: 'solo' });
    expect(more).toMatchObject({ ok: true });
    await join(home, team);
    expect(await create(user, { team: old, plan: 'solo' })).toMatchObject({
      ok: false,
      code: 'SPACE_ON_TEAM'
    });
    at('2027-01-10');
    expect(await event('paid', more.invoice!.id, more.invoice!.dueCents)).toBe('paid');
    at('2027-01-20');
    await leave(team);
    const days = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 86_400_000;
    const [bought] = await db.root<{ n: number }>(
      'select period_to - period_from as n from private.billing_invoices where id = $1',
      [more.invoice!.id]
    );
    expect(days(first, await until(old))).toBe(21 + bought!.n);
    expect(await until(team)).toBeNull();
    expect(await event('refunded', more.invoice!.id, more.invoice!.dueCents)).toBe('refunded');
    expect(days(first, await until(old))).toBe(21);
  });

  it('takes the days of a code on top of those that stood', async () => {
    const { team: home } = await headWith();
    const { user, old, team } = await moved({ until: '2027-01-05' });
    await db.root(
      `insert into public.promo_codes (code, plan_code, days, max_redemptions) values ('OLDDRIVE', 'solo', 14, 5)`
    );
    await join(home, team);
    at('2027-01-10');
    expect(await asPerson(user, 'public.redeem_promo_code($1)', ['OLDDRIVE'])).toMatchObject({
      ok: true,
      teamId: old,
      endsOn: '2027-01-30'
    });
    at('2027-01-20');
    await leave(team);
    expect(await until(old)).toBe('2027-02-09');
  });

  it('is what it was when its owner’s own trial ends meanwhile', async () => {
    const { team: home } = await headWith();
    const { user, old, team } = await moved({ until: '2027-01-08' });
    await put(user);
    await pay(user, { team: old, plan: 'solo' });
    at('2027-01-04');
    await join(home, team);
    at('2027-01-20');
    await put(user, false);
    expect(await until(old)).toBe('2027-01-29');
    expect(await held(team)).toBe(true);
    at('2027-01-25');
    await leave(team);
    expect(await until(old)).toBe('2027-02-03');
  });

  it('is warned of by no letter in its last days', async () => {
    const { team: home } = await headWith();
    const { user, team } = await moved({ until: '2027-01-02' });
    const [own] = await plans(user);
    await join(home, team);
    for (const day of ['2026-12-30', '2027-01-01', '2027-01-04', '2027-01-08']) {
      at(day);
      await db.root('select private.queue_tariff_notices(now())');
    }
    expect(await count('public.space_tariff_notices where tariff_id = $1', [own!.id])).toBe(0);
  });

  it('stands no more for its first owner once it is another person’s', async () => {
    const { team: home } = await headWith();
    const { old, team } = await moved({ until: '2027-01-05', extra: 1 });
    const heir = await person();
    await db.root(
      `insert into public.team_members (team_id, user_id, base_role) values ($1, $2, 'editor')`,
      [old, heir]
    );
    await join(home, team);
    at('2027-01-10');
    await asPerson(
      await staff(),
      `public.admin_reassign_space_tariff((select id from public.space_tariffs where team_id = $1), $2, true)`,
      [old, heir]
    );
    // The days it stood until now went with it, and no more of them.
    expect(await until(old)).toBe('2027-01-16');
    expect(await held(team)).toBe(true);
    at('2027-01-20');
    await leave(team);
    expect(await until(old)).toBe('2027-01-16');
  });

  it('goes by when the owner says so, and closes the old space only', async () => {
    const { team: home } = await headWith();
    const { old, team } = await moved({ until: '2027-01-05' });
    await db.root('update private.billing_settings set crew_days_stand = false');
    try {
      await join(home, team);
      at('2027-01-20');
      expect([await allowed(old), await allowed(team)]).toEqual([false, true]);
      await leave(team);
      expect(await until(old)).toBe('2027-01-05');
    } finally {
      await db.root('update private.billing_settings set crew_days_stand = true');
    }
  });

  it('comes back to the old space when the new one is deleted', async () => {
    const { team: home } = await headWith();
    const { user, old, team } = await moved({ until: '2027-01-05' });
    await join(home, team);
    at('2027-01-20');
    expect(await drop(user, team)).toBeUndefined();
    expect(await until(old)).toBe('2027-01-26');
    expect(await count('private.crew_shares where plan_id = $1', [old])).toBe(0);
  });
});

describe('a share', () => {
  it('begins with what the space had and leaves the rest to the head', async () => {
    const { user, team: home } = await headWith({ helpers: 4 });
    const { user: owner, team } = await buyer({ plan: 'solo', until: '2027-02-01', storage: 50 });
    const whole = await limits(home);
    const had = await limits(team);
    expect(whole).toMatchObject({ seats: 20, buyers: 16 });
    await join(home, team);
    expect(await limits(team)).toEqual({ ...had, buyers: null });
    expect(await limits(home)).toEqual({ gb: whole.gb - had.gb, seats: 19, buyers: 15 });
    const mine = await asPerson<Record<string, unknown>>(owner, 'public.get_my_space_access()');
    const told = (mine.teams as { teamId: string; tariff: Record<string, unknown> }[])[0]!.tariff;
    expect(told).toMatchObject({
      state: 'active',
      planCode: 'lead',
      seatsTotal: 1,
      endsOn: null,
      daysLeft: null,
      current: true,
      onTeam: { home: 'Trial', stands: true, ownDaysLeft: 33 }
    });
    expect(mine.banner).toBeNull();
    // The bigger of the two plans, not both. An account without a date counts as one of the old ones.
    await db.root("update auth.users set created_at = now() + interval '1 day' where id = $1", [
      owner
    ]);
    expect(await value('private.ai_daily_grant($1)', [owner])).toBe(60);
    const own = await db.root<{ state: string }>(
      `select s.state from public.space_tariffs as t cross join lateral private.space_tariff_row_state(t, now()) as s where t.team_id = $1`,
      [team]
    );
    expect(own[0]!.state).toBe('active');
    // The head's own numbers.
    const seen = await asPerson<Record<string, unknown>>(user, 'public.crew_shares($1)', [home]);
    expect(seen).toMatchObject({
      role: 'head',
      held: true,
      until: '2027-06-30',
      pool: { gb: whole.gb, buyers: 16, helpers: 4 },
      free: { gb: whole.gb - had.gb, buyers: 14, helpers: 4 }
    });
    expect(await asPerson(owner, 'public.crew_shares($1)', [team])).toEqual({
      role: 'joined',
      gb: had.gb,
      buyers: 1,
      helpers: 0
    });
    expect(await refusal(asPerson(owner, 'public.crew_shares($1)', [home]))).toContain(
      'PERMISSION_DENIED'
    );
  });

  it('is never less than what is used, and a space that does not fit is refused', async () => {
    const { user, team: home } = await headWith({ extra: 3 });
    const free = (await limits(home)).gb;
    const big = await buyer();
    await fill(big.team, free + 1);
    expect(await refusal(join(home, big.team))).toContain('CREW_NO_ROOM');
    const many = await buyer({ until: '2027-02-01' });
    await hire(many.team, 4);
    expect(await refusal(join(home, many.team))).toContain('CREW_NO_SEATS');
    expect(
      await asPerson(await staff(), 'public.admin_crew_needs($1, $2)', [
        home,
        [big.team, many.team]
      ])
    ).toMatchObject({ gb: free + 1 + 30, buyers: 7, helpers: 0, pool: { gb: free, buyers: 5 } });
    expect(
      await refusal(asPerson(user, 'public.admin_crew_needs($1, $2)', [home, [big.team]]))
    ).not.toBe('no error');
    const small = await buyer({ until: '2027-02-01' });
    await hire(small.team, 3);
    await join(home, small.team);
    expect(await limits(small.team)).toMatchObject({ seats: 4 });
    expect(await limits(home)).toMatchObject({ seats: 1 });
  });

  it('is moved by the head only, not below what is used and not above what is free', async () => {
    const { user, team: home } = await headWith({ extra: 8, helpers: 2 });
    const { user: owner, team } = await buyer({ until: '2027-02-01' });
    await fill(team, 12);
    await hire(team, 1, 'helper');
    await join(home, team);
    expect(await limits(team)).toMatchObject({ seats: 2 });
    const whole = await value<number>('private.space_own_capacity_bytes($1)', [home]);
    await set(user, home, team, 40, 1, 1);
    expect(await limits(team)).toEqual({ gb: 40, seats: 2, buyers: 1 });
    expect((await limits(home)).gb).toBe(whole / GB - 40);
    expect(await refusal(set(user, home, team, 11, 1, 1))).toContain('CREW_SHARE_IN_USE');
    expect(await refusal(set(user, home, team, 40, 1, 0))).toContain('CREW_SHARE_IN_USE');
    expect(await refusal(set(user, home, team, whole / GB + 1, 1, 1))).toContain('CREW_NO_ROOM');
    expect(await refusal(set(user, home, team, 40, 8, 1))).toContain('CREW_NO_SEATS');
    expect(await refusal(set(user, home, team, 40, 1, 3))).toContain('CREW_NO_SEATS');
    expect(await refusal(set(user, home, team, -1, 1, 1))).toContain('INVALID_INPUT');
    expect(await refusal(set(owner, home, team, 41, 1, 1))).toContain('PERMISSION_DENIED');
    await set(user, home, team, whole / GB, 7, 2);
    expect(await limits(home)).toEqual({ gb: 0, seats: 1, buyers: 1 });
  });

  it('opens a space whose own plan was over or never was, only for as long as the team', async () => {
    const { team: home } = await headWith();
    const { user, team } = await buyer();
    expect(await allowed(team)).toBe(false);
    await join(home, team);
    expect(await allowed(team)).toBe(true);
    expect(await value('private.commercial_drive_allowed($1, $2)', [team, user])).toBe(true);
    expect(await value('private.space_on_team($1)', [team])).toBe(true);
    await leave(team);
    expect(await allowed(team)).toBe(false);
  });

  it('sends no letter about a plan that stands', async () => {
    const { team: home } = await headWith();
    const { team } = await buyer({ until: '2027-01-02' });
    await join(home, team);
    for (const day of ['2026-12-30', '2027-01-01', '2027-01-04', '2027-01-08']) {
      at(day);
      await db.root('select private.queue_tariff_notices(now())');
    }
    expect(
      await count(
        'public.space_tariff_notices as n join public.space_tariffs as t on t.id = n.tariff_id where t.team_id = $1',
        [team]
      )
    ).toBe(0);
  });

  it('goes with the space that is deleted, and all of them with the head’s', async () => {
    const { user, team: home } = await headWith();
    const one = await buyer({ until: '2027-02-01' });
    const two = await buyer({ until: '2027-02-01' });
    await join(home, one.team);
    await join(home, two.team);
    at('2027-01-09');
    await asPerson(one.user, 'public.delete_space($1)', [one.team]);
    expect(
      await value(
        '(select ends_on::text from public.space_tariffs where owner_id = $1 and team_id is null)',
        [one.user]
      )
    ).toBe('2027-02-11');
    await asPerson(user, 'public.delete_space($1)', [home]);
    expect(await until(two.team)).toBe('2027-02-11');
    expect(await count('private.crew_shares where home_id = $1', [home])).toBe(0);
  });
});

describe('the head’s plan', () => {
  it('that was given by hand is shared with nobody until one is bought on the trial', async () => {
    const user = await person();
    const home = await space(user);
    await put(user);
    await plan(home, user, { plan: 'lead', until: '2027-01-08', extra: 1 });
    const { team } = await buyer({ until: '2027-01-05' });
    await join(home, team);
    expect(await value('private.crew_sync_due()')).toBe(0);
    expect(await held(team)).toBe(false);
    at('2027-01-03');
    const invoice = await pay(user, { team: home, buyers: 6 });
    expect(await held(team)).toBe(true);
    // The «money» back: both are on their own plans, each with the days it had left on the 3rd.
    at('2027-01-13');
    expect(await event('refunded', invoice)).toBe('refunded');
    expect(await held(team)).toBe(false);
    expect(await until(team)).toBe('2027-01-15');
    expect(await until(home)).toBe('2027-01-18');
    expect(await value('private.crew_sync_due()')).toBe(0);
  });

  it('is bought for everybody in the team', async () => {
    const user = await person();
    const home = await space(user);
    await put(user);
    await plan(home, user, { plan: 'lead', until: '2027-01-02' });
    const { user: owner, team } = await buyer({ until: '2027-02-01' });
    await db.root('update public.space_tariffs set revoked_at = now() where team_id = $1', [home]);
    await db.root('insert into public.admin_users (user_id) values ($1)', [user]);
    await join(home, team);
    expect(await held(team)).toBe(false);
    await hire(team, 4);
    expect(await create(user, { team: home, buyers: 4 })).toMatchObject({ code: 'SEATS_IN_USE' });
    // An administrator's space has places to count from the moment of the purchase, not before.
    await pay(user, { team: home, buyers: 6 });
    expect(await held(team)).toBe(true);
    expect(await limits(team)).toMatchObject({ seats: 5 });
    expect(await limits(home)).toMatchObject({ seats: 1 });
    expect(await create(owner, { team, plan: 'solo' })).toMatchObject({ ok: false });
    await put(owner);
    expect(await create(owner, { team, plan: 'solo' })).toMatchObject({ code: 'SPACE_ON_TEAM' });
    expect(await refusal(asPerson(user, 'public.billing_trial_rewind(1)'))).toContain(
      'CREW_NOT_ALONE'
    );
    await leave(team);
    expect(await refusal(asPerson(user, 'public.billing_trial_rewind(1)'))).toBe('no error');
  });

  it('that becomes smaller takes from the shares only what is not used', async () => {
    const { user, team: home } = await headWith({ extra: 18 });
    const { team } = await buyer({ until: '2027-02-01' });
    await hire(team, 2);
    await fill(team, 25);
    await join(home, team);
    await set(user, home, team, 500, 12);
    await db.root('update public.space_tariffs set extra_seats = 3 where team_id = $1', [home]);
    expect(await limits(team)).toEqual({ gb: 150, seats: 4, buyers: null });
    await db.root('update public.space_tariffs set extra_seats = 1 where team_id = $1', [home]);
    expect(await limits(team)).toMatchObject({ seats: 3 });
    expect(await limits(home)).toMatchObject({ seats: 0 });
    expect(await allowed(home)).toBe(true);
  });

  it('that gives way to a smaller one of another kind lets everybody go by its last day', async () => {
    const { team: home } = await headWith({ until: '2027-03-30', extra: 0 });
    const { team } = await buyer({ until: '2027-01-05' });
    await join(home, team);
    await db.root(
      `insert into private.billing_scheduled (tariff_id, plan_code, extra_seats, helper_seats, storage_gb, current_ends_on)
       select id, 'solo', 0, 0, 0, '2027-01-19' from public.space_tariffs where team_id = $1`,
      [home]
    );
    at('2027-01-19');
    expect(await value('private.billing_switch()')).toBe(0);
    at('2027-01-25');
    expect(await value('private.billing_switch()')).toBe(1);
    expect(await held(team)).toBe(false);
    expect(await until(team)).toBe('2027-01-26');
  });

  it('is not switched for a space whose days stand, but after it', async () => {
    const { team: home } = await headWith();
    const { team } = await buyer({ until: '2027-02-28' });
    await db.root(
      `insert into private.billing_scheduled (tariff_id, plan_code, extra_seats, helper_seats, storage_gb, current_ends_on)
       select id, 'start', 0, 0, 0, '2027-01-05' from public.space_tariffs where team_id = $1`,
      [team]
    );
    await join(home, team);
    at('2027-01-20');
    expect(await value('private.billing_switch()')).toBe(0);
    await leave(team);
    expect(
      await value(
        '(select s.current_ends_on::text from private.billing_scheduled as s join public.space_tariffs as t on t.id = s.tariff_id where t.team_id = $1)',
        [team]
      )
    ).toBe('2027-01-26');
    at('2027-01-27');
    expect(await value('private.billing_switch()')).toBe(1);
    expect(
      await value('(select plan_code from public.space_tariffs where team_id = $1)', [team])
    ).toBe('start');
  });

  it('ends with the trial: all of 25 spaces are as they were', async () => {
    const user = await person(true);
    const home = await space(user);
    await put(user);
    const spaces: { user: string; team: string; until: string }[] = [];
    for (let i = 0; i < 25; i += 1) {
      const day = `2027-01-${String(2 + i).padStart(2, '0')}`;
      const made = await buyer({ until: day, extra: 0 });
      await hire(made.team, 1);
      await fill(made.team, 3 + i);
      spaces.push({ ...made, until: day });
    }
    await pay(user, { team: home, buyers: 60 });
    const [asked] = [spaces.map(one => one.team)];
    const verdicts = await db.asUser<{ verdict: string }>(
      await staff(),
      'select * from public.admin_crew_add_spaces($1, $2, false)',
      [home, asked]
    );
    expect(new Set(verdicts.map(v => v.verdict))).toEqual(new Set(['already']));
    for (const one of spaces) expect(await limits(one.team)).toMatchObject({ gb: 30, seats: 2 });
    expect(await limits(home)).toMatchObject({ seats: 10 });
    at('2027-01-12');
    await db.root('select private.apply_tariff_pauses(null)');
    for (const one of spaces) expect(await allowed(one.team)).toBe(true);
    await turn(false);
    for (const one of spaces) {
      const [plan] = await db.root<{ stood: number }>(
        `select ends_on - $2::date as stood from public.space_tariffs where team_id = $1`,
        [one.team, one.until]
      );
      expect(plan!.stood).toBe(13);
      expect(await allowed(one.team)).toBe(true);
    }
    // The administrator's space has no limits again, and is open.
    expect(await limits(home)).toMatchObject({ seats: null });
    expect(await allowed(home)).toBe(true);
    await turn(true);
  }, 60_000);

  it('bought by a person whose own space is on a team is not counted twice', async () => {
    const { team: home } = await headWith();
    const user = await person();
    const team = await space(user);
    await plan(team, user, { until: '2027-01-08' });
    await put(user);
    await pay(user, { team });
    at('2027-01-04');
    await join(home, team);
    at('2027-01-20');
    await put(user, false);
    expect(await until(team)).toBe('2027-01-29');
    at('2027-01-25');
    await leave(team);
    expect(await until(team)).toBe('2027-02-03');
  });
});

describe('money that was on its way when the space joined', () => {
  it('adds its days to the days that stood', async () => {
    const { team: home } = await headWith();
    const user = await person();
    const team = await space(user);
    await put(user);
    await pay(user, { team, plan: 'solo' });
    const first = await until(team);
    const more = await create(user, { team, plan: 'solo' });
    expect(more).toMatchObject({ ok: true });
    await join(home, team);
    at('2027-01-10');
    expect(await event('paid', more.invoice!.id, more.invoice!.dueCents)).toBe('paid');
    at('2027-01-20');
    await leave(team);
    const days = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 86_400_000;
    const [bought] = await db.root<{ n: number }>(
      'select period_to - period_from as n from private.billing_invoices where id = $1',
      [more.invoice!.id]
    );
    expect(days(first, await until(team))).toBe(21 + bought!.n);
    // And going back takes away exactly what it brought.
    expect(await event('refunded', more.invoice!.id, more.invoice!.dueCents)).toBe('refunded');
    expect(days(first, await until(team))).toBe(21);
  });
});

it('keeps its rows away from everybody and does not stop the search for files of finished tasks', async () => {
  expect(await value('private.task_cleanup_coverage_verified()')).toBe(true);
  expect(await count('private.task_cleanup_inventory() as i where not i.fenced')).toBe(0);
  // `asUser` keeps the role of the tests, so the rights themselves are asked.
  for (const role of ['anon', 'authenticated', 'service_role']) {
    expect(
      await value(
        "has_table_privilege($1, 'private.crew_shares', 'select, insert, update, delete')",
        [role]
      )
    ).toBe(false);
    const open = await db.root<{ name: string }>(
      `select p.proname as name from pg_proc as p join pg_namespace as n on n.oid = p.pronamespace
        where n.nspname in ('private', 'public') and has_function_privilege($1, p.oid, 'execute')
          and p.proname in ('crew_sync', 'crew_sync_due', 'crew_let_go', 'crew_rest', 'crew_lock_space', 'crew_lead',
            'crew_brings', 'crew_pool', 'crew_free', 'crew_needs', 'crew_held', 'crew_stands', 'crew_stood', 'crew_open', 'crew_plan_of', 'crew_plan_follows', 'space_own_capacity_bytes',
            'team_own_seat_limit', 'team_own_buyer_limit', 'admin_crew_needs', 'crew_shares', 'crew_share_set')
        order by 1`,
      [role]
    );
    expect(open.map(fn => fn.name)).toEqual(
      role === 'authenticated' ? ['admin_crew_needs', 'crew_share_set', 'crew_shares'] : []
    );
  }
});

/**
 * These parsers are the ones of the site of 1.8.8 (80e34af23), and the site of 1.8.5 (d4ceb62db) has the
 * same without `paid`, `switched` and `current`. New keys are left out by all of them.
 */
describe('what the sites that are out read', () => {
  it('of a space on a team whose own plan would be over: open, on «Team», with no dates', async () => {
    const h = await headWith();
    const j = await buyer({ until: '2027-01-02' });
    const tariff = { state: 'active', planCode: 'lead' };
    for (const day of ['2027-01-01', '2027-01-04', '2027-01-20']) {
      at('2026-12-30');
      await join(h.team, j.team);
      at(day);
      const access = parseSpaceAccess(await asPerson(j.user, 'public.get_my_space_access()'));
      expect(access).toMatchObject({ mode: 'workspace', banner: null, toast: null });
      expect(access!.teams).toHaveLength(1);
      expect(access!.teams[0]).toMatchObject({
        accessState: 'allowed',
        tariff: { ...tariff, endsOn: null, graceUntil: null, daysLeft: null, isOwner: true }
      });
      expect(
        parseTeamTariff(await asPerson(j.user, 'public.get_team_tariff($1)', [j.team]))
      ).toMatchObject({ ...tariff, endsOn: null, seatsUsed: 1, current: true });
      const rows = parseAdminTariffRows(
        await asPerson(await staff(), 'public.admin_list_space_tariffs()')
      );
      // The administrator sees the day of the space's own plan.
      expect(rows?.find(row => row.teamId === j.team)).toMatchObject({ endsOn: '2027-01-02' });
    }
    at('2027-01-20');
    await leave(j.team);
    const events = parseAdminTariffEvents(
      await asPerson(
        await staff(),
        'public.admin_list_space_tariff_events((select id from public.space_tariffs where team_id = $1))',
        [j.team]
      )
    );
    expect(events?.some(event => event.kind === 'switched')).toBe(true);
  });

  it('of paying: closed for everybody, open for the one on the trial, refused for a space on a team', async () => {
    const h = await headWith();
    const j = await buyer({ until: '2027-01-05' });
    const open = (who: string) => asPerson(who, 'public.billing_open()');
    const overview = async (who: string) =>
      parseBillingOverview(await asPerson(who, 'public.billing_overview()'));
    expect(parseBillingOpen(await open(j.user))).toBeNull();
    expect(await overview(j.user)).toEqual({ enabled: false });
    expect(parseBillingOpen(await open(h.user))).not.toBeNull();
    expect(await overview(h.user)).toMatchObject({ enabled: true, bonusCents: 0 });

    await join(h.team, j.team);
    await put(j.user);
    expect(await overview(j.user)).toMatchObject({ enabled: true });
    const quote = parseBillingQuote(
      await asPerson(
        j.user,
        `public.billing_quote($1, 'plan', 'solo', null, null, null, 'month', null)`,
        [j.team]
      )
    );
    expect(quote).toMatchObject({ ok: false });
  });
});

describe('what the analytics reads (20270423130000)', () => {
  const name = '20270423130000_team_trial_analytics.sql';
  const crew = (team: string) =>
    value<Record<string, unknown>>(
      '(select crew from public.analytics_crew_spaces where team_id = $1)',
      [team]
    );

  it('tells whose plan a space lives on, by ids and numbers', async () => {
    const { user, team: home } = await headWith({ until: '2027-01-30', helpers: 1 });
    const { team } = await buyer({ until: '2027-01-05' });
    await fill(team, 3);
    await join(home, team);
    await set(user, home, team, 40, 2, 1);
    const old = await db.root<Record<string, unknown>>(
      'select * from public.analytics_billing_invoices order by id limit 1'
    );
    await db.db.exec(`begin; ${readFileSync(`supabase/migrations/${name}`, 'utf8')} commit;`);
    const [invoice] = await db.root<Record<string, unknown>>(
      'select * from public.analytics_billing_invoices order by id limit 1'
    );
    expect(invoice).toMatchObject({ ...old[0], trial: true });

    expect(await crew(team)).toMatchObject({
      home_id: home,
      head: false,
      plan_held: true,
      plan_until: '2027-01-30',
      held_from: '2026-12-30',
      share: { gb: 40, buyers: 2, helpers: 1 },
      uses: { gb: 3, buyers: 1, people: 1 },
      days_stand: true,
      own: { space_id: team, plan: 'solo', ends_on: '2027-01-05', revoked: false }
    });
    expect(await crew(home)).toMatchObject({
      head: true,
      held_from: null,
      share: null,
      spaces: [{ team_id: team, gb: 40, buyers: 2, helpers: 1 }]
    });
    // After the head's plan the same view says who is on their own, and nobody but the reader asks it.
    at('2027-02-10');
    await db.root('select private.crew_sync_due()');
    expect(await crew(team)).toMatchObject({ plan_held: false, share: null, held_from: null });
    for (const role of ['anon', 'authenticated', 'service_role'])
      expect(
        await value(`has_table_privilege('${role}', 'public.analytics_crew_spaces', 'select')
          or has_function_privilege('${role}', 'private.crew_diagnosis(uuid)', 'execute')`)
      ).toBe(false);
    await db.db.exec(readFileSync(`supabase/rollback/${name}`, 'utf8'));
  });
});

describe('the way back', () => {
  it('returns every space to its own plan and leaves the database as it was', async () => {
    const { team: home } = await headWith();
    const { team } = await buyer({ until: '2027-01-05' });
    await join(home, team);
    at('2027-01-20');
    await db.db.exec(readFileSync('supabase/rollback/20270423110000_team_shares.sql', 'utf8'));
    expect(await until(team)).toBe('2027-01-26');
    const left = changes(before, await snapshotDatabase(db));
    // The rows are this file's own; the view keeps the mark of the trial, as the invoice does.
    expect(
      left.filter(
        line =>
          !/^\+ (tariffs|members|events|payments): /.test(line) &&
          !/^. (views|columns): analytics_billing_invoices/.test(line)
      )
    ).toEqual([]);
    await applyMigrationsAfter(db, BEFORE, NEXT);
  });
});
