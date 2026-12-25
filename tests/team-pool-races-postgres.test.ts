import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { localPostgres, startLocalPostgres, type LocalPostgres } from './support/local-postgres';
import { describeRequiring } from './support/requires';
import { createTeamTestDb, teamSession, type TeamTestDb } from './support/team-db';
import { GB, pool, type Answer, type Team } from './support/team-pool';

/**
 * 20270328100000 to 20270328120000 with two people at the same moment. The first has done their part
 * and has not committed when the second starts; whoever comes second must see it. That needs two
 * connections, which PGlite has not.
 */

interface Side {
  pid: number;
  db: TeamTestDb;
  p: ReturnType<typeof pool>;
}
interface Person {
  id: string;
  takenBytes: string;
  gb: number;
  seatsTaken: number;
  seats: number;
}
interface Pool {
  paidGb: number;
  commonGb: number;
  freeGb: number;
  overGb: number;
  seats: number;
  freeSeats: number;
  people: Person[];
}
type Outcome<T> = { value: T; error?: undefined } | { value?: undefined; error: string };

let server: LocalPostgres | undefined;
let db: TeamTestDb;
let p: ReturnType<typeof pool>;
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
  return { pid: row!.pid, db: session, p: pool(session, number * 1_000_000) };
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
  throw new Error('neither done nor waiting');
}

