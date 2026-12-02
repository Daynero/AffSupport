/**
 * Which of the newer analytics objects this database actually has.
 *
 * The CLI ships ahead of the migrations it reads: envelope v3 (20261117110000) adds
 * `attempt_id`, `agent_instance_id` and `agent_platform` to `analytics_events`, retention
 * (20261120100000) adds the daily rollup tables, and 033 (20261124100000) adds
 * `agent_journal_records`. Until a database has them, every query that names them would fail.
 *
 * One read-only probe of `information_schema`, cached per process (and per test executor),
 * tells each query which closed SQL variant to use. Nothing a user typed is ever interpolated:
 * the only SQL this module returns is one of the fixed fragments below, chosen by a boolean.
 *
 * `information_schema` only lists what the current role holds a privilege on, so an object the
 * read-only role cannot read reads as absent — which is the honest answer for this CLI too.
 */
import { query, queryExecutorGeneration } from './db.js';
import type { AnalyticsSchema, SchemaSummary } from './types.js';

export type { AnalyticsSchema, SchemaSummary };

const EVENT_COLUMNS = ['attempt_id', 'agent_instance_id', 'agent_platform'] as const;
const TABLES = [
  'agent_journal_records',
  'analytics_daily_events',
  'analytics_daily_tool_outcomes',
  'analytics_launch_generations',
  'analytics_launch_batches',
  'analytics_quick_catalog_rows',
  'analytics_catalog_renames',
  'analytics_catalog_kept_names',
  'analytics_catalog_video_replacements',
  'analytics_catalog_generations',
  'analytics_launch_cleanup',
  'analytics_launch_assignments',
  'analytics_launch_assignment_events',
  'analytics_catalog_sync_jobs',
  'analytics_workspace_operations',
  'analytics_material_group_execution',
  'analytics_material_historical_observations',
  'analytics_catalog_video_sets',
  'analytics_catalog_video_session_authorities',
  'analytics_catalog_growth_video_recipes',
  'analytics_catalog_video_children',
  'analytics_catalog_video_publications',
  'analytics_catalog_video_baselines',
  'analytics_restitch_selection_slots',
  'analytics_process_output_cleanup',
  'analytics_workspace_recovery',
  'analytics_recovery_execution',
  'analytics_recovery_retirement',
  'analytics_membership_access_signals',
  'analytics_commercial_access',
  'analytics_translation_retirement',
  'analytics_catalog_image_journal',
  'analytics_catalog_video_r2_journal',
  'analytics_catalog_video_r2_copies',
  'analytics_catalog_video_r2_purges',
  'analytics_catalog_video_r2_coverage',
  'analytics_catalog_video_r2_verification',
  'analytics_catalog_text_schedule',
  'analytics_catalog_text_schedule_journal',
  'analytics_catalog_text_schedule_coverage',
  'analytics_catalog_image_storage',
  'analytics_catalog_global_coverage',
  'analytics_catalog_global_images',
  'analytics_catalog_global_policy',
  'analytics_catalog_global_cleanup',
  'analytics_catalog_global_journal',
  'analytics_catalog_image_optimization'
] as const;

let cached: { generation: number; schema: Promise<AnalyticsSchema> } | null = null;

