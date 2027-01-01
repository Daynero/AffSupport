import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseSpaceStorageSummary } from '../packages/shared/src/team/space-storage';
import { createTeamTestDb, type TeamTestDb } from './support/team-db';
import { GB, pool, type Team } from './support/team-pool';

/** 20270331110000: who runs the pool of a team, and what each person sees of it. */

interface Person {
  id: string;
  place: number;
  name: string;
  takenBytes: string;
  gb: number;
  seatsTaken: number;
  seats: number;
  wantsGb: number;
  wantsSeats: number;
  helpers: { id: string; takenBytes: string }[];
  invited: { id: string; email: string }[];
}
interface Pool {
  pool: true;
  scope: 'pool';
  ownerId: string;
  managerId: string | null;
  pays: boolean;
  paidGb: number;
  commonGb: number;
  commonBytes: string;
  freeGb: number;
  overGb: number;
  seats: number;
  freeSeats: number;
  buy: { gb: number; by: string } | null;
  people: Person[];
}
interface Mine {
  pool: true;
  scope: 'share';
  buyerId: string;
  place: number;
  gb: number;
  usedBytes: string;
  reservedBytes: string;
  freeBytes: string;
  segments: { category: string; bytes: string }[];
  largest: { id: string; bytes: string }[];
  seatsTaken: number;
  seats: number;
  helpers: { id: string }[];
  wantsGb: number;
  wantsSeats: number;
}

let db: TeamTestDb;
let p: ReturnType<typeof pool>;

const ask = async <T>(who: string, sql: string, params: unknown[]) =>
  (await db.asUser<{ r: T }>(who, sql, params))[0]?.r as T;
const read = <T = Pool>(t: Team, who: string) =>
  ask<T>(who, 'select public.get_team_pool($1) as r', [t.id]);
const move = (
  t: Team,
  who: string,
  buyer: string,
  value: number,
  from: number,
  kind: 'storage' | 'seats' = 'storage',
  undo = false
) =>
  ask<Pool>(who, 'select public.move_pool_share($1, $2, $3, $4, $5, $6) as r', [
    t.id,
    buyer,
    kind,
    value,
    from,
    undo
  ]);
const wish = <T = Mine>(t: Team, who: string, kind: string, amount: number) =>
  ask<T>(who, 'select public.ask_team_pool($1, $2, $3) as r', [t.id, kind, amount]);
const decline = (t: Team, who: string, person: string, kind: string) =>
  ask<Pool>(who, 'select public.decline_pool_ask($1, $2, $3) as r', [t.id, person, kind]);
const manager = (t: Team, who: string, next: string | null) =>
  ask<Pool>(who, 'select public.set_pool_manager($1, $2) as r', [t.id, next]);
const give = (t: Team, who: string, buyer: string, helper: string | null, invitation?: string) =>
  ask<Pool>(who, 'select public.set_pool_helper($1, $2, $3, $4) as r', [
    t.id,
    buyer,
    helper,
    invitation ?? null
  ]);
const invite = async (t: Team, who: string, buyer: string | null, email?: string) => {
  const to = email ?? `i${p.hex().slice(-6)}@pool.test`;
  const token = p.hex();
  const rows = await db.asUser<{ id: string }>(
    who,
    buyer
      ? `select id from public.create_helper_invitation($1, $2, 'editor', decode($3, 'hex'), $4)`
      : `select id from public.create_invitation($1, $2, 'editor', decode($3, 'hex'))`,
    buyer ? [t.id, to, token, buyer] : [t.id, to, token]
  );
  return rows[0]!.id;
};
const of = (view: Pool, who: string) => view.people.find(person => person.id === who)!;
/** The four parts are the whole, to the gigabyte. */
const whole = (view: Pool) => {
  expect(
    view.people.reduce((sum, person) => sum + person.gb, 0) + view.commonGb + view.freeGb
  ).toBe(view.paidGb + view.overGb);
  expect(view.people.reduce((sum, person) => sum + person.seats, 0) + view.freeSeats).toBe(
    view.seats
  );
  return view;
};
const email = (who: string) =>
  p.one<string>('select email::text as r from auth.users where id = $1', [who]);
const adminOf = (t: Team, who: string) =>
  db.root(
    `update public.team_members set base_role = 'admin' where team_id = $1 and user_id = $2`,
    [t.id, who]
  );

