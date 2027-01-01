import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { changes, snapshotDatabase, WORKING_STUBS } from './support/database-snapshot';
import { applyMigrationsAfter, createTeamTestDb, type TeamTestDb } from './support/team-db';
import { trialWorld } from './support/team-trial';

/**
 * 20270430110000 — what the review of the people of a team found, each the other way round: a place gives
 * room to its own space and to nothing else, and nobody's space comes into a team without their word.
 */

const BEFORE = '20270430100001';
const NEXT = '20270430110001';
const GB = 1_000_000_000;

let db: TeamTestDb;
const { person, space, refusal, count, value, asPerson } = trialWorld(() => db, 15_000);

interface Back {
  kind: 'plan' | 'room' | 'closes';
  bytes: number;
  days?: number | null;
}
interface People {
  places: {
    id: string;
    state: string;
    gb: number;
    usedGb: number | null;
    members: number;
    mostMembers?: number;
    back?: Back;
  }[];
  back: Back;
}
const plan = (team: string, owner: string, days = 300, extra = 0, code = 'lead') =>
  db.root(
    `insert into public.space_tariffs (owner_email, owner_id, team_id, plan_code, ends_on, source, claimed_at, bound_at, extra_seats)
     select u.email, u.id, $1, $3, private.kyiv_today() + $4::int, 'manual', now(), now(), $5
       from auth.users as u where u.id = $2`,
    [team, owner, code, days, extra]
  );
const pilot = (user: string, gb: number, spaces = 1) =>
  db.root(
    'insert into public.storage_r2_pilots (user_id, max_space_bytes, max_spaces) values ($1, $2, $3)',
    [user, gb * GB, spaces]
  );
/** A space that is open because Soty gave its owner storage by hand. */
async function pilotSpace(user: string, gb = 100, spaces = 1) {
  await pilot(user, gb, spaces);
  const team = await space(user);
  await db.root('update public.teams set storage_pilot = true where id = $1', [team]);
  return team;
}
const fill = (team: string, gb: number) =>
  db.root(
    `insert into public.space_storage_usage (team_id, category, bytes, objects) values ($1, 'materials', $2, 1)
     on conflict (team_id, category) do update set bytes = excluded.bytes`,
    [team, gb * GB]
  );
const emailOf = (user: string) =>
  value<string>('(select email::text from auth.users where id = $1)', [user]);
const room = async (team: string) =>
  (await value<number>('private.space_capacity_bytes($1)', [team])) / GB;
const allowed = (team: string) => value<boolean>('private.team_workspace_allowed($1)', [team]);
const seats = (team: string) => value<number | null>('private.team_seat_limit($1)', [team]);
const inTeam = (team: string) => value<string | null>('private.space_home($1)', [team]);
/** A head with a plan that stays. */
async function standing(people = 5) {
  const user = await person();
  const home = await space(user);
  await db.root('select private.crew_standing_begin($1, $2, $3)', [home, people, people * 30]);
  return { user, home };
}
/** A head with an ordinary plan of five people. */
async function friend() {
  const user = await person();
  const home = await space(user);
  await plan(home, user, 300, 3);
  return { user, home };
}
const invite = async (h: { user: string; home: string }, who: string, gb = 30) =>
  asPerson<string>(h.user, 'public.crew_place_add($1, $2, $3)', [h.home, await emailOf(who), gb]);
const accept = (user: string, ask: string, team: string | null = null) =>
  asPerson<{ state: string; team: string }>(user, 'public.crew_accept($1, $2)', [ask, team]);
const leave = (user: string, team: string) => asPerson(user, 'public.crew_leave($1)', [team]);
const give = (h: { user: string; home: string }, place: string, gb: number) =>
  asPerson<People>(h.user, 'public.crew_place_set($1, $2, $3)', [h.home, place, gb]);
const people = (user: string, team: string) =>
  asPerson<People>(user, 'public.crew_people($1)', [team]);
const allowance = (user: string) =>
  db.root(
    'select max_space_bytes::text, max_spaces, removed_at is null as live from public.storage_r2_pilots where user_id = $1',
    [user]
  );

beforeAll(async () => {
  db = await createTeamTestDb({ throughMigration: NEXT });
  // An ordinary plan is shared only once people can pay for one.
  await db.root('update private.billing_settings set enabled = true');
  await db.root(
    'update private.billing_providers set enabled = true where code = (select min(code) from private.billing_providers)'
  );
  expect(await value('private.billing_is_open()')).toBe(true);
}, 120_000);
afterAll(() => db.close());