async function probe(): Promise<AnalyticsSchema> {
  const rows = await query<{ kind: string; name: string }>(
    `select 'column' as kind, c.column_name::text as name
     from information_schema.columns c
     where c.table_schema = 'public' and c.table_name = 'analytics_events'
       and c.column_name = any($1::text[])
     union all
     select 'table' as kind, t.table_name::text as name
     from information_schema.tables t
     where t.table_schema = 'public' and t.table_name = any($2::text[])`,
    [[...EVENT_COLUMNS], [...TABLES]]
  );
  const has = (kind: string, name: string) =>
    rows.some(row => row.kind === kind && row.name === name);
  return {
    events: {
      attempt_id: has('column', 'attempt_id'),
      agent_instance_id: has('column', 'agent_instance_id'),
      agent_platform: has('column', 'agent_platform')
    },
    tables: {
      ...(has('table', 'analytics_quick_catalog_rows')
        ? { analytics_quick_catalog_rows: true }
        : {}),
      ...(has('table', 'analytics_launch_batches') ? { analytics_launch_batches: true } : {}),
      ...(has('table', 'analytics_catalog_video_replacements')
        ? { analytics_catalog_video_replacements: true }
        : {}),
      ...(has('table', 'analytics_catalog_renames') ? { analytics_catalog_renames: true } : {}),
      ...(has('table', 'analytics_catalog_kept_names')
        ? { analytics_catalog_kept_names: true }
        : {}),
      ...Object.fromEntries(
        [
          'analytics_catalog_global_coverage',
          'analytics_catalog_global_images',
          'analytics_catalog_global_policy',
          'analytics_catalog_global_cleanup',
          'analytics_catalog_global_journal'
        ]
          .filter(name => has('table', name))
          .map(name => [name, true])
      ),
      ...(has('table', 'analytics_catalog_video_session_authorities')
        ? { analytics_catalog_video_session_authorities: true }
        : {}),
      ...(has('table', 'analytics_catalog_video_sets')
        ? { analytics_catalog_video_sets: true }
        : {}),
      ...(has('table', 'analytics_catalog_growth_video_recipes')
        ? { analytics_catalog_growth_video_recipes: true }
        : {}),
      ...(has('table', 'analytics_catalog_video_children')
        ? { analytics_catalog_video_children: true }
        : {}),
      ...(has('table', 'analytics_catalog_video_publications')
        ? { analytics_catalog_video_publications: true }
        : {}),
      ...(has('table', 'analytics_catalog_video_baselines')
        ? { analytics_catalog_video_baselines: true }
        : {}),
      ...(has('table', 'analytics_material_historical_observations')
        ? { analytics_material_historical_observations: true }
        : {}),
      ...(has('table', 'analytics_catalog_generations')
        ? { analytics_catalog_generations: true }
        : {}),
      ...(has('table', 'analytics_commercial_access') ? { analytics_commercial_access: true } : {}),
      ...(has('table', 'analytics_launch_cleanup') ? { analytics_launch_cleanup: true } : {}),
      ...(has('table', 'analytics_launch_assignments')
        ? { analytics_launch_assignments: true }
        : {}),
      ...(has('table', 'analytics_launch_assignment_events')
        ? { analytics_launch_assignment_events: true }
        : {}),
      ...(has('table', 'analytics_translation_retirement')
        ? { analytics_translation_retirement: true }
        : {}),
      ...(has('table', 'analytics_catalog_text_schedule')
        ? { analytics_catalog_text_schedule: true }
        : {}),
      ...(has('table', 'analytics_catalog_text_schedule_journal')
        ? { analytics_catalog_text_schedule_journal: true }
        : {}),
      ...(has('table', 'analytics_catalog_text_schedule_coverage')
        ? { analytics_catalog_text_schedule_coverage: true }
        : {}),
      ...(has('table', 'analytics_catalog_image_storage')
        ? { analytics_catalog_image_storage: true }
        : {}),
      ...(has('table', 'analytics_catalog_image_optimization')
        ? { analytics_catalog_image_optimization: true }
        : {}),
      ...(has('table', 'analytics_catalog_image_journal')
        ? { analytics_catalog_image_journal: true }
        : {}),
      ...(has('table', 'analytics_catalog_video_r2_journal')
        ? { analytics_catalog_video_r2_journal: true }
        : {}),
      ...(has('table', 'analytics_catalog_video_r2_copies')
        ? { analytics_catalog_video_r2_copies: true }
        : {}),
      ...(has('table', 'analytics_catalog_video_r2_purges')
        ? { analytics_catalog_video_r2_purges: true }
        : {}),
      ...(has('table', 'analytics_catalog_video_r2_verification')
        ? { analytics_catalog_video_r2_verification: true }
        : {}),
      ...(has('table', 'analytics_catalog_video_r2_coverage')
        ? { analytics_catalog_video_r2_coverage: true }
        : {}),
      ...(has('table', 'analytics_recovery_retirement')
        ? { analytics_recovery_retirement: true }
        : {}),
      ...(has('table', 'analytics_recovery_execution')
        ? { analytics_recovery_execution: true }
        : {}),
      ...(has('table', 'analytics_process_output_cleanup')
        ? { analytics_process_output_cleanup: true }
        : {}),
      ...(has('table', 'analytics_membership_access_signals')
        ? { analytics_membership_access_signals: true }
        : {}),
      ...(has('table', 'analytics_workspace_recovery')
        ? { analytics_workspace_recovery: true }
        : {}),
      agent_journal_records: has('table', 'agent_journal_records'),
      analytics_daily_events: has('table', 'analytics_daily_events'),
      analytics_daily_tool_outcomes: has('table', 'analytics_daily_tool_outcomes'),
      analytics_catalog_sync_jobs: has('table', 'analytics_catalog_sync_jobs'),
      ...(has('table', 'analytics_restitch_selection_slots')
        ? { analytics_restitch_selection_slots: true }
        : {}),
      ...(has('table', 'analytics_material_group_execution')
        ? { analytics_material_group_execution: true }
        : {}),
      ...(has('table', 'analytics_workspace_operations')
        ? { analytics_workspace_operations: true }
        : {}),
      ...(has('table', 'analytics_launch_generations')
        ? { analytics_launch_generations: true }
        : {})
    }
  };
}

