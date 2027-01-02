import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { localPostgres, startLocalPostgres, type LocalPostgres } from './support/local-postgres';
import { describeRequiring } from './support/requires';
import { createTeamTestDb, teamSession, type TeamTestDb } from './support/team-db';
import { trialWorld, type Choice } from './support/team-trial';

/**
 * 20270423100000, 20270423110000, 20270430100000 and 20270430110000 with two people at the same moment. The first has done its part
 * and has not committed when the second starts; that needs two connections, which PGlite has not.
 */

interface Side {
  pid: number;
  db: TeamTestDb;
  w: ReturnType<typeof trialWorld>;
}
type Outcome<T> = { value: T; error?: undefined } | { value?: undefined; error: string };
interface Head {
  user: string;
  team: string;
}

let server: LocalPostgres | undefined;
let db: TeamTestDb;
let w: ReturnType<typeof trialWorld>;
let a: Side;
let b: Side;

const settled = <T>(work: Promise<T>): Promise<Outcome<T>> =>
  work.then(
    value => ({ value }),
    (error: Error) => ({ error: error.message })
  );

async function side(number: number): Promise<Side> {
  const session = teamSession(await server!.connect());
  const [row] = await session.root<{ pid: number }>('select pg_backend_pid() as pid');
  return { pid: row!.pid, db: session, w: trialWorld(() => session, number * 10_000) };
}

/** Until this connection stands at a lock, or its work is over. */
async function stands(at: Side, over: () => boolean): Promise<boolean> {
  for (const end = Date.now() + 10_000; Date.now() < end; await delay(5)) {
    if (over()) return false;
    const [row] = await db.root<{ lock: boolean }>(
      `select wait_event_type = 'Lock' as lock from pg_stat_activity where pid = $1`,
      [at.pid]
    );
    if (row?.lock) return true;
  }
  throw new Error('neither waited nor finished');
}

/** `first` is done and not committed when `second` starts. */
async function meet<A, B>(first: (s: Side) => Promise<A>, second: (s: Side) => Promise<B>) {
  let over = false;
  await a.db.root('begin');
  try {
    const one = await first(a);
    const other = settled(second(b)).finally(() => (over = true));
    const waited = await stands(b, () => over);
    await a.db.root('commit');
    return { one, two: await other, waited };
  } catch (error) {
    await a.db.root('rollback');
    throw error;
  }
}

const put = (home: string, team: string) => (s: Side) =>
  s.db.root('select private.crew_put($1, $2, null)', [home, team]);
const drop = (team: string) => (s: Side) => s.db.root('select private.crew_drop($1, null)', [team]);
/** What a place has: gigabytes, and how many may work in the space. */
const give =
  (h: Head, place: string, gb: number, members: number | null = null) =>
  (s: Side) =>
    s.w.asPerson(h.user, 'public.crew_place_set($1, $2, $3, $4)', [h.team, place, gb, members]);
const readdress = (h: Head, place: string, email: string) => (s: Side) =>
  s.w.asPerson(h.user, 'public.crew_place_set($1, $2, null, null, $3)', [h.team, place, email]);
const ask =
  (h: Head, email: string, gb = 30) =>
  (s: Side) =>
    s.w.asPerson<string>(h.user, 'public.crew_place_add($1, $2, $3)', [h.team, email, gb]);
const takeBack = (h: Head, place: string) => (s: Side) =>
  s.w.asPerson(h.user, 'public.crew_take_back($1)', [place]);
const buy =
  (h: Head, people: number, gb: number, place: string | null = null, to: number | null = null) =>
  (s: Side) =>
    s.w.asPerson(h.user, 'public.crew_buy($1, $2, $3, $4, $5)', [h.team, people, gb, place, to]);
const accept = (user: string, place: string, team: string | null) => (s: Side) =>
  s.w.asPerson<{ state: string; team: string }>(user, 'public.crew_accept($1, $2)', [place, team]);
const emailOf = (user: string) =>
  w.value<string>('(select email::text from auth.users where id = $1)', [user]);
