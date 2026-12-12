import {
  LAUNCH_ANALYTICS_EVENTS,
  LAUNCH_ANALYTICS_STAGES,
  LAUNCH_ANALYTICS_ACTIONS,
  LAUNCH_ANALYTICS_FIELDS,
  LAUNCH_ANALYTICS_CODES,
  type LaunchAnalyticsStage,
  type LaunchAnalyticsAction,
  type LaunchAnalyticsField,
  type LaunchAnalyticsCode
} from './launches/lifecycle.js';
import { LAUNCH_GENERATION_STATES, type LaunchGenerationState } from './launches.js';
import { MATERIAL_CATEGORIES, type MaterialCategory } from './material-category.js';
import {
  TEAM_STORAGE_ATTENTION_REASONS,
  isRecord,
  type TeamStorageAttentionReason
} from './contract.js';
import type { LandingRenderFailureReason, LandingTileState } from './landing-gallery.js';
import {
  CREATIVE_LIBRARY_CONTRIBUTION_ACTIONS,
  CREATIVE_LIBRARY_CONTRIBUTION_CATEGORIES,
  type CreativeLibraryContributionAction,
  type CreativeLibraryContributionCategory
} from './creative-library.js';

/** Content-free account workspace diagnostics (038). No entity IDs or values. */
export const ACCOUNT_ANALYTICS_OPERATIONS = [
  'createAccount',
  'renameAccount',
  'setAccountTwoFactor',
  'deleteAccount',
  'addAccountAgent',
  'updateAccountAgent',
  'deleteAccountAgent',
  'addAgentRun',
  'updateAgentRun',
  'deleteAgentRun',
  'setAgentRunMarker',
  'clearAgentRunMarkers',
  'clearAgentRuns',
  'attachAgentLabel',
  'detachAgentLabel',
  'financeClear',
  'financeUndo',
  'financeLegacyImport',
  'financeTransfer',
  'financeHistory',
  'financeExport'
] as const;
export const ACCOUNT_ANALYTICS_ACTIONS = [
  'overview',
  'reorder',
  'lifecycle',
  'decoration',
  'finance_edit',
  'topup_copy',
  'retained_action'
] as const;
export const ACCOUNT_ANALYTICS_STAGES = [
  'held',
  'captured',
  'drop',
  'draft_resolution',
  'preflight',
  'edited',
  'validated',
  'requested',
  'accepted',
  'applied',
  'terminal',
  'clipboard_requested',
  'clipboard_confirmed'
] as const;
export const ACCOUNT_ANALYTICS_CODES = [
  'NONE',
  'AUTH_REQUIRED',
  'NOT_A_MEMBER',
  'AGENT_ID_CONFLICT',
  'NAME_CONFLICT',
  'WRONG_STATE',
  'DATE_BEFORE_AGENT',
  'TRANSFER_DATE_INVALID',
  'FINANCE_UNDO_ALREADY_APPLIED',
  'LEGACY_ALREADY_IMPORTED',
  'LEGACY_TARGET_OCCUPIED',
  'INVALID_INPUT',
  'INVALID_RESPONSE',
  'PERMISSION_DENIED',
  'NOT_FOUND',
  'ACCOUNT_ARCHIVED',
  'ACCOUNT_SCOPE_CHANGED',
  'PARENT_ARCHIVED',
  'HISTORICAL_CORRECTION_REQUIRED',
  'REQUEST_REPLAY_MISMATCH',
  'FINANCE_CONFLICT',
  'FINANCE_AMOUNT_INVALID',
  'FINANCE_HISTORY_PROTECTED',
  'FINANCE_CLIENT_UPGRADE_REQUIRED',
  'REQUEST_REUSE_CONFLICT',
  'FINANCE_EXPORT_FAILED',
  'FUTURE_FINANCE_DATE',
  'PLACEMENT_CONFLICT',
  'ACCOUNT_ORDER_CONFLICT',
  'ACCOUNT_LIFECYCLE_CONFLICT',
  'ACCOUNT_CONTENT_CONFLICT',
  'ACCOUNT_PREFERENCE_CONFLICT',
  'ACCOUNT_RESULT_UNCERTAIN',
  'VERSION_CONFLICT',
  'CLIPBOARD_DENIED',
  'SOURCE_CHANGED',
  'WORKSPACE_READ_TIMEOUT',
  'UNKNOWN'
] as const;
export const ACCOUNT_ANALYTICS_RESULTS = [
  'complete',
  'partial',
  'cancelled',
  'noop',
  'conflict',
  'denied',
  'unknown',
  'hidden_no_period_data',
  'retained_period_data',
  'restored',
  'parent_archived',
  'failed'
] as const;
export type AccountAnalyticsAction = (typeof ACCOUNT_ANALYTICS_ACTIONS)[number];
export type AccountAnalyticsStage = (typeof ACCOUNT_ANALYTICS_STAGES)[number];
export type AccountAnalyticsCode = (typeof ACCOUNT_ANALYTICS_CODES)[number];
export type AccountAnalyticsResult = (typeof ACCOUNT_ANALYTICS_RESULTS)[number];