describe('a space made for a place', () => {
  it('is one however many times a person comes and goes, and closed off the team', async () => {
    const h = await friend();
    const me = await person();
    const own = await pilotSpace(me);
    const made = new Set<string>();
    for (let i = 0; i < 3; i += 1) {
      const came = await accept(me, await invite(h, me));
      expect(came.state).toBe('in');
      expect(await allowed(came.team)).toBe(true);
      made.add(came.team);
      await leave(me, came.team);
      expect(await allowed(came.team)).toBe(false);
    }
    expect(made.size).toBe(1);
    expect(await count("public.teams where owner_id = $1 and status = 'active'", [me])).toBe(2);
    expect([await allowed(own), await room(own)]).toEqual([true, 100]);
  });

  it('is another one while the first is in a team', async () => {
    const me = await person();
    const one = await accept(me, await invite(await standing(), me));
    const two = await accept(me, await invite(await standing(), me));
    expect([one.state, two.state]).toEqual(['in', 'in']);
    expect(two.team).not.toBe(one.team);
    expect([await room(one.team), await room(two.team)]).toEqual([30, 30]);
  });

  it('is not taken again when it belongs to somebody else by now', async () => {
    const h = await standing();
    const me = await person();
    const other = await person();
    const { team } = await accept(me, await invite(h, me));
    await leave(me, team);
    await db.root(
      "insert into public.team_members (team_id, user_id, base_role) values ($1, $2, 'admin')",
      [team, other]
    );
    await db.root('update public.teams set owner_id = $2 where id = $1', [team, other]);
    expect((await accept(me, await invite(h, me))).team).not.toBe(team);
    expect(await inTeam(team)).toBeNull();
  });

  it('leaves the other spaces of the person the room they had', async () => {
    const h = await standing();
    const paying = await person();
    const own = await space(paying);
    await plan(own, paying, 300, 3);
    await fill(own, 40);
    const bare = await person();
    const plain = await space(bare);
    const was = [await room(own), await allowed(own), await room(plain), await allowed(plain)];
    await accept(paying, await invite(h, paying));
    await accept(bare, await invite(h, bare));
    expect([await room(own), await allowed(own), await room(plain), await allowed(plain)]).toEqual(
      was
    );
    expect(await allowance(paying)).toEqual([]);
    expect(await allowance(bare)).toEqual([]);
  });

  it('gives no storage back to whom Soty took it from', async () => {
    const me = await person();
    const own = await pilotSpace(me, 100, 4);
    await db.root('update public.storage_r2_pilots set removed_at = now() where user_id = $1', [
      me
    ]);
    const was = await allowance(me);
    expect(await allowed(own)).toBe(false);
    expect((await accept(me, await invite(await friend(), me))).state).toBe('in');
    expect(await allowed(own)).toBe(false);
    expect(await allowance(me)).toEqual(was);
  });

  it('is made like any other: its person runs it, and its files have a root', async () => {
    const me = await person();
    const { team } = await accept(me, await invite(await standing(), me));
    expect(
      await db.root(
        `select t.storage_backend, t.storage_pilot, m.base_role, f.kind, f.name = t.name as named
           from public.teams as t
           join public.team_members as m on m.team_id = t.id and m.user_id = t.owner_id
           join public.team_materials as f on f.id = t.storage_root_material_id
          where t.id = $1`,
        [team]
      )
    ).toEqual([
      {
        storage_backend: 'r2',
        storage_pilot: false,
        base_role: 'admin',
        kind: 'folder',
        named: true
      }
    ]);
    for (const right of ['view', 'download', 'upload', 'delete'])
      expect(await asPerson(me, 'private.can($1, $2)', [team, right]).catch(String)).toBe(true);
  });
});

