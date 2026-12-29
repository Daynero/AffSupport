import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { localPostgres, startLocalPostgres, type LocalPostgres } from './support/local-postgres';
import { describeRequiring } from './support/requires';
import { createTeamTestDb, teamSession, type TeamTestDb } from './support/team-db';
import { trialWorld, type Choice } from './support/team-trial';

/**
 * 20270423100000 and 20270423110000 with two people at the same moment. The first has done its part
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
const share = (h: Head, team: string, gb: number, buyers: number, helpers: number) => (s: Side) =>
  s.w.asPerson(h.user, 'public.crew_share_set($1, $2, $3, $4, $5)', [
    h.team,
    team,
    gb,
    buyers,
    helpers
  ]);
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

/** What was given is never more than what was bought, and nobody has less than their people take. */
async function sound(h: Head) {
  const [now] = await db.root<{ bought: number; given: number; short: number }>(
    `select private.team_own_seat_limit($1) as bought,
            coalesce(sum(s.buyers + s.helpers), 0)::int + private.team_seats_used($1) as given,
            (count(*) filter (where s.buyers + s.helpers < private.team_seats_used(s.team_id)))::int as short
       from private.crew_shares as s where s.home_id = $1 and s.held_from is not null`,
    [h.team]
  );
  expect(now!.given).toBeLessThanOrEqual(now!.bought);
  expect(now!.short).toBe(0);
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

  it('the last place of a joined space: taken away, or somebody is invited to it', async () => {
    for (const first of ['invite', 'less']) {
      const h = await head();
      const j = await joiner();
      await put(h.team, j.team)(a);
      await share(h, j.team, 20, 2, 0)(a);
      const less = share(h, j.team, 20, 1, 0);
      const met = first === 'invite' ? await meet(invite(j), less) : await meet(less, invite(j));
      expect(met.waited).toBe(true);
      expect(met.two.error).toBe(first === 'invite' ? 'CREW_SHARE_IN_USE' : 'SEATS_FULL');
      await sound(h);
    }
  });

  it('two spaces for the last places: one joins', async () => {
    const h = await head(2);
    const [x, y] = [await joiner(2, 'lead'), await joiner(2, 'lead')];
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
      const more = share(h, j.team, 30, 3, 0);
      const met =
        first === 'leaves' ? await meet(drop(j.team), more) : await meet(more, drop(j.team));
      expect(met.waited).toBe(true);
      expect(met.two.error).toBe(first === 'leaves' ? 'WRONG_STATE' : undefined);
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
      // Four people do not come into three places. Those who are in stay, whatever the plan becomes.
      expect(met.two.error).toBe(first === 'joins' ? undefined : 'CREW_NO_SEATS');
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
    const EXPECTED =
      /^(?:CREW_NO_ROOM|CREW_NO_SEATS|CREW_SHARE_IN_USE|WRONG_STATE|SEATS_FULL|CHANGE_SCHEDULED|PRICE_CHANGED)$/u;
    const strange: string[] = [];
    let done = 0;

    async function worker(number: number) {
      const s = await side(number);
      // The same choices on every run; how they interleave is up to the server.
      let state = number * 7919;
      const pick = (below: number) => {
        state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
        return Math.floor((state / 2_147_483_648) * below);
      };
      for (let i = 0; i < 30; i += 1) {
        const j = joiners[pick(joiners.length)]!;
        const acts = [
          put(h.team, j.team),
          put(h.team, j.team),
          drop(j.team),
          share(h, j.team, 10 + pick(40), 1 + pick(4), pick(2)),
          share(h, j.team, 10 + pick(40), 1 + pick(4), 0),
          invite(j),
          edits(h.team, 8 + pick(8)),
          (at: Side) => at.db.root('select private.crew_sync_due()'),
          // The plan may be another one by the time the money comes: then a person looks at it.
          async (at: Side) => {
            const made = await at.w.create(h.user, { team: h.team, buyers: 10 + pick(8) });
            if (!made.ok) throw new Error(made.code);
            const { id, dueCents } = made.invoice!;
            const told = dueCents > 0 ? await at.w.event('paid', id, dueCents) : 'paid';
            if (told !== 'paid' && told !== 'review') throw new Error(told);
          }
        ];
        const said = await settled<unknown>(acts[pick(acts.length)]!(s));
        if (said.error === undefined) done += 1;
        else if (!EXPECTED.test(said.error)) strange.push(said.error);
      }
    }
    await Promise.all([3, 4, 5, 6, 7].map(worker));
    expect(strange).toEqual([]);
    expect(done).toBeGreaterThan(50);
    await w.value('private.crew_sync_due()');
    const [short] = await db.root<{ n: number }>(
      `select count(*)::int as n from private.crew_shares as s
        where s.held_from is not null and s.buyers + s.helpers < private.team_seats_used(s.team_id)`
    );
    expect(short!.n).toBe(0);
    for (const team of own) await drop(team)(a);
    for (const team of own)
      expect([await held(team), await allowed(team), await days(team)]).toEqual([false, true, 20]);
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

  it('is taken out while spaces live on the plan of a head, and goes back in', async () => {
    const h = await head();
    const own = [await joiner(2), await joiner(3)];
    for (const j of own) await put(h.team, j.team)(a);
    expect(await held(own[0]!.team)).toBe(true);
    const names = [
      '20270423100000_team_tariff_trial',
      '20270423110000_team_shares',
      '20270423130000_team_trial_analytics'
    ];
    const file = (kind: string, name: string) =>
      readFileSync(`supabase/${kind}/${name}.sql`, 'utf8');
    for (const name of [...names].reverse()) await db.db.exec(file('rollback', name));
    for (const j of own)
      expect([await allowed(j.team), await days(j.team), await seats(j.team)]).toEqual([
        true,
        20,
        expect.any(Number)
      ]);
    expect(await w.value("to_regclass('private.crew_shares') is null")).toBe(true);
    for (const name of names) await db.db.exec(`begin; ${file('migrations', name)} commit;`);
    expect(await w.value('private.task_cleanup_coverage_verified()')).toBe(true);
  });
});