export const TEAM_ANALYTICS_EVENT_NAMES = [
  ...LAUNCH_ANALYTICS_EVENTS,
  'team_account_stage',
  'team_account_terminal',
  'team_account_visible',
  'team_workspace_session',
  'team_onboarding_started',
  'team_onboarding_completed',
  'team_find_started',
  'team_find_completed',
  'team_preview_started',
  'team_preview_completed',
  'team_file_attempt_started',
  'team_file_attempt_completed',
  'team_workflow_started',
  'team_workflow_completed',
  'team_landing_gallery_view',
  'team_landing_open',
  'team_landing_render',
  'team_library_batch_completed',
  'team_library_processing_completed',
  'team_task_completed',
  // 011 — storage lifecycle, read by the analytics CLI as `data.storage`.
  'team_storage_connected',
  'team_index_completed',
  'team_previews_ready',
  'team_storage_attention'
] as const;
export type TeamAnalyticsEventName = (typeof TEAM_ANALYTICS_EVENT_NAMES)[number];

/**
 * The outcome vocabulary is the database guard's, verbatim. `ready`/`failed`
 * used to be accepted here and refused there, so every `team_landing_render`
 * was lost at ingestion (031 FR-048); the client now says `success`/`failure`.
 */
export const TEAM_ANALYTICS_OUTCOMES = [
  'success',
  'failure',
  'cancelled',
  'blocked',
  'skipped',
  'unsupported'
] as const;
export type TeamAnalyticsOutcome = (typeof TEAM_ANALYTICS_OUTCOMES)[number];
export const TEAM_ANALYTICS_CUES = ['geo', 'offer', 'language', 'category'] as const;
export type TeamAnalyticsCue = (typeof TEAM_ANALYTICS_CUES)[number];
export const TEAM_ANALYTICS_ACTIONS = [
  'upload',
  'download',
  'rename',
  'move',
  'trash',
  'share'
] as const;
export type TeamAnalyticsAction = (typeof TEAM_ANALYTICS_ACTIONS)[number];
export const TEAM_ANALYTICS_STORAGES = ['my_drive', 'shared_drive', 'unknown'] as const;
export type TeamAnalyticsStorage = (typeof TEAM_ANALYTICS_STORAGES)[number];
export const TEAM_ANALYTICS_SIZE_BUCKETS = ['tiny', 'small', 'medium', 'large', 'agent'] as const;
export type TeamAnalyticsSizeBucket = (typeof TEAM_ANALYTICS_SIZE_BUCKETS)[number];
export const TEAM_ANALYTICS_CACHE_STATES = ['cold', 'warm', 'unknown'] as const;
export type TeamAnalyticsCacheState = (typeof TEAM_ANALYTICS_CACHE_STATES)[number];
export const TEAM_ANALYTICS_STAGES = [
  'finding',
  'previewing',
  'downloading',
  'processing',
  'uploading',
  'finalizing'
] as const;
export type TeamAnalyticsStage = (typeof TEAM_ANALYTICS_STAGES)[number];
const LANDING_TILE_STATES = [
  'ready',
  'candidate',
  'rendering',
  'needs_agent',
  'agent_outdated',
  'error'
] as const satisfies readonly LandingTileState[];
const LANDING_RENDER_FAILURE_REASONS = [
  'unsupported',
  'corrupt',
  'protected',
  'too_large',
  'render_error'
] as const satisfies readonly LandingRenderFailureReason[];