describe('a space that a team let go', () => {
  let made = 0;
  const create = (user: string) => {
    made += 1;
    return refusal(
      db.root('select public.service_create_r2_space_v2($1, $2, $3)', [
        user,
        `Own ${made}`,
        `own-space-${String(made).padStart(12, '0')}`
      ])
    );
  };
  const owned = (user: string) => value<number>('private.r2_spaces_owned($1)', [user]);
  const open = (user: string) =>
    count(
      "public.teams where owner_id = $1 and status = 'active' and private.team_workspace_allowed(id)",
      [user]
    );
  const restore = (user: string, team: string) =>
    refusal(db.asUser(user, 'select * from public.restore_space($1)', [team]));
  /** In, with so many gigabytes of files, and out again. */
  async function stay(user: string, gb: number, files = gb) {
    const h = await standing();
    const came = await accept(user, await invite(h, user, gb));
    if (came.state === 'in') {
      await fill(came.team, files);
      await leave(user, came.team);
    }
    return came;
  }

  it('does not stand in the way of the spaces its person may have', async () => {
    for (const spaces of [1, 2]) {
      const me = await person();
      await pilot(me, 100, spaces);
      for (let i = 0; i < 3; i += 1) await stay(me, 30);
      expect([await owned(me), await open(me)]).toEqual([0, 0]);
      for (let i = 0; i < spaces; i += 1) expect(await create(me)).toBe('no error');
      expect(await create(me)).toContain('SPACE_LIMIT_REACHED');
      // Round and round it opens nothing more.
      for (let i = 0; i < 3; i += 1) await stay(me, 30);
      expect(await create(me)).toContain('SPACE_LIMIT_REACHED');
      expect([await owned(me), await open(me)]).toEqual([spaces, spaces]);
    }
  });

  it('is one of them in a team, with a plan of its own, and with another person', async () => {
    const me = await person();
    const h = await standing();
    const { team } = await accept(me, await invite(h, me));
    expect(await owned(me)).toBe(1);
    await leave(me, team);
    expect(await owned(me)).toBe(0);
    await plan(team, me, 30, 0, 'solo');
    expect([await allowed(team), await owned(me)]).toEqual([true, 1]);
    // And it is theirs: a new one is asked for, and this one is not taken into a team for it.
    expect((await accept(me, await invite(h, me))).team).not.toBe(team);
    expect(await inTeam(team)).toBeNull();

    const giver = await person();
    const taker = await person();
    const given = (await stay(giver, 30)).team;
    await db.root(
      "insert into public.team_members (team_id, user_id, base_role) values ($1, $2, 'admin')",
      [given, taker]
    );
    await db.root('update public.teams set owner_id = $2 where id = $1', [given, taker]);
    expect([await owned(giver), await owned(taker)]).toEqual([0, 1]);
  });

  it('opens with one plan, and that plan opens nothing else', async () => {
    const me = await person();
    const { team } = await stay(me, 30);
    await db.root(
      `insert into public.space_tariffs (owner_email, owner_id, plan_code, ends_on, source, claimed_at)
       select u.email, u.id, 'lead', private.kyiv_today() + 30, 'manual', now() from auth.users as u where u.id = $1`,
      [me]
    );
    expect(await create(me)).toBe('no error');
    expect(await restore(me, team)).toBe('no error');
    expect([await allowed(team), await open(me)]).toEqual([false, 1]);
    expect(await create(me)).toContain('SPACE_LIMIT_REACHED');
  });

  it('comes back from the trash closed, and three of them at most', async () => {
    const me = await person();
    const h = await standing();
    const gone: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      const { team } = await accept(me, await invite(h, me));
      await asPerson(me, 'public.delete_space($1)', [team]);
      gone.push(team);
    }
    expect(new Set(gone).size).toBe(5);
    const said = [];
    for (const team of gone) said.push(await restore(me, team));
    expect(said.map(text => /SPACE_LIMIT_REACHED/.exec(text)?.[0] ?? text)).toEqual([
      'no error',
      'no error',
      'no error',
      'SPACE_LIMIT_REACHED',
      'SPACE_LIMIT_REACHED'
    ]);
    expect([await owned(me), await open(me)]).toEqual([0, 0]);
  });

  it('is taken again while its files fit into the place, and else it is a new one', async () => {
    const me = await person();
    const first = await stay(me, 60, 50);
    const second = await stay(me, 30, 20);
    expect([second.state, second.team === first.team]).toEqual(['in', false]);
    // «New» is the emptiest there is; what does not fit is not offered.
    expect((await stay(me, 60, 20)).team).toBe(second.team);
    expect((await stay(me, 30, 30)).team).toBe(second.team);
    expect(await count('public.teams where owner_id = $1', [me])).toBe(2);
  });

  it('is left behind three times at most, however small the next places are', async () => {
    const me = await person();
    const came = [];
    for (const gb of [60, 50, 40, 30, 20]) came.push(await stay(me, gb));
    expect(came.map(one => one.state)).toEqual(['in', 'in', 'in', 'waits', 'waits']);
    expect(came[3]!.team).toBe(came[2]!.team);
    expect(await count('public.teams where owner_id = $1', [me])).toBe(3);
  });
});

