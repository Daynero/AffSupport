import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAnalyticsDb, type AnalyticsTestDb } from './support/analytics-pglite';
import { assertReadOnlySql, setQueryExecutor } from '../scripts/analytics/db';
import { resolvePeriod } from '../scripts/analytics/periods';
import { getMaterialActions, formatMaterialActions } from '../scripts/analytics/material-actions';

/**
 * 090: `actions` counts `team_material_action` by action, surface, storage and selection size,
 * from the keys the client puts the four words in, and only ever reads.
 */
const A = '09000000-0000-4000-8000-00000000000a';
const B = '09000000-0000-4000-8000-00000000000b';

let db: AnalyticsTestDb;
beforeEach(async () => {
  db = await createAnalyticsDb();
}, 30000);
afterEach(async () => db?.close());

const event = (
  user: string,
  action: string,
  surface: string,
  extra: Record<string, string> = {},
  at = '2026-12-10T10:00:00Z'
) =>
  `('${user}','team_material_action','${JSON.stringify({
    action_identifier: action,
    screen_identifier: surface,
    input_method: '1',
    source_kind: 'r2',
    ...extra
  })}'::jsonb,'${at}')`;

const insert = (rows: string[]) =>
  db.exec(`insert into public.analytics_events(user_id,event_name,properties,created_at) values
      ${rows.join(',')}`);

describe('actions', () => {
  it('counts actions and users by surface, storage and selection size', async () => {
    await insert([
      event(A, 'rename', 'row_menu'),
      event(A, 'rename', 'context_menu'),
      event(B, 'rename', 'row_menu', { source_kind: 'drive' }),
      event(B, 'trash', 'keyboard', { input_method: '6_20' }),
      event(B, 'process', 'row_menu', { outcome: 'blocked' })
    ]);
    const data = await getMaterialActions(resolvePeriod('all', undefined));
    expect(data.total).toBe(5);
    expect(data.users).toBe(2);
    expect(data.blocked).toBe(1);
    expect(data.by_action.find(row => row.action === 'rename')).toEqual({
      action: 'rename',
      count: 3,
      users: 2,
      blocked: 0
    });
    expect(data.by_action.find(row => row.action === 'process')?.blocked).toBe(1);
    expect(data.by_action_surface).toContainEqual({
      action: 'rename',
      surface: 'row_menu',
      count: 2,
      users: 2
    });
    expect(data.by_surface.map(row => row.surface).sort()).toEqual([
      'context_menu',
      'keyboard',
      'row_menu'
    ]);
    expect(data.by_storage).toEqual({ r2: 4, drive: 1 });
    expect(data.by_selection_size).toEqual({ '1': 4, '6_20': 1 });
    expect(data.blind_spots.join(' ')).toMatch(/lower bound/u);
    expect(formatMaterialActions(data)).toMatch(/Actions chosen: 5 by 2 users/u);
  });

  it('keeps only the events inside the period', async () => {
    await insert([event(A, 'rename', 'row_menu', {}, '2020-01-01T00:00:00Z')]);
    const data = await getMaterialActions(resolvePeriod('7d', undefined));
    expect(data.total).toBe(0);
    expect(formatMaterialActions(data)).toMatch(/No team_material_action events/u);
  });

  it('never echoes a value the client could not have sent', async () => {
    await insert([event(A, 'Holiday secret!clip', 'row_menu')]);
    const data = await getMaterialActions(resolvePeriod('all', undefined));
    expect(data.by_action.map(row => row.action)).toEqual(['unknown']);
    expect(JSON.stringify(data)).not.toMatch(/Holiday|clip/u);
  });

  it('runs SELECT statements only', async () => {
    const seen: string[] = [];
    setQueryExecutor(async sql => {
      seen.push(sql);
      return [];
    });
    await getMaterialActions(resolvePeriod('7d', undefined));
    expect(seen.length).toBeGreaterThan(0);
    for (const sql of seen) {
      expect(() => assertReadOnlySql(sql)).not.toThrow();
      expect(sql.trim().toLowerCase()).toMatch(/^select/u);
    }
  });
});