export interface TeamAnalyticsProperties {
  account_action?: AccountAnalyticsAction;
  account_operation?: (typeof ACCOUNT_ANALYTICS_OPERATIONS)[number];
  account_stage?: AccountAnalyticsStage;
  account_code?: AccountAnalyticsCode;
  account_result?: AccountAnalyticsResult;
  account_entity?: 'social' | 'rk' | 'workspace';
  account_day?: 'today' | 'previous' | 'historical';
  account_coverage?:
    | 'complete'
    | 'accounts_missing'
    | 'finance_missing'
    | 'launches_missing'
    | 'multiple_missing'
    | 'accounts_only';
  flow_id?: string;
  run_id?: string;
  revision_id?: string;
  launch_stage?: LaunchAnalyticsStage;
  launch_action?: LaunchAnalyticsAction;
  launch_field?: LaunchAnalyticsField;
  launch_code?: LaunchAnalyticsCode;
  launch_method?: 'catalog' | 'other';
  launch_state?: LaunchGenerationState;
  /** 062: the creatives of a catalog Launch — kinds, counts and ordinals, never names. */
  creative_kind?: 'video' | 'image';
  creative_count?: number;
  product_count?: number;
  variation_count?: number;
  custom_distribution?: boolean;
  creative_ordinal?: number;
  failed_ordinal?: number;
  study_run_id?: string;
  attempt_id?: string;
  workflow_id?: string;
  duration_ms?: number;
  category?: MaterialCategory;
  cue_category?: TeamAnalyticsCue;
  action?: TeamAnalyticsAction;
  file_surface?: 'material' | 'catalog_manager';
  file_delivery?: 'browser_handoff' | 'agent_saved' | 'url_visible';
  storage_kind?: TeamAnalyticsStorage;
  size_bucket?: TeamAnalyticsSizeBucket;
  cache_state?: TeamAnalyticsCacheState;
  attempt_number?: number;
  stage?: TeamAnalyticsStage;
  outcome?: TeamAnalyticsOutcome;
  retryable?: boolean;
  assisted?: boolean;
  invite_persisted?: boolean;
  root_confirmed?: boolean;
  sync_queued?: boolean;
  workspace_session?: boolean;
  discovery_completed?: boolean;
  production_completed?: boolean;
  window_index?: number;
  item_count?: number;
  ready_count?: number;
  tile_state?: LandingTileState;
  had_agent?: boolean;
  reason?: LandingRenderFailureReason;
  contribution_category?: CreativeLibraryContributionCategory;
  contribution_action?: CreativeLibraryContributionAction;
  selection_count?: number;
  folder_count?: number;
  file_count?: number;
  unavailable_count?: number;
  attention_reason?: TeamStorageAttentionReason;
}

/**
 * One rule per property. `sanitizeTeamAnalyticsProperties` reads this table and
 * nothing else, and the four exported views below are derived from it, so the
 * client allowlist the database guard is tested against has a single source
 * (031 FR-048).
 *
 * - `id`: an opaque identifier, the database's `^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$`.
 * - `boolean`: a boolean or nothing — never the string "true".
 * - `number`: finite, inside the closed range; `integer` refuses fractions,
 *   otherwise the value is rounded.
 * - `enum`: a value outside the vocabulary is dropped, never passed through.
 */
export type TeamAnalyticsPropertyRule =
  | { kind: 'id' }
  | { kind: 'boolean' }
  | { kind: 'number'; range: readonly [number, number]; integer?: boolean }
  | { kind: 'enum'; values: readonly string[] };

const ONE_YEAR_MS = 31_536_000_000;
/** The bound the database guard puts on every `*_count` of the team events. */
export const TEAM_ANALYTICS_COUNT_MAX = 100_000;

export const TEAM_ANALYTICS_PROPERTY_RULES: Readonly<
  Record<keyof TeamAnalyticsProperties, TeamAnalyticsPropertyRule>
