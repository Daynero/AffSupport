import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTeamTestDb, type TeamTestDb } from './support/team-db';

/** 20270328100000: how the pool of a team is divided. */
let db: TeamTestDb;

beforeAll(async () => {
  db = await createTeamTestDb();
}, 120_000);
afterAll(async () => {
  await db.close();
});

async function fit(weights: number[], floors: number[], total: number, cap: boolean) {
  const rows = await db.root<{ parts: (number | string)[] }>(
    'select private.pool_fit($1::bigint[], $2::bigint[], $3, $4) as parts',
    [weights, floors, total, cap]
  );
  return rows[0]!.parts.map(Number);
}

it('divides evenly, and a share is never below what its people hold', async () => {
  expect(await fit([1, 1], [0, 0], 60, false)).toEqual([30, 30]);
  expect(await fit([1, 1, 1], [50, 0, 0], 90, false)).toEqual([50, 20, 20]);
  expect(await fit([1, 1], [80, 10], 60, false)).toEqual([80, 10]);
});

it('keeps the shares given by hand, and shrinks them together when less is paid for', async () => {
  expect(await fit([20, 10], [0, 0], 60, true)).toEqual([20, 10]);
  expect(await fit([40, 20], [0, 0], 30, true)).toEqual([20, 10]);
  expect(await fit([40, 20], [35, 0], 45, true)).toEqual([35, 10]);
});

it('leaves the cleanup coverage of the database whole', async () => {
  const rows = await db.root<{ whole: boolean }>(
    'select private.task_cleanup_coverage_verified() as whole'
  );
  expect(rows[0]!.whole).toBe(true);
});
