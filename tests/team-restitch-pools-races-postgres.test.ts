import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { localPostgres, startLocalPostgres, type LocalPostgres } from './support/local-postgres';
import { describeRequiring } from './support/requires';
import { createTeamTestDb, createUser, teamSession, type TeamTestDb } from './support/team-db';

/**
 * 20270424120000 with two presses at the same moment. The first has done its part and has not
 * committed when the second starts; that needs two connections, which PGlite has not.
 */

const person = (n: number) => `10000000-0000-4000-8000-00000000db0${n}`;
const HEAD = person(1);
const DESIGNER = person(2);
const hex = (n: number, length: number) => n.toString(16).padStart(length, '0');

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
let root: string;
const pictures: string[] = [];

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

const list = (ids: string[]) => JSON.stringify(ids.map(materialId => ({ materialId })));
const crew = (user: string, ids: string[]) =>
  as(user, "public.set_crew_restitch_sources($1, 'start', $2::jsonb)", [home, list(ids)]);
const kept = async () =>
  (
    await db.root<{ id: string }>(
      'select material_id as id from private.crew_restitch_sources where home_id = $1 order by sort_order',
      [home]
    )
  ).map(row => row.id);
const choices = async () =>
  (
    await db.root<{ v: string }>(
      `select slot || ':' || mode as v from private.restitch_pool_choices
        where team_id = $1 and user_id = $2 order by slot desc`,
      [home, DESIGNER]
    )
  ).map(row => row.v);

describeRequiring(localPostgres, 'two presses on the files of a re-stitch at once', () => {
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
    root = await put(
      `insert into public.team_materials (team_id, name, kind, lifecycle)
       values ($1, 'Root', 'folder', 'active') returning id as v`,
      [home]
    );
    await plain(
      `update public.teams set storage_backend = 'r2', storage_pilot = false, storage_root_material_id = $2
        where id = $1`,
      [home, root]
    );
    for (let n = 1; n <= 4; n += 1) {
      const object = await put(
        `insert into public.space_objects (team_id, kind, content_id, byte_size, content_type, r2_key, state, md5)
         values ($1, 'original', $2, 1000, 'image/png', $3, 'committed', $4) returning id as v`,
        [home, hex(n, 64), `t/${home}/o/${hex(n, 64)}`, hex(n, 32)]
      );
      pictures.push(
        await put(
          `insert into public.team_materials
             (team_id, parent_folder_id, name, kind, category, mime_type, size_bytes, lifecycle, space_object_id)
           values ($1, $2, $3, 'file', 'image', 'image/png', 1000, 'active', $4) returning id as v`,
          [home, root, `${n}.png`, object]
        )
      );
    }
  }, 240_000);
  afterAll(async () => {
    await server?.stop();
  });

  it('two who keep the team’s files save: one whole list after the other, never a mix', async () => {
    const [one, two, three, four] = pictures as [string, string, string, string];
    const met = await meet(crew(DESIGNER, [one, two]), crew(HEAD, [four, three]));
    expect(met.waited).toBe(true);
    expect(met.two.error).toBeUndefined();
    expect(await kept()).toEqual([four, three]);
  });

  it('a person’s first two presses write down what stood once, and both of them count', async () => {
    const choose = (slot: string, mode: string) =>
      as(DESIGNER, 'public.set_restitch_pool_choice($1, $2, $3)', [home, slot, mode]);
    const met = await meet(choose('start', 'both'), choose('end', 'shared'));
    expect(met.waited).toBe(true);
    expect(met.two.error).toBeUndefined();
    expect(await choices()).toEqual(['start:both', 'end:shared']);
  });

  it('the same picture switched off twice is off, and a file saved with it is not lost', async () => {
    // The space's own: nobody has joined this head, so there is no team level to draw from.
    await as(HEAD, "public.set_restitch_sources($1, 'start', $2::jsonb)", [
      home,
      list([pictures[2]!, pictures[3]!])
    ])(a);
    const turn = as(DESIGNER, 'public.set_restitch_pool_off($1, $2, true)', [home, [hex(4, 32)]]);
    expect((await meet(turn, turn)).two.error).toBeUndefined();
    const met = await meet(
      as(DESIGNER, "public.save_my_restitch_sources($1, 'start', $2::jsonb)", [
        home,
        list([pictures[0]!])
      ]),
      as(DESIGNER, 'public.set_restitch_pool_choice($1, $2, $3)', [home, 'start', 'both'])
    );
    expect(met.waited).toBe(true);
    const drawn = await db.root<{ v: string }>(
      "select level || ':' || name as v from private.restitch_pool($1, $2, 'start')",
      [home, DESIGNER]
    );
    expect(drawn.map(row => row.v)).toEqual(['mine:1.png', 'space:3.png']);
  });
});