beforeAll(async () => {
  db = await createTeamTestDb();
  p = pool(db);
  await p.openPaying();
}, 240_000);
afterAll(async () => {
  await db?.close();
});

describe('the slider', () => {
  let t: Team;
  let b: string;
  let c: string;
  beforeAll(async () => {
    t = await p.team(3);
    b = await p.member(t, 'buyer');
    c = await p.member(t, 'buyer');
    await p.store(t, b, 12.5);
  });

  it('shows the owner everything, and the parts are the whole', async () => {
    const view = whole(await read(t, t.owner));
    expect(view).toMatchObject({
      scope: 'pool',
      pays: true,
      managerId: null,
      paidGb: 90,
      overGb: 0
    });
    expect(view.people[0]!.id).toBe(t.owner);
    expect(view.people.map(person => person.gb)).toEqual([30, 30, 30]);
    expect(of(view, b).takenBytes).toBe(String(12.5 * GB));
  });

  it('gives and takes back, never below what is held nor above what is free', async () => {
    await expect(move(t, t.owner, c, 31, 30)).rejects.toThrow('POOL_EMPTY');
    let view = whole(await move(t, t.owner, b, 13, 30));
    expect(view.freeGb).toBe(17);
    await expect(move(t, t.owner, b, 12, 13)).rejects.toThrow('SHARE_IN_USE');
    view = whole(await move(t, t.owner, c, 47, 30));
    expect(view).toMatchObject({ freeGb: 0 });
    expect(await p.room(t, c)).toBe(47);
    await expect(move(t, t.owner, c, 48, 47)).rejects.toThrow('POOL_EMPTY');
    expect((await p.admit(t, c, 47.5)).kind).toBe('quota');
  });

  it('changes nothing when the number is not the one that was seen, and hears a repeat once', async () => {
    await expect(move(t, t.owner, c, 40, 30)).rejects.toThrow('POOL_CHANGED');
    await move(t, t.owner, c, 40, 47);
    const written = await p.one<string>(
      `select count(*)::text as r from private.space_pool_log where team_id = $1`,
      [t.id]
    );
    expect(of(await move(t, t.owner, c, 40, 47), c).gb).toBe(40);
    expect(
      await p.one<string>(
        `select count(*)::text as r from private.space_pool_log where team_id = $1`,
        [t.id]
      )
    ).toBe(written);
  });

  it('holds an upload on its way', async () => {
    expect((await p.admit(t, c, 20.2)).kind).toBe('session');
    await expect(move(t, t.owner, c, 20, 40)).rejects.toThrow('SHARE_IN_USE');
    expect(of(await move(t, t.owner, c, 21, 40), c).gb).toBe(21);
  });

  it('refuses nonsense', async () => {
    await expect(move(t, t.owner, c, -1, 21)).rejects.toThrow('INVALID_INPUT');
    await expect(move(t, t.owner, await p.person(), 5, 0)).rejects.toThrow('NOT_FOUND');
    const alone = await p.solo();
    expect(await read(alone, alone.owner)).toEqual({ pool: false });
    await expect(move(alone, alone.owner, alone.owner, 5, 0)).rejects.toThrow('WRONG_STATE');
  });
});