const paid = (invoice: string, cents: number) => (s: Side) => s.w.event('paid', invoice, cents);
/** The invoice is there and nobody has paid it yet. */
async function invoice(h: Head, choice: Omit<Choice, 'team'>) {
  const made = await w.create(h.user, { team: h.team, ...choice });
  expect(made, JSON.stringify(made)).toMatchObject({ ok: true });
  return paid(made.invoice!.id, made.invoice!.dueCents);
}
/** By hand of a Soty administrator, in the way of the panel. */
const edits = (team: string, extra: number) => async (s: Side) => {
  const staff = await w.staff();
  return s.w.asPerson(
    staff,
    `public.admin_mutate_space_tariff((select id from public.space_tariffs where team_id = $1), gen_random_uuid(),
       (select updated_at from public.space_tariffs where team_id = $1), 'update', $2::jsonb)`,
    [
      team,
      JSON.stringify({
        plan: 'lead',
        endsOn: await s.w.value('(private.kyiv_today() + 60)::text'),
        extraSeats: extra,
        note: null,
        externalRef: null
      })
    ]
  );
};

/** On the trial, with «Team» for sixty days and places for so many beside the two that come with it. */
async function head(extra = 8): Promise<Head> {
  const h = await w.head();
  await w.own(h.team, h.user, 'lead', 60);
  await db.root('update public.space_tariffs set extra_seats = $2 where team_id = $1', [
    h.team,
    extra
  ]);
  await w.bought(h.user, h.team);
  return h;
}
/** With a plan that does not end, for so many people with 30 GB each. */
async function standing(people: number): Promise<Head> {
  const user = await w.person();
  const team = await w.space(user);
  await db.root('select private.crew_standing_begin($1, $2, $3)', [team, people, people * 30]);
  return { user, team };
}
async function joiner(people = 1, plan = 'solo'): Promise<Head> {
  const user = await w.person();
  const team = await w.space(user);
  await w.own(team, user, plan, 20);
  await db.root('update public.space_tariffs set extra_seats = $2 where team_id = $1', [
    team,
    Math.max(0, people - 2)
  ]);
  for (let i = 1; i < people; i += 1)
    await db.root(
      `insert into public.team_members (team_id, user_id, base_role, seat_kind) values ($1, $2, 'editor', 'buyer')`,
      [team, await w.person()]
    );
  return { user, team };
}
let letters = 0;
const invite = (h: Head) => async (s: Side) => {
  letters += 1;
  await s.db.asUser(
    h.user,
    `select id from public.create_invitation($1, $2, 'editor', decode($3, 'hex'))`,
    [h.team, `guest-${letters}@trial.test`, letters.toString(16).padStart(64, '0')]
  );
};
const held = (team: string) => w.value<boolean>('private.crew_held($1)', [team]);
const allowed = (team: string) => w.value<boolean>('private.team_workspace_allowed($1)', [team]);
const seats = (team: string) => w.value<number>('private.team_seat_limit($1)', [team]);
const days = (team: string) =>
  w.value<number>(
    '(select ends_on - private.kyiv_today() from public.space_tariffs where team_id = $1 and revoked_at is null)',
    [team]
  );

/** What was given is never more than what was bought, and nobody has less than is taken there. */
async function sound(h: Head) {
  const [now] = await db.root<{ gb: number; people: number; short: number }>(
    `select free.gb, free.people,
            (select count(*)::int from private.crew_shares as s
              cross join lateral private.crew_brings(s.team_id) as b
              where s.home_id = $1 and s.held_from is not null
                and (s.gb < b.used_gb or s.members < b.people)) as short
       from private.crew_free($1) as free`,
    [h.team]
  );
  expect(now!.gb).toBeGreaterThanOrEqual(0);
  expect(now!.people).toBeGreaterThanOrEqual(0);
  expect(now!.short).toBe(0);
}
const places = (h: Head) => w.count('private.crew_shares where home_id = $1', [h.team]);
const plan = (h: Head) =>
  w.value('(select to_jsonb(pool) from private.crew_pool($1) as pool)', [h.team]);

