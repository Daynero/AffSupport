import { query } from './db.js';
import type { ResolvedPeriod } from './types.js';

/**
 * 090: which actions over files and folders were chosen, and from where.
 *
 * `team_material_action` carries its four closed words in keys the database guard already admits
 * (apps/web/src/team/materials/materialActionAnalytics.ts): `action_identifier` is the action,
 * `screen_identifier` the surface it was chosen on, `input_method` how many things it took
 * (`1`, `2_5`, `6_20`, `21_plus`), `source_kind` `r2` or `drive`, and `outcome: blocked` marks a
 * press that only opened the explanation of a lock. Nothing a person wrote is in the event, and
 * nothing here reads it.
 */
export interface MaterialActionCount {
  action: string;
  count: number;
  users: number;
  blocked: number;
}
export interface MaterialSurfaceCount {
  surface: string;
  count: number;
  users: number;
}
export interface MaterialActionOnSurface {
  action: string;
  surface: string;
  count: number;
  users: number;
}
export interface MaterialActionsData {
  total: number;
  users: number;
  blocked: number;
  by_action: MaterialActionCount[];
  by_surface: MaterialSurfaceCount[];
  by_action_surface: MaterialActionOnSurface[];
  by_storage: Record<string, number>;
  by_selection_size: Record<string, number>;
  blind_spots: string[];
}

const WORD = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/u;
const num = (value: unknown): number => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new Error('actions: malformed number in projection');
  return parsed;
};
/** A word the client could not have sent is shown as `unknown`, never echoed back. */
const word = (value: unknown): string => {
  // `1` is a word, and a driver that reads digits as numbers hands it back as one.
  const text = typeof value === 'number' ? String(value) : value;
  return typeof text === 'string' && WORD.test(text) ? text : 'unknown';
};

const BASE = `from public.analytics_events e
   where e.event_name = 'team_material_action'
     and ($1::timestamptz is null or e.created_at >= $1::timestamptz)
     and e.created_at <= $2::timestamptz`;
const ACTION = `e.properties->>'action_identifier'`;
const SURFACE = `e.properties->>'screen_identifier'`;
const BLOCKED = `e.properties->>'outcome' = 'blocked'`;

export async function getMaterialActions(period: ResolvedPeriod): Promise<MaterialActionsData> {
  const params = [period.start, period.end];
  const [totals, byAction, bySurface, byPair, byStorage, bySize] = await Promise.all([
    query<Record<string, unknown>>(
      `select count(*)::int as total, count(distinct e.user_id)::int as users,
              (count(*) filter (where ${BLOCKED}))::int as blocked ${BASE}`,
      params
    ),
    query<Record<string, unknown>>(
      `select ${ACTION} as action, count(*)::int as count, count(distinct e.user_id)::int as users,
              (count(*) filter (where ${BLOCKED}))::int as blocked ${BASE}
        group by 1 order by count desc, action asc limit 100`,
      params
    ),
    query<Record<string, unknown>>(
      `select ${SURFACE} as surface, count(*)::int as count, count(distinct e.user_id)::int as users ${BASE}
        group by 1 order by count desc, surface asc limit 100`,
      params
    ),
    query<Record<string, unknown>>(
      `select ${ACTION} as action, ${SURFACE} as surface, count(*)::int as count,
              count(distinct e.user_id)::int as users ${BASE}
        group by 1, 2 order by count desc, action asc, surface asc limit 500`,
      params
    ),
    query<Record<string, unknown>>(
      `select e.properties->>'source_kind' as word, count(*)::int as count ${BASE} group by 1`,
      params
    ),
    query<Record<string, unknown>>(
      `select e.properties->>'input_method' as word, count(*)::int as count ${BASE} group by 1`,
      params
    )
  ]);
  const total = totals[0] ?? {};
  const tally = (rows: Record<string, unknown>[]) => {
    const out: Record<string, number> = {};
    for (const row of rows) {
      const key = row.word === null || row.word === undefined ? 'unknown' : word(row.word);
      out[key] = (out[key] ?? 0) + num(row.count);
    }
    return out;
  };
  return {
    total: num(total.total ?? 0),
    users: num(total.users ?? 0),
    blocked: num(total.blocked ?? 0),
    by_action: byAction.map(row => ({
      action: word(row.action),
      count: num(row.count),
      users: num(row.users),
      blocked: num(row.blocked)
    })),
    by_surface: bySurface.map(row => ({
      surface: word(row.surface),
      count: num(row.count),
      users: num(row.users)
    })),
    by_action_surface: byPair.map(row => ({
      action: word(row.action),
      surface: word(row.surface),
      count: num(row.count),
      users: num(row.users)
    })),
    by_storage: tally(byStorage),
    by_selection_size: tally(bySize),
    blind_spots: [
      "A choice is counted when it is made, not when its result is known: an action that then failed still counts here. The result is in the feature's own events.",
      '`blocked` is a press that only opened the explanation of a lock (Soty on a computer is not here); nothing was done.',
      'Clients older than this event send nothing, and so does a browser with analytics off: counts are a lower bound, never a census.',
      'A space this client was not told is on R2 reads as `drive`; `storage unknown` means the event came without a space.',
      "Not yet counted: the file preview window, the launch button on a file's pane, dropping files from the computer, and the toolbar's own upload and new-folder buttons."
    ]
  };
}

export function formatMaterialActions(data: MaterialActionsData): string {
  if (data.total === 0)
    return 'No team_material_action events in the period (clients older than 090 send none).';
  const lines = [
    `Actions chosen: ${data.total} by ${data.users} users (${data.blocked} only opened a lock's explanation)`,
    `By storage ${JSON.stringify(data.by_storage)}; by selection size ${JSON.stringify(data.by_selection_size)}`,
    'By action:'
  ];
  for (const row of data.by_action)
    lines.push(`  ${row.action}  ${row.count}  (${row.users} users, ${row.blocked} blocked)`);
  lines.push('By surface:');
  for (const row of data.by_surface)
    lines.push(`  ${row.surface}  ${row.count}  (${row.users} users)`);
  for (const spot of data.blind_spots) lines.push(`Blind spot: ${spot}`);
  return lines.join('\n');
}