describe('who runs it', () => {
  let t: Team;
  let b: string;
  let c: string;
  let helper: string;
  beforeAll(async () => {
    t = await p.team(3, 2);
    b = await p.member(t, 'buyer');
    c = await p.member(t, 'buyer');
    helper = await p.member(t, 'helper', b);
  });

  it('nobody but the owner, until the owner names somebody', async () => {
    await adminOf(t, c);
    const now = await read(t, t.owner);
    for (const who of [b, c, helper]) {
      await expect(move(t, who, b, 1, of(now, b).gb)).rejects.toThrow('PERMISSION_DENIED');
      await expect(give(t, who, c, helper)).rejects.toThrow('PERMISSION_DENIED');
      await expect(decline(t, who, b, 'storage')).rejects.toThrow('PERMISSION_DENIED');
      await expect(manager(t, who, who)).rejects.toThrow('PERMISSION_DENIED');
      expect((await read<Mine>(t, who)).scope).toBe('share');
    }
    const stranger = await p.person();
    await expect(read(t, stranger)).rejects.toThrow();
    await expect(move(t, stranger, b, 1, 1)).rejects.toThrow();
    await expect(manager(t, t.owner, stranger)).rejects.toThrow('NOT_FOUND');
  });

  it('the person named runs it and does not pay, and asks the owner for more', async () => {
    expect((await manager(t, t.owner, c)).managerId).toBe(c);
    const view = whole(await read(t, c));
    expect(view).toMatchObject({ scope: 'pool', pays: false, managerId: c });
    await move(t, c, b, of(view, b).gb - 5, of(view, b).gb);
    await expect(manager(t, c, b)).rejects.toThrow('PERMISSION_DENIED');
    await expect(wish(t, c, 'storage', 5)).rejects.toThrow('WRONG_STATE');
    await expect(wish(t, b, 'buy', 5)).rejects.toThrow('PERMISSION_DENIED');
    await expect(wish(t, t.owner, 'buy', 5)).rejects.toThrow('PERMISSION_DENIED');
    expect((await wish<Pool>(t, c, 'buy', 50)).buy).toEqual({ gb: 50, by: c });
    expect((await read(t, t.owner)).buy).toEqual({ gb: 50, by: c });
    await expect(decline(t, c, c, 'buy')).rejects.toThrow('PERMISSION_DENIED');
    expect((await decline(t, t.owner, c, 'buy')).buy).toBeNull();
  });

  it('stops at once when the owner names another, when they leave, and when the space changes hands', async () => {
    await wish(t, c, 'buy', 50);
    expect(await manager(t, t.owner, b)).toMatchObject({ managerId: b, buy: null });
    expect((await read<Mine>(t, c)).scope).toBe('share');
    await p.leave(t, b);
    expect((await read(t, t.owner)).managerId).toBeNull();
    await p.back(t, b);
    expect((await read<Mine>(t, b)).scope).toBe('share');

    await manager(t, t.owner, c);
    // A space on a plan cannot change hands today: past the guard, as support would.
    await db.db.exec('set session_replication_role = replica');
    await db.root('update public.teams set owner_id = $2 where id = $1', [t.id, b]);
    await db.db.exec('set session_replication_role = origin');
    expect(await read(t, b)).toMatchObject({ managerId: null, ownerId: b });
    expect((await read<Mine>(t, c)).scope).toBe('share');
    expect((await read<Mine>(t, t.owner)).scope).toBe('share');
  });
});

describe('the place of a buyer, which is their colour', () => {
  let t: Team;
  let b: string;
  let c: string;
  let d: string;
  const places = async () =>
    Object.fromEntries((await read(t, t.owner)).people.map(one => [one.id, one.place]));
  beforeAll(async () => {
    t = await p.team(4, 1);
    b = await p.member(t, 'buyer');
    c = await p.member(t, 'buyer');
    d = await p.member(t, 'buyer');
  });

  it('is the order they came in, and the list stands in that order', async () => {
    expect((await read(t, t.owner)).people.map(one => [one.id, one.place])).toEqual([
      [t.owner, 0],
      [b, 1],
      [c, 2],
      [d, 3]
    ]);
  });

  it('stays when somebody else leaves, and whoever comes takes the free one', async () => {
    await p.leave(t, b);
    expect(await places()).toEqual({ [t.owner]: 0, [c]: 2, [d]: 3 });
    const e = await p.member(t, 'buyer');
    expect(await places()).toEqual({ [t.owner]: 0, [e]: 1, [c]: 2, [d]: 3 });
    await p.leave(t, e);
    await p.back(t, b);
    expect(await places()).toEqual({ [t.owner]: 0, [b]: 1, [c]: 2, [d]: 3 });
  });

  it('is the same for the buyer and for their helper, and a buyer who becomes a helper frees it', async () => {
    const helper = await p.member(t, 'helper', d);
    expect((await read<Mine>(t, d)).place).toBe(3);
    expect((await read<Mine>(t, helper)).place).toBe(3);
    await db.root(
      `update public.team_members set seat_kind = 'helper' where team_id = $1 and user_id = $2`,
      [t.id, c]
    );
    expect(await places()).toEqual({ [t.owner]: 0, [b]: 1, [d]: 3 });
    expect(
      await db.root('select place from private.space_pool_places where team_id = $1 order by 1', [
        t.id
      ])
    ).toEqual([{ place: 0 }, { place: 1 }, { place: 3 }]);
  });

  it('is counted the same way while nobody has written it down', async () => {
    const was = await places();
    await db.root('delete from private.space_pool_places where team_id = $1 and place = 1', [t.id]);
    expect(await places()).toEqual(was);
  });
});

