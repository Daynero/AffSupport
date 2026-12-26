import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { applyMigrationsAfter, createTeamTestDb, type TeamTestDb } from './support/team-db';
import { pool, type Team } from './support/team-pool';

/**
 * supabase/prefill/20270331100000_team_pool_shares.sql, run before the migration of the same name while
 * people work: the migration ends in the same rows with it and without it, whatever came, changed hands
 * or went in between; it can be stopped and run again; its own rollback leaves nothing of it.
 */
const MIGRATION = '20270331100000_team_pool_shares.sql';
const BEFORE = '20270331099999';
const AFTER = '20270331100001';
const PREFILL = readFileSync(`supabase/prefill/${MIGRATION}`, 'utf8');
const PREFILL_BACK = readFileSync(
  'supabase/rollback/20270331100000_team_pool_shares_prefill.sql',
  'utf8'
);

/** One statement at a time, as psql sends them: a block that commits cannot share its message. */
function statements(sql: string): string[] {
  const out: string[] = [];
  let quote: string | undefined;
  let held: string[] = [];
  for (const line of sql.split('\n')) {
    if (!quote && line.startsWith('--')) continue;
    held.push(line);
    for (const [tag] of line.matchAll(/\$\w*\$/gu))
      quote = quote === undefined ? tag : quote === tag ? undefined : quote;
    if (!quote && line.endsWith(';')) {
      out.push(held.join('\n'));
      held = [];
    }
  }
  expect(held.join('').trim()).toBe('');
  return out;
}

let db: TeamTestDb;
let p: ReturnType<typeof pool>;
let t: Team;
let buyer: string;
let other: string;

const run = async (sql: string) => {
  for (const statement of statements(sql)) await db.db.exec(statement);
};
const COLUMNS = `select a.attrelid::regclass::text as name from pg_attribute a
  where a.attname = 'charged_to' and not a.attisdropped and a.attnum > 0
    and a.attrelid::regclass::text in ('space_objects', 'public.space_objects', 'private.catalog_video_r2_copies')`;
const FILLED = `select 'file ' || id as id, charged_to from public.space_objects where charged_to is not null
  union all select 'copy ' || id, charged_to from private.catalog_video_r2_copies where charged_to is not null
  order by 1`;
/** Every row the migration writes a person into, and the count it starts from. */
const END = `select x.row from (
  select 'file ' || id || ' ' || coalesce(charged_to::text, '-') as row from public.space_objects
  union all select 'copy ' || id || ' ' || coalesce(charged_to::text, '-') from private.catalog_video_r2_copies
  union all select 'room ' || id || ' ' || coalesce(charged_to::text, '-') from public.space_storage_reservations
  union all select 'picture ' || id || ' ' || coalesce(charged_to::text, '-') from private.launch_creative_images
  union all select 'count ' || concat_ws(' ', team_id, user_id, category, bytes, objects) from private.space_author_usage
) as x order by 1`;

/** What the migration makes of the database as it stands now; the database stays as it was. */
async function end(): Promise<string[]> {
  await db.db.exec('begin');
  try {
    const applied = await applyMigrationsAfter(db, BEFORE, AFTER);
    expect(applied.map(step => step.file)).toEqual([MIGRATION]);
    return (await db.root<{ row: string }>(END)).map(line => line.row);
  } finally {
    await db.db.exec('rollback');
  }
}
const objectOf = (material: string) =>
  p.one<string>('select space_object_id as r from public.team_materials where id = $1', [material]);

let files: Record<'stays' | 'erased' | 'shared', string>;
let shared: string;
let copies: string[];

beforeAll(async () => {
  db = await createTeamTestDb({ throughMigration: BEFORE });
  p = pool(db);
  await p.openPaying();
  await db.root(
    "update private.catalog_video_r2_config set enabled = true, public_origin = 'https://videos.test', policy_confirmed_at = clock_timestamp()"
  );
  t = await p.team(3);
  buyer = await p.member(t, 'buyer');
  other = await p.member(t, 'buyer');
  shared = p.hex();
  files = {
    stays: await p.store(t, t.owner, 3),
    erased: await p.store(t, buyer, 2),
    shared: await p.store(t, buyer, 1, shared)
  };
  copies = [];
  for (const maker of [buyer, other, buyer])
    copies.push(await p.copy(t, await p.catalog(t, maker, await p.store(t, t.owner, 1))));
  // On its way when the migration comes.
  expect((await p.admit(t, other, 1)).kind).toBe('session');
}, 240_000);
afterAll(async () => {
  await db?.close();
});