> = {
  account_operation: { kind: 'enum', values: ACCOUNT_ANALYTICS_OPERATIONS },
  account_action: { kind: 'enum', values: ACCOUNT_ANALYTICS_ACTIONS },
  account_stage: { kind: 'enum', values: ACCOUNT_ANALYTICS_STAGES },
  account_code: { kind: 'enum', values: ACCOUNT_ANALYTICS_CODES },
  account_result: { kind: 'enum', values: ACCOUNT_ANALYTICS_RESULTS },
  account_entity: { kind: 'enum', values: ['social', 'rk', 'workspace'] },
  account_day: { kind: 'enum', values: ['today', 'previous', 'historical'] },
  account_coverage: {
    kind: 'enum',
    values: [
      'complete',
      'accounts_missing',
      'finance_missing',
      'launches_missing',
      'multiple_missing',
      'accounts_only'
    ]
  },
  flow_id: { kind: 'id' },
  run_id: { kind: 'id' },
  revision_id: { kind: 'id' },
  launch_stage: { kind: 'enum', values: LAUNCH_ANALYTICS_STAGES },
  launch_action: { kind: 'enum', values: LAUNCH_ANALYTICS_ACTIONS },
  launch_field: { kind: 'enum', values: LAUNCH_ANALYTICS_FIELDS },
  launch_code: { kind: 'enum', values: LAUNCH_ANALYTICS_CODES },
  launch_method: { kind: 'enum', values: ['catalog', 'other'] },
  launch_state: { kind: 'enum', values: LAUNCH_GENERATION_STATES },
  creative_kind: { kind: 'enum', values: ['video', 'image'] },
  creative_count: { kind: 'number', range: [1, 400], integer: true },
  product_count: { kind: 'number', range: [1, 10_000], integer: true },
  variation_count: { kind: 'number', range: [0, 400], integer: true },
  custom_distribution: { kind: 'boolean' },
  creative_ordinal: { kind: 'number', range: [0, 399], integer: true },
  failed_ordinal: { kind: 'number', range: [0, 399], integer: true },
  study_run_id: { kind: 'id' },
  attempt_id: { kind: 'id' },
  workflow_id: { kind: 'id' },
  duration_ms: { kind: 'number', range: [0, ONE_YEAR_MS] },
  category: { kind: 'enum', values: MATERIAL_CATEGORIES },
  cue_category: { kind: 'enum', values: TEAM_ANALYTICS_CUES },
  action: { kind: 'enum', values: TEAM_ANALYTICS_ACTIONS },
  file_surface: { kind: 'enum', values: ['material', 'catalog_manager'] },
  file_delivery: { kind: 'enum', values: ['browser_handoff', 'agent_saved', 'url_visible'] },
  storage_kind: { kind: 'enum', values: TEAM_ANALYTICS_STORAGES },
  size_bucket: { kind: 'enum', values: TEAM_ANALYTICS_SIZE_BUCKETS },
  cache_state: { kind: 'enum', values: TEAM_ANALYTICS_CACHE_STATES },
  attempt_number: { kind: 'number', range: [1, 10_000], integer: true },
  stage: { kind: 'enum', values: TEAM_ANALYTICS_STAGES },
  outcome: { kind: 'enum', values: TEAM_ANALYTICS_OUTCOMES },
  retryable: { kind: 'boolean' },
  assisted: { kind: 'boolean' },
  invite_persisted: { kind: 'boolean' },
  root_confirmed: { kind: 'boolean' },
  sync_queued: { kind: 'boolean' },
  workspace_session: { kind: 'boolean' },
  discovery_completed: { kind: 'boolean' },
  production_completed: { kind: 'boolean' },
  window_index: { kind: 'number', range: [1, 4], integer: true },
  item_count: { kind: 'number', range: [0, TEAM_ANALYTICS_COUNT_MAX], integer: true },
  ready_count: { kind: 'number', range: [0, TEAM_ANALYTICS_COUNT_MAX], integer: true },
  tile_state: { kind: 'enum', values: LANDING_TILE_STATES },
  had_agent: { kind: 'boolean' },
  reason: { kind: 'enum', values: LANDING_RENDER_FAILURE_REASONS },
  contribution_category: { kind: 'enum', values: CREATIVE_LIBRARY_CONTRIBUTION_CATEGORIES },
  contribution_action: { kind: 'enum', values: CREATIVE_LIBRARY_CONTRIBUTION_ACTIONS },
  selection_count: { kind: 'number', range: [0, TEAM_ANALYTICS_COUNT_MAX], integer: true },
  folder_count: { kind: 'number', range: [0, TEAM_ANALYTICS_COUNT_MAX], integer: true },
  file_count: { kind: 'number', range: [0, 1_000_000], integer: true },
  unavailable_count: { kind: 'number', range: [0, TEAM_ANALYTICS_COUNT_MAX], integer: true },
  attention_reason: { kind: 'enum', values: TEAM_STORAGE_ATTENTION_REASONS }
};

