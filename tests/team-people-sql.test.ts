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

/**
 * 104 — a «Team» plan is people and gigabytes, and one of them does not end (20270430100000). A person is
 * one place with one space; who works in that space is no part of the plan.
 */

const BEFORE = '20270430099999';
const NAME = '20270430100000_team_people.sql';
const PLACES = '20270430110000_team_people_places.sql';
const NEXT = '20270430110001';
const GB = 1_000_000_000;

let db: TeamTestDb;
let before: Snapshot;
const { person, space, refusal, count, value, asPerson, put, turn } = trialWorld(() => db, 9000);

const at = (day: string) => startClockAt(`${day}T10:00:00Z`);
const plan = (team: string, owner: string, until: string, extra = 0, code = 'solo') =>
  db.root(
    `insert into public.space_tariffs (owner_email, owner_id, team_id, plan_code, ends_on, source, claimed_at, bound_at, extra_seats)
     select u.email, u.id, $1, $3, $4::date, 'manual', now(), now(), $5 from auth.users as u where u.id = $2`,
    [team, owner, code, until, extra]
  );
const begin = (home: string, people = 5, gb = people * 30) =>
  db.root('select private.crew_standing_begin($1, $2, $3)', [home, people, gb]);
/** The head of a plan that stays: an ordinary person, not one of Soty. */
async function headWith(people = 5, gb = people * 30) {
  const user = await person();
  const home = await space(user);
  await begin(home, people, gb);
  return { user, home };
}
const join = (home: string, team: string) =>
  db.root('select private.crew_put($1, $2, null)', [home, team]);
async function member(home: string, until?: string, extra = 0) {
  const user = await person();
  const team = await space(user);
  if (until) await plan(team, user, until, extra);
  await join(home, team);
  return { user, team };
}
const fill = (team: string, gb: number) =>
  db.root(
    `insert into public.space_storage_usage (team_id, category, bytes, objects) values ($1, 'materials', $2, 1)
     on conflict (team_id, category) do update set bytes = excluded.bytes`,
    [team, gb * GB]
  );
const hire = async (team: string, n: number) => {
  const all: string[] = [];
  for (let i = 0; i < n; i += 1) {
    const user = await person();
    all.push(user);
    await db.root(
      `insert into public.team_members (team_id, user_id, base_role, joined_at)
       values ($1, $2, 'editor', now() + $3 * interval '1 minute')`,
      [team, user, i]
    );
  }
  return all;
};
const emailOf = (user: string) =>
  value<string>('(select email::text from auth.users where id = $1)', [user]);
const nameOf = (user: string) => value<string>('private.person_label($1)', [user]);
const cells = (user: string) => value<number>('private.ai_daily_grant($1)', [user]);
const seats = (team: string) => value<number | null>('private.team_seat_limit($1)', [team]);
const room = async (team: string) =>
  (await value<number>('private.space_capacity_bytes($1)', [team])) / GB;
const allowed = (team: string) => value<boolean>('private.team_workspace_allowed($1)', [team]);
const until = (team: string) =>
  value<string>(
    '(select ends_on::text from public.space_tariffs where team_id = $1 and revoked_at is null)',
    [team]
  );

interface Place {
  id: string;
  state: 'head' | 'in' | 'waits';
  space?: string;
  person?: string;
  email?: string;
  gb: number | null;
  usedGb: number | null;
  members: number | null;
  people?: number;
}
interface People {
  role: string;
  held: boolean;
  stays: boolean;
  until: string | null;
  pool: { gb: number; people: number } | null;
  free: { gb: number; people: number } | null;
  places: Place[];
  back?: { bytes: number; days: number | null };
  gb?: number;
}
const people = (user: string, team: string) =>
  asPerson<People>(user, 'public.crew_people($1)', [team]);
const add = (user: string, home: string, email: string, gb = 30) =>
  asPerson<string>(user, 'public.crew_place_add($1, $2, $3)', [home, email, gb]);
const set = (
  user: string,
  home: string,
  place: string,
  to: { gb?: number; members?: number; email?: string }
) =>
  asPerson<People>(user, 'public.crew_place_set($1, $2, $3, $4, $5)', [
    home,
    place,
    to.gb ?? null,
    to.members ?? null,
    to.email ?? null
  ]);
