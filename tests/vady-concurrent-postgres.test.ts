import { execFile } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertDisposablePostgresContainer } from './support/disposable-postgres.js';

/**
 * 20261231920000: two passes of the detector never run at once. pg_cron starts a pass every
 * five minutes whether or not the last one has ended; a second one beside it would count every
 * repeat twice and could clear what the first has just reported. A pass takes one advisory lock
 * for its transaction and the one that finds it taken leaves — it does not queue behind it.
 * That needs two sessions, which the single transaction of pgTAP and the single backend of
 * PGlite cannot give: here each statement is its own psql in the disposable database.
 */
const container = process.env.SOTY_PROCESS_POSTGRES_CONTAINER;

async function sql(statement: string, timeout = 30_000): Promise<string> {
  assertDisposablePostgresContainer(container);
  return new Promise((resolve, reject) => {
    const child = execFile(
      'docker',
      [
        'exec',
        '-i',
        container,
        'psql',
        '-X',
        '-qAt',
        '-v',
        'ON_ERROR_STOP=1',
        '-U',
        'supabase_admin',
        '-d',
        'postgres'
      ],
      { timeout, maxBuffer: 1024 * 1024 },
      (error, stdout, stderr) =>
        error ? reject(new Error(stderr.slice(-1500))) : resolve(stdout.trim())
    );
    child.stdin!.end(statement);
  });
}
const lastLine = (output: string) => output.split('\n').at(-1) ?? '';
const runs = async () => Number(await sql('select count(*) from private.vady_runs;'));

describe.skipIf(!container)(
  '20261231920000 two passes of the detector do not overlap [needs: disposable PostgreSQL]',
  () => {
    beforeAll(async () => {
      // A check slow enough for a second pass to start while the first is inside it.
      await sql(`begin;
        create function private.vady_check_concurrent_slow()
        returns table(cause_key text, subject_key text, team_id uuid, evidence jsonb, since timestamptz)
        language plpgsql as $$ begin
          perform pg_sleep(2);
          return query select 'c1'::text, 'catalog:1'::text, null::uuid, '{}'::jsonb, null::timestamptz;
        end $$;
        insert into private.vady_classes(class, area, title_uk, check_fn, severity)
          values ('test.concurrent', 'vady', 'Slow stand-in', 'vady_check_concurrent_slow', 1);
        commit;`);
    }, 60_000);

    afterAll(async () => {
      await sql(`begin;
        delete from public.vady_findings where class = 'test.concurrent';
        delete from private.vady_classes where class = 'test.concurrent';
        drop function private.vady_check_concurrent_slow();
        commit;`);
    }, 60_000);

    it('of two passes started together one does the work and the other leaves at once', async () => {
      const before = await runs();
      const outcomes = await Promise.all([
        sql('select private.vady_run_checks();'),
        sql('select private.vady_run_checks();')
      ]);
      const results = outcomes.map(
        output => JSON.parse(lastLine(output)) as { skipped: boolean; reason?: string }
      );
      expect(results.filter(result => !result.skipped)).toHaveLength(1);
      expect(results.find(result => result.skipped)).toMatchObject({ reason: 'another_run' });
      expect(await runs()).toBe(before + 1);
      expect(
        await sql(
          `select occurrences || '/' || open_subjects from public.vady_findings where class = 'test.concurrent';`
        )
      ).toBe('1/1');
      expect(
        await sql(
          `select count(*) from private.vady_events e join public.vady_findings f on f.id = e.finding_id
           where f.class = 'test.concurrent' and e.kind = 'opened';`
        )
      ).toBe('1');
    }, 60_000);

    it('a pass that meets the turn held by another session writes nothing', async () => {
      const before = await runs();
      const [, second] = await Promise.all([
        sql(
          `begin; select pg_advisory_xact_lock(hashtextextended('soty-vady-run', 0)); select pg_sleep(3); commit;`
        ),
        sql('select pg_sleep(1); select private.vady_run_checks();')
      ]);
      expect(JSON.parse(lastLine(second))).toEqual({ skipped: true, reason: 'another_run' });
      expect(await runs()).toBe(before);
      expect(
        await sql(`select occurrences from public.vady_findings where class = 'test.concurrent';`)
      ).toBe('1');
    }, 60_000);

    it('the heartbeat has a turn of its own and is not held up by a pass', async () => {
      const [, beat] = await Promise.all([
        sql(
          `begin; select pg_advisory_xact_lock(hashtextextended('soty-vady-run', 0)); select pg_sleep(2); commit;`
        ),
        sql('select pg_sleep(0.5); select private.vady_heartbeat();')
      ]);
      expect(JSON.parse(lastLine(beat))).toMatchObject({ skipped: false });
      await sql(`delete from public.vady_findings where class = 'vady.detector_stale';`);
    }, 60_000);
  }
);