describe('more, please', () => {
  let t: Team;
  let b: string;
  let c: string;
  let helper: string;
  beforeAll(async () => {
    t = await p.team(3, 1);
    b = await p.member(t, 'buyer');
    c = await p.member(t, 'buyer');
    helper = await p.member(t, 'helper', b);
    for (const who of [t.owner, b, c])
      await move(t, t.owner, who, 20, (await p.shares(t))[who]!.gb);
  });
  const asked = async () => of(await read(t, t.owner), b).wantsGb;

  it('a request of the buyer or of their helper is one, and the last one counts', async () => {
    expect((await wish(t, b, 'storage', 15)).wantsGb).toBe(15);
    expect((await wish(t, helper, 'storage', 10)).wantsGb).toBe(10);
    expect(await asked()).toBe(10);
    expect((await read<Mine>(t, c)).wantsGb).toBe(0);
    expect((await wish(t, b, 'storage', 0)).wantsGb).toBe(0);
  });

  it('is answered in parts, and is over when the share reaches it', async () => {
    await wish(t, b, 'storage', 10);
    await move(t, t.owner, b, 24, 20);
    expect(await asked()).toBe(6);
    await move(t, t.owner, b, 30, 24);
    expect(await asked()).toBe(0);
  });

  it('taking some back is no new request, and undoing brings the answered one back', async () => {
    await move(t, t.owner, b, 25, 30);
    expect(await asked()).toBe(0);
    await wish(t, b, 'storage', 5);
    await move(t, t.owner, b, 22, 25);
    expect(await asked()).toBe(5);
    await move(t, t.owner, b, 25, 22, 'storage', true);
    expect(await asked()).toBe(5);
    await move(t, t.owner, b, 30, 25);
    expect(await asked()).toBe(0);
    await move(t, t.owner, b, 25, 30, 'storage', true);
    expect(await asked()).toBe(5);
  });

  it('can be declined, and goes with the person', async () => {
    expect(of(await decline(t, t.owner, b, 'storage'), b).wantsGb).toBe(0);
    await wish(t, c, 'seats', 2);
    expect(of(await read(t, t.owner), c).wantsSeats).toBe(2);
    await p.leave(t, c);
    await p.back(t, c);
    expect(of(await read(t, t.owner), c).wantsSeats).toBe(0);
    await expect(wish(t, b, 'storage', -1)).rejects.toThrow('INVALID_INPUT');
    await expect(wish(t, b, 'money', 1)).rejects.toThrow('INVALID_INPUT');
  });
});