const buy = (
  user: string,
  home: string,
  n: number,
  gb: number,
  place: string | null = null,
  give: number | null = null
) => asPerson<People>(user, 'public.crew_buy($1, $2, $3, $4, $5)', [home, n, gb, place, give]);
const accept = (user: string, ask: string, team: string | null = null) =>
  asPerson<{ state: string; team: string }>(user, 'public.crew_accept($1, $2)', [ask, team]);

beforeAll(async () => {
  at('2027-01-05');
  db = await createTeamTestDb({ throughMigration: BEFORE });
  await db.db.exec(WORKING_STUBS);
  before = await snapshotDatabase(db);
  await applyMigrationsAfter(db, BEFORE, NEXT);
}, 300_000);
afterAll(async () => {
  restoreClock();
  await db.close();
});
beforeEach(() => at('2027-01-05'));

describe('a plan that stays', () => {
  it('holds past every date, without the trial and with payments closed', async () => {
    const { user, home } = await headWith(5);
    const one = await member(home, '2027-01-20');
    for (const day of ['2027-01-24', '2027-02-10', '2029-05-01']) {
      at(day);
      await db.root('select private.crew_sync_due()');
      expect(await allowed(one.team), day).toBe(true);
      expect(await value('private.crew_held($1)', [one.team]), day).toBe(true);
      expect((await people(user, home)).held, day).toBe(true);
    }
    expect(await value('private.billing_is_open()')).toBe(false);
  });

  it('is not shortened, taken away, moved, or given less than is given out', async () => {
    const { user, home } = await headWith(3);
    await member(home, '2027-03-01');
    await member(home, '2027-03-01');
    const edit = (what: string) =>
      refusal(db.root(`update public.space_tariffs set ${what} where team_id = $1`, [home]));
    expect(await edit("ends_on = '2027-02-01'")).toContain('WRONG_STATE');
    expect(await edit('revoked_at = now()')).toContain('WRONG_STATE');
    expect(await edit("plan_code = 'solo'")).toContain('WRONG_STATE');
    expect(await edit('extra_seats = 0')).toContain('CREW_SHARE_IN_USE');
    expect(
      await refusal(db.root("update public.teams set status = 'archived' where id = $1", [home]))
    ).toContain('WRONG_STATE');
    expect(await refusal(put(user))).toContain('WRONG_STATE');
  });

  it('says no last day to its head', async () => {
    const { user, home } = await headWith(2);
    const [state] = await db.root<{ state: string; ends_on: string | null; seats_total: number }>(
      'select state, ends_on, seats_total from private.space_tariff_state($1)',
      [home]
    );
    expect(state).toEqual({ state: 'active', ends_on: null, seats_total: 50 });
    expect((await people(user, home)).until).toBeNull();
  });

  it('gives everyone the days that stood when it ends, whatever the switch says', async () => {
    await db.root('update private.billing_settings set crew_days_stand = false');
    const { home } = await headWith(5);
    const one = await member(home, '2027-01-20');
    at('2027-03-06');
    await db.root('select private.crew_standing_end($1)', [home]);
    expect(await until(one.team)).toBe('2027-03-21');
    expect(await allowed(one.team)).toBe(true);
    expect(await count('private.crew_spaces where home_id = $1', [home])).toBe(0);
    expect(await count('private.crew_shares where home_id = $1', [home])).toBe(0);
    expect(await until(home)).toBeNull();
    await db.root('update private.billing_settings set crew_days_stand = true');
  });

  it('keeps an old Google Drive space of the person on the team too', async () => {
    const { home, user: head } = await headWith(5);
    const user = await person();
    const old = await space(user);
    await db.root('set session_replication_role = replica');
    await db.root("update public.teams set storage_backend = 'drive' where id = $1", [old]);
    await db.root('set session_replication_role = origin');
    await plan(old, user, '2027-01-07');
    await db.root(
      'insert into public.storage_r2_pilots (user_id, max_space_bytes, max_spaces) values ($1, 25000000000, 5)',
      [user]
    );
    const fresh = await space(user);
    await db.root("update public.teams set storage_pilot = true, name = 'New' where id = $1", [
      fresh
    ]);
    await join(home, fresh);
    at('2027-04-01');
    await db.root('select private.crew_sync_due()');
    expect(await allowed(old)).toBe(true);
    expect(await value('private.crew_plan_live($1, now())', [old])).toBe(true);
    expect(await value('private.crew_plan($1)', [fresh])).toBe(old);
    // Two days were left and two there will be: nothing of it ends, and it says what it waits for.
    const tariff = (team: string) =>
      value<Record<string, unknown>>('private.team_tariff_json($1, $2)', [team, user]);
    expect(await tariff(old)).toMatchObject({ state: 'active', waitsFor: 'New', onTeam: null });
    expect(await tariff(fresh)).toMatchObject({
      waitsFor: null,
      onTeam: { head: await nameOf(head), stands: true, ownDaysLeft: 2 }
    });
  });
});

