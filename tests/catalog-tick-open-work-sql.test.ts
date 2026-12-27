import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { copyFunction, prepareTickTeams, seedTick } from './support/catalog-tick-fixture';
import { applyMigrationsAfter, createTeamTestDb, type TeamTestDb } from './support/team-db';

/**
 * 20270220110000: the questions the catalog tick asks every minute read open work only. Their
 * answers must not change: each rewritten body is run beside the one it replaced, over the same
 * generated rows and at the same instant.
 */
const BEFORE = '20270220100000_cron_history_reads_its_expired_end.sql';
const WIDE: [string, string][] = [['not between 1 and 3', 'not between 1 and 100000']];
const COUNT: [string, string][] = [
  ['select exists (\n    select 1', 'select (\n    select count(*)'],
  ['RETURNS boolean', 'RETURNS bigint']
];
const PAIRS = [
  ['public.service_list_initial_catalog_recovery', '(integer)', WIDE],
  ['public.service_list_space_catalog_completions', '(integer)', WIDE],
  ['public.service_list_space_catalog_creations', '(integer)', WIDE],
  ['private.quick_catalog_cleanup_due', '()', COUNT]
] as const;

let db: TeamTestDb;
let teams: { r2: string; drive: string };

async function keep(suffix: string) {
  for (const [name, args, edits] of PAIRS) {
    await copyFunction(db, name + args, `${name}(`, `${name}_${suffix}(`, []);
    await copyFunction(db, name + args, `${name}(`, `${name}_${suffix}_wide(`, [...edits]);
  }
}

beforeAll(async () => {
  db = await createTeamTestDb({ throughMigration: BEFORE });
  teams = await prepareTickTeams(db);
  await keep('was');
  await applyMigrationsAfter(db, BEFORE);
  await keep('now');
}, 240_000);
afterAll(async () => {
  await db?.close();
});

const shape = {
  intents: 900,
  openPercent: 45,
  spreadDays: 14,
  checkpointBytes: 64,
  preparingPercent: 70,
  canceledPercent: 20,
  r2Percent: 50
};

describe.each(['one', 'two', 'three'])('generated work «%s»', salt => {
  beforeAll(() => seedTick(db, teams, { ...shape, salt }), 120_000);

  it.each(PAIRS.slice(0, 3).map(([name]) => name))(
    '%s lists the same creations in the same order',
    async name => {
      const [row] = await db.root<{ was: unknown[]; now: unknown[]; one: boolean; three: boolean }>(
        `select ${name}_was_wide(100000) was, ${name}_now_wide(100000) now,
           ${name}_was(1) = ${name}_now(1) one, ${name}_was(3) = ${name}_now(3) three`
      );
      // More than a page, or the comparison proves nothing.
      expect(row!.was.length).toBeGreaterThan(3);
      expect(row!.now).toEqual(row!.was);
      expect(row).toMatchObject({ one: true, three: true });
    },
    60_000
  );

  it('the canceled-row probe finds the same catalogs', async () => {
    const [row] = await db.root<{ was: string; now: string; same: boolean }>(
      `select private.quick_catalog_cleanup_due_was_wide() was, private.quick_catalog_cleanup_due_now_wide() now,
         private.quick_catalog_cleanup_due_was() = private.quick_catalog_cleanup_due_now() same`
    );
    expect(Number(row!.was)).toBeGreaterThan(3);
    expect(row).toMatchObject({ now: row!.was, same: true });
  }, 60_000);
});

it('answers the same when there is nothing at all', async () => {
  await seedTick(db, teams, { ...shape, salt: 'none', intents: 0 });
  for (const [name, args] of PAIRS) {
    const call = args === '()' ? '()' : '(3)';
    const [row] = await db.root<{ was: unknown; now: unknown }>(
      `select ${name}_was${call} was, ${name}_now${call} now`
    );
    expect(row!.now).toEqual(row!.was);
    expect(row!.now).toEqual(args === '()' ? false : []);
  }
}, 60_000);

it('still refuses a page outside one to three, and still belongs to the service alone', async () => {
  for (const [name, args] of PAIRS.slice(0, 2)) {
    await expect(db.root(`select ${name}(4)`)).rejects.toThrow('INVALID_INPUT');
    const [row] = await db.root<{ service: boolean; person: boolean; anon: boolean }>(
      `select has_function_privilege('service_role', $1, 'execute') service,
         has_function_privilege('authenticated', $1, 'execute') person,
         has_function_privilege('anon', $1, 'execute') anon`,
      [name + args]
    );
    expect(row).toEqual({ service: true, person: false, anon: false });
  }
});

