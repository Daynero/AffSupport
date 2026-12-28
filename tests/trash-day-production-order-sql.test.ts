import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { applyMigrationsAfter, createTeamTestDb, type TeamTestDb } from './support/team-db';

/**
 * Production had 20270411110000 and 20270420100000 before 20270411200000 and 20270411210000 were
 * laid, so it meets them in another order than a new database does. Both orders have to end in the
 * same functions; 20270411210000 rewrites one that 20270411110000 has rewritten before it.
 */
const FIRST = ['20270411200000', '20270411210000', '20270421100000'];
const LAID = '20270411110000_zzz';

let byNumber: TeamTestDb;
let asLaid: TeamTestDb;
let before: Date;

const definitions = async (db: TeamTestDb) =>
  Object.fromEntries(
    (
      await db.root<{ name: string; body: string }>(
        `select p.oid::regprocedure::text as name,
                pg_get_functiondef(p.oid) || coalesce(p.proacl::text, '') as body
           from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where n.nspname in ('public', 'private') and p.prokind = 'f'
            and p.proname not in ('space_trash_day_since', 'space_trash_repaired_at')`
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
  before = await one<Date>(asLaid, 'select clock_timestamp() as v');
  for (const number of FIRST) expect(await only(number)).toHaveLength(1);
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

it('gives one day from the moment it is laid, and that moment stays', async () => {
  const since = () => one<Date>(asLaid, 'select private.space_trash_day_since() as v');
  const first = await since();
  expect(first.getTime()).toBeGreaterThanOrEqual(before.getTime());
  await applyMigrationsAfter(asLaid, LAID, undefined, file => file.startsWith('20270421100000'));
  expect(await since()).toEqual(first);
  const days = `select array[
    extract(epoch from private.space_trash_until(private.space_trash_day_since() - interval '1 minute')
      - (private.space_trash_day_since() - interval '1 minute')) / 86400,
    extract(epoch from private.space_trash_until(private.space_trash_day_since()) - private.space_trash_day_since())
      / 86400]::integer[] as v`;
  expect(await one<number[]>(asLaid, days)).toEqual([7, 1]);
});

it('goes back to seven days for everything', async () => {
  await asLaid.db.exec(
    readFileSync('supabase/rollback/20270421100000_the_trash_keeps_a_day.sql', 'utf8')
  );
  expect(
    await one<boolean>(
      asLaid,
      `select private.space_trash_until(now()) = now() + interval '7 days'
          and to_regprocedure('private.space_trash_day_since()') is null as v`
    )
  ).toBe(true);
});