type TeamAnalyticsPropertyKey = keyof TeamAnalyticsProperties;

const ruleEntries = Object.entries(TEAM_ANALYTICS_PROPERTY_RULES) as [
  TeamAnalyticsPropertyKey,
  TeamAnalyticsPropertyRule
][];

export const TEAM_ANALYTICS_PROPERTY_KEYS: readonly string[] = Object.freeze(
  ruleEntries.map(([key]) => key)
);
export const TEAM_ANALYTICS_PROPERTY_ENUMS: Readonly<Record<string, readonly string[]>> =
  Object.freeze(
    Object.fromEntries(
      ruleEntries.flatMap(([key, rule]) => (rule.kind === 'enum' ? [[key, rule.values]] : []))
    )
  );
export const TEAM_ANALYTICS_BOOLEAN_KEYS: readonly string[] = Object.freeze(
  ruleEntries.flatMap(([key, rule]) => (rule.kind === 'boolean' ? [key] : []))
);
export const TEAM_ANALYTICS_NUMERIC_RANGES: Readonly<Record<string, [number, number]>> =
  Object.freeze(
    Object.fromEntries(
      ruleEntries.flatMap(([key, rule]): [string, [number, number]][] =>
        rule.kind === 'number' ? [[key, [rule.range[0], rule.range[1]]]] : []
      )
    )
  );

const safeOpaqueId = /^[a-z0-9][a-z0-9_-]{0,95}$/i;

export const TEAM_ANALYTICS_FORBIDDEN_FIELDS = Object.freeze([
  'email',
  'filename',
  'file_name',
  'path',
  'query',
  'transcript',
  'content',
  'drive_id',
  'folder_id',
  'material_id',
  'provider',
  'grant',
  'grant_id',
  'ticket',
  'vault_id',
  'access_token',
  'refresh_token',
  'session_uri',
  'session_url',
  'upload_uri',
  'metadata',
  'offer',
  'tags',
  'geo',
  'language'
]);

function isTeamAnalyticsPropertyKey(key: string): key is TeamAnalyticsPropertyKey {
  return Object.prototype.hasOwnProperty.call(TEAM_ANALYTICS_PROPERTY_RULES, key);
}

function sanitizeTeamAnalyticsValue(
  rule: TeamAnalyticsPropertyRule,
  value: unknown
): string | number | boolean | undefined {
  switch (rule.kind) {
    case 'id':
      return typeof value === 'string' && safeOpaqueId.test(value) ? value : undefined;
    case 'boolean':
      return typeof value === 'boolean' ? value : undefined;
    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
      if (rule.integer && !Number.isInteger(value)) return undefined;
      if (value < rule.range[0] || value > rule.range[1]) return undefined;
      return rule.integer ? value : Math.round(value);
    }
    case 'enum':
      return typeof value === 'string' && rule.values.includes(value) ? value : undefined;
  }
}

export function sanitizeTeamAnalyticsProperties(input: unknown): TeamAnalyticsProperties {
  if (!isRecord(input)) return {};
  const output: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(input)) {
    if (!isTeamAnalyticsPropertyKey(key)) continue;
    const clean = sanitizeTeamAnalyticsValue(TEAM_ANALYTICS_PROPERTY_RULES[key], value);
    if (clean !== undefined) output[key] = clean;
  }
  return output as TeamAnalyticsProperties;
}

export function containsForbiddenTeamAnalyticsField(input: unknown): boolean {
  if (!isRecord(input)) return false;
  const forbidden = new Set(TEAM_ANALYTICS_FORBIDDEN_FIELDS);
  return Object.keys(input).some(key => forbidden.has(key.toLocaleLowerCase('en-US')));
}