describe('seats', () => {
  let t: Team;
  let b: string;
  let c: string;
  beforeEachTeam();
  function beforeEachTeam() {
    beforeAll(async () => {
      t = await p.team(3, 3);
      b = await p.member(t, 'buyer');
      c = await p.member(t, 'buyer');
    });
  }

  it('are given by hand, and an invitation holds one', async () => {
    let view = whole(await read(t, t.owner));
    expect(view.people.map(person => person.seats)).toEqual([1, 1, 1]);
    await move(t, t.owner, t.owner, 0, 1, 'seats');
    view = whole(await move(t, t.owner, b, 2, 1, 'seats'));
    expect(view.freeSeats).toBe(0);
    const first = await invite(t, b, null).catch(error => String(error));
    // Only whoever manages people invites at all.
    expect(first).toContain('PERMISSION_DENIED');
    await adminOf(t, b);
    const id = await invite(t, b, null);
    view = whole(await read(t, t.owner));
    expect(of(view, b)).toMatchObject({ seatsTaken: 1, seats: 2 });
    expect(of(view, b).invited.map(one => one.id)).toEqual([id]);
    await invite(t, b, b);
    await expect(move(t, t.owner, b, 1, 2, 'seats')).rejects.toThrow('SHARE_IN_USE');
    await expect(invite(t, b, b)).rejects.toThrow('HELPER_SEATS_FULL');
    // Nor may they fill the seat of a colleague, who has one free and no say here.
    expect(of(await read(t, t.owner), c)).toMatchObject({ seatsTaken: 0, seats: 1 });
  });

  it('come from the pool when whoever runs it invites', async () => {
    await move(t, t.owner, c, 0, 1, 'seats');
    await expect(invite(t, b, b)).rejects.toThrow('HELPER_SEATS_FULL');
    const id = await invite(t, t.owner, c);
    const view = whole(await read(t, t.owner));
    expect(of(view, c)).toMatchObject({ seatsTaken: 1, seats: 1 });
    expect(of(view, c).invited.map(one => one.id)).toEqual([id]);
    expect(view.freeSeats).toBe(0);
    // Another buyer gets the invited one, seat and all.
    const moved = whole(await give(t, t.owner, t.owner, null, id));
    expect(of(moved, c)).toMatchObject({ seatsTaken: 0, seats: 0 });
    expect(of(moved, t.owner)).toMatchObject({ seatsTaken: 1, seats: 1 });
  });

  it('nobody invites a helper into the share of another buyer, not even an admin', async () => {
    const t = await p.team(3, 2);
    const b = await p.member(t, 'buyer');
    const c = await p.member(t, 'buyer');
    await db.root(
      `update public.team_members set base_role = 'admin' where team_id = $1 and user_id = $2`,
      [t.id, b]
    );
    const start = await read(t, t.owner);
    await move(t, t.owner, b, 1, of(start, b).seats, 'seats');
    await expect(invite(t, b, c)).rejects.toThrow('PERMISSION_DENIED');
    expect(await invite(t, b, b)).toBeTruthy();
  });

  it('whoever accepts is the helper of the buyer the invitation named', async () => {
    const who = await p.person();
    const place = of(await read(t, t.owner), t.owner).invited[0]!.id;
    await db.root(`update public.team_invitations set state = 'revoked' where id = $1`, [place]);
    const id = await invite(t, t.owner, t.owner, await email(who));
    await db.asUser(who, 'select * from public.accept_invitation($1)', [id]);
    const view = whole(await read(t, t.owner));
    expect(of(view, t.owner).helpers.map(one => one.id)).toEqual([who]);
    expect(of(view, t.owner)).toMatchObject({ seatsTaken: 1, seats: 1 });
    expect((await read<Mine>(t, who)).buyerId).toBe(t.owner);
  });

  it('an address changed since the invitation still comes to its seat', async () => {
    const own = await p.team(2, 1);
    const buyer = await p.member(own, 'buyer');
    await move(own, own.owner, own.owner, 0, 1, 'seats');
    await move(own, own.owner, buyer, 1, 0, 'seats');
    const who = await p.person();
    const id = await invite(own, own.owner, buyer, await email(who));
    await db.root(`update auth.users set email = $2, email_confirmed_at = now() where id = $1`, [
      who,
      `moved-${p.hex().slice(-6)}@pool.test`
    ]);
    await db.asUser(who, 'select * from public.accept_invitation($1)', [id]);
    const view = whole(await read(own, own.owner));
    expect(of(view, buyer).helpers.map(one => one.id)).toEqual([who]);
    expect((await read<Mine>(own, who)).buyerId).toBe(buyer);
  });

  it('an expired invitation needs a seat again to be sent again', async () => {
    const [waiting] = of(await read(t, t.owner), b).invited;
    await db.root(
      `update public.team_invitations
          set created_at = now() - interval '2 days', expires_at = now() - interval '1 hour' where id = $1`,
      [waiting!.id]
    );
    const view = await read(t, t.owner);
    expect(of(view, b)).toMatchObject({ seatsTaken: 1, seats: 2 });
    await move(t, t.owner, b, 1, 2, 'seats');
    await expect(
      db.asUser(b, `select * from public.resend_invitation($1, decode($2, 'hex'))`, [
        waiting!.id,
        p.hex()
      ])
    ).rejects.toThrow('HELPER_SEATS_FULL');
  });

  it('a person added at once needs one too', async () => {
    const who = await p.person();
    const add = async (by: string) =>
      db.root('select * from public.service_direct_add_registered_member($1, $2, $3, $4)', [
        by,
        t.id,
        await email(who),
        'editor'
      ]);
    await expect(add(b)).rejects.toThrow('HELPER_SEATS_FULL');
    await add(t.owner);
    const view = whole(await read(t, t.owner));
    expect(of(view, t.owner).helpers.map(one => one.id)).toContain(who);
    expect(view.freeSeats).toBe(0);
  });
});