it('sweeps unused copies in a job of its own, at the pace the minute had', async () => {
  const sql = readFileSync(
    'supabase/migrations/20270220110000_catalog_tick_reads_open_work_only.sql',
    'utf8'
  );
  expect(sql).toContain(
    "perform cron.schedule('soty-restitch-copies-retirement', '6-56/10 * * * *'"
  );
  expect(sql).toContain("'select private.sweep_unused_restitch_copies()'");
  const [row] = await db.root<{ d: string }>(
    "select pg_get_functiondef('private.invoke_catalog_updater_worker()'::regprocedure) d"
  );
  expect(row!.d).not.toContain('private.retire_unused_restitch_copies');
  // Nothing due: the tick answers null, as before.
  expect(await db.root('select private.invoke_catalog_updater_worker() r')).toEqual([{ r: null }]);
});

it('sweeps in the passes the minutes made: to the first empty one, ten at most', async () => {
  // Stand-in passes: what each returns, or a failure.
  const sweep = async (passes: (number | 'fails')[]) => {
    await db.db.exec(`begin; create temp sequence passes;
      create or replace function private.retire_unused_restitch_copies(
        p_grace interval default interval '1 hour', p_limit integer default 25)
      returns integer language plpgsql security definer set search_path = '' as $$
      declare answer text := ('{${passes.join(',')}}'::text[])[nextval('pg_temp.passes')];
      begin
        if p_limit <> 25 or p_grace <> interval '1 hour' then raise exception 'another pass'; end if;
        if answer = 'fails' then raise exception 'pass failed'; end if;
        return coalesce(answer::integer, 0);
      end $$;`);
    try {
      const [row] = await db.root<{ swept: number }>(
        `select private.sweep_unused_restitch_copies() swept`
      );
      const [calls] = await db.root<{ n: number }>('select last_value::int n from pg_temp.passes');
      return [row!.swept, calls!.n];
    } finally {
      await db.db.exec('rollback');
    }
  };
  expect(await sweep([0, 25])).toEqual([0, 1]);
  expect(await sweep([25, 25, 7, 0, 25])).toEqual([57, 4]);
  expect(await sweep(Array.from({ length: 12 }, () => 25))).toEqual([250, 10]);
  expect(await sweep([25, 'fails', 25])).toEqual([25, 2]);
  await expect(sweep(['fails'])).rejects.toThrow('pass failed');
  expect(await db.root('select private.sweep_unused_restitch_copies() r')).toEqual([{ r: 0 }]);
});

it('goes back by ROLLBACK.md to the very bodies it replaced, and forward again', async () => {
  const digests = async () =>
    (
      await db.root<{ name: string; digest: string }>(
        `select p.proname as name, md5(p.prosrc) as digest from pg_proc p where p.proname in
          ('service_list_initial_catalog_recovery', 'service_list_space_catalog_completions',
           'quick_catalog_cleanup_due', 'invoke_catalog_updater_worker') order by 1`
      )
    ).map(row => [row.name, row.digest]);
  const now = await digests();
  // Two have rewritten these bodies since. The waker's goes back first; ROLLBACK.md puts the other's over.
  const LATER = [
    '20270221120000_a_canceled_quick_catalog_waits_in_the_trash.sql',
    '20270408100000_task_files_are_searched_for_in_portions.sql'
  ];
  await db.db.exec(
    readFileSync('supabase/rollback/20270408_task_files_are_searched_for_in_portions.sql', 'utf8')
  );
  const section = readFileSync('supabase/migrations/ROLLBACK.md', 'utf8')
    .split('\n## ')
    .find(part => part.startsWith('20270220110000 '))!;
  // The last block drops the indexes concurrently, which this database cannot be asked to do.
  const blocks = [...section.matchAll(/```sql\n([\s\S]*?)\n```/gu)].map(match => match[1]!);
  expect(blocks).toHaveLength(3);
  for (const block of blocks.slice(0, 2)) await db.db.exec(block);
  expect(await digests()).toEqual([
    ['invoke_catalog_updater_worker', 'e9facbd6e0213f26ef72b13173719c8d'],
    ['quick_catalog_cleanup_due', 'eacaecf59b86838abc05af87933a10d3'],
    ['service_list_initial_catalog_recovery', 'ead6610466de84b092396a65380c41a1'],
    ['service_list_space_catalog_completions', '8f7bd97477a38b925d2bf8e884cff720']
  ]);
  await applyMigrationsAfter(db, BEFORE, '20270220110001');
  await applyMigrationsAfter(db, BEFORE, undefined, file => LATER.includes(file));
  expect(await digests()).toEqual(now);
}, 60_000);

it('can be applied again, and refuses a body it does not know', async () => {
  const again = async () => {
    try {
      await applyMigrationsAfter(db, BEFORE, '20270220110001');
    } catch (error) {
      await db.db.exec('rollback');
      throw error;
    }
  };
  await again();
  await db.db.exec(`create or replace function private.quick_catalog_cleanup_due() returns boolean
    language sql stable security definer set search_path = '' as $$ select false $$`);
  await expect(again()).rejects.toThrow('CATALOG_TICK_BODY_MOVED');
}, 60_000);
