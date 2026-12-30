import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTeamTestDb, type TeamTestDb } from './support/team-db';

/** The levels a re-stitch draws from (20270424120000) on the real migration chain. */

let db: TeamTestDb;

beforeAll(async () => {
  db = await createTeamTestDb();
}, 240_000);
afterAll(() => db?.close());

describe('the migration', () => {
  it('applies on the whole chain and leaves the cleanup of tasks covered', async () => {
    const [made] = await db.root<{ pool: string | null; fence: number }>(
      `select to_regprocedure('private.restitch_pool(uuid,uuid,text)')::text as pool,
              (select count(*)::integer from pg_trigger
                where tgrelid = 'private.crew_restitch_sources'::regclass
                  and tgname = 'task_cleanup_reference_fence') as fence`
    );
    expect(made!.pool).not.toBeNull();
    expect(made!.fence).toBe(1);
    const [covered] = await db.root<{ v: boolean }>(
      'select private.task_cleanup_coverage_verified() as v'
    );
    expect(covered!.v).toBe(true);
  });
});