describe('whoever came with the first space of their own', () => {
  it('still reads, downloads and deletes their files off the team', async () => {
    await db.root('update private.guest_space_settings set enabled = true');
    try {
      const fresh = await person();
      const first = await value<string>(
        '(select team_id from private.guest_spaces where user_id = $1)',
        [fresh]
      );
      const h = await standing();
      expect(await accept(fresh, await invite(h, fresh), first)).toEqual({
        state: 'in',
        team: first
      });
      await fill(first, 12);
      expect((await people(fresh, first)).back).toMatchObject({ kind: 'room', days: null });
      await leave(fresh, first);
      for (const right of ['view', 'download', 'delete']) {
        expect(
          await value('public.service_space_storage_context($1, $2, $3)', [first, fresh, right])
        ).toMatchObject({ member: true, workspaceAllowed: true, allowed: true });
      }
      expect(await room(first)).toBeLessThan(12);
    } finally {
      await db.root('update private.guest_space_settings set enabled = false');
    }
  });
});

describe('a person who said yes and waits for room', () => {
  async function waiting() {
    const h = await standing();
    const me = await person();
    const team = await pilotSpace(me, 100, 3);
    await fill(team, 50);
    const ask = await invite(h, me, 10);
    expect((await accept(me, ask, team)).state).toBe('waits');
    return { h, me, team, ask };
  }

  it('comes in when the head gives it', async () => {
    const { h, team, ask } = await waiting();
    expect((await give(h, ask, 60)).places[1]).toMatchObject({ id: team, state: 'in', gb: 60 });
  });

  it('does not bring a space that is another person’s by now', async () => {
    const { h, me, team, ask } = await waiting();
    const other = await person();
    await pilot(other, 100, 3);
    await db.root(
      "insert into public.team_members (team_id, user_id, base_role) values ($1, $2, 'admin')",
      [team, other]
    );
    await asPerson(me, "public.transfer_ownership($1, $2, 'admin')", [team, other]);
    // How full it is now is not the head's to see either.
    expect((await people(h.user, h.home)).places[1]).toMatchObject({
      state: 'waits',
      usedGb: null
    });
    expect((await give(h, ask, 60)).places[1]).toMatchObject({ id: ask, state: 'waits', gb: 60 });
    expect(await inTeam(team)).toBeNull();
    expect(
      await value('(select wants_id from private.crew_shares where id = $1)', [ask])
    ).toBeNull();
  });

  it('keeps the place to be changed when the space is deleted, or in another team', async () => {
    const gone = await waiting();
    await db.root("update public.teams set status = 'archived' where id = $1", [gone.team]);
    expect((await give(gone.h, gone.ask, 60)).places[1]).toMatchObject({ state: 'waits', gb: 60 });
    const busy = await waiting();
    const elsewhere = await standing();
    await accept(busy.me, await invite(elsewhere, busy.me, 60), busy.team);
    expect((await give(busy.h, busy.ask, 60)).places[1]).toMatchObject({ state: 'waits', gb: 60 });
    expect(await inTeam(busy.team)).toBe(elsewhere.home);
  });
});

describe('the space of the head', () => {
  const limit = (h: { user: string; home: string }, members: number) =>
    asPerson<People>(h.user, 'public.crew_place_set($1, $1, null, $2)', [h.home, members]);

  it('has as many people as its plan was bought for', async () => {
    const h = await friend();
    await invite(h, await person());
    expect(await seats(h.home)).toBe(5);
    expect(await refusal(limit(h, 6))).toContain('CREW_NO_SEATS');
    expect((await limit(h, 3)).places[0]).toMatchObject({ members: 3, mostMembers: 5 });
    expect((await limit(h, 5)).places[0]).toMatchObject({ members: 5 });
  });

  it('has no fewer of them for the first invitation, and grows with its plan', async () => {
    const user = await person();
    const home = await space(user);
    await plan(home, user, 300, 98);
    const h = { user, home };
    expect(await seats(home)).toBe(100);
    await invite(h, await person());
    expect(await seats(home)).toBe(100);
    await db.root('update public.space_tariffs set extra_seats = 118 where team_id = $1', [home]);
    expect(await seats(home)).toBe(120);
    // What the head says stays said, and room given to it does not say anything of people.
    expect((await limit(h, 50)).places[0]).toMatchObject({ members: 50, mostMembers: 120 });
    await give(h, home, 40);
    expect(await seats(home)).toBe(50);
    const big = await standing(80);
    expect(await seats(big.home)).toBe(80);
    await give(big, big.home, 40);
    expect(await seats(big.home)).toBe(80);
    expect(await seats((await standing(5)).home)).toBe(50);
  });

  it('says it itself when the plan stays', async () => {
    const h = await standing(5);
    expect((await limit(h, 1000)).places[0]).toMatchObject({ members: 1000, mostMembers: 1000 });
  });
});

