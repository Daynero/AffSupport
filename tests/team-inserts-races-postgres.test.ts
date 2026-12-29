import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { localPostgres, startLocalPostgres, type LocalPostgres } from './support/local-postgres';
import { describeRequiring } from './support/requires';
import { createTeamTestDb, createUser, teamSession, type TeamTestDb } from './support/team-db';

/**
 * 20270422120000 with two presses at the same moment. The first has done its part and has not
 * committed when the second starts; that needs two connections, which PGlite has not.
 */

const person = (n: number) => `10000000-0000-4000-8000-00000000fa0${n}`;
const HEAD = person(1);
const DESIGNER = person(2);
const VERSION = 1;
const sha = (n: number) => n.toString(16).padStart(64, '0');

interface Side {
  pid: number;
  db: TeamTestDb;
}
type Outcome<T> = { value: T; error?: undefined } | { value?: undefined; error: string };

let server: LocalPostgres | undefined;
let db: TeamTestDb;
let a: Side;
let b: Side;
let home: string;
let folder: string;

const v = async <T>(on: TeamTestDb, sql: string, args: unknown[] = []) =>
  (await on.root<{ v: T }>(`select ${sql} as v`, args))[0]!.v;
const as =
  <T>(user: string, sql: string, args: unknown[]) =>
  async (s: Side) =>
    (await s.db.asUser<{ v: T }>(user, `select ${sql} as v`, args))[0]!.v;