describe('a smaller plan', () => {
  it('presses the shares while it lasts: moving one leaves what the others were given', async () => {
    const t = await p.team(2, 10);
    const b = await p.member(t, 'buyer');
    const plan = (extra: number, helpers: number) =>
      db.root(
        `update public.space_tariffs set extra_storage_gb = $2, extra_seats = extra_seats - helper_seats + $3, helper_seats = $3
          where team_id = $1`,
        [t.id, extra, helpers]
      );
    const seen = async () => {
      const view = await read(t, t.owner);
      return [t.owner, b].flatMap(who => [of(view, who).gb, of(view, who).seats]);
    };
    await plan(40, 10);
    const start = await read(t, t.owner);
    expect(start.paidGb).toBe(120);
    await move(t, t.owner, b, 40, of(start, b).gb);
    await move(t, t.owner, t.owner, 80, of(start, t.owner).gb);
    await move(t, t.owner, b, 2, of(start, b).seats, 'seats');
    await move(t, t.owner, t.owner, 8, of(start, t.owner).seats, 'seats');
    expect(await seen()).toEqual([80, 8, 40, 2]);
    await plan(20, 5);
    expect(await seen()).toEqual([60, 4, 30, 1]);
    await move(t, t.owner, t.owner, 50, 60);
    await move(t, t.owner, t.owner, 1, 4, 'seats');
    expect(await seen()).toEqual([50, 1, 30, 1]);
    await plan(40, 10);
    expect(await seen()).toEqual([50, 1, 40, 2]);
  });
});

describe('a helper goes to another buyer', () => {
  it('with their gigabytes and their seat, and nobody else gets less', async () => {
    const t = await p.team(3, 2);
    const b = await p.member(t, 'buyer');
    const c = await p.member(t, 'buyer');
    const helper = await p.member(t, 'helper', b);
    await p.store(t, b, 9.5);
    await p.store(t, helper, 10.2);
    const start = await read(t, t.owner);
    await move(t, t.owner, b, 20, of(start, b).gb);
    await move(t, t.owner, t.owner, 25, of(start, t.owner).gb);
    await move(t, t.owner, t.owner, 1, 0, 'seats');
    const before = whole(await read(t, t.owner));
    expect(before.people.map(person => person.seats).sort()).toEqual([0, 1, 1]);
    const after = whole(await give(t, t.owner, c, helper));
    // 9.5 stay, in 10 whole ones: the rest of the 20 goes.
    expect(of(after, b)).toMatchObject({ gb: 10, takenBytes: String(9.5 * GB), helpers: [] });
    expect(of(after, b)).toMatchObject({ seats: 0, seatsTaken: 0 });
    expect(of(after, c)).toMatchObject({ seats: 1, seatsTaken: 1 });
    expect(of(after, t.owner).seats).toBe(1);
    expect(of(after, c).gb).toBe(of(before, c).gb + 10);
    expect(of(after, c).helpers.map(one => one.id)).toEqual([helper]);
    expect(of(after, t.owner).gb).toBe(25);
    expect(after.freeGb).toBe(before.freeGb);
    expect((await read<Mine>(t, helper)).buyerId).toBe(c);
    await expect(give(t, t.owner, helper, helper)).rejects.toThrow('NOT_FOUND');
    await expect(give(t, t.owner, c, b)).rejects.toThrow('NOT_FOUND');
  });
});

it('parts of a gigabyte that files brought leave the four parts the whole', async () => {
  const t = await p.team(3);
  const b = await p.member(t, 'buyer');
  const c = await p.member(t, 'buyer');
  await p.give(t, { [t.owner]: 30, [b]: 30, [c]: 10 });
  await db.root('select private.pool_carry($1, $2, $3, 500000000)', [t.id, t.owner, b]);
  const view = whole(await read(t, t.owner));
  // 29.5 and 30.5.
  expect([of(view, t.owner).gb, of(view, b).gb, view.freeGb]).toEqual([29, 30, 20]);
  await move(t, t.owner, c, 30, 10);
  await expect(move(t, t.owner, c, 31, 30)).rejects.toThrow('POOL_EMPTY');
  expect(whole(await read(t, t.owner)).freeGb).toBe(0);
});