describe('what a space will be off the team', () => {
  it('is told to the person and to the head before it happens, and is so', async () => {
    const h = await standing(8);
    const member = async (team: string, user: string) => {
      await db.root('select private.crew_put($1, $2, null)', [h.home, team]);
      return { team, user };
    };
    const planned = await person();
    const plannedSpace = await space(planned);
    await plan(plannedSpace, planned, 40, 0, 'solo');
    const granted = await person();
    const bare = await person();
    const last = await person();
    const lastSpace = await space(last);
    // Out of days already, and open for the three that are forgiven.
    await plan(lastSpace, last, 0, 0, 'solo');
    const all = [
      { ...(await member(plannedSpace, planned)), kind: 'plan', open: true },
      { ...(await member(await pilotSpace(granted, 70), granted)), kind: 'room', open: true },
      { ...(await member(await space(bare), bare)), kind: 'closes', open: false }
    ];
    const seen = (await people(h.user, h.home)).places;
    for (const one of all) {
      const told = (await people(one.user, one.team)).back;
      expect(told.kind).toBe(one.kind);
      const { days, ...rest } = told;
      expect(days ?? null).toBe(one.kind === 'plan' ? 40 : null);
      // The head is told the same, and not how many days somebody has.
      expect(seen.find(place => place.id === one.team)!.back).toEqual(rest);
      await asPerson(h.user, 'public.crew_remove($1, $2)', [h.home, one.team]);
      expect(await allowed(one.team)).toBe(one.open);
      if (one.open) expect((await room(one.team)) * GB).toBe(told.bytes);
    }
    await member(lastSpace, last);
    expect((await people(last, lastSpace)).back.kind).toBe('closes');
  });
});

it('the journal of the space of the head does not tell the address of an invitation', async () => {
  const h = await standing();
  const guest = await person();
  const ask = await invite(h, guest);
  await give(h, ask, 20);
  const viewer = await person();
  await db.root(
    "insert into public.team_members (team_id, user_id, base_role) values ($1, $2, 'admin')",
    [h.home, viewer]
  );
  const told = JSON.stringify(
    await db.asUser(viewer, 'select * from public.list_team_audit_events($1)', [h.home])
  );
  expect(told).toContain('crew.share');
  expect(told).not.toContain(await emailOf(guest));
});

it('is taken out by its reverse and goes back in', async () => {
  const file = (path: string) =>
    readFileSync(`supabase/${path}/20270430110000_team_people_places.sql`, 'utf8');
  const fresh = await createTeamTestDb({ throughMigration: BEFORE });
  try {
    await fresh.db.exec(WORKING_STUBS);
    const was = await snapshotDatabase(fresh);
    await applyMigrationsAfter(fresh, BEFORE, NEXT);
    const now = await snapshotDatabase(fresh);
    expect(changes(was, now)).not.toEqual([]);
    // What it stands on does not go from under it.
    const under = readFileSync('supabase/rollback/20270430100000_team_people.sql', 'utf8');
    expect(await refusal(fresh.db.exec(under))).toContain('TEAM_PEOPLE_PLACES_STAND');
    await fresh.db.exec('rollback');
    expect(changes(now, await snapshotDatabase(fresh))).toEqual([]);
    await fresh.db.exec(file('rollback'));
    expect(changes(was, await snapshotDatabase(fresh))).toEqual([]);
    await applyMigrationsAfter(fresh, BEFORE, NEXT);
    expect(changes(now, await snapshotDatabase(fresh))).toEqual([]);
  } finally {
    await fresh.close();
  }
}, 120_000);
