import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTeamTestDb, type TeamTestDb } from './support/team-db';

/**
 * Owner's decision 2026-12-21: analytics events are kept 30 days, and the nightly clean-up works in
 * bounded portions (20 000 events, 10 days per call) so the first nights do not run one transaction
 * over 574 000 rows. The daily totals of a removed day stay.
 */
const MIGRATION = '20270128500000_analytics_events_kept_thirty_days.sql';
let db: TeamTestDb;

beforeAll(async () => {
  db = await createTeamTestDb({ throughMigration: MIGRATION });
}, 240_000);
afterAll(async () => {
  await db?.close();
});

const purge = async (batch: number) =>
  (
    await db.root<{ result: Record<string, number> }>(
      `with s as (select pg_catalog.set_config('soty.analytics_purge_batch', $1, true))
       select private.purge_analytics_events(30) as result from s`,
      [String(batch)]
    )
  )[0]!.result;
const eventCount = async (where: string) =>
  (
    await db.root<{ n: number }>(
      `select count(*)::int as n from public.analytics_events where ${where}`
    )
  )[0]!.n;

it('removes the events older than 30 days a portion at a time, and keeps the recent ones and the totals', async () => {
  await db.root('set session_replication_role = replica');
  try {
    // 12 whole days, 40–51 days ago, 4 events each; and 5 events from the last 3 days.
    await db.root(
      `insert into public.analytics_events (event_id, event_name, created_at, occurred_at)
       select gen_random_uuid(), 'home_viewed', date_trunc('day', now()) - d * interval '1 day' + n * interval '1 hour',
              date_trunc('day', now()) - d * interval '1 day' + n * interval '1 hour'
         from generate_series(40, 51) d, generate_series(1, 4) n`
    );
    await db.root(
      `insert into public.analytics_events (event_id, event_name, created_at, occurred_at)
       select gen_random_uuid(), 'home_viewed', now() - g * interval '10 hours', now() - g * interval '10 hours'
         from generate_series(1, 5) g`
    );
  } finally {
    await db.root('set session_replication_role = origin');
  }
  expect(await eventCount("created_at < now() - interval '31 days'")).toBe(48);

  // One call counts at most 10 days and deletes at most the portion.
  const first = await purge(7);
  expect(first).toMatchObject({ keep_days: 30, materialized_days: 10, deleted_events: 7 });
  expect(await eventCount("created_at < now() - interval '31 days'")).toBe(41);

  // Repeated calls finish the job: the remaining days are counted, then the rest go, 7 at a time.
  const second = await purge(7);
  expect(second).toMatchObject({ deleted_events: 7 });
  expect(second.materialized_days).toBeLessThanOrEqual(10);
  expect(first.materialized_days + second.materialized_days).toBeGreaterThanOrEqual(12);
  let guard = 0;
  while ((await eventCount("created_at < now() - interval '31 days'")) > 0 && guard++ < 20) {
    await purge(7);
  }
  expect(await eventCount("created_at < now() - interval '31 days'")).toBe(0);
  expect(await eventCount("created_at > now() - interval '4 days'")).toBe(5);

  // Their totals are kept, and a call with nothing left to do changes nothing.
  const days = await db.root<{ n: number }>(
    'select count(*)::int as n from private.analytics_daily_materialized'
  );
  expect(days[0]!.n).toBeGreaterThanOrEqual(12);
  expect(await purge(7)).toMatchObject({ materialized_days: 0, deleted_events: 0 });
});

it('is scheduled every five minutes at night, with a vacuum after', async () => {
  // pg_cron is not part of every test stack; where it is, the two jobs are as described.
  const present = await db.root<{ ok: boolean }>(
    "select exists (select 1 from pg_extension where extname = 'pg_cron') as ok"
  );
  if (present[0]!.ok) {
    const jobs = await db.root<{ jobname: string; schedule: string; command: string }>(
      `select j.jobname, to_jsonb(j)->>'schedule' as schedule, to_jsonb(j)->>'command' as command
           from cron.job j
          where j.jobname in ('analytics-retention', 'analytics-retention-vacuum') order by j.jobname`
    );
    expect(jobs).toEqual([
      expect.objectContaining({
        jobname: 'analytics-retention',
        schedule: '*/5 0-2 * * *',
        command: 'select private.purge_analytics_events(30)'
      }),
      expect.objectContaining({
        jobname: 'analytics-retention-vacuum',
        schedule: '10 3 * * *',
        command: 'vacuum (analyze) public.analytics_events'
      })
    ]);
  }
});