describe('places', () => {
  it('are one for a person: who works in the space takes none', async () => {
    const { user, home } = await headWith(3);
    const one = await member(home, '2027-03-01');
    await hire(one.team, 12);
    const now = await people(user, home);
    expect(now.pool).toEqual({ gb: 90, people: 3 });
    expect(now.free!.people).toBe(1);
    expect(now.places.map(p => [p.state, p.members])).toEqual([
      ['head', 50],
      ['in', 50]
    ]);
    expect(now.places[1]!.people).toBe(13);
    expect(await seats(one.team)).toBe(50);
    expect(await seats(home)).toBe(50);
  });

  it('keep the head within its own room, and leave the rest free', async () => {
    const { user, home } = await headWith(4);
    expect(await room(home)).toBe(30);
    expect((await people(user, home)).free).toEqual({ gb: 90, people: 3 });
    const after = await set(user, home, home, { gb: 100, members: 60 });
    expect(after.free).toEqual({ gb: 20, people: 3 });
    expect(await room(home)).toBe(100);
    expect(await seats(home)).toBe(60);
    expect(await refusal(set(user, home, home, { gb: 121 }))).toContain('CREW_NO_ROOM');
    await fill(home, 50);
    expect(await refusal(set(user, home, home, { gb: 40 }))).toContain('CREW_SHARE_IN_USE');
  });

  it('change by the head alone, within what is free', async () => {
    const { user, home } = await headWith(4);
    const one = await member(home, '2027-03-01');
    const had = (await people(user, home)).places[1]!.gb!;
    expect(await refusal(set(one.user, home, one.team, { gb: 10 }))).toContain('PERMISSION_DENIED');
    const to = await set(user, home, one.team, { gb: had + 10 });
    expect(to.places[1]!.gb).toBe(had + 10);
    expect(await room(one.team)).toBe(had + 10);
    expect(await refusal(set(user, home, one.team, { gb: 1000 }))).toContain('CREW_NO_ROOM');
    await hire(one.team, 3);
    expect(await refusal(set(user, home, one.team, { members: 3 }))).toContain('CREW_SHARE_IN_USE');
    await set(user, home, one.team, { members: 4 });
    expect(await seats(one.team)).toBe(4);
  });

  it('are bought by the final number, so the same press twice adds once', async () => {
    const { user, home } = await headWith(2);
    const one = await member(home, '2027-03-01');
    await set(user, home, one.team, { gb: 30 });
    for (let i = 0; i < 2; i += 1) {
      const after = await buy(user, home, 2, 70, one.team, 40);
      expect(after.pool).toEqual({ gb: 70, people: 2 });
      expect(after.places[1]!.gb).toBe(40);
      expect(after.free).toEqual({ gb: 0, people: 0 });
    }
    expect((await buy(user, home, 3, 100)).free).toEqual({ gb: 30, people: 1 });
    expect(await refusal(buy(user, home, 3, 95))).toContain('INVALID_INPUT');
    expect(await refusal(buy(user, home, 2, 60))).toContain('CREW_SHARE_IN_USE');
    expect(await refusal(buy(one.user, home, 9, 270))).toContain('PERMISSION_DENIED');
  });
});

