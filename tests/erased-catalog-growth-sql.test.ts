import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * 20270421140000: an R2 catalog that once got «add products», or a round of variations, was held in
 * the trash for good (23503): the rows written down for it name it with no cascade. Each question is
 * asked with the function as it was (the rollback) and as it is.
 */
const NUMBER = '20270421140000_an_erased_catalog_takes_its_growth.sql';
const id = (() => {
  let seq = 0;
  return () => `27042114-0000-4000-8000-${String(++seq).padStart(12, '0')}`;
})();
const OWNER = id();
const R2 = id();
const DRIVE = id();
const TABLES = [
  'public.team_materials',
  'public.team_product_catalogs',
  'public.team_catalog_update_attempts',
  'private.catalog_publication_targets',
  'private.catalog_video_publication_policies',
  'private.catalog_growth_video_recipes',
  'private.catalog_variant_round_snapshots'
] as const;

let db: TeamTestDb;
const run = (folder: 'migrations' | 'rollback') =>
  db.db.exec(readFileSync(`supabase/${folder}/${NUMBER}`, 'utf8'));
const count = async (table: string, where: string) =>
  Number((await db.root<{ n: string }>(`select count(*) as n from ${table} where ${where}`))[0]!.n);

/** One row; what the table requires and the caller did not name gets a harmless value. */
async function insert(table: string, values: Record<string, string>) {
  const required = await db.root<{ name: string; type: string }>(
    `select attname as name, format_type(atttypid, atttypmod) as type from pg_attribute
      where attrelid = $1::regclass and attnum > 0 and not attisdropped
        and attnotnull and not atthasdef and attidentity = '' and attgenerated = ''`,
    [table]
  );
  const row = { ...values };
  for (const { name, type } of required) row[name] ??= harmless(name, type);
  await db.root(
    `insert into ${table}(${Object.keys(row).join(', ')}) values (${Object.values(row).join(', ')})`
  );
}
function harmless(name: string, type: string) {
  if (/(url|link)$/u.test(name)) return `'https://soty.test/x'`;
  if (type === 'uuid') return 'gen_random_uuid()';
  if (type.startsWith('timestamp')) return 'now()';
  if (type === 'jsonb') return `'{}'`;
  if (type === 'boolean') return 'false';
  if (type.endsWith('[]')) return `'{}'`;
  if (/^(integer|bigint|smallint|numeric)/u.test(type)) return '1';
  return `'x'`;
}

interface Made {
  catalog: string;
  target: string;
  /** The target an earlier «add products» started from; the policy has moved on from it. */
  former: string;
}
async function catalog(
  team: string,
  options: { growth?: boolean; round?: boolean; target?: string } = {}
): Promise<Made> {
  const made = { catalog: id(), target: options.target ?? id(), former: id() };
  const attempt = id();
  const own = { team_id: `'${team}'`, catalog_material_id: `'${made.catalog}'` };
  await db.root('set session_replication_role = replica');
  await insert('public.team_materials', {
    id: `'${made.catalog}'`,
    team_id: own.team_id,
    kind: `'file'`,
    mime_type: `'text/csv'`,
    companion_kind: `'product_catalog'`,
    companion_of: 'gen_random_uuid()',
    parent_folder_id: 'gen_random_uuid()',
    lifecycle: `'trashed'`,
    trashed_at: `now() - interval '1 hour'`
  });
  await insert('public.team_product_catalogs', {
    material_id: own.catalog_material_id,
    team_id: own.team_id,
    video_link: `'https://videos.test/v.mp4'`
  });
  await insert('public.team_catalog_update_attempts', { ...own, attempt_id: `'${attempt}'` });
  if (!options.target)
    await insert('private.catalog_publication_targets', {
      id: `'${made.target}'`,
      team_id: own.team_id
    });
  await insert('private.catalog_video_publication_policies', {
    ...own,
    target_id: `'${made.target}'`
  });
  if (options.growth) {
    await insert('private.catalog_publication_targets', {
      id: `'${made.former}'`,
      team_id: own.team_id
    });
    for (const target of [made.former, made.target]) {
      const grown = id();
      await insert('public.team_catalog_update_attempts', {
        ...own,
        attempt_id: `'${grown}'`,
        round_due_at: `now() - interval '${target === made.former ? 2 : 1} days'`
      });
      await insert('private.catalog_growth_video_recipes', {
        ...own,
        attempt_id: `'${grown}'`,
        actor_id: `'${OWNER}'`,
        base_target_id: `'${target}'`,
        applied_at: 'now()'
      });
    }
  }
  if (options.round)
    await insert('private.catalog_variant_round_snapshots', { ...own, attempt_id: `'${attempt}'` });
  await db.root('set session_replication_role = origin');
  return made;
}
/** What the button «Empty the trash» runs, for these catalogs alone. */
const erase = async (...ids: string[]) =>
  (
    await db.root<{ deleted: number; held: string[] }>(
      `select deleted, held from private.space_trash_delete_until($1, $2::uuid[], 'trash_emptied', null)`,
      [R2, ids]
    )
  )[0]!;