/** Five people who press whatever there is: the same choices on every run, interleaved by the server. */
async function crowd(
  numbers: number[],
  expected: RegExp,
  acts: (pick: (below: number) => number) => ((at: Side) => Promise<unknown>)[]
) {
  const strange: string[] = [];
  let done = 0;
  await Promise.all(
    numbers.map(async number => {
      const s = await side(number);
      let state = number * 7919;
      const pick = (below: number) => {
        state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
        return Math.floor((state / 2_147_483_648) * below);
      };
      for (let i = 0; i < 30; i += 1) {
        const all = acts(pick);
        const said = await settled<unknown>(all[pick(all.length)]!(s));
        if (said.error === undefined) done += 1;
        else if (!expected.test(said.error)) strange.push(said.error);
      }
    })
  );
  expect(strange).toEqual([]);
  expect(done).toBeGreaterThan(50);
}

describeRequiring(localPostgres, 'two at the same moment on a plan without money', () => {
  beforeAll(async () => {
    server = await startLocalPostgres();
    db = await createTeamTestDb({ connection: await server.connect() });
    w = trialWorld(() => db, 0);
    [a, b] = [await side(1), await side(2)];
    await w.turn(true);
  }, 240_000);
  afterAll(async () => {
    await server?.stop();
  });

  it('one invoice paid twice is one month', async () => {
    const h = await w.head();
    const pays = await invoice(h, { buyers: 3 });
    const met = await meet(pays, pays);
    expect(met).toMatchObject({ one: 'paid', waited: true });
    expect(met.two.error).toBeUndefined();
    const once = await days(h.team);
    expect(once).toBeGreaterThan(26);
    expect(once).toBeLessThan(32);
    expect(await w.count('public.tariff_payments')).toBe(0);
  });

  it('two invoices paid at once: both count, the plan before is kept once', async () => {
    const h = await w.head();
    await w.own(h.team, h.user, 'solo', 10);
    const pays = [await invoice(h, { buyers: 3 }), await invoice(h, { buyers: 5 })];
    const met = await meet(pays[0]!, pays[1]!);
    expect(met.waited).toBe(true);
    expect(met.two.error).toBeUndefined();
    await w.turn(false);
    try {
      expect(await w.tariff(h.team)).toMatchObject({ plan_code: 'solo', days: 10 });
    } finally {
      await w.turn(true);
    }
  });

  it('the last free chair of a joined space: taken away, or somebody is invited to it', async () => {
    for (const first of ['invite', 'less']) {
      const h = await head();
      const j = await joiner();
      await put(h.team, j.team)(a);
      await give(h, j.team, 20, 2)(a);
      const less = give(h, j.team, 20, 1);
      const met = first === 'invite' ? await meet(invite(j), less) : await meet(less, invite(j));
      expect(met.waited).toBe(true);
      expect(met.two.error).toBe(first === 'invite' ? 'CREW_SHARE_IN_USE' : 'SEATS_FULL');
      await sound(h);
    }
  });

  it('two spaces for the last place: one joins', async () => {
    const h = await head(0);
    const [x, y] = [await joiner(), await joiner()];
    const met = await meet(put(h.team, x.team), put(h.team, y.team));
    expect(met).toMatchObject({ waited: true, two: { error: 'CREW_NO_SEATS' } });
    expect([await held(x.team), await held(y.team)]).toEqual([true, false]);
    await sound(h);
  });

  it('a space leaves while its share is changed', async () => {
    for (const first of ['leaves', 'share']) {
      const h = await head();
      const j = await joiner();
      await put(h.team, j.team)(a);
      const more = give(h, j.team, 40, 60);
      const met =
        first === 'leaves' ? await meet(drop(j.team), more) : await meet(more, drop(j.team));
      expect(met.waited).toBe(true);
      expect(met.two.error).toBe(first === 'leaves' ? 'NOT_FOUND' : undefined);
      expect([await held(j.team), await allowed(j.team), await days(j.team)]).toEqual([
        false,
        true,
        20
      ]);
    }
  });

  it('a space leaves while the head pays for more', async () => {
    for (const first of ['leaves', 'pays']) {
      const h = await w.head();
      await w.pay(h.user, { team: h.team, buyers: 5 });
      const j = await joiner();
      await put(h.team, j.team)(a);
      const pays = await invoice(h, { buyers: 9 });
      const met =
        first === 'leaves' ? await meet(drop(j.team), pays) : await meet(pays, drop(j.team));
      expect(met.waited).toBe(true);
      expect(met.two.error).toBeUndefined();
      expect([await held(j.team), await allowed(j.team), await days(j.team)]).toEqual([
        false,
        true,
        20
      ]);
      await sound(h);
    }
  });

  it('a space joins while a Soty administrator changes the plan of the head', async () => {
    for (const first of ['joins', 'edits']) {
      const h = await head(4);
      const j = await joiner(4, 'lead');
      const joins = put(h.team, j.team);
      const met =
        first === 'joins'
          ? await meet(joins, edits(h.team, 1))
          : await meet(edits(h.team, 1), joins);
      expect(met.waited).toBe(true);
      // 120 GB do not come into the 60 that are free. Who is in stays, whatever the plan becomes.
      expect(met.two.error).toBe(first === 'joins' ? undefined : 'CREW_NO_ROOM');
      expect(await held(j.team)).toBe(first === 'joins');
      expect(await seats(j.team)).toBeGreaterThanOrEqual(4);
      expect(await allowed(j.team)).toBe(true);
    }
  });

  it('a space joins while the trial is switched off', async () => {
    for (const first of ['joins', 'off']) {
      const h = await w.head();
      await w.own(h.team, h.user, 'solo', 10);
      await w.pay(h.user, { team: h.team, buyers: 5 });
      const j = await joiner();
      const staff = await w.staff();
      const off = (s: Side) => s.w.asPerson(staff, 'public.admin_set_billing_trial($1)', [false]);
      const joins = put(h.team, j.team);
      const met = first === 'joins' ? await meet(joins, off) : await meet(off, joins);
      try {
        expect(met.waited).toBe(true);
        expect(met.two.error).toBeUndefined();
        expect([await held(j.team), await allowed(j.team), await days(j.team)]).toEqual([
          false,
          true,
          20
        ]);
        expect(await w.tariff(h.team)).toMatchObject({ plan_code: 'solo', days: 10 });
      } finally {
        await w.turn(true);
      }
    }
  });

  it('a space joins while the «money» of the head is given back', async () => {
    for (const first of ['joins', 'back']) {
      const h = await w.head();
      await w.own(h.team, h.user, 'solo', 10);
      const bill = await w.pay(h.user, { team: h.team, buyers: 5 });
      const j = await joiner();
      const back = (s: Side) => s.w.event('refunded', bill);
      const joins = put(h.team, j.team);
      const met = first === 'joins' ? await meet(joins, back) : await meet(back, joins);
      expect(met.waited).toBe(true);
      expect(met.two.error).toBeUndefined();
      expect([await held(j.team), await allowed(j.team), await days(j.team)]).toEqual([
        false,
        true,
        20
      ]);
      expect(await w.tariff(h.team)).toMatchObject({ plan_code: 'solo', days: 10 });
    }
  });

  it('a space leaves while its days are told to go by', async () => {
    const say = (on: boolean) => (s: Side) =>
      s.db.root('update private.billing_settings set crew_days_stand = $1', [on]);
    for (const first of ['leaves', 'says']) {
      const h = await head();
      const j = await joiner();
      await db.root('select private.crew_put($1, $2, null)', [h.team, j.team]);
      await db.root('update private.crew_shares set held_from = held_from - 5 where team_id = $1', [
        j.team
      ]);
      try {
        const met =
          first === 'leaves'
            ? await meet(drop(j.team), say(false))
            : await meet(say(false), drop(j.team));
        expect(met.waited).toBe(true);
        expect(met.two.error).toBeUndefined();
        // The five days that stood are given back once, whoever was the first.
        expect([await held(j.team), await days(j.team)]).toEqual([false, 25]);
      } finally {
        await db.root('update private.billing_settings set crew_days_stand = true');
      }
    }
  });

  it('everybody at once: nobody stops anybody for good, and the places hold', async () => {
    const h = await w.head();
    await w.pay(h.user, { team: h.team, buyers: 14 });
    const joiners = [await joiner(), await joiner(), await joiner(2, 'lead')];
    const own = joiners.map(j => j.team);
    await crowd(
      [3, 4, 5, 6, 7],
      /^(?:CREW_NO_ROOM|CREW_NO_SEATS|CREW_SHARE_IN_USE|WRONG_STATE|NOT_FOUND|SEATS_FULL|CHANGE_SCHEDULED|PRICE_CHANGED)$/u,
      pick => {
        const j = joiners[pick(joiners.length)]!;
        return [
          put(h.team, j.team),
          put(h.team, j.team),
          drop(j.team),
          give(h, j.team, 10 + pick(40), 1 + pick(4)),
          give(h, j.team, 10 + pick(40)),
          invite(j),
          edits(h.team, 8 + pick(8)),
          at => at.db.root('select private.crew_sync_due()'),
          // The plan may be another one by the time the money comes: then a person looks at it.
          async at => {
            const made = await at.w.create(h.user, { team: h.team, buyers: 10 + pick(8) });
            if (!made.ok) throw new Error(made.code);
            const { id, dueCents } = made.invoice!;
            const told = dueCents > 0 ? await at.w.event('paid', id, dueCents) : 'paid';
            if (told !== 'paid' && told !== 'review') throw new Error(told);
          }
        ];
      }
    );
    await w.value('private.crew_sync_due()');
    await sound(h);
    for (const team of own) await drop(team)(a);
    for (const team of own)
      expect([await held(team), await allowed(team), await days(team)]).toEqual([false, true, 20]);
  }, 120_000);

  it('two pages say yes to one invitation: one space, one place, and no error', async () => {
    for (const from of ['nothing', 'guest', 'own']) {
      const h = await standing(4);
      const user = await w.person();
      const team = from === 'own' ? await w.space(user) : null;
      const place = await ask(h, await emailOf(user))(a);
      await db.root('update private.guest_space_settings set enabled = $1', [from === 'guest']);
      try {
        const met = await meet(accept(user, place, team), accept(user, place, team));
        expect(met.waited).toBe(true);
        expect(met.two.error).toBeUndefined();
        expect(met.two.value).toEqual(met.one);
        expect(met.one.state).toBe('in');
      } finally {
        await db.root('update private.guest_space_settings set enabled = false');
      }
      expect([await w.count('public.teams where owner_id = $1', [user]), await places(h)]).toEqual([
        1, 1
      ]);
      await sound(h);
    }
  });

  it('one space says yes to two teams: it is in the first of them', async () => {
    const [h, other] = [await standing(4), await standing(4)];
    const j = await joiner();
    const email = await emailOf(j.user);
    const [here, there] = [await ask(h, email)(a), await ask(other, email)(a)];
    const met = await meet(accept(j.user, here, j.team), accept(j.user, there, j.team));
    expect(met).toMatchObject({ waited: true, two: { error: 'WRONG_STATE' } });
    expect(await w.value('private.space_home($1)', [j.team])).toBe(h.team);
    // The other invitation waits on, for another space of the same person.
    expect(await places(other)).toBe(1);
  });

  it('an invitation is taken back while the person says yes', async () => {
    for (const first of ['yes', 'back']) {
      const h = await standing(4);
      const user = await w.person();
      const place = await ask(h, await emailOf(user))(a);
      const yes = accept(user, place, null);
      const met =
        first === 'yes' ? await meet(yes, takeBack(h, place)) : await meet(takeBack(h, place), yes);
      expect(met.waited).toBe(true);
      expect(met.two.error).toBe(first === 'yes' ? undefined : 'NOT_FOUND');
      // Nothing is left behind of a yes that came too late.
      const n = first === 'yes' ? 1 : 0;
      expect([await w.count('public.teams where owner_id = $1', [user]), await places(h)]).toEqual([
        n,
        n
      ]);
    }
  });

  it('an invitation gets another address while the person of the old one says yes', async () => {
    for (const first of ['yes', 'address']) {
      const h = await standing(4);
      const j = await joiner();
      const place = await ask(h, await emailOf(j.user))(a);
      const yes = accept(j.user, place, j.team);
      const moves = readdress(h, place, `other-${first}@trial.test`);
      const met = first === 'yes' ? await meet(yes, moves) : await meet(moves, yes);
      expect(met.waited).toBe(true);
      expect(met.two.error).toBe(first === 'yes' ? 'WRONG_STATE' : 'NOT_FOUND');
      expect(await held(j.team)).toBe(first === 'yes');
    }
  });

  /** Somebody who has said yes with more than their place holds. */
  async function waiting() {
    const h = await standing(4);
    const user = await w.person();
    await db.root(
      'insert into public.storage_r2_pilots (user_id, max_space_bytes, max_spaces) values ($1, 100000000000, 3)',
      [user]
    );
    const team = await w.space(user);
    await db.root(
      `insert into public.space_storage_usage (team_id, category, bytes, objects) values ($1, 'materials', 50000000000, 1)
       on conflict (team_id, category) do update set bytes = excluded.bytes`,
      [team]
    );
    const place = await ask(h, await emailOf(user), 10)(a);
    expect(await accept(user, place, team)(a)).toMatchObject({ state: 'waits' });
    return { h, user, team, place };
  }

  it('a person brings their first space while the head gives them room: nobody is stopped', async () => {
    const { h, user, team, place } = await waiting();
    await db.root('insert into private.guest_spaces (user_id, team_id) values ($1, $2)', [
      user,
      team
    ]);
    // Named as it was made: saying yes renames it.
    await db.root(
      'update public.teams set name = (select space_name from private.guest_space_settings where singleton) where id = $1',
      [team]
    );
    const gate = await side(50);
    await gate.db.root('begin');
    await gate.db.root('select 1 from public.teams where id = $1 for update', [h.team]);
    const gives = settled(give(h, place, 60)(b));
    await stands(b, () => false);
    const comes = settled(accept(user, place, team)(a));
    await stands(a, () => false);
    await gate.db.root('commit');
    expect([(await gives).error, (await comes).error]).toEqual([undefined, undefined]);
    expect(await held(team)).toBe(true);
  });

  it('the head gives room while the space that waits for it goes to another person', async () => {
    const { h, user, team, place } = await waiting();
    const other = await w.person();
    await db.root(
      'insert into public.storage_r2_pilots (user_id, max_space_bytes, max_spaces) values ($1, 100000000000, 3)',
      [other]
    );
    await db.root(
      "insert into public.team_members (team_id, user_id, base_role) values ($1, $2, 'admin')",
      [team, other]
    );
    const met = await meet(
      s => s.w.asPerson(user, "public.transfer_ownership($1, $2, 'admin')", [team, other]),
      give(h, place, 60)
    );
    expect([met.waited, met.two.error]).toEqual([true, undefined]);
    expect(await held(team)).toBe(false);
  });

  it('two people are added to the last place, or one of them twice', async () => {
    const h = await standing(2);
    const last = await meet(ask(h, 'one@trial.test'), ask(h, 'two@trial.test'));
    expect(last).toMatchObject({ waited: true, two: { error: 'CREW_NO_SEATS' } });
    const other = await standing(4);
    const same = await meet(ask(other, 'one@trial.test'), ask(other, 'one@trial.test'));
    expect(same).toMatchObject({ waited: true, two: { value: same.one } });
    expect([await places(h), await places(other)]).toEqual([1, 1]);
  });

  it('more is bought from two pages: the same number once, and never under what is given', async () => {
    const h = await standing(3);
    const j = await joiner();
    await put(h.team, j.team)(a);
    await ask(h, 'waits@trial.test')(a);
    const ten = buy(h, 3, 100, j.team, 40);
    const met = await meet(ten, ten);
    expect(met.waited).toBe(true);
    expect(met.two.error).toBeUndefined();
    expect(await plan(h)).toEqual({ gb: 100, people: 3 });
    expect(await w.value('private.space_capacity_bytes($1)', [j.team])).toBe(40_000_000_000);
    // A page that has not seen the fourth person: they have a place by now.
    const fourth = async (s: Side) => {
      await buy(h, 4, 130)(s);
      return ask(h, 'fourth@trial.test')(s);
    };
    const late = await meet(fourth, buy(h, 3, 110));
    expect(late).toMatchObject({ waited: true, two: { error: 'CREW_SHARE_IN_USE' } });
    expect(await plan(h)).toEqual({ gb: 130, people: 4 });
    await sound(h);
  });

  it('everybody at once on a plan that stays: nobody is stopped for good', async () => {
    const h = await standing(5);
    const all = await Promise.all([1, 2, 3, 4, 5, 6].map(() => joiner()));
    const emails = await Promise.all(all.map(j => emailOf(j.user)));
    const waiting = () =>
      db.root<{ id: string; email: string }>(
        'select id, email from private.crew_shares where home_id = $1 and team_id is null order by email',
        [h.team]
      );
    await crowd(
      [8, 9, 10, 11, 12],
      /^(?:CREW_NO_ROOM|CREW_NO_SEATS|CREW_SHARE_IN_USE|CREW_ASKED|WRONG_STATE|NOT_FOUND)$/u,
      pick => {
        const i = pick(all.length);
        const j = all[i]!;
        const of = async (
          act: (place: string, whose: number) => (at: Side) => Promise<unknown>,
          at: Side
        ) => {
          const waits = await waiting();
          const one = waits[pick(Math.max(1, waits.length))];
          return one && act(one.id, emails.indexOf(one.email))(at);
        };
        return [
          ask(h, emails[i]!, 10 + 10 * pick(3)),
          ask(h, emails[i]!, 10 + 10 * pick(3)),
          at => of((place, whose) => accept(all[whose]!.user, place, all[whose]!.team), at),
          at => of((place, whose) => accept(all[whose]!.user, place, all[whose]!.team), at),
          at => of(place => takeBack(h, place), at),
          at => of(place => give(h, place, 10 * pick(6)), at),
          drop(j.team),
          give(h, j.team, 10 * pick(6), 1 + pick(60)),
          buy(h, 4 + pick(4), 240 + 10 * pick(5)),
          at => at.db.root('select private.crew_sync_due()')
        ];
      }
    );
    await sound(h);
    for (const j of all) await drop(j.team)(a);
    for (const j of all)
      expect([await held(j.team), await allowed(j.team), await days(j.team)]).toEqual([
        false,
        true,
        20
      ]);
    expect(await w.value('(select private.crew_stays($1))', [h.team])).toBe(true);
  }, 120_000);

  /** The plan is on the old Google Drive space, and there are two new ones. */
  async function moved() {
    const { user, team: old } = await joiner(3);
    const teams = [await w.space(user), await w.space(user)];
    const set = async (sql: string, args: unknown[]) => {
      await db.root('set session_replication_role = replica');
      await db.root(sql, args);
      await db.root('set session_replication_role = origin');
    };
    await set(`update public.teams set storage_backend = 'drive' where id = $1`, [old]);
    await set(
      `delete from public.team_members where team_id = $1 and user_id <> (select owner_id from public.teams where id = $1)`,
      [old]
    );
    return { user, old, teams };
  }

  it('two new spaces come with one plan of an old one: it stands for one of them', async () => {
    const [h, other] = [await head(20), await head(20)];
    const { old, teams } = await moved();
    const met = await meet(put(h.team, teams[0]!), put(other.team, teams[1]!));
    expect(met.waited).toBe(true);
    expect(met.two.error).toBeUndefined();
    const rows = await db.root<{ team_id: string }>(
      'select team_id from private.crew_shares where plan_id = $1 and held_from is not null',
      [old]
    );
    expect(rows).toEqual([{ team_id: teams[0] }]);
    for (const team of teams) await drop(team)(a);
    expect(await days(old)).toBe(20);
  });

  it.each([true, false])(
    'an old space is deleted while the new one joins or leaves (deleted first: %s)',
    async deleted => {
      const h = await head(20);
      const { user, old, teams } = await moved();
      const gone = (s: Side) => s.w.asPerson(user, 'public.delete_space($1)', [old]);
      for (const step of [put(h.team, teams[0]!), drop(teams[0]!)]) {
        const met = await (deleted ? meet(gone, step) : meet(step, gone));
        expect(met.two.error).toBeUndefined();
      }
      // One plan, with its twenty days, wherever it waits now.
      const left = await db.root<{ days: number }>(
        `select ends_on - private.kyiv_today() as days from public.space_tariffs where owner_id = $1 and revoked_at is null`,
        [user]
      );
      expect(left).toEqual([{ days: 20 }]);
      expect(await held(teams[0]!)).toBe(false);
    }
  );

  /** Somebody is in the middle of reading the spaces: the work waits for them, and nobody else waits for it. */
  async function unseen(work: () => Promise<unknown>) {
    await a.db.root('begin');
    await a.db.root('select count(*) from public.teams');
    let over = false;
    const end = settled(work()).finally(() => (over = true));
    await b.db.root("set lock_timeout = '200ms'");
    try {
      for (const until = Date.now() + 1_500; Date.now() < until; await delay(10)) {
        expect(over).toBe(false);
        await b.db.root('select count(*) from public.teams where id is null');
      }
    } finally {
      await a.db.root('commit');
      await end;
      await b.db.root('reset lock_timeout');
    }
    expect((await end).error).toBeUndefined();
  }

  it('is taken out while spaces live on the plan of a head, and goes back in', async () => {
    const h = await head();
    const own = [await joiner(2), await joiner(3)];
    const people = '20270430100000_team_people';
    const places = '20270430110000_team_people_places';
    const quiet = '20270504100000_a_quiet_place_in_a_team';
    const names = [
      '20270423100000_team_tariff_trial',
      '20270423110000_team_shares',
      '20270423130000_team_trial_analytics'
    ];
    const file = (kind: string, name: string) =>
      readFileSync(`supabase/${kind}/${name}.sql`, 'utf8');
    // The places of people do not fit into the table there was before: everybody leaves first.
    for (const { home } of await db.root<{ home: string }>(
      'select home_id as home from private.crew_standing'
    ))
      await db.root('select private.crew_standing_end($1)', [home]);
    for (const { team } of await db.root<{ team: string }>(
      'select team_id as team from private.crew_spaces where team_id <> home_id'
    ))
      await drop(team)(a);
    await db.root('delete from private.crew_shares where team_id is null');
    // The last one laid is the first one taken out, and the last one put back.
    await db.db.exec(file('rollback', quiet));
    await db.db.exec(file('rollback', places));
    await unseen(() => db.db.exec(file('rollback', people)));
    for (const j of own) await put(h.team, j.team)(a);
    expect(await held(own[0]!.team)).toBe(true);
    for (const name of [...names].reverse()) await db.db.exec(file('rollback', name));
    for (const j of own)
      expect([await allowed(j.team), await days(j.team), await seats(j.team)]).toEqual([
        true,
        20,
        expect.any(Number)
      ]);
    expect(await w.value("to_regclass('private.crew_shares') is null")).toBe(true);
    for (const name of names) await db.db.exec(`begin; ${file('migrations', name)} commit;`);
    await unseen(() => db.db.exec(`begin; ${file('migrations', people)} commit;`));
    await db.db.exec(`begin; ${file('migrations', places)} commit;`);
    await db.db.exec(`begin; ${file('migrations', quiet)} commit;`);
    expect(await w.value('private.task_cleanup_coverage_verified()')).toBe(true);
  });
});
