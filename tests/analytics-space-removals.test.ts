import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAnalyticsDb, type AnalyticsTestDb } from './support/analytics-pglite';
import { getSpaceRemovals } from '../scripts/analytics/space-removals';

/** `space-removals` reads public.analytics_space_removals (20270309110000), here a table of its shape. */
const WAITING = '05761000-0000-4000-8000-000000000001';
const STUCK = '05761000-0000-4000-8000-000000000002';
const LATE = '05761000-0000-4000-8000-000000000003';
const AS_OF = '2026-12-24T12:00:00.000Z';

let db: AnalyticsTestDb;
beforeEach(async () => {
  db = await createAnalyticsDb();
}, 30000);
afterEach(async () => db?.close());

describe('space-removals', () => {
  it('is unsupported, not empty, before the projection exists', async () => {
    const value = await getSpaceRemovals(null, AS_OF);
    expect(value.status).toBe('unsupported');
    expect(value.blind_spots[0]).toMatch(/not even that there are none/u);
  });

  it('names what refuses to go, and says nothing of a space whose week still lasts', async () => {
    await db.exec(`create table public.analytics_space_removals(
        team_id uuid, removed_at timestamptz, purge_after timestamptz, restored_at timestamptz,
        erasing_at timestamptz, erased_at timestamptz, erased_rows bigint, last_refusal text,
        last_error text, attempts integer, retry_after timestamptz, held_at timestamptz, state text);
      insert into public.analytics_space_removals values
       ('${WAITING}','2026-12-23T12:00:00Z','2026-12-30T12:00:00Z',null,null,null,0,null,null,null,null,null,'waiting'),
       ('${STUCK}','2026-12-16T12:00:00Z','2026-12-23T12:00:00Z',null,'2026-12-23T12:01:00Z',null,240,
        'team_product_catalogs P0001','IN_USE',3,'2026-12-24T12:08:00Z',null,'erasing'),
       ('${LATE}','2026-12-15T12:00:00Z','2026-12-22T12:00:00Z',null,null,null,0,null,null,null,null,'2026-12-24T11:59:00Z','due');`);
    const value = await getSpaceRemovals(null, AS_OF);
    expect(value.spaces.map(space => [space.team_id, space.state])).toEqual([
      [WAITING, 'waiting'],
      [STUCK, 'erasing'],
      [LATE, 'due']
    ]);
    expect(value.findings).toEqual([
      `${STUCK}: erasing stopped 3 time(s), IN_USE at team_product_catalogs P0001`,
      `${LATE}: its week ended over an hour ago and it is still due; somebody held a row of it at 2026-12-24T11:59:00.000Z`
    ]);
    expect((await getSpaceRemovals(WAITING, AS_OF)).spaces).toHaveLength(1);
    expect((await getSpaceRemovals('not a uuid', AS_OF)).spaces).toEqual([]);
  });
});