async function side(): Promise<Side> {
  const session = teamSession(await server!.connect());
  return { pid: await v<number>(session, 'pg_backend_pid()'), db: session };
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

/** The second starts when the first has done its part and has not committed. */
async function meet<A, B>(first: (s: Side) => Promise<A>, second: (s: Side) => Promise<B>) {
  let over = false;
  await a.db.root('begin');
  try {
    const one = await first(a);
    const other = second(b)
      .then(
        (value): Outcome<B> => ({ value }),
        (error: Error): Outcome<B> => ({ error: error.message })
      )
      .finally(() => (over = true));
    const waited = await stands(b, () => over);
    await a.db.root('commit');
    return { one, two: await other, waited };
  } catch (error) {
    await a.db.root('rollback');
    throw error;
  }
}

const batch = (user: string, job: string, contents: string[]) => async (s: Side) =>
  (
    await v<{ clips: { contentId: string }[] }>(
      s.db,
      'public.service_crew_looks_batch($1, $2, $3, $4, $5, $6)',
      [user, home, folder, contents, job, VERSION]
    )
  ).clips.map(clip => clip.contentId);
const take =
  (user: string, job: string, contents: string[], usd = 0.01) =>
  (s: Side) =>
    v<string>(s.db, 'public.service_crew_looks_take($1, $2, $3, $4, $5)', [
      user,
      home,
      contents,
      job,
      usd
    ]);
const settle = (user: string, job: string, kept: boolean) => (s: Side) =>
  v(s.db, 'public.service_crew_looks_settle($1, $2, $3, $4)', [user, home, job, kept]);
const counted = () => v<number>(db, '(select count(*)::int from private.crew_looks)');
const held = () => v<number>(db, '(select count(*)::int from private.ai_month_holds)');
const limit = (count: number) =>
  db.root('update private.billing_price_rules set team_clips_month = $1', [count]);

/** Rows as the services write them. */
const plain = async <T = unknown>(sql: string, args: unknown[]) => {
  await db.root('set session_replication_role = replica');
  try {
    return await db.root<T>(sql, args);
  } finally {
    await db.root('set session_replication_role = origin');
  }
};
const put = async (sql: string, args: unknown[]) => (await plain<{ v: string }>(sql, args))[0]!.v;

let made = 0;
/** A video nobody has looked at, with its picture. */
async function clip(): Promise<string> {
  made += 1;
  const content = sha(made);
  const object = await put(
    `insert into public.space_objects (team_id, kind, content_id, byte_size, content_type, r2_key, state, duration_ms)
     values ($1, 'original', $2, 1000, 'video/mp4', $3, 'committed', 4000) returning id as v`,
    [home, content, `t/${home}/o/${content}`]
  );
  await plain(
    `insert into public.space_objects
       (team_id, kind, content_id, byte_size, content_type, r2_key, state, derivative_of, variant, recipe_version)
     values ($1, 'derivative', $2, 100, 'image/webp', $3, 'committed', $4, 'sprite', 2)`,
    [home, content, `t/${home}/d/${content}/2/sprite`, object]
  );
  await plain(
    `insert into public.team_materials (team_id, parent_folder_id, name, kind, category, lifecycle, space_object_id)
     values ($1, $2, $3, 'file', 'video', 'active', $4)`,
    [home, folder, `${made}.mp4`, object]
  );
  return content;
}

describeRequiring(localPostgres, 'two presses on the inserts of a team at once', () => {
  beforeAll(async () => {
    server = await startLocalPostgres();
    db = await createTeamTestDb({ connection: await server.connect() });
    [a, b] = [await side(), await side()];
    await createUser(db, { id: HEAD, email: 'head@example.test' });
    await createUser(db, { id: DESIGNER, email: 'designer@example.test' });
    await db.root('insert into public.admin_users(user_id) values ($1)', [HEAD]);
    home = await as<string>(HEAD, '(public.create_team($1)).id', ['Home'])(a);
    await db.root('delete from public.admin_users where user_id = $1', [HEAD]);
    await plain(
      `insert into public.team_members (team_id, user_id, base_role, status)
       values ($1, $2, 'editor', 'active')`,
      [home, DESIGNER]
    );
    await db.root(
      `insert into public.space_tariffs (owner_email, owner_id, team_id, plan_code, extra_seats, starts_at, ends_on, source)
       values ('head@example.test', $1, $2, 'lead', 3, now() - interval '90 days', current_date + 30, 'manual')`,
      [HEAD, home]
    );
    await as(HEAD, 'public.set_member_duty($1, $2, $3)', [home, DESIGNER, 'content'])(a);
    const into = (name: string, parent: string | null) =>
      put(
        `insert into public.team_materials (team_id, parent_folder_id, name, kind, lifecycle)
         values ($1, $2, $3, 'folder', 'active') returning id as v`,
        [home, parent, name]
      );
    const root = await into('Root', null);
    await plain(
      "update public.teams set storage_backend = 'r2', storage_pilot = false, storage_root_material_id = $2 where id = $1",
      [home, root]
    );
    folder = await into('Animals', root);
    await as(HEAD, 'public.add_space_insert_roots($1, $2)', [home, [folder]])(a);
  }, 240_000);
  afterAll(async () => {
    await server?.stop();
  });

  it('two people press for the same clips: they go to one of them, and are counted once', async () => {
    const clips = [await clip(), await clip()];
    const met = await meet(
      batch(DESIGNER, 'same-clips-1', clips),
      batch(HEAD, 'same-clips-2', clips)
    );
    expect([...met.one].sort()).toEqual(clips);
    expect(met.two).toEqual({ value: [] });
    const taken = await meet(
      take(DESIGNER, 'same-clips-1', clips),
      take(HEAD, 'same-clips-2', clips)
    );
    expect(taken).toMatchObject({ one: 'included', waited: true, two: { value: 'running' } });
    expect([await counted(), await held()]).toEqual([2, 1]);
    await settle(DESIGNER, 'same-clips-1', true)(a);
    expect([await counted(), await held()]).toEqual([2, 0]);
  });

  it('one press that arrives twice is one job', async () => {
    const clips = [await clip()];
    await batch(DESIGNER, 'sent-twice', clips)(a);
    const press = take(DESIGNER, 'sent-twice', clips);
    expect(await meet(press, press)).toMatchObject({
      one: 'included',
      waited: true,
      two: { value: 'running' }
    });
    expect([await counted(), await held()]).toEqual([3, 1]);
    await settle(DESIGNER, 'sent-twice', true)(a);
  });

  it('the last clip of the month goes to one of two', async () => {
    const [mine, yours] = [await clip(), await clip()];
    await batch(DESIGNER, 'last-place-1', [mine])(a);
    await batch(HEAD, 'last-place-2', [yours])(a);
    await limit((await counted()) + 1);
    const met = await meet(
      take(DESIGNER, 'last-place-1', [mine]),
      take(HEAD, 'last-place-2', [yours])
    );
    expect(met).toMatchObject({ one: 'included', waited: true, two: { value: 'paid' } });
    // The first came to nothing: the place is free again.
    const back = await meet(
      settle(DESIGNER, 'last-place-1', false),
      take(HEAD, 'last-place-2', [yours])
    );
    expect(back.two.value).toBe(back.waited ? 'included' : 'paid');
    expect(await take(HEAD, 'last-place-2', [yours])(a)).toBe(back.waited ? 'running' : 'included');
    await settle(HEAD, 'last-place-2', true)(a);
    await limit(3000);
  });

  it('the last money of the month is held for one of two', async () => {
    const [mine, yours] = [await clip(), await clip()];
    await batch(DESIGNER, 'last-money-1', [mine])(a);
    await batch(HEAD, 'last-money-2', [yours])(a);
    const free = await v<number>(
      db,
      'private.ai_month_free_usd(private.ai_month_of(private.kyiv_today()))::float8'
    );
    const usd = Math.min(10, free);
    // Whatever is above two such jobs is spent.
    await db.root(
      `insert into private.ai_month_holds (op_key, month, usd_upper)
       values ('crew_looks:others-of-the-month', private.ai_month_of(private.kyiv_today()), $1)`,
      [free - usd]
    );
    const met = await meet(
      take(DESIGNER, 'last-money-1', [mine], usd),
      take(HEAD, 'last-money-2', [yours], usd)
    );
    expect(met).toMatchObject({
      one: 'included',
      waited: true,
      two: { error: expect.stringContaining('AI_MONTH_EXHAUSTED') }
    });
    await settle(DESIGNER, 'last-money-1', false)(a);
    await db.root(
      "delete from private.ai_month_holds where op_key = 'crew_looks:others-of-the-month'"
    );
  });

  it('two people start the run: one is at work, and the other is told whose it is', async () => {
    const run = (user: string, job: string) =>
      as<{ job: string; live: boolean }>(
        user,
        "public.hold_space_inserts($1, $2, 'start', 0, 10)",
        [home, job]
      );
    const met = await meet(run(DESIGNER, 'run-number-1'), run(HEAD, 'run-number-2'));
    expect(met).toMatchObject({
      one: { by: null, job: 'run-number-1', live: true },
      waited: true,
      two: { value: { by: expect.any(String), job: null, live: true } }
    });
  });

  it('two people give the team what is ready: one version after the other', async () => {
    const give = (user: string) =>
      as<{ version: number }>(user, 'public.refresh_space_inserts($1, $2)', [home, VERSION]);
    const met = await meet(give(DESIGNER), give(HEAD));
    expect(met.waited).toBe(true);
    expect(met.two.error).toBeUndefined();
    expect(met.two.value!.version).toBeGreaterThanOrEqual(met.one.version);
  });
});
