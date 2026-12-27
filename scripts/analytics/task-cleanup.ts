import { query } from './db.js';

/**
 * How the search for files that tasks let go of stands (public.analytics_task_cleanup_search,
 * 20270408100000): who waits, the last pass and what stops it. Before the projection exists the
 * answer is `unsupported`, never zero.
 */
const HOUR = 60 * 60_000;

export interface TaskCleanupSearch {
  status: 'ok' | 'unsupported';
  search: Record<string, unknown> | null;
  findings: string[];
  blind_spots: string[];
}

const BLIND_SPOTS = [
  'Files kept because something names them are not here: `investigate` lists their receipts as task_cleanup retained.',
  'A project of the Studio that never left the browser is not known to the server.'
];

export async function getTaskCleanupSearch(
  asOf: string = new Date().toISOString()
): Promise<TaskCleanupSearch> {
  const [projection] = await query<{ present: boolean }>(
    `select exists (select 1 from information_schema.tables
      where table_schema = 'public' and table_name = 'analytics_task_cleanup_search') as present`,
    []
  );
  if (projection?.present !== true)
    return {
      status: 'unsupported',
      search: null,
      findings: [],
      blind_spots: [
        'The projection analytics_task_cleanup_search is not in this database: whether files wait cannot be said.',
        ...BLIND_SPOTS
      ]
    };
  const [search] = await query<Record<string, unknown>>(
    'select * from public.analytics_task_cleanup_search',
    []
  );
  const at = (value: unknown) =>
    value === null || value === undefined ? null : new Date(value as string | Date).getTime();
  const findings: string[] = [];
  const uncovered = search?.uncovered_tables;
  if (Array.isArray(uncovered) && uncovered.length)
    findings.push(
      `No file is searched for: these tables have no fence (task_cleanup_reference_fence): ${uncovered.join(', ')}`
    );
  const touched = at(search?.updated_at);
  if (search?.pass_state === 'running' && touched !== null && Date.parse(asOf) - touched > HOUR)
    findings.push(
      `The pass has not moved for over an hour, at ${String(search.reading ?? 'its beginning')}`
    );
  return { status: 'ok', search: search ?? null, findings, blind_spots: BLIND_SPOTS };
}
