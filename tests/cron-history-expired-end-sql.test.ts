import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, expect, it } from 'vitest';

/**
 * 20270220100000: the cron-history cleaner reads the expired end of the key instead of the whole
 * table. Call by call it must remove the rows the previous one removed: both run over the same
 * history until neither finds anything.
 */
let db: PGlite;
beforeAll(async () => {
  db = await PGlite.create();
  await db.exec(`create schema private; create schema cron;
    create role anon; create role authenticated; create role service_role;
    create table public.team_catalog_events(id bigint primary key, occurred_at timestamptz);
    create table cron.job_run_details(runid bigint primary key, status text,
      start_time timestamptz, end_time timestamptz);
    create table public.history(like cron.job_run_details);`);
  const migration = (name: string) => readFile(`supabase/migrations/${name}.sql`, 'utf8');
  await db.exec(await migration('20261202110000_operational_history_retention'));
  await db.exec(
    'alter function private.cleanup_cron_history(integer) rename to cleanup_cron_history_was'
  );
  // The migration checks the body it replaces, so the previous one stands under both names.
  await db.exec(await migration('20261202110000_operational_history_retention').then(cleanerOnly));
  await db.exec(await migration('20270220100000_cron_history_reads_its_expired_end'));
}, 120_000);
afterAll(async () => {
  await db?.close();
});
const cleanerOnly = (sql: string) =>
  sql.match(/create or replace function private\.cleanup_cron_history\([\s\S]*?\n\$\$;/u)![0];

/** The runids each call removed, until a call removes nothing. */
async function drain(name: string, limit: string): Promise<number[][]> {
  await db.exec(`truncate cron.job_run_details;
    insert into cron.job_run_details select * from public.history; analyze cron.job_run_details;`);
  const calls: number[][] = [];
  for (let call = 0; call < 40; call += 1) {
    const held = async () =>
      (await db.query<{ runid: number }>('select runid from cron.job_run_details order by 1')).rows;
    const before = await held();
    const { rows } = await db.query<{ n: number }>(`select private.${name}(${limit}) n`);
    const after = new Set((await held()).map(row => row.runid));
    const gone = before.map(row => row.runid).filter(runid => !after.has(runid));
    expect(rows[0]!.n).toBe(gone.length);
    calls.push(gone);
    if (!gone.length) return calls;
  }
  throw new Error('the cleaner never finished');
}
async function same(history: string, limit = '500') {
  await db.exec(`truncate public.history; insert into public.history ${history}`);
  const was = await drain('cleanup_cron_history_was', limit);
  expect(await drain('cleanup_cron_history', limit)).toEqual(was);
  return was.map(call => call.length);
}
/** n ended runs, one a minute, the youngest `youngest` ago. */
const ended = (n: number, youngest: string, first = 1) =>
  `select ${first - 1} + i, case when i % 7 = 0 then 'failed' else 'succeeded' end,
     now() - interval '${youngest}' - make_interval(mins => ${n} - i),
     now() - interval '${youngest}' - make_interval(mins => ${n} - i) + interval '2 seconds'
   from generate_series(1, ${n}) i`;

it('an empty history, and one with nothing expired', async () => {
  expect(await same('select * from cron.job_run_details where false')).toEqual([0]);
  expect(await same(ended(1200, '1 minute'))).toEqual([0]);
});

it('exactly the limit, one more, and several pages more', async () => {
  expect(await same(ended(500, '8 days'))).toEqual([500, 0]);
  expect(await same(ended(501, '8 days'))).toEqual([500, 1, 0]);
  expect(await same(`${ended(1700, '8 days')} union all ${ended(900, '1 minute', 1701)}`)).toEqual([
    500, 500, 500, 200, 0
  ]);
});

it('clamps the limit as before', async () => {
  const history = `${ended(620, '8 days')} union all ${ended(600, '1 minute', 621)}`;
  expect(await same(history, '10000')).toEqual([500, 120, 0]);
  expect(await same(history, 'null')).toEqual([500, 120, 0]);
  expect(await same(ended(3, '8 days'), '0')).toEqual([1, 1, 1, 0]);
  expect(await same(ended(130, '8 days'), '50')).toEqual([50, 50, 30, 0]);
});

it('steps over more than a page of runs that never ended, and leaves them', async () => {
  const lost = `select i, (array['failed','connecting','running','starting'])[1 + i % 4],
      case when i % 3 = 0 then now() - interval '20 days' end, null::timestamptz
    from generate_series(1, 1300) i`;
  expect(await same(`${lost} union all ${ended(40, '8 days', 1301)}`)).toEqual([40, 0]);
  expect(
    (await db.query<{ n: number }>('select count(*)::int n from cron.job_run_details')).rows[0]!.n
  ).toBe(1300);
});

it('keeps an old run that is still active and a long one that ended a day ago', async () => {
  const history = `${ended(700, '8 days')}
    union all select 701, 'running', now() - interval '9 days', null
    union all select 702, 'running', now() - interval '9 days', now() - interval '8 days'
    union all select 703, 'succeeded', now() - interval '9 days', now() - interval '1 day'
    union all ${ended(1100, '1 minute', 704)}`;
  expect(await same(history)).toEqual([500, 200, 0]);
});

it('a mixed week of history, run by run', async () => {
  // Ends out of order, gaps in the key, lost rows in between.
  await same(`select i * 3, (array['succeeded','failed','running','succeeded','connecting'])[1 + (i * 7919) % 5],
      case when (i * 31) % 11 > 0 then moment end,
      case when (i * 17) % 13 > 0 then moment + make_interval(secs => (i * 7907) % 1800) end
    from (select i, now() - interval '9 days' + make_interval(mins => i * 3) moment
      from generate_series(1, 4200) i) t`);
});

it('stops at the first page of recent runs', async () => {
  await db.exec(`truncate cron.job_run_details;
    insert into cron.job_run_details ${ended(20, '8 days')} union all ${ended(9000, '1 minute', 21)};
    analyze cron.job_run_details;`);
  // An expired row that could not exist (its key is younger than recent runs) is left: proof that
  // the walk ended before it.
  await db.exec(`insert into cron.job_run_details
    values (99999, 'succeeded', now() - interval '30 days', now() - interval '30 days')`);
  const { rows } = await db.query<{ n: number }>('select private.cleanup_cron_history() n');
  expect(rows[0]!.n).toBe(20);
});