it('fills what the migration would, and stopped half way goes on', async () => {
  await run(PREFILL);
  const whole = await db.root<{ id: string; charged_to: string }>(FILLED);
  expect(whole).toContainEqual({ id: `file ${await objectOf(files.erased)}`, charged_to: buyer });
  expect(whole).toContainEqual({ id: `copy ${copies[1]}`, charged_to: other });
  await db.root('update public.space_objects set charged_to = null where id = $1', [
    await objectOf(files.stays)
  ]);
  await db.root('update private.catalog_video_r2_copies set charged_to = null');
  await run(PREFILL);
  expect(await db.root(FILLED)).toEqual(whole);
});

it('ends in the same rows with it and without it, whatever happened in between', async () => {
  // Came after it.
  const late = await p.store(t, other, 1);
  copies.push(await p.copy(t, await p.catalog(t, buyer, late)));
  // The same bytes of another person, and the first one's file is gone: they changed hands.
  const theirs = await p.one<string>(
    `insert into public.team_materials (team_id, parent_folder_id, name, kind, placement_state)
     values ($1, $2, 'Theirs', 'folder', 'ready') returning id as r`,
    [t.id, t.root]
  );
  const second = await p.admit(t, other, 1, shared, { parentMaterialId: theirs });
  expect(second.kind).toBe('exists');
  const mine = second.materialId!;
  expect(mine).not.toBe(files.shared);
  const passed = await objectOf(mine);
  await p.trash(t, files.shared);
  await p.empty(t, files.shared);
  // Erased for good, a copy that went, one whose catalog is another's now, and one without a catalog.
  await db.root(
    `update public.space_objects set state = 'purged', purged_at = now() where id = $1`,
    [await objectOf(files.erased)]
  );
  await db.root(`update private.catalog_video_r2_copies set state = 'deleted' where id = $1`, [
    copies[0]
  ]);
  await db.root(
    `update public.team_product_catalogs set created_by = $2 where material_id =
       (select requested_by_catalog from private.catalog_video_r2_copies where id = $1)`,
    [copies[1], t.owner]
  );
  await db.root(
    'update private.catalog_video_r2_copies set requested_by_catalog = null where id = $1',
    [copies[2]]
  );

  const stood = new Map(
    (await db.root<{ id: string; charged_to: string }>(FILLED)).map(row => [row.id, row.charged_to])
  );
  const erased = await objectOf(files.erased);
  // What the prefill left is wrong by now in every one of these.
  expect(stood.get(`file ${passed}`)).toBe(buyer);
  expect(stood.get(`file ${erased}`)).toBe(buyer);
  expect(stood.get(`copy ${copies[0]}`)).toBe(buyer);
  expect(stood.get(`copy ${copies[1]}`)).toBe(other);
  expect(stood.get(`file ${await objectOf(late)}`)).toBeUndefined();

  const filled = await end();
  await run(PREFILL_BACK);
  expect(await db.root(COLUMNS)).toEqual([]);
  const bare = await end();
  expect(filled).toEqual(bare);
  expect(bare).toContain(`file ${passed} ${other}`);
  expect(bare).toContain(`file ${erased} -`);
  expect(bare).toContain(`copy ${copies[0]} -`);
  expect(bare).toContain(`copy ${copies[1]} ${t.owner}`);
  expect(bare).toContain(`copy ${copies[2]} ${t.owner}`);
});

it('refuses once the migration is there, and so does its rollback', async () => {
  await run(PREFILL);
  await applyMigrationsAfter(db, BEFORE, AFTER);
  await expect(run(PREFILL)).rejects.toThrow('TEAM_POOL_PREFILL_LATE');
  await expect(run(PREFILL_BACK)).rejects.toThrow('TEAM_POOL_PREFILL_KEPT');
});