describe('cells', () => {
  it('are bought whoever works in the space of the head, and sold for as many as are taken', async () => {
    const { user, home } = await headWith(3);
    await hire(home, 6);
    expect((await buy(user, home, 4, 120)).pool).toEqual({ gb: 120, people: 4 });
    // On a plan that is bought by the month too: two places are taken, however many work in the spaces.
    const payer = await person();
    const own = await space(payer);
    await plan(own, payer, '2027-03-01', 2, 'lead');
    await put(payer);
    await db.root(
      `update private.billing_trials as t set tariff_id = p.id, started_on = private.kyiv_today()
         from public.space_tariffs as p where t.user_id = $1 and p.team_id = $2`,
      [payer, own]
    );
    const { team } = await member(own, '2027-03-01');
    await hire(team, 7);
    const fits = (n: number) =>
      value('private.billing_people_fit($1, $2, $2, $3)', [own, n, 'lead']);
    expect([await fits(1), await fits(2)]).toEqual([false, true]);
  });

  it('are for the person of the place, and of the own plan for as many as it was bought for', async () => {
    const { user, home } = await headWith(5);
    const one = await member(home, '2027-01-20', 1);
    const worked = await hire(one.team, 3);
    const guests = await hire(home, 2);
    await db.root(
      "update private.ai_settings set legacy_accounts_before = '2020-01-01', no_plan_daily_grant = 10"
    );
    const none = await cells(await person());
    const full = await cells(one.user);
    expect(full).toBeGreaterThan(none);
    expect(await cells(user)).toBe(full);
    for (const day of ['2027-01-05', '2027-06-01']) {
      at(day);
      expect(await cells(one.user), day).toBe(full);
      expect(await Promise.all(worked.map(cells)), day).toEqual([full, none, none]);
      expect(await Promise.all(guests.map(cells)), day).toEqual([none, none]);
    }
  });
});