describe('what a buyer sees', () => {
  let t: Team;
  let b: string;
  let c: string;
  let helper: string;
  let mine: string;
  let theirs: string;
  let catalogs: Record<string, string>;
  beforeAll(async () => {
    t = await p.team(3, 1, 200);
    b = await p.member(t, 'buyer');
    c = await p.member(t, 'buyer');
    helper = await p.member(t, 'helper', b);
    mine = await p.store(t, b, 7);
    await p.store(t, helper, 3);
    theirs = await p.store(t, c, 11);
    catalogs = {
      mine: await p.catalog(t, helper, mine),
      theirs: await p.catalog(t, c, theirs)
    };
    await p.feed(catalogs.mine!, 2_000_000, 0);
    await p.feed(catalogs.theirs!, 5_000_000, 0);
    expect((await p.admit(t, b, 2)).kind).toBe('session');
  });
  /** Nothing of the others: neither a name nor a number that tells of them. */
  const quiet = (answer: unknown) => {
    const text = JSON.stringify(answer);
    for (const secret of [c, t.owner, theirs, catalogs.theirs!, String(11 * GB), '"paidGb"'])
      expect(text).not.toContain(secret);
  };

  it('their share and their files, whichever of them asks', async () => {
    for (const who of [b, helper]) {
      const view = await read<Mine>(t, who);
      quiet(view);
      expect(view).toMatchObject({
        scope: 'share',
        buyerId: b,
        usedBytes: String(10 * GB + 2_000_000),
        reservedBytes: String(2 * GB)
      });
      expect(view.segments.reduce((sum, part) => sum + Number(part.bytes), 0)).toBe(
        Number(view.usedBytes)
      );
      expect(Number(view.freeBytes)).toBe(
        view.gb * GB - Number(view.usedBytes) - Number(view.reservedBytes)
      );
      expect(view.largest.map(file => file.id)[0]).toBe(mine);
      expect(view.largest).toHaveLength(2);
      expect(view.helpers.map(one => one.id)).toEqual([helper]);
    }
  });

  it('the panel of storage says the same, and the page can read it', async () => {
    const summary = (who: string) =>
      ask<Record<string, unknown>>(who, 'select public.get_space_storage_summary($1) as r', [t.id]);
    const own = await summary(b);
    quiet(own);
    expect(parseSpaceStorageSummary(own).ok).toBe(true);
    expect(own).toMatchObject({ scope: 'share', usedBytes: String(10 * GB + 2_000_000) });
    const all = await summary(t.owner);
    expect(all.scope).toBeUndefined();
    expect(Number(all.usedBytes)).toBe(await p.used(t));
  });

  it('the lists of files and of catalogs hold their own', async () => {
    const list = (who: string, category: string) =>
      ask<{ total: number }>(
        who,
        'select public.list_space_storage_items($1, $2, $3, null, null, 50) as r',
        [t.id, category, 'size']
      );
    const files = await list(b, 'materials');
    quiet(files);
    expect(JSON.stringify(files)).toContain(mine);
    expect(files.total).toBe(2);
    expect((await list(t.owner, 'materials')).total).toBe(3);
    const made = await list(b, 'catalogs');
    quiet(made);
    expect(made.total).toBe(1);
    const inside = (who: string, id: string) =>
      ask(who, 'select public.get_catalog_storage_breakdown($1) as r', [id]);
    expect(await inside(b, catalogs.mine!)).toBeTruthy();
    await expect(inside(b, catalogs.theirs!)).rejects.toThrow('PERMISSION_DENIED');
    expect(await inside(t.owner, catalogs.theirs!)).toBeTruthy();
  });

  it('is also told what the whole space holds and has, in three numbers only', async () => {
    const summary = (who: string) =>
      ask<Record<string, unknown>>(who, 'select public.get_space_storage_summary($1) as r', [t.id]);
    const all = await summary(t.owner);
    expect(all).not.toHaveProperty('space');
    for (const who of [b, helper]) {
      const own = await summary(who);
      expect(own.space).toStrictEqual({
        capacityBytes: all.capacityBytes,
        usedBytes: all.usedBytes,
        reservedBytes: all.reservedBytes
      });
      expect(Object.keys(own.space as object).sort()).toEqual([
        'capacityBytes',
        'reservedBytes',
        'usedBytes'
      ]);
      // Beside the three numbers, the answer is the share's and tells of nobody else.
      quiet({ ...own, space: null });
      expect(Number(all.usedBytes)).toBeGreaterThan(Number(own.usedBytes));
    }
  });

  it('their own deleted catalog lies in their trash, and nobody else does', async () => {
    const summary = (who: string) =>
      ask<{
        usedBytes: string;
        trashBytes: string;
        segments: { category: string; bytes: string }[];
      }>(who, 'select public.get_space_storage_summary($1) as r', [t.id]);
    const bytes = (view: { segments: { category: string; bytes: string }[] }, category: string) =>
      Number(view.segments.find(part => part.category === category)!.bytes);
    const list = (who: string, category: string) =>
      ask<{ total: number; items: { id: string }[] }>(
        who,
        'select public.list_space_storage_items($1, $2, $3, null, null, 50) as r',
        [t.id, category, 'size']
      ).then(answer => answer.items.map(item => item.id));
    const before = await summary(b);
    await p.trash(t, catalogs.theirs!);
    expect(await summary(b)).toMatchObject({
      segments: before.segments,
      trashBytes: before.trashBytes
    });
    expect(await list(b, 'trash')).toEqual([]);
    await p.trash(t, catalogs.mine!);
    for (const who of [b, helper]) {
      const after = await summary(who);
      quiet({ ...after, space: null });
      expect(Number(after.usedBytes)).toBe(Number(before.usedBytes) - 2_000_000);
      expect(bytes(after, 'catalogs')).toBe(bytes(before, 'catalogs') - 2_000_000);
      expect(bytes(after, 'trash')).toBe(0);
      expect(Number(after.trashBytes)).toBe(Number(before.trashBytes) + 2_000_000);
      expect(await list(who, 'catalogs')).toEqual([]);
      expect(await list(who, 'trash')).toEqual([catalogs.mine]);
    }
    expect((await list(t.owner, 'trash')).sort()).toEqual([catalogs.mine, catalogs.theirs].sort());
    expect(await list(c, 'trash')).toEqual([catalogs.theirs]);
  });

  it('nothing else a member may ask knows how big the space is', async () => {
    const knows = await db.root<{ name: string }>(
      `select p.proname as name from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and has_function_privilege('authenticated', p.oid, 'execute')
          and p.prosrc ~ '(space_capacity_bytes|space_used_bytes|space_reserved_bytes|space_free_bytes|extra_storage_gb|space_storage_usage|space_author_usage)'
        order by 1`
    );
    // Three are for the staff, two answer of one's own share, and the head of a team of spaces sees
    // how full its spaces are and buys for them. One who is asked into a team is told of one's own space.
    expect(knows.map(row => row.name)).toEqual([
      'admin_crew_candidates',
      'admin_list_storage_r2_pilots_v2',
      'admin_undo_space_tariff_event',
      'ask_team_pool',
      'crew_buy',
      'crew_overview',
      'get_space_storage_summary',
      'my_crew_asks'
    ]);
    const tables = await db.root<{ name: string }>(
      `select c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname in ('public', 'private') and c.relkind in ('r', 'v', 'm')
          and has_table_privilege('authenticated', c.oid, 'select')
          and c.relname ~ '(space_objects|space_storage|space_tariff|tariff|space_pool|author_usage|billing)'
        order by 1`
    );
    expect(tables.map(row => row.name)).toEqual([]);
  });

  it('nobody else may call what is inside', async () => {
    const open = await db.root<{ name: string }>(
      `select p.oid::regprocedure::text as name
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         cross join unnest(array['anon', 'authenticated', 'service_role']) as r(role)
        where has_function_privilege(r.role, p.oid, 'execute')
          and ((n.nspname = 'private' and p.proname like 'pool\\_%')
            or (n.nspname = 'public' and r.role <> 'authenticated' and p.proname in ('get_team_pool',
              'move_pool_share', 'set_pool_manager', 'ask_team_pool', 'decline_pool_ask',
              'set_pool_helper', 'create_helper_invitation')))`
    );
    expect(open).toEqual([]);
  });
});
