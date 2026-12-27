import { afterEach, beforeEach, expect, it } from 'vitest';
import { createAnalyticsDb, type AnalyticsTestDb } from './support/analytics-pglite';
import { getTaskCleanupSearch } from '../scripts/analytics/task-cleanup';

/** `task-cleanup` reads public.analytics_task_cleanup_search (20270408100000), here a table of its shape. */
let db: AnalyticsTestDb;
beforeEach(async () => {
  db = await createAnalyticsDb();
}, 30000);
afterEach(async () => db?.close());

it('is unsupported, not zero, before the projection exists', async () => {
  expect(await getTaskCleanupSearch()).toMatchObject({ status: 'unsupported', search: null });
});

it('names the table that stops the search and the pass that stands still', async () => {
  await db.exec(`create table public.analytics_task_cleanup_search(waiting bigint, cleared bigint,
      uncovered_tables text[], pass_state text, updated_at timestamptz, reading text);
    insert into public.analytics_task_cleanup_search values
      (3, 0, '{public.new_notes}', 'running', '2026-12-27T10:00:00Z', 'private.studio_projects')`);
  const value = await getTaskCleanupSearch('2026-12-27T12:00:00.000Z');
  expect(value.search).toMatchObject({ waiting: 3 });
  expect(value.findings).toHaveLength(2);
  expect(value.findings[0]).toContain('public.new_notes');
  expect(value.findings[1]).toContain('private.studio_projects');
  expect((await getTaskCleanupSearch('2026-12-27T10:30:00.000Z')).findings).toHaveLength(1);
});