/** The probe, run once per process (and again when a test swaps the database). */
export function getSchema(): Promise<AnalyticsSchema> {
  const generation = queryExecutorGeneration();
  if (!cached || cached.generation !== generation) {
    const schema = probe();
    cached = { generation, schema };
    // A failed probe must not poison the cache for the next command.
    schema.catch(() => {
      if (cached?.schema === schema) cached = null;
    });
  }
  return cached.schema;
}

const CATALOG_VIDEO_PROJECTIONS: ReadonlySet<string> = new Set([
  'analytics_material_historical_observations',
  'analytics_catalog_video_sets',
  'analytics_catalog_video_session_authorities',
  'analytics_catalog_growth_video_recipes',
  'analytics_catalog_video_children',
  'analytics_catalog_video_publications',
  'analytics_catalog_video_baselines'
]);
export function missingObjects(schema: AnalyticsSchema): string[] {
  return [
    ...EVENT_COLUMNS.filter(column => !schema.events[column]).map(
      column => `analytics_events.${column}`
    ),
    ...TABLES.filter(
      table =>
        table !== 'analytics_launch_generations' &&
        table !== 'analytics_catalog_generations' &&
        table !== 'analytics_launch_cleanup' &&
        table !== 'analytics_material_group_execution' &&
        table !== 'analytics_restitch_selection_slots' &&
        table !== 'analytics_workspace_recovery' &&
        table !== 'analytics_recovery_execution' &&
        table !== 'analytics_recovery_retirement' &&
        table !== 'analytics_membership_access_signals' &&
        table !== 'analytics_commercial_access' &&
        table !== 'analytics_translation_retirement' &&
        table !== 'analytics_catalog_image_journal' &&
        // 050 projections: the catalog-video-r2 reader reports its own blind spot when absent.
        table !== 'analytics_catalog_video_r2_journal' &&
        table !== 'analytics_catalog_video_r2_copies' &&
        table !== 'analytics_catalog_video_r2_purges' &&
        table !== 'analytics_launch_batches' &&
        table !== 'analytics_quick_catalog_rows' &&
        table !== 'analytics_catalog_renames' &&
        // 079: the rename reader reports its own blind spot when absent.
        table !== 'analytics_catalog_kept_names' &&
        table !== 'analytics_catalog_video_replacements' &&
        table !== 'analytics_catalog_video_r2_coverage' &&
        table !== 'analytics_catalog_video_r2_verification' &&
        table !== 'analytics_catalog_text_schedule' &&
        table !== 'analytics_catalog_text_schedule_journal' &&
        table !== 'analytics_catalog_text_schedule_coverage' &&
        table !== 'analytics_catalog_image_storage' &&
        !table.startsWith('analytics_catalog_global_') &&
        table !== 'analytics_catalog_image_optimization' &&
        table !== 'analytics_process_output_cleanup' &&
        // 047 projections: their readers report their own blind spots when absent.
        !CATALOG_VIDEO_PROJECTIONS.has(table) &&
        !schema.tables[table]
    )
  ];
}

export function schemaSummary(schema: AnalyticsSchema): SchemaSummary {
  return {
    events: { ...schema.events },
    tables: { ...schema.tables },
    missing: missingObjects(schema)
  };
}

/** True when every envelope v3 column is present. */
export function hasEnvelopeV3(schema: AnalyticsSchema): boolean {
  return EVENT_COLUMNS.every(column => schema.events[column]);
}

/**
 * The SQL expressions for the envelope v3 values of `public.analytics_events e`, each one of two
 * fixed fragments. Rows written before v3 keep `attempt_id` in `properties`; without the column
 * that is the only place it can be.
 */
export interface EventColumnSql {
  attemptId: string;
  agentInstanceId: string;
  agentPlatform: string;
}

export function eventColumnSql(schema: AnalyticsSchema): EventColumnSql {
  return {
    attemptId: schema.events.attempt_id
      ? `coalesce(e.attempt_id, e.properties ->> 'attempt_id')`
      : `(e.properties ->> 'attempt_id')`,
    agentInstanceId: schema.events.agent_instance_id ? `e.agent_instance_id::text` : `null::text`,
    agentPlatform: schema.events.agent_platform ? `e.agent_platform` : `null::text`
  };
}
