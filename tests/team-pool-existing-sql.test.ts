import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { applyMigrationsAfter, createTeamTestDb, type TeamTestDb } from './support/team-db';
import { GB, pool, type Team } from './support/team-pool';

/**
 * 20270331100000 and 20270331110000 over a database that already has teams and files, and the files
 * of the same names in supabase/rollback, which take them back one after the other.
 */
const MIGRATION = '20270331100000_team_pool_shares.sql';
const MANAGE = '20270331110000_team_pool_manage.sql';
const BEFORE = '20270331099999';
const AFTER = '20270331100001';
const LAST = '20270331110001';
const CATALOG_ROOM = '20270331120000_team_pool_catalog_room.sql';
const ROOM = '20270331120001';
const ROLLBACK_ROOM = readFileSync(`supabase/rollback/${CATALOG_ROOM}`, 'utf8');
const ROLLBACK = readFileSync(`supabase/rollback/${MIGRATION}`, 'utf8');
const ROLLBACK_MANAGE = readFileSync(`supabase/rollback/${MANAGE}`, 'utf8');

let db: TeamTestDb;
let p: ReturnType<typeof pool>;
/** A team where one buyer holds more than an even part, and a space of one person without a pool. */
let t: Team;
let buyer: string;
let alone: Team;
let before: Map<string, string>;

const SCHEMAS = `n.nspname in ('public', 'private')`;
/** What the migration touches, one row per object, as Postgres itself prints it. */
const CATALOG: Record<string, string> = {
  functions: `select p.oid::regprocedure::text as name, pg_get_functiondef(p.oid) || coalesce(p.proacl::text, '') as body
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace where ${SCHEMAS} and p.prokind = 'f'`,
  relations: `select c.oid::regclass::text as name, c.relkind::text || c.relrowsecurity || coalesce(c.relacl::text, '') as body
    from pg_class c join pg_namespace n on n.oid = c.relnamespace where ${SCHEMAS}`,
  columns: `select a.attrelid::regclass::text || '.' || a.attname as name, format_type(a.atttypid, a.atttypmod) || a.attnotnull as body
    from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
    where ${SCHEMAS} and a.attnum > 0 and not a.attisdropped`,
  constraints: `select k.conrelid::regclass::text || '.' || k.conname as name, pg_get_constraintdef(k.oid) as body
    from pg_constraint k join pg_namespace n on n.oid = k.connamespace where ${SCHEMAS} and k.conrelid <> 0`,
  triggers: `select t.tgrelid::regclass::text || '.' || t.tgname as name, pg_get_triggerdef(t.oid) as body
    from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
    where ${SCHEMAS} and not t.tgisinternal`
};
async function snapshot() {
  const seen = new Map<string, string>();
  for (const [part, sql] of Object.entries(CATALOG))
    for (const row of await db.root<{ name: string; body: string }>(sql))
      seen.set(`${part}: ${row.name}`, row.body);
  return seen;
}
const changes = (a: Map<string, string>, b: Map<string, string>) => [
  ...[...a].filter(([key, body]) => b.get(key) !== body).map(([key]) => `~ ${key}`),
  ...[...b.keys()].filter(key => !a.has(key)).map(key => `+ ${key}`)
];

/** What a space without a pool answers: new content over its limit, and content that comes back. */
async function answers() {
  const content = p.hex();
  const free = await p.one<string>('select private.space_free_bytes($1)::text as r', [alone.id]);
  const over = await p.admit(alone, alone.owner, Number(free) / GB + 1);
  const file = await p.store(alone, alone.owner, 0.5, content);
  await p.trash(alone, file);
  await p.empty(alone, file);
  const back = await p.admit(alone, alone.owner, 0.5, content);
  await p.trash(alone, back.materialId!);
  await p.empty(alone, back.materialId!);
  return { over, back: back.kind, keys: Object.keys(back).sort() };
}

let old: Awaited<ReturnType<typeof answers>>;

beforeAll(async () => {
  db = await createTeamTestDb({ throughMigration: BEFORE });
  p = pool(db);
  await p.openPaying();
  await db.root(
    "update private.catalog_video_r2_config set enabled = true, public_origin = 'https://videos.test', policy_confirmed_at = clock_timestamp()"
  );
  t = await p.team(3);
  buyer = await p.member(t, 'buyer');
  await p.member(t, 'buyer');
  const video = await p.store(t, t.owner, 10);
  await p.store(t, buyer, 50);
  const binned = await p.store(t, buyer, 2);
  await p.trash(t, binned);
  await p.feed(await p.catalog(t, buyer, video), 40_000_000, 0);
  // On its way when the migration comes.
  expect((await p.admit(t, t.owner, 3)).kind).toBe('session');
  alone = await p.solo();
  old = await answers();
  before = await snapshot();
}, 240_000);
afterAll(async () => {
  await db?.close();
});