describe('an invitation', () => {
  it('holds its place without a last day, and is one for one address', async () => {
    const { user, home } = await headWith(2);
    const ask = await add(user, home, ' New@Example.test ');
    expect(await add(user, home, 'new@example.test')).toBe(ask);
    expect((await people(user, home)).free).toEqual({ gb: 0, people: 0 });
    expect(await refusal(add(user, home, 'two@example.test'))).toContain('CREW_NO_SEATS');
    at('2027-09-01');
    const [, waits] = (await people(user, home)).places;
    expect(waits).toMatchObject({ id: ask, state: 'waits', email: 'new@example.test', gb: 30 });
    await asPerson(user, 'public.crew_take_back($1)', [ask]);
    expect((await people(user, home)).free).toEqual({ gb: 30, people: 1 });
  });

  it('says who leads the team, what it gives, and whether the own days wait', async () => {
    const { user: head, home } = await headWith(3);
    const user = await person();
    await add(head, home, await emailOf(user), 40);
    const asks = () => asPerson<Record<string, unknown>[]>(user, 'public.my_crew_asks()');
    expect(await asks()).toMatchObject([
      { head: await nameOf(head), gb: 40, held: true, stands: true, wants: null }
    ]);
    // Of a head whose plan has ended nothing is promised.
    await db.root('select private.crew_standing_end($1)', [home]);
    expect((await asks()).every(ask => ask.held === false && ask.stands === false)).toBe(true);
  });

  it('tells the page of paying that the plan has no last day, and of no other plan', async () => {
    const { home } = await headWith(4, 130);
    const bought = await space(await person());
    await plan(
      bought,
      await value<string>('(select owner_id from public.teams where id = $1)', [bought]),
      '2027-03-01'
    );
    const told = (team: string) =>
      value<Record<string, unknown>>(
        '(select private.billing_subscription_json(t) from public.space_tariffs as t where t.team_id = $1)',
        [team]
      );
    expect(await told(home)).toMatchObject({ stays: true, buyers: 4, helpers: 0, storageGb: 10 });
    expect(await told(bought)).toMatchObject({ stays: false, buyers: 1 });
  });

  it('changes its address and keeps its link', async () => {
    const { user, home } = await headWith(4);
    const ask = await add(user, home, 'wrong@example.test');
    const other = await add(user, home, 'other@example.test');
    const now = await set(user, home, ask, { email: 'Right@example.test' });
    expect(now.places.find(p => p.id === ask)!.email).toBe('right@example.test');
    expect(await refusal(set(user, home, other, { email: 'right@example.test' }))).toContain(
      'CREW_ASKED'
    );
  });

  it('shows half an address before the sign-in, and nothing after it is taken', async () => {
    const { user, home } = await headWith(4);
    const ask = await add(user, home, 'person@example.test');
    expect(await asPerson(null, 'public.crew_place_hint($1)', [ask])).toBe('p•••@example.test');
    expect(await asPerson(null, 'public.crew_place_hint($1)', [home])).toBeNull();
    expect(await refusal(asPerson(null, 'public.crew_people($1)', [home]))).toMatch(/permission/iu);
    expect(await refusal(asPerson(null, 'public.crew_accept($1)', [ask]))).toContain('NOT_FOUND');
  });

  it('takes the empty first space and gives it the name of the person', async () => {
    await db.root('update private.guest_space_settings set enabled = true');
    const { user, home } = await headWith(4);
    const fresh = await person();
    const first = await value<string>(
      '(select team_id from private.guest_spaces where user_id = $1)',
      [fresh]
    );
    expect(first).toBeTruthy();
    const ask = await add(user, home, (await emailOf(fresh))!);
    const [asked] = await asPerson<{ spaces: { id: string; empty: boolean }[] }[]>(
      fresh,
      'public.my_crew_asks()'
    );
    expect(asked!.spaces).toMatchObject([{ id: first, empty: true }]);
    expect(await accept(fresh, ask, first)).toEqual({ state: 'in', team: first });
    expect(await accept(fresh, ask, first)).toEqual({ state: 'in', team: first });
    expect(await room(first)).toBe(30);
    expect(await value('(select name from public.teams where id = $1)', [first])).toBe(
      await value('private.person_label($1)', [fresh])
    );
    await db.root('update private.guest_space_settings set enabled = false');
  });

  it('makes a space for whoever has none, once', async () => {
    const { user, home } = await headWith(4);
    const fresh = await person();
    const ask = await add(user, home, (await emailOf(fresh))!);
    const made = await accept(fresh, ask);
    expect(made.state).toBe('in');
    expect((await accept(fresh, ask)).team).toBe(made.team);
    expect(await count('public.teams where owner_id = $1', [fresh])).toBe(1);
    expect(await allowed(made.team)).toBe(true);
    expect(await room(made.team)).toBe(30);
    expect((await people(fresh, made.team)).role).toBe('joined');
  });

  it('makes another space beside the one in a team already', async () => {
    const { user, home } = await headWith(4);
    const { home: elsewhere } = await headWith(4);
    const one = await member(elsewhere, '2027-03-01');
    const ask = await add(user, home, (await emailOf(one.user))!);
    expect(await refusal(accept(one.user, ask, one.team))).toContain('WRONG_STATE');
    const made = await accept(one.user, ask);
    expect(made.state).toBe('in');
    expect(made.team).not.toBe(one.team);
  });

  it('waits while more is taken than given, and comes in when the head gives it', async () => {
    const { user, home } = await headWith(4);
    const late = await person();
    const team = await space(late);
    await plan(team, late, '2027-03-01', 2);
    await fill(team, 45);
    const ask = await add(user, home, (await emailOf(late))!);
    expect(await accept(late, ask, team)).toEqual({ state: 'waits', team });
    const [, waits] = (await people(user, home)).places;
    expect(waits).toMatchObject({ state: 'waits', gb: 30, usedGb: 45 });
    expect(await value('private.space_home($1)', [team])).toBeNull();
    const after = await set(user, home, ask, { gb: 50 });
    expect(after.places[1]).toMatchObject({ id: team, state: 'in', gb: 50, usedGb: 45 });
    expect(after.free).toEqual({ gb: 40, people: 2 });
  });

  it('is for the confirmed address alone, and over when it is refused or taken back', async () => {
    const { user, home } = await headWith(4);
    const right = await person();
    const wrong = await person();
    const ask = await add(user, home, (await emailOf(right))!);
    expect(await refusal(accept(wrong, ask, await space(wrong)))).toContain('NOT_FOUND');
    await asPerson(wrong, 'public.crew_decline($1)', [ask]);
    expect((await people(user, home)).places).toHaveLength(2);
    await asPerson(right, 'public.crew_decline($1)', [ask]);
    expect((await people(user, home)).places).toHaveLength(1);
    expect(await refusal(accept(right, ask))).toContain('NOT_FOUND');
  });
});

