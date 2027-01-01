import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTeamTestDb, type TeamTestDb } from './support/team-db';

/**
 * 20270501100000: the heartbeat looks for the last three runs of the detector from the newest run of
 * pg_cron's journal back, not in the whole of it. The answer has to stay what it was; the definition
 * before it stands beside it as vady_heartbeat_was.
 */
const NAME = '20270501100000_vady_heartbeat_reads_the_journal_tail';
const MIGRATION = readFileSync(`supabase/migrations/${NAME}.sql`, 'utf8');
const ROLLBACK = readFileSync(`supabase/rollback/${NAME}.sql`, 'utf8');
const WAS = readFileSync(
  'supabase/migrations/20261231996900_vady_detector_every_ten_minutes.sql',
  'utf8'
)
  .match(/create or replace function private\.vady_heartbeat\(\)[\s\S]*?\n\$\$;/u)![0]
  .replace('private.vady_heartbeat()', 'private.vady_heartbeat_was()');

const DETECTOR = 901;
const OTHER = 902;
let db: TeamTestDb;

beforeAll(async () => {
  db = await createTeamTestDb();
  await db.db.exec(`${WAS}
    create table cron.job_run_details(jobid bigint, runid bigint primary key, status text,
      return_message text, start_time timestamptz, end_time timestamptz);
    insert into cron.job(jobid, jobname) values (${DETECTOR}, 'soty-vady-checks'), (${OTHER}, 'other');`);
  await db.root('select private.vady_run_checks()');
}, 180_000);
afterAll(async () => {
  await db?.close();
});

/** n runs of other jobs, a second apart, the last one `youngest` seconds ago. */
const others = (n: number, first: number, youngest = 0) =>
  `insert into cron.job_run_details
     select ${OTHER}, ${first - 1} + i, 'succeeded', '1 row',
       now() - make_interval(secs => ${youngest} + ${n} - i), now()
     from generate_series(1, ${n}) i;`;
const run = (runid: number, status: string, message: string, ago: string | null, job = DETECTOR) =>
  `insert into cron.job_run_details values (${job}, ${runid}, '${status}', '${message}',
     ${ago === null ? 'null' : `now() - interval '${ago}'`}, null);`;

interface Beat {
  answer: { stale: boolean; runs_failing: boolean };
  message: string | null;
  buffers: number;
}
/** One beat over the journal as it stands; what it writes is taken back. */
async function beat(name: 'vady_heartbeat' | 'vady_heartbeat_was'): Promise<Beat> {
  await db.db.exec('begin');
  try {
    const plan = await db.db.query<{ 'QUERY PLAN': Record<string, Record<string, number>>[] }>(
      `explain (analyze, buffers, format json) select private.${name}()`
    );
    const top = plan.rows[0]!['QUERY PLAN'][0]!.Plan!;
    await db.db.exec('rollback; begin');
    const { rows } = await db.db.query<{ r: Beat['answer'] }>(`select private.${name}() r`);
    const found = await db.db.query<{ m: string | null }>(
      `select evidence #>> '{sample,0,evidence,message}' m from public.vady_findings
       where class = 'vady.detector_stale' and cause_key = 'runs_failing' and cleared_at is null`
    );
    return {
      answer: rows[0]!.r,
      message: found.rows[0]?.m ?? null,
      buffers: top['Shared Hit Blocks']! + top['Shared Read Blocks']!
    };
  } finally {
    await db.db.exec('rollback');
  }
}
async function journal(sql: string) {
  await db.db.exec(`truncate cron.job_run_details; ${sql} analyze cron.job_run_details;`);
}
/** Both definitions say the same of this journal. */
async function same(sql: string) {
  await journal(sql);
  const was = await beat('vady_heartbeat_was');
  const now = await beat('vady_heartbeat');
  expect(now.answer).toEqual(was.answer);
  expect(now.message).toBe(was.message);
  return now;
}
const body = async () =>
  (
    await db.root<{ md5: string }>(
      `select md5(prosrc) from pg_proc where oid = 'private.vady_heartbeat()'::regprocedure`
    )
  )[0]!.md5;