it('finds whose every file is, and a team that holds more than an even part loses nothing', async () => {
  const applied = await applyMigrationsAfter(db, BEFORE, AFTER);
  expect(applied.map(step => step.file)).toEqual([MIGRATION]);
  expect(await p.counted(t)).toEqual(
    [
      { user_id: t.owner, category: 'materials', bytes: 10 * GB, objects: 1 },
      { user_id: buyer, category: 'catalogs', bytes: 40_000_000, objects: 1 },
      { user_id: buyer, category: 'materials', bytes: 50 * GB, objects: 1 },
      { user_id: buyer, category: 'trash', bytes: 2 * GB, objects: 1 }
    ].sort((a, b) => a.user_id.localeCompare(b.user_id) || a.category.localeCompare(b.category))
  );
  const now = await p.shares(t);
  // 90 paid for: 53 held already, and the other two divide the rest.
  expect(now[buyer]!.gb).toBe(53);
  expect(now[t.owner]).toMatchObject({ used: 13, gb: 18 });
  expect(Object.values(now).reduce((sum, share) => sum + share.gb, 0)).toBeLessThanOrEqual(90);
});

it('a space without a pool answers word for word as before', async () => {
  expect(await answers()).toEqual(old);
});

it('goes back to the database as it stood, with every file, and forward again', async () => {
  const held = await p.used(t);
  await db.db.exec(ROLLBACK);
  expect(changes(before, await snapshot())).toEqual([]);
  expect(await p.used(t)).toBe(held);
  expect(await answers()).toEqual(old);
  expect(await applyMigrationsAfter(db, BEFORE, AFTER)).toHaveLength(1);
  expect((await p.shares(t))[buyer]!.gb).toBe(53);
});

it('those who run the pool come after it and go before it, and what they gave holds', async () => {
  const shares = await snapshot();
  const waiting = await p.one<string>(
    `insert into public.team_invitations (team_id, target_email, initial_role, inviter_id, accept_token_hash, expires_at)
     values ($1, 'waits@pool.test', 'editor', $2, decode($3, 'hex'), now() + interval '1 day') returning id as r`,
    [t.id, t.owner, p.hex()]
  );
  const seesAll = 'select public.get_space_storage_summary($1) as r';
  const summary = async () => (await db.asUser<{ r: unknown }>(buyer, seesAll, [t.id]))[0]!.r;
  const whole = await summary();

  const applied = await applyMigrationsAfter(db, AFTER, LAST);
  expect(applied.map(step => step.file)).toEqual([MANAGE]);
  expect(
    await p.one('select helper_of as r from public.team_invitations where id = $1', [waiting])
  ).toBe(t.owner);
  expect(await summary()).toMatchObject({ scope: 'share' });
  expect(await answers()).toEqual(old);
  await db.asUser(t.owner, `select public.move_pool_share($1, $2, 'storage', 15, 18)`, [
    t.id,
    t.owner
  ]);
  await db.asUser(buyer, `select public.ask_team_pool($1, 'storage', 3)`, [t.id]);

  // Not the first one while the second stands on it.
  await expect(db.db.exec(ROLLBACK)).rejects.toThrow('TEAM_POOL_ROLLBACK_REFUSED');
  await db.db.exec('rollback');
  await db.db.exec(ROLLBACK_MANAGE);
  expect(changes(shares, await snapshot())).toEqual([]);
  expect((await p.shares(t))[t.owner]!.gb).toBe(15);
  expect(await summary()).toEqual(whole);

  expect(await applyMigrationsAfter(db, AFTER, LAST)).toHaveLength(1);
  const managed = await snapshot();
  const room = await applyMigrationsAfter(db, LAST, ROOM);
  expect(room.map(step => step.file)).toEqual([CATALOG_ROOM]);
  await expect(db.db.exec(ROLLBACK_MANAGE)).rejects.toThrow('TEAM_POOL_ROLLBACK_REFUSED');
  await db.db.exec('rollback');
  await db.db.exec(ROLLBACK_ROOM);
  expect(changes(managed, await snapshot())).toEqual([]);

  await db.db.exec(ROLLBACK_MANAGE);
  await db.db.exec(ROLLBACK);
  expect(changes(before, await snapshot())).toEqual([]);
  expect(await answers()).toEqual(old);
});
