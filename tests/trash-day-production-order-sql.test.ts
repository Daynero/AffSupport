import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { applyMigrationsAfter, createTeamTestDb, type TeamTestDb } from './support/team-db';

/**
 * Production had 20270411110000 and 20270420100000 before 20270411200000 and 20270411210000 were
 * laid, so it meets them in another order than a new database does. Both orders have to end in the
 * same functions; 20270411210000 rewrites one that 20270411110000 has rewritten before it.
 */
const FIRST = [
  '20270411200000',
  '20270411210000',
  '20270421100000',
  '20270421110000',
  '20270421120000',
  '20270421130000',
  '20270421140000',
  '20270422100000',
  '20270422105000',
  '20270422110000',
  '20270422120000',
  '20270423100000',
  '20270423110000',
  '20270423120000',
  '20270423130000',
  '20270424120000',
  '20270425100000',
  '20270426100000',
  '20270427100000',
  '20270428090000',
  '20270428100000',
  '20270429100000',
  '20270430090000',
  '20270430100000',
  '20270430110000',
  '20270430120000',
  '20270501100000',
  '20270502100000',
  '20270503100000',
  '20270504100000'
];
const LAID = '20270411110000_zzz';

let byNumber: TeamTestDb;
let asLaid: TeamTestDb;

const definitions = async (db: TeamTestDb) =>
  Object.fromEntries(
    (
      await db.root<{ name: string; body: string }>(
        `select p.oid::regprocedure::text as name,
                pg_get_functiondef(p.oid) || coalesce(p.proacl::text, '') as body
           from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where n.nspname in ('public', 'private') and p.prokind = 'f'
            and p.proname not in ('space_trash_repaired_at', 'restitch_pools_since')`
      )
    ).map(({ name, body }) => [name, body])
  );
const one = async <T>(db: TeamTestDb, sql: string) => (await db.root<{ v: T }>(sql))[0]!.v;

beforeAll(async () => {
  byNumber = await createTeamTestDb();
  asLaid = await createTeamTestDb({ throughMigration: LAID });
  const only = (...numbers: string[]) =>
    applyMigrationsAfter(asLaid, LAID, undefined, file =>
      numbers.some(number => file.startsWith(number))
    );
  expect(await only('20270420100000')).toHaveLength(1);
  for (const number of FIRST) expect(await only(number)).toHaveLength(1);
  // What came later meets production in the order of its numbers.
  await applyMigrationsAfter(asLaid, `${FIRST.at(-1)}_zzz`);
}, 480_000);
afterAll(async () => {
  await byNumber?.close();
  await asLaid?.close();
});

it('ends in the same functions, whichever came first', async () => {
  const laid = await definitions(asLaid);
  expect(Object.keys(laid).length).toBeGreaterThan(1000);
  expect(laid).toEqual(await definitions(byNumber));
});

it('has every step of erasing once, and in its order', async () => {
  const body = await one<string>(
    asLaid,
    `select pg_get_functiondef('private.space_trash_delete_until(uuid,uuid[],text,timestamptz)'::regprocedure) as v`
  );
  const steps = [
    'attached.material_id = picked.id',
    'perform private.release_library_work(p_team, v_id);',
    'copy.folder_trash_root = v_id',
    'perform private.release_service_rows(p_team, v_id);',
    'delete from public.team_materials where id = v_id'
  ];
  expect(steps.map(step => body.split(step).length - 1)).toEqual(steps.map(() => 1));
  const places = steps.map(step => body.indexOf(step));
  expect(places).toEqual([...places].sort((a, b) => a - b));
  expect(await one<boolean>(asLaid, 'select private.task_cleanup_coverage_verified() as v')).toBe(
    true
  );
});

const run = (file: string) => asLaid.db.exec(readFileSync(`supabase/${file}`, 'utf8'));
const switchTo = (state: 'on' | 'off') =>
  run(`switch/20270421100000_the_trash_keeps_a_day_${state}.sql`);
const since = () => one<string>(asLaid, 'select private.space_trash_day_since()::text as v');
/** Days for what was deleted a minute before `moment`, and for what is deleted at it. */
const days = (moment: string) =>
  one<number[]>(
    asLaid,
    `select array[
       extract(epoch from private.space_trash_until(at - interval '1 minute') - at + interval '1 minute') / 86400,
       extract(epoch from private.space_trash_until(at) - at) / 86400]::integer[] as v
       from (select ${moment} as at) as asked`
  );

it('changes no term when it is laid, nor when it is laid again', async () => {
  expect(await since()).toBe('infinity');
  expect(await days('now()')).toEqual([7, 7]);
  await run('migrations/20270421100000_the_trash_keeps_a_day.sql');
  expect(await since()).toBe('infinity');
});

it('gives one day from the moment it is switched on, and that moment stays', async () => {
  const before = await one<Date>(asLaid, 'select clock_timestamp() as v');
  await switchTo('on');
  const first = await since();
  expect(Date.parse(first)).toBeGreaterThanOrEqual(before.getTime());
  expect(await days('private.space_trash_day_since()')).toEqual([7, 1]);
  await switchTo('on');
  await run('migrations/20270421100000_the_trash_keeps_a_day.sql');
  expect(await since()).toBe(first);
  expect(
    await one<boolean>(
      asLaid,
      `select bool_or(has_function_privilege(who, 'private.space_trash_day_since()', 'execute')) as v
         from unnest(array['anon', 'authenticated', 'service_role']) as who`
    )
  ).toBe(false);
});

it('goes back to seven days for everything, and on again from a new moment', async () => {
  const first = await since();
  await switchTo('off');
  expect(await since()).toBe('infinity');
  expect(await days('now()')).toEqual([7, 7]);
  await switchTo('on');
  expect(Date.parse(await since())).toBeGreaterThan(Date.parse(first));
});

it('is not switched on where the migration is not laid', async () => {
  await run('rollback/20270421100000_the_trash_keeps_a_day.sql');
  expect(
    await one<boolean>(
      asLaid,
      `select private.space_trash_until(now()) = now() + interval '7 days'
          and to_regprocedure('private.space_trash_day_since()') is null as v`
    )
  ).toBe(true);
  await expect(switchTo('on')).rejects.toThrow('TRASH_DAY_NOT_LAID');
  await asLaid.db.exec('rollback');
});
