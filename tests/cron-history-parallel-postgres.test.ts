import { execFile } from 'node:child_process';
import { beforeAll, describe, expect, it } from 'vitest';
import { assertDisposablePostgresContainer } from './support/disposable-postgres.js';

/**
 * 20270220100000: two cleaners of the cron history never work at once — the one that finds the
 * advisory lock taken answers 0 at once and leaves the rows to the other. PGlite has one backend,
 * so this runs in the disposable database, each call its own psql.
 */
const container = process.env.SOTY_PROCESS_POSTGRES_CONTAINER;

async function sql(statement: string): Promise<string> {
  assertDisposablePostgresContainer(container);
  return new Promise((resolve, reject) => {
    const child = execFile(
      'docker',
      [
        ...['exec', '-i', container, 'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1'],
        ...['-U', 'supabase_admin', '-d', 'postgres']
      ],
      { timeout: 30_000, maxBuffer: 1024 * 1024 },
      (error, stdout, stderr) =>
        error ? reject(new Error(stderr.slice(-1500))) : resolve(stdout.trim())
    );
    child.stdin!.end(statement);
  });
}

describe.skipIf(!container)(
  '20270220100000 two cleaners of the cron history [needs: disposable PostgreSQL]',
  () => {
    beforeAll(async () => {
      await sql(`truncate cron.job_run_details;
        insert into cron.job_run_details(jobid, runid, status, start_time, end_time)
        select 1, i, 'succeeded', now() - interval '8 days', now() - interval '8 days'
        from generate_series(1, 700) i;`);
    }, 60_000);

    it('the second leaves at once, and every row goes exactly once', async () => {
      const first = sql(
        `begin; select private.cleanup_cron_history(); select pg_sleep(5); commit;`
      );
      // Until the first is asleep in its transaction, its rows deleted and its lock still held.
      let asleep = '0';
      for (let i = 0; i < 100 && asleep === '0'; i += 1)
        asleep = await sql("select count(*) from pg_stat_activity where wait_event = 'PgSleep';");
      expect(asleep).toBe('1');
      expect(await sql('select private.cleanup_cron_history();')).toBe('0');
      expect((await first).split('\n')[0]).toBe('500');
      expect(await sql('select private.cleanup_cron_history();')).toBe('200');
      expect(await sql('select count(*) from cron.job_run_details where runid <= 700;')).toBe('0');
    }, 60_000);

    it('is scheduled apart from the updater, together with the sweep of unused copies', async () => {
      expect(
        await sql(`select jobname || ' ' || schedule from cron.job
          where jobname in ('soty-cron-history-retention', 'soty-restitch-copy-retirement') order by 1;`)
      ).toBe(
        'soty-cron-history-retention 2-57/5 * * * *\nsoty-restitch-copy-retirement 6-56/10 * * * *'
      );
      expect(
        await sql("select private.retire_unused_restitch_copies(interval '1 hour', 250);")
      ).toBe('0');
    }, 60_000);
  }
);
