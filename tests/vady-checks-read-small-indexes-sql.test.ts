import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTeamTestDb, type TeamTestDb } from './support/team-db';

/**
 * Two Vady checks read far more than they use: `catalog.new_error_fingerprint` the error index of all
 * time, `catalog.restitch_prep_mismatch` the whole agent journal (257 MB per pass on prod, every ten
 * minutes, the 2026-12-21 disk incident). 20270128400000 gives each a small index of its own.
 */
const MIGRATION = '20270128400000_vady_checks_read_small_indexes.sql';
let db: TeamTestDb;

beforeAll(async () => {
  db = await createTeamTestDb({ throughMigration: MIGRATION });
}, 240_000);
afterAll(async () => {
  await db?.close();
});

const planOf = async (sql: string) =>
  (await db.root<Record<string, string>>(`explain ${sql}`))
    .map(row => Object.values(row)[0])
    .join('\n');

it('keeps both indexes valid and partial', async () => {
  const rows = await db.root<{ indexname: string; indexdef: string; valid: boolean }>(
    `select i.indexname, i.indexdef, ix.indisvalid and ix.indisready as valid
       from pg_catalog.pg_indexes i
       join pg_catalog.pg_class c on c.relname = i.indexname
       join pg_catalog.pg_index ix on ix.indexrelid = c.oid
      where i.indexname in ('analytics_events_error_created_cover_ix', 'agent_journal_records_prep_rejected_ix')
      order by 1`
  );
  expect(rows.map(row => row.indexname)).toEqual([
    'agent_journal_records_prep_rejected_ix',
    'analytics_events_error_created_cover_ix'
  ]);
  expect(rows.every(row => row.valid && /WHERE/u.test(row.indexdef))).toBe(true);
});

it('the error check reads the covering index, not the table', async () => {
  await db.root(
    `insert into public.analytics_events (event_id, event_name, created_at, error_fingerprint, error_code)
     select gen_random_uuid(), 'error_occurred', now() - g * interval '1 second',
            case when g % 25 = 0 then 'fp:' || (g % 40) end, case when g % 25 = 0 then 'E' end
       from generate_series(1, 30000) g`
  );
  await db.root('vacuum analyze public.analytics_events');
  const text = await planOf(
    `select e.error_fingerprint, max(e.error_code), max(e.tool), max(e.error_stage), count(distinct e.user_id)
       from public.analytics_events e
      where e.error_fingerprint is not null and e.created_at > clock_timestamp() - interval '24 hours'
      group by e.error_fingerprint`
  );
  expect(text).toMatch(/analytics_events_error_created_cover_ix/u);
});

it('the journal check reads the partial index, not the journal', async () => {
  await db.root('set session_replication_role = replica');
  try {
    await db.root(
      `insert into public.agent_journal_records
         (user_id, installation_id, agent_instance_id, seq, recorded_at, category, code)
       select gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), g,
              now() - g * interval '5 seconds', case when g % 3 = 0 then 'stitcher' else 'team' end,
              case when g % 500 = 0 then 'restitch_prep_rejected' else 'other' end
         from generate_series(1, 30000) g`
    );
  } finally {
    await db.root('set session_replication_role = origin');
  }
  await db.root('analyze public.agent_journal_records');
  const text = await planOf(
    `select r.id from public.agent_journal_records r
      where r.recorded_at > clock_timestamp() - interval '24 hours'
        and r.category = 'stitcher' and r.code = 'restitch_prep_rejected'`
  );
  expect(text).toMatch(/agent_journal_records_prep_rejected_ix/u);
});