it('says what it said before', async () => {
  const failed = (runid: number, ago: string) => run(runid, 'failed', `ERROR ${runid}`, ago);
  expect((await same('')).answer.runs_failing).toBe(false);
  expect((await same(others(300, 1))).answer.runs_failing).toBe(false);

  const three = `${others(600, 1, 1900)} ${failed(601, '30 minutes')} ${others(600, 602, 1300)}
    ${failed(1202, '20 minutes')} ${others(600, 1203, 650)} ${failed(1803, '10 minutes')}
    ${others(600, 1804)}`;
  expect(await same(three)).toMatchObject({
    answer: { runs_failing: true },
    message: 'ERROR 1803'
  });
  // A run that has not ended is not one of the three; an ended one after them is.
  expect((await same(`${three} ${run(3000, 'running', '', '1 minute')}`)).answer.runs_failing).toBe(
    true
  );
  expect(
    (await same(`${three} ${run(3000, 'succeeded', '1 row', '1 minute')}`)).answer.runs_failing
  ).toBe(false);
  // Two are not three, and the failures of another job are not its own.
  expect(
    (await same(`${failed(1, '20 minutes')} ${failed(2, '10 minutes')}`)).answer.runs_failing
  ).toBe(false);
  expect(
    (await same([1, 2, 3].map(n => run(n, 'failed', 'ERROR', `${9 - n} minutes`, OTHER)).join(' ')))
      .answer.runs_failing
  ).toBe(false);
});

it('reads the end of a long journal, not the whole of it', async () => {
  await journal(
    `${others(60_000, 1, 700)} ${[1, 2, 3]
      .map(n => run(60_000 + n * 500, 'failed', 'ERROR', `${40 - n * 10} minutes`))
      .join(' ')} ${others(400, 61_501)}`
  );
  const [{ pages }] = (await db.root<{ pages: number }>(
    `select relpages::int pages from pg_class where oid = 'cron.job_run_details'::regclass`
  )) as [{ pages: number }];
  const was = await beat('vady_heartbeat_was');
  const now = await beat('vady_heartbeat');
  expect(now.answer).toMatchObject({ runs_failing: true });
  expect(was.buffers, 'the definition before it reads every page').toBeGreaterThanOrEqual(pages);
  expect(was.buffers - now.buffers).toBeGreaterThan(pages * 0.8);
});

it('looks no further than the last 10 000 runs; a detector silent that long is no_recent_run', async () => {
  const failures = [1, 2, 3]
    .map(n => run(n, 'failed', 'ERROR', `${300 - n * 10} minutes`))
    .join('');
  await journal(`${failures} ${others(9_997, 4)}`);
  expect((await beat('vady_heartbeat')).answer.runs_failing).toBe(true);
  await journal(`${failures} ${others(9_998, 4)}`);
  expect((await beat('vady_heartbeat')).answer.runs_failing).toBe(false);
  await db.db.exec(`begin; update private.vady_runs set at = at - interval '5 hours';`);
  const { rows } = await db.db.query<{ r: Beat['answer'] }>('select private.vady_heartbeat() r');
  await db.db.exec('rollback');
  expect(rows[0]!.r).toMatchObject({ stale: true, runs_failing: false });
});

it('without the job in cron it does not read the journal', async () => {
  await journal(others(9_000, 1));
  const present = await beat('vady_heartbeat');
  await db.root(`update cron.job set jobname = 'gone' where jobid = ${DETECTOR}`);
  const absent = await beat('vady_heartbeat');
  await db.root(`update cron.job set jobname = 'soty-vady-checks' where jobid = ${DETECTOR}`);
  expect(absent.answer).toMatchObject({ stale: false, runs_failing: false });
  expect(absent.buffers).toBeLessThan(present.buffers / 2);
});

it('goes back letter for letter, runs twice, and refuses a body it does not know', async () => {
  const laid = await body();
  await db.db.exec(MIGRATION);
  expect(await body()).toBe(laid);
  await db.db.exec(ROLLBACK);
  const [was] = await db.root<{ md5: string }>(
    `select md5(prosrc) from pg_proc where oid = 'private.vady_heartbeat_was()'::regprocedure`
  );
  expect(await body()).toBe(was!.md5);
  await db.db.exec(ROLLBACK);
  expect(await body()).toBe(was!.md5);
  await db.db.exec(MIGRATION);
  expect(await body()).toBe(laid);

  await db.db.exec(`begin; create or replace function private.vady_heartbeat() returns jsonb
    language sql as $$ select '{}'::jsonb $$; commit;`);
  const strange = await body();
  for (const file of [MIGRATION, ROLLBACK]) {
    await expect(db.db.exec(file)).rejects.toThrow('VADY_HEARTBEAT_BODY_MOVED');
    await db.db.exec('rollback');
    expect(await body()).toBe(strange);
  }
});