describe('leaving', () => {
  it('says what there will be, and gives it', async () => {
    const { user, home } = await headWith(5);
    const own = await member(home, '2027-01-20');
    const bare = await member(home);
    at('2027-02-05');
    expect((await people(own.user, own.team)).back!.days).toBe(15);
    expect((await people(bare.user, bare.team)).back!.days).toBeNull();
    expect((await people(bare.user, bare.team)).back!.bytes).toBeGreaterThan(0);
    await asPerson(own.user, 'public.crew_leave($1)', [own.team]);
    expect(await until(own.team)).toBe('2027-02-20');
    await asPerson(user, 'public.crew_remove($1, $2)', [home, bare.team]);
    expect((await people(user, home)).places).toHaveLength(1);
    expect((await people(user, home)).free!.people).toBe(4);
  });

  it('tells a person once where they are', async () => {
    const { home } = await headWith(5);
    const one = await member(home, '2027-01-20');
    const told = async () =>
      (await asPerson<{ tell: boolean }>(one.user, 'public.crew_overview($1)', [one.team])).tell;
    expect(await told()).toBe(false);
    await db.root('update private.crew_spaces set tell = true where team_id = $1', [one.team]);
    expect(await told()).toBe(true);
    await asPerson(one.user, 'public.crew_told_seen($1)', [one.team]);
    expect(await told()).toBe(false);
  });
});

describe('a page opened before', () => {
  it('asks, joins and shares as it did', async () => {
    const { user, home } = await headWith(4);
    const one = await person();
    const team = await space(one);
    const ask = await asPerson<string>(user, 'public.crew_ask($1, $2)', [home, await emailOf(one)]);
    const seen = await asPerson<{ asks: { id: string; until: string }[] }>(
      user,
      'public.crew_overview($1)',
      [home]
    );
    expect(seen.asks).toMatchObject([{ id: ask }]);
    await asPerson(one, 'public.crew_join($1, $2)', [ask, team]);
    const shares = await asPerson<{ spaces: { id: string; gb: number | null }[]; pool: unknown }>(
      user,
      'public.crew_share_set($1, $2, $3, $4, $5)',
      [home, team, 40, 1, 0]
    );
    expect(shares.pool).toEqual({ gb: 120, buyers: 4, helpers: 0 });
    expect(shares.spaces.find(s => s.id === team)!.gb).toBe(40);
  });

  it('leaves the plan of the trial to be bought where plans are bought', async () => {
    await turn(true);
    const user = await person();
    const home = await space(user);
    await put(user);
    await plan(home, user, '2027-06-30', 3, 'lead');
    await db.root(
      `update private.billing_trials as t set tariff_id = p.id, started_on = private.kyiv_today()
         from public.space_tariffs as p where t.user_id = $1 and p.team_id = $2`,
      [user, home]
    );
    const now = await people(user, home);
    expect(now).toMatchObject({ role: 'head', held: true, stays: false });
    expect(await refusal(buy(user, home, 9, 270))).toContain('CREW_PLAN_BOUGHT');
    const whole = await room(home);
    const ask = await add(user, home, 'someone@example.test');
    expect(await room(home)).toBe(30);
    await asPerson(user, 'public.crew_take_back($1)', [ask]);
    expect(await room(home)).toBe(whole);
  });
});

describe('the database', () => {
  it('knows what the new tables hold, and who may call what', async () => {
    expect(
      await db.root('select * from private.task_cleanup_inventory() as i where not i.fenced')
    ).toEqual([]);
    expect(await value('private.task_cleanup_coverage_verified()')).toBe(true);
    const open = await db.root<{ fn: string }>(
      `select p.proname as fn from pg_proc as p join pg_namespace as n on n.oid = p.pronamespace
        where n.nspname in ('public', 'private') and p.proname like '%crew%'
          and (has_function_privilege('anon', p.oid, 'execute')
            or n.nspname = 'private' and has_function_privilege('authenticated', p.oid, 'execute'))`
    );
    expect(open).toEqual([{ fn: 'crew_place_hint' }]);
  });

  it('is what it was after the reverse, which refuses while anyone is in a team', async () => {
    const back = readFileSync(`supabase/rollback/${NAME}`, 'utf8');
    await db.db.exec(readFileSync(`supabase/rollback/${PLACES}`, 'utf8'));
    expect(await refusal(db.db.exec(back))).toContain('TEAM_PEOPLE_IN_USE');
    await db.db.exec('rollback');
    for (const { home } of await db.root<{ home: string }>(
      'select home_id as home from private.crew_standing'
    ))
      await db.root('select private.crew_standing_end($1)', [home]);
    await db.root('delete from private.crew_shares');
    await db.db.exec(back);
    const left = changes(before, await snapshotDatabase(db));
    expect(left.filter(line => !/^\+ (tariffs|members|events|payments): /.test(line))).toEqual([]);
    await applyMigrationsAfter(db, BEFORE, NEXT);
  });
});