/** Every row that belongs to a catalog, table by table. */
const rowsOf = async (one: Made) => {
  const rows: Record<string, number> = {};
  for (const table of TABLES)
    rows[table] = await count(
      table,
      table === 'public.team_materials'
        ? `id = '${one.catalog}'`
        : table === 'public.team_product_catalogs'
          ? `material_id = '${one.catalog}'`
          : table === 'private.catalog_publication_targets'
            ? `id in ('${one.target}', '${one.former}')`
            : `catalog_material_id = '${one.catalog}'`
    );
  return rows;
};

beforeAll(async () => {
  db = await createTeamTestDb();
  await createUser(db, { id: OWNER, email: 'growth@trash.test' });
  // The question is who names whom: the shape of the rows (CHECK) is dropped, every reference stays.
  for (const table of TABLES.slice(2))
    for (const { name } of await db.root<{ name: string }>(
      `select conname as name from pg_constraint where contype = 'c' and conrelid = $1::regclass`,
      [table]
    ))
      await db.root(`alter table ${table} drop constraint "${name}"`);
  await db.root('set session_replication_role = replica');
  for (const [team, backend] of [
    [R2, 'r2'],
    [DRIVE, 'drive']
  ])
    await insert('public.teams', {
      id: `'${team}'`,
      name: `'Growth ${backend}'`,
      owner_id: `'${OWNER}'`,
      storage_backend: `'${backend}'`
    });
  await db.root('set session_replication_role = origin');
}, 400_000);
afterAll(() => db?.close());

it('lets an erased catalog go with its «add products», which the function before it held', async () => {
  const grown = await catalog(R2, { growth: true });
  const round = await catalog(R2, { round: true });
  const plain = await catalog(R2);
  await run('rollback');
  const before = await erase(grown.catalog, round.catalog, plain.catalog);
  expect(before.deleted).toBe(1);
  expect([...before.held].sort()).toEqual([grown.catalog, round.catalog].sort());
  await run('migrations');
  expect(await erase(grown.catalog, round.catalog)).toEqual({ deleted: 2, held: [] });
  for (const gone of [grown, round])
    expect(Object.values(await rowsOf(gone))).toEqual(TABLES.map(() => 0));
}, 120_000);

it('touches nothing of the catalog beside it, not even a target they share', async () => {
  const beside = await catalog(R2, { growth: true, round: true });
  const grown = await catalog(R2, { growth: true, round: true, target: beside.target });
  const had = await rowsOf(beside);
  expect(had['private.catalog_growth_video_recipes']).toBe(2);
  expect(had['private.catalog_variant_round_snapshots']).toBe(1);
  expect(had['private.catalog_publication_targets']).toBe(2);
  expect(await erase(grown.catalog)).toEqual({ deleted: 1, held: [] });
  expect(await rowsOf(beside)).toEqual(had);
  expect(await count('private.catalog_publication_targets', `id = '${grown.former}'`)).toBe(0);
}, 120_000);

it('leaves a Drive space as it was', async () => {
  const drive = await catalog(DRIVE, { growth: true, round: true });
  const had = await rowsOf(drive);
  const answer = () =>
    db.root(`delete from public.team_materials where id = '${drive.catalog}'`).then(
      () => 'erased',
      (error: { code?: string }) => error.code
    );
  await run('rollback');
  const before = await answer();
  await run('migrations');
  expect(await answer()).toBe(before);
  expect(before).toBe('23503');
  expect(await rowsOf(drive)).toEqual(had);
}, 120_000);

it('knows every table that names a catalog with no cascade', async () => {
  const names = (
    await db.root<{ name: string }>(
      `select distinct conrelid::regclass::text as name from pg_constraint
        where contype = 'f' and confdeltype in ('a', 'r')
          and confrelid = 'public.team_product_catalogs'::regclass order by 1`
    )
  ).map(row => row.name);
  const [{ body }] = (await db.root<{ body: string }>(
    `select prosrc as body from pg_proc where oid = 'private.space_catalog_publication_removed()'::regprocedure`
  )) as [{ body: string }];
  // A new table here holds erased catalogs in the trash until the function lets its rows go.
  // Only the replacement of a Drive video writes catalog_video_replacements.
  expect(names.filter(name => !body.includes(`delete from ${name} `))).toEqual([
    'private.catalog_video_replacements'
  ]);
});
