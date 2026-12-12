import { isLaunchUuid } from '../../packages/shared/src/team/launches.js';
import { TEAM_ERROR_CODES } from '../../packages/shared/src/team/transport.js';
import { query } from './db.js';
import { getSchema } from './schema.js';
import { INSPECT_AGENT_NOTE, type InspectData } from './types.js';

interface QuickCatalogRecord {
  attempt_id: string;
  created_at: string;
  canceled_at: string | null;
  ordinal: number | null;
  child_key: string | null;
  state: 'pending' | 'running' | 'ready' | 'failed' | 'canceled' | null;
  catalog_id: string | null;
  error_code: string | null;
  claims: number | null;
  updated_at: string | null;
}
export interface QuickCatalogEvidence {
  supported: boolean;
  records: QuickCatalogRecord[];
  truncated: boolean;
  blind_spots: string[];
}

export async function inspectQuickCatalogs(
  core: InspectData,
  id: string,
  asOf?: string
): Promise<InspectData> {
  if (!isLaunchUuid(id)) return core;
  if (!(await getSchema()).tables.analytics_quick_catalog_rows) {
    return {
      ...core,
      quick_catalogs: {
        supported: false,
        records: [],
        truncated: false,
        blind_spots: ['The quick catalog row projection is unavailable in this schema.']
      }
    };
  }

  const cutoff = asOf ?? new Date().toISOString();
  const raw = await query<QuickCatalogRecord>(
    `with attempts as (
       select distinct attempt_id from public.analytics_quick_catalog_rows
       where (attempt_id = $1::uuid or attempt_key = $1::uuid or child_key = $1::uuid
         or (catalog_id = $1::uuid and updated_at <= $2::timestamptz))
         and created_at <= $2::timestamptz
       limit 2
     )
     select r.attempt_id::text, r.created_at::text,
       case when r.canceled_at <= $2::timestamptz then r.canceled_at::text end as canceled_at,
       r.ordinal, r.child_key::text,
       case when r.updated_at <= $2::timestamptz then r.state end as state,
       case when r.updated_at <= $2::timestamptz then r.catalog_id::text end as catalog_id,
       case when r.updated_at <= $2::timestamptz then r.error_code end as error_code,
       case when r.updated_at <= $2::timestamptz then r.claims end as claims,
       case when r.updated_at <= $2::timestamptz then r.updated_at::text end as updated_at
     from public.analytics_quick_catalog_rows r
       join attempts a on a.attempt_id = r.attempt_id
     order by r.created_at, r.ordinal
     limit 101`,
    [id, cutoff]
  );
  if (!raw.length) return core;
  const records = raw.slice(0, 100).map(row => ({
    ...row,
    error_code:
      row.error_code === null
        ? null
        : (TEAM_ERROR_CODES.find(code => code === row.error_code) ?? 'UNKNOWN')
  }));
  const evidence: QuickCatalogEvidence = {
    supported: true,
    records,
    truncated: raw.length > 100,
    blind_spots: [
      'The current row ledger cannot reconstruct superseded transitions.',
      'Catalog registration does not prove browser delivery or feed consumption.'
    ]
  };
  if (core.found)
    return {
      ...core,
      matched_by: [...new Set([...core.matched_by, 'authoritative_table' as const])],
      quick_catalogs: evidence
    };
  const observed: string[] = [];
  if (records.some(row => row.ordinal !== null)) observed.push('batch_committed');
  if (records.some(row => (row.claims ?? 0) > 0)) observed.push('worker_claimed');
  if (records.some(row => row.state === 'ready')) observed.push('catalog_registered');
  if (records.some(row => row.canceled_at)) observed.push('cancel_requested');
  const expected = ['batch_committed', 'worker_claimed', 'catalog_registered', 'result_visible'];
  return {
    ...core,
    found: true,
    matched_by: ['authoritative_table'],
    capability: 'launches.quick_catalogs',
    tool: 'team',
    terminal: null,
    stages: { expected, observed, missing: expected.filter(stage => !observed.includes(stage)) },
    last_proven_stage: observed.at(-1) ?? null,
    first_seen_at: records[0]!.created_at,
    last_seen_at:
      records
        .flatMap(row => [row.created_at, row.updated_at, row.canceled_at])
        .filter(Boolean)
        .sort()
        .at(-1) ?? null,
    delivery_lag_ms: { p50: null, p95: null, samples: 0 },
    agent: {
      local_app_versions: [],
      local_app_builds: [],
      web_build_ids: [],
      platforms: [],
      architectures: [],
      agent_instance_id: null,
      agent_instance_ids: [],
      agent_platforms: [],
      note: INSPECT_AGENT_NOTE
    },
    events: [],
    quick_catalogs: evidence
  };
}