/** The crowd is through in seconds. Past half a minute: who stands, and behind whom. */
async function inTime(work: Promise<unknown>): Promise<void> {
  const over = new AbortController();
  const late = async () => {
    await delay(30_000, undefined, { signal: over.signal });
    const rows = await db.root<{ said: string }>(
      `select concat_ws(' ', pid, state, wait_event_type, wait_event, 'behind', pg_blocking_pids(pid)::text,
                round(extract(epoch from clock_timestamp() - query_start)::numeric, 1), left(query, 90)) as said
         from pg_stat_activity where backend_type = 'client backend' and pid <> pg_backend_pid()`
    );
    throw new Error(['not through in 30 s', ...rows.map(row => row.said)].join('\n'));
  };
  try {
    await Promise.race([work, late()]);
  } finally {
    over.abort();
  }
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

const ask = async <T>(s: Side, who: string, sql: string, params: unknown[]) =>
  (await s.db.asUser<{ r: T }>(who, sql, params))[0]?.r as T;
type Kind = 'storage' | 'seats';
const move =
  (t: Team, who: string, buyer: string, value: number, from: number, kind: Kind = 'storage') =>
  (s: Side) =>
    ask<Pool>(s, who, 'select public.move_pool_share($1, $2, $3, $4, $5) as r', [
      t.id,
      buyer,
      kind,
      value,
      from
    ]);
const upload = (t: Team, who: string, gb: number) => (s: Side) => s.p.admit(t, who, gb);
const invite = (t: Team, who: string, buyer: string | null, email?: string) => async (s: Side) => {
  const token = s.p.hex();
  const to = email ?? `i${Number.parseInt(token, 16)}@pool.test`;
  const [row] = await s.db.asUser<{ id: string }>(
    who,
    buyer
      ? `select id from public.create_helper_invitation($1, $2, 'editor', decode($3, 'hex'), $4)`
      : `select id from public.create_invitation($1, $2, 'editor', decode($3, 'hex'))`,
    buyer ? [t.id, to, token, buyer] : [t.id, to, token]
  );
  return row!.id;
};
const accept = (who: string, invitation: string) => (s: Side) =>
  s.db.asUser(who, 'select id from public.accept_invitation($1)', [invitation]);
const helps = (t: Team, buyer: string, helper: string) => (s: Side) =>
  ask<Pool>(s, t.owner, 'select public.set_pool_helper($1, $2, $3) as r', [t.id, buyer, helper]);
const runs = (t: Team, who: string | null) => (s: Side) =>
  ask<Pool>(s, t.owner, 'select public.set_pool_manager($1, $2) as r', [t.id, who]);

const email = (who: string) =>
  p.one<string>('select email::text as r from auth.users where id = $1', [who]);
const view = (t: Team) =>
  db
    .asUser<{ r: Pool }>(t.owner, 'select public.get_team_pool($1) as r', [t.id])
    .then(rows => rows[0]!.r);

/** The parts are the whole, nobody holds more than their part, and the ledger is the files. */
async function sound(t: Team): Promise<Pool> {
  const now = await view(t);
  const given = now.people.reduce((sum, person) => sum + person.gb, 0);
  expect(given + now.commonGb + now.freeGb).toBe(now.paidGb);
  expect(now.overGb).toBe(0);
  for (const person of now.people) {
    expect(Number(person.takenBytes)).toBeLessThanOrEqual(person.gb * GB);
    expect(person.seatsTaken).toBeLessThanOrEqual(person.seats);
  }
  expect(now.people.reduce((sum, person) => sum + person.seats, 0) + now.freeSeats).toBe(now.seats);
  const [ledger] = await db.root<{ counted: string; stored: string }>(
    `select coalesce((select jsonb_object_agg(x.user_id, x.bytes) from (
              select u.user_id, sum(u.bytes) as bytes from private.space_author_usage as u
               where u.team_id = $1 group by 1 having sum(u.bytes) > 0) as x), '{}')::text as counted,
            coalesce((select jsonb_object_agg(x.charged_to, x.bytes) from (
              select o.charged_to, sum(o.byte_size) as bytes from public.space_objects as o
               where o.team_id = $1 and o.usage_category is not null group by 1) as x), '{}')::text as stored`,
    [t.id]
  );
  expect(ledger!.counted).toBe(ledger!.stored);
  return now;
}
const of = (now: Pool, who: string) => now.people.find(person => person.id === who)!;

describeRequiring(localPostgres, 'two people at the same moment', () => {
  beforeAll(async () => {
    server = await startLocalPostgres();
    db = await createTeamTestDb({ connection: await server.connect() });
    p = pool(db);
    await p.openPaying();
    await db.root(
      "update private.catalog_video_r2_config set enabled = true, public_origin = 'https://videos.test', policy_confirmed_at = clock_timestamp()"
    );
    [a, b] = [await side(1), await side(2)];
  }, 240_000);
  afterAll(async () => {
    await server?.stop();
  });

  it('two files for the last gigabytes: one gets in, whichever of the buyer and their helper is first', async () => {
    for (const first of ['buyer', 'helper']) {
      const t = await p.team(2, 1);
      const buyer = await p.member(t, 'buyer');
      const helper = await p.member(t, 'helper', buyer);
      const [x, y] = first === 'buyer' ? [buyer, helper] : [helper, buyer];
      const met = await meet(upload(t, x, 20), upload(t, y, 20));
      expect(met.waited).toBe(true);
      expect(met.one.kind).toBe('session');
      expect(met.two.value).toMatchObject({ kind: 'quota', share: true, freeBytes: `${11 * GB}` });
      await sound(t);
    }
  });

  it('a file and the slider that goes down: whoever is second is refused', async () => {
    const t = await p.team(2);
    const buyer = await p.member(t, 'buyer');
    const down = move(t, t.owner, buyer, 10, 30);
    const late = await meet(upload(t, buyer, 20), down);
    expect(late).toMatchObject({ waited: true, two: { error: 'SHARE_IN_USE' } });
    expect(of(await sound(t), buyer).gb).toBe(30);

    const early = await meet(move(t, t.owner, t.owner, 10, 30), upload(t, t.owner, 20));
    expect(early.waited).toBe(true);
    expect(early.two.value).toMatchObject({ kind: 'quota', share: true, freeBytes: `${10 * GB}` });
    expect(of(await sound(t), t.owner).gb).toBe(10);
  });

  it('two who run the pool: the last free gigabytes are given once', async () => {
    const t = await p.team(2, 0, 10);
    const buyer = await p.member(t, 'buyer');
    await runs(t, buyer)(b);
    await move(t, t.owner, buyer, 30, 35)(b);
    const last = await meet(move(t, t.owner, t.owner, 40, 35), move(t, buyer, buyer, 35, 30));
    expect(last).toMatchObject({ waited: true, two: { error: 'POOL_EMPTY' } });
    expect((await sound(t)).freeGb).toBe(0);
    // The same slider: the second one has seen a number that is no more.
    const same = await meet(move(t, t.owner, buyer, 25, 30), move(t, buyer, buyer, 20, 30));
    expect(same).toMatchObject({ waited: true, two: { error: 'POOL_CHANGED' } });
    expect(of(await sound(t), buyer).gb).toBe(25);
    // Relieved of it a moment ago: the page still shows the slider.
    const gone = await meet(runs(t, null), move(t, buyer, buyer, 30, 25));
    expect(gone).toMatchObject({ waited: true, two: { error: 'PERMISSION_DENIED' } });
    expect(of(await sound(t), buyer).gb).toBe(25);
  });

  it("a helper's seat taken back, and somebody invited to it or coming to it", async () => {
    const t = await p.team(2, 2);
    const buyer = await p.member(t, 'buyer');
    await db.root(
      `update public.team_members set base_role = 'admin' where team_id = $1 and user_id = $2`,
      [t.id, buyer]
    );
    const back = move(t, t.owner, buyer, 0, 1, 'seats');
    await move(t, t.owner, t.owner, 0, 1, 'seats')(b);
    const early = await meet(back, invite(t, buyer, buyer));
    expect(early).toMatchObject({ waited: true, two: { error: 'HELPER_SEATS_FULL' } });
    await move(t, t.owner, buyer, 1, 0, 'seats')(b);

    const who = await p.person();
    const late = await meet(invite(t, buyer, buyer, await email(who)), back);
    expect(late).toMatchObject({ waited: true, two: { error: 'SHARE_IN_USE' } });
    // The invitation holds the seat until its person does: no moment between them is free.
    const comes = await meet(accept(who, late.one), back);
    expect(comes).toMatchObject({ waited: true, two: { error: 'SHARE_IN_USE' } });
    expect(of(await sound(t), buyer)).toMatchObject({ seatsTaken: 1, seats: 1 });

    // One seat is left in the pool, and two are invited to it.
    const two = await meet(invite(t, t.owner, buyer), invite(t, t.owner, t.owner));
    expect(two).toMatchObject({ waited: true, two: { error: 'SEATS_FULL' } });
    expect((await sound(t)).freeSeats).toBe(0);
  });

  it('a new buyer comes while the free gigabytes are given away', async () => {
    for (const first of ['comes', 'gives']) {
      const t = await p.team(3);
      const buyer = await p.member(t, 'buyer');
      const who = await p.person();
      const invitation = await invite(t, t.owner, null, await email(who))(b);
      await move(t, t.owner, buyer, 25, 45)(b);
      const comes = accept(who, invitation);
      const gives = move(t, t.owner, t.owner, 65, 45);
      const met = first === 'comes' ? await meet(comes, gives) : await meet(gives, comes);
      expect(met.waited).toBe(true);
      expect(met.two.error).toBe(first === 'comes' ? 'POOL_EMPTY' : undefined);
      const now = await sound(t);
      expect(of(now, who).gb).toBe(first === 'comes' ? 20 : 0);
      expect(of(now, t.owner).gb).toBe(first === 'comes' ? 45 : 65);
    }
  });

  it('a helper goes to another buyer while their file is on its way', async () => {
    for (const first of ['file', 'move']) {
      const t = await p.team(2, 1);
      const buyer = await p.member(t, 'buyer');
      const helper = await p.member(t, 'helper', t.owner);
      const goes = helps(t, buyer, helper);
      const file = upload(t, helper, 5);
      const met = first === 'file' ? await meet(file, goes) : await meet(goes, file);
      expect(met).toMatchObject({ waited: true });
      expect(met.two.error).toBeUndefined();
      const now = await sound(t);
      expect(of(now, buyer).takenBytes).toBe(String(5 * GB));
      expect(of(now, t.owner).takenBytes).toBe('0');
    }
  });

  it('catalogs that fit one by one and not together: one starts', async () => {
    const t = await p.team(2);
    await p.member(t, 'buyer');
    const video = await p.store(t, t.owner, 4);
    // Two variations: 16 GB of the 26 that are left.
    const request = JSON.stringify({
      teamId: t.id,
      videoMaterialId: video,
      productCount: 3,
      catalogVideoProtocolVersion: 1,
      restitchEnabled: true,
      videoVariationCount: 2
    });
    const start = (key: string) => (s: Side) =>
      s.p.one(
        'select public.service_begin_catalog_intent($1, $2, $3, $4, $5::jsonb, gen_random_uuid()) as r',
        [t.id, video, t.owner, key, request]
      );
    const batch = (s: Side) =>
      s.p.one(
        'select public.service_admit_quick_catalogs($1, $2, gen_random_uuid(), $3::jsonb) as r',
        [t.id, t.owner, `[${request}]`]
      );
    const batches = await meet(batch, batch);
    expect(batches).toMatchObject({ waited: true, two: { error: 'STORAGE_QUOTA_EXCEEDED' } });
    await db.root(
      'update private.quick_catalog_attempts set canceled_at = now() where team_id = $1',
      [t.id]
    );
    const starts = await meet(start('races-first-key-1'), start('races-second-key-2'));
    expect(starts).toMatchObject({ waited: true, two: { error: 'STORAGE_QUOTA_EXCEEDED' } });
  });

  // A copy does not take the lock of the space: it is planned in passes that uploads would wait for.
  // So the two may pass the share together, by less than the smaller of them, and nothing follows.
  it("a catalog's copy and a file may pass the share by one file, and the next is refused", async () => {
    for (const first of ['copy', 'file']) {
      const t = await p.team(2);
      await p.member(t, 'buyer');
      const catalog = await p.catalog(t, t.owner, await p.store(t, t.owner, 2));
      await p.store(t, t.owner, 25);
      expect(await p.room(t, t.owner)).toBe(3);
      const copy = (s: Side) => s.p.copy(t, catalog);
      const file = upload(t, t.owner, 2);
      const met = first === 'copy' ? await meet(copy, file) : await meet(file, copy);
      expect(met.two.error).toBeUndefined();
      const taken = Number(of(await view(t), t.owner).takenBytes);
      expect(taken - 30 * GB).toBe(1 * GB);
      expect((await p.admit(t, t.owner, 0.001)).kind).toBe('quota');
    }
  });

  it('no read or change of the pool is worth a compiler to the server', async () => {
    const t = await p.team(3, 3);
    const buyer = await p.member(t, 'buyer');
    const helper = await p.member(t, 'helper', t.owner);
    const has = of(await view(t), buyer).gb;
    const s = await side(9);
    // What the server expects of every statement inside, from its own log.
    await s.db.root("load 'auto_explain'");
    await s.db.root('set auto_explain.log_min_duration = 0');
    await s.db.root('set auto_explain.log_nested_statements = on');
    await s.db.root("set auto_explain.log_format = 'json'");
    const log = "current_setting('data_directory') || '/../log'";
    const look = (who: string) => (at: Side) =>
      ask<Pool>(at, who, 'select public.get_team_pool($1) as r', [t.id]);
    const acts: Record<string, (at: Side) => Promise<unknown>> = {
      owner: look(t.owner),
      buyer: look(buyer),
      slider: move(t, t.owner, buyer, has - 5, has),
      helper: helps(t, buyer, helper),
      upload: upload(t, buyer, 3)
    };
    for (const [name, act] of Object.entries(acts)) {
      const [from] = await s.db.root<{ size: number }>(`select size from pg_stat_file(${log})`);
      expect((await settled(act(s))).error, name).toBeUndefined();
      const [said] = await s.db.root<{ text: string }>(
        `select pg_read_file(${log}, $1, (size - $1)::bigint) as text from pg_stat_file(${log})`,
        [from!.size]
      );
      const costs = said!.text
        .split(/duration: [\d.]+ ms\s+plan:/u)
        .slice(1)
        .map(plan => Number(/"Total Cost": ([\d.]+)/u.exec(plan)?.[1]));
      expect(costs.length, name).toBeGreaterThan(5);
      // The server compiles from a hundred thousand on (jit_above_cost).
      expect(Math.max(...costs), name).toBeLessThan(20_000);
    }
  });

  it('everybody at once: nobody stops anybody for good, and the numbers hold', async () => {
    const t = await p.team(3, 3);
    const buyers = [t.owner, await p.member(t, 'buyer'), await p.member(t, 'buyer')];
    const helpers = [
      await p.member(t, 'helper', buyers[0]),
      await p.member(t, 'helper', buyers[1])
    ];
    const people = [...buyers, ...helpers];
    await runs(t, buyers[1]!)(b);
    const EXPECTED =
      /^(?:POOL_CHANGED|POOL_EMPTY|SHARE_IN_USE|HELPER_SEATS_FULL|SEATS_FULL|quota)$/u;
    const strange: string[] = [];
    const tally: Record<string, number> = {};

    async function worker(number: number) {
      const s = await side(number);
      // The same choices on every run; how they interleave is up to the server.
      let state = number * 7919;
      const pick = (below: number) => {
        state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
        return Math.floor((state / 2_147_483_648) * below);
      };
      const files: { who: string; answer: Answer; content: string }[] = [];
      const stored: string[] = [];
      const look = () => ask<Pool>(s, t.owner, 'select public.get_team_pool($1) as r', [t.id]);
      const acts: [string, () => Promise<unknown>][] = [
        [
          'upload',
          async () => {
            const who = people[pick(people.length)]!;
            const content = s.p.hex();
            const answer = await s.p.admit(t, who, 1 + pick(9), content);
            if (answer.kind === 'quota') throw new Error('quota');
            files.push({ who, answer, content });
          }
        ],
        [
          'finish',
          async () => {
            const file = files.pop();
            if (file)
              stored.push(await s.p.finish(t, file.who, file.answer.uploadId!, file.content));
          }
        ],
        [
          'delete',
          async () => {
            const file = stored.pop();
            if (file) {
              await s.p.trash(t, file);
              await s.p.empty(t, file);
            }
          }
        ],
        [
          'slider',
          async () => {
            const person = (await look()).people[pick(3)]!;
            const to = Math.max(0, person.gb + pick(21) - 10);
            await move(t, buyers[pick(2)]!, person.id, to, person.gb)(s);
          }
        ],
        [
          'seats',
          async () => {
            const person = (await look()).people[pick(3)]!;
            await move(t, t.owner, person.id, pick(3), person.seats, 'seats')(s);
          }
        ],
        ['invite', () => invite(t, t.owner, buyers[pick(3)]!)(s)],
        ['helper', () => helps(t, buyers[pick(3)]!, helpers[pick(2)]!)(s)]
      ];
      for (let i = 0; i < 40; i += 1) {
        const [name, act] = acts[pick(acts.length)]!;
        const { error } = await settled(act());
        const key = `${name}: ${error ?? 'done'}`;
        tally[key] = (tally[key] ?? 0) + 1;
        if (error && !EXPECTED.test(error)) strange.push(key);
      }
    }
    await inTime(Promise.all([3, 4, 5, 6, 7, 8].map(worker)));
    expect(strange).toEqual([]);
    // It was a crowd and not a queue of refusals.
    for (const name of ['upload', 'finish', 'delete', 'slider', 'helper'])
      expect(tally[`${name}: done`], JSON.stringify(tally)).toBeGreaterThan(0);
    await sound(t);
  }, 60_000);
});
