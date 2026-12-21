import { diagnoseHevcJournal } from './hevc-journal.js';
import { getCatalogVideoReplacementEvidence } from './catalog-video-replacements.js';
import { getOwnedGlobalImageEvidence } from './global-images.js';
import { diagnoseNativeUpdates } from './native-app-updates.js';
import { getCatalogPublicationEvidence } from './catalog-publications.js';
import { getCatalogStopEvidence } from './catalog-stops.js';
import { getOwnedCatalogClaimEvidence } from './catalog-updates.js';
import { getCommercialAccessEvidence } from './commercial-access.js';
import { getTranslationRetirementEvidence } from './library-retirement.js';
import { getCatalogImageDiagnosis } from './catalog-images.js';
import { getCatalogVideoR2Diagnosis } from './catalog-video-r2.js';
import { getRecoveryRetirementEvidence } from './recovery-retirement.js';
import { getMembershipAccessEvidence } from './membership-access.js';
import { getRecoveryEvidence } from './tariff-recovery.js';
import { getWorkspaceEvidence } from './workspace.js';
import { diagnoseAccountEvents } from './accounts.js';
import { getLaunchEvidence } from './launches.js';
import { getCatalogGenerationEvidence } from './catalog-generations.js';
import { getMaterialSharingEvidence, getOwnedMaterialSharingEvidence } from './material-sharing.js';
/**
 * 033 — `journal` and `investigate`: everything the database knows about one user's problem,
 * in one read-only call (FR-005, FR-006).
 *
 * `investigate` resolves an email, installation, run, flow or attempt id to one user (or one
 * anonymous installation), reads that subject's events and agent journal records in the
 * period, rebuilds every failed, unfinished or cancelled operation through `inspect`, and turns
 * what it saw into ranked findings: facts it can prove, hypotheses it can cite, and
 * "insufficient" with the blind spot named when it can do neither. Every finding carries the
 * code locations of its fingerprint (`code-map.ts`) so the next step is a file to open.
 *
 * Every query is a single SELECT bounded by the period's end (`--as-of`): events by
 * `created_at`, journal records by `received_at`. The email is used to resolve the subject
 * and never leaves this module.
 */
import { createHash } from 'node:crypto';
import { lookupCodeLocations } from './code-map.js';
import { capabilityById } from './coverage-registry.js';
import { query, queryOne } from './db.js';
import { getInspect, getSyncJobs, isoUtc } from './queries.js';
import { eventColumnSql, getSchema, hasEnvelopeV3, schemaSummary } from './schema.js';
import { sanitizeEventProperties, type SanitizedProperties } from './sanitize.js';
import type {
  AnalyticsSchema,
  DeliveryLag,
  FindingSeverity,
  InspectFound,
  InvestigateBlindSpot,
  InvestigateData,
  InvestigateEnvironment,
  InvestigateErrorCluster,
  InvestigateFailureRef,
  InvestigateFinding,
  InvestigateFindingKind,
  InvestigateJournalWindow,
  InvestigateLink,
  InvestigateOperation,
  InvestigateSession,
  InvestigateSubject,
  InvestigateSubjectKind,
  InvestigateSyncSummary,
  JournalData,
  JournalResult,
  JournalRecordRow,
  ResolvedPeriod
} from './types.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OPAQUE_ID = /^[a-z0-9][a-z0-9_-]{0,95}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+$/;

/** How far around a failure the journal is read (FR-005). */
export const JOURNAL_WINDOW_MS = 2 * 60 * 1000;
/** Most events / journal records one investigation reads; the newest win. */
const EVENT_LIMIT = 5000;
const JOURNAL_LIMIT = 5000;
/** Most non-successful operations rebuilt through `inspect`. */
const OPERATION_LIMIT = 25;

/** A subject that could not be resolved; the CLI turns it into `{ ok: false }`. */
export class SubjectNotFoundError extends Error {}

/* ---------------------------------------------------------------------------
 * Small helpers
 * ------------------------------------------------------------------------- */

/** Text columns can come back as numbers from a driver that coerces digits; keep them text. */
function text(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return String(value);
}

function iso(value: unknown): string {
  const raw = text(value) ?? '';
  return isoUtc(raw) ?? raw;
}

function sortedUnique(values: Array<string | null | undefined>): string[] {
  return [...new Set(values.filter((v): v is string => typeof v === 'string' && v !== ''))].sort();
}

function hashId(parts: string[]): string {
  return createHash('sha256').update(parts.join('|')).digest('hex');
}

/** Numeric dotted versions, compared segment by segment (`1.2.10` > `1.2.9`). */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.+-]/).map(part => Number.parseInt(part, 10));
  const pb = b.split(/[.+-]/).map(part => Number.parseInt(part, 10));
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const x = Number.isFinite(pa[i]) ? pa[i] : 0;
    const y = Number.isFinite(pb[i]) ? pb[i] : 0;
    if (x !== y) return x - y;
  }
  return a.localeCompare(b);
}

function lagOf(values: number[]): DeliveryLag {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  const at = (fraction: number) => {
    if (sorted.length === 0) return null;
    const position = (sorted.length - 1) * fraction;
    const lower = Math.floor(position);
    const upper = Math.ceil(position);
    return Math.round(sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower));
  };
  return { p50: at(0.5), p95: at(0.95), samples: sorted.length };
}

/* ---------------------------------------------------------------------------
 * Journal records
 * ------------------------------------------------------------------------- */

const PROP_KEY = /^[a-zA-Z][a-zA-Z0-9_]{0,31}$/;

/**
 * The server fence of `ingest_agent_journal`, repeated: a stored record cannot carry a path, an
 * address or a credential, but the CLI checks again before printing it.
 */
export function sanitizeJournalProps(input: unknown): Record<string, string | number | boolean> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  const out: Record<string, string | number | boolean> = {};
  for (const key of Object.keys(input as Record<string, unknown>).sort()) {
    if (!PROP_KEY.test(key)) continue;
    const value = (input as Record<string, unknown>)[key];
    if (typeof value === 'number' && Number.isFinite(value)) out[key] = value;
    else if (typeof value === 'boolean') out[key] = value;
    else if (typeof value === 'string') {
      const lowered = value.toLowerCase();
      if (
        value.length >= 1 &&
        value.length <= 64 &&
        !/[/\\@]/.test(value) &&
        !lowered.includes('://') &&
        !lowered.includes('token') &&
        !lowered.includes('bearer')
      ) {
        out[key] = value;
      }
    }
  }
  return out;
}

interface JournalDbRow {
  seq: number;
  category: string;
  code: string;
  props: unknown;
  agent_instance_id: string;
  installation_id: string | null;
  recorded_at: string;
  received_at: string;
}

const JOURNAL_COLUMNS = `j.seq, j.category, j.code, j.props, j.agent_instance_id::text as agent_instance_id,
  j.installation_id::text as installation_id, j.recorded_at::text as recorded_at,
  j.received_at::text as received_at`;

function toJournalRow(row: JournalDbRow): JournalRecordRow {
  const recorded = iso(row.recorded_at);
  const received = iso(row.received_at);
  const lag = Date.parse(received) - Date.parse(recorded);
  return {
    seq: Number(row.seq),
    category: String(row.category),
    code: String(row.code),
    props: sanitizeJournalProps(row.props),
    agent_instance_id: String(row.agent_instance_id),
    installation_id: text(row.installation_id),
    recorded_at: recorded,
    received_at: received,
    lag_ms: Number.isFinite(lag) ? lag : null
  };
}

function compareJournal(a: JournalRecordRow, b: JournalRecordRow): number {
  return (
    a.recorded_at.localeCompare(b.recorded_at) ||
    a.agent_instance_id.localeCompare(b.agent_instance_id) ||
    a.seq - b.seq
  );
}

async function userIdByEmail(email: string): Promise<string | null> {
  const row = await queryOne<{ id: string }>(
    `select u.id::text as id from public.analytics_users u where u.email_normalized = lower($1) limit 1`,
    [email.trim()]
  );
  return row?.id ?? null;
}

/** The most records one `journal` call returns, and the most it counts. */
const JOURNAL_MAX_LIMIT = 1000;
const JOURNAL_COUNT_CAP = 20000;

/**
 * `journal <email | installation_id | agent_instance_id>` — the agent's journal records in the
 * period, oldest first (the newest `limit` of them when there are more).
 */
export async function getJournal(
  subject: string,
  period: ResolvedPeriod,
  limit = 200
): Promise<JournalResult> {
  const bounded = Math.min(Math.max(Math.trunc(limit) || 200, 1), JOURNAL_MAX_LIMIT);
  // Before migration 20261124100000 (or without a grant on it) there is no journal to read.
  if (!(await getSchema()).tables.agent_journal_records) {
    if (!EMAIL.test(subject) && !UUID.test(subject)) {
      throw new SubjectNotFoundError(
        'journal takes an email, an installation_id or an agent_instance_id (uuid).'
      );
    }
    return { available: false, reason: 'journal_table_missing', records: [] };
  }
  let kind: JournalData['subject']['kind'];
  let userId: string | null = null;
  let installationId: string | null = null;
  let instanceId: string | null = null;

  if (EMAIL.test(subject)) {
    userId = await userIdByEmail(subject);
    if (!userId) throw new SubjectNotFoundError('No user found for that email.');
    kind = 'user';
  } else if (UUID.test(subject)) {
    const match = await queryOne<{ instance: boolean; installation: boolean }>(
      `select
         exists (select 1 from public.agent_journal_records j where j.agent_instance_id = $1::uuid) as instance,
         exists (select 1 from public.agent_journal_records j where j.installation_id = $1::uuid) as installation`,
      [subject]
    );
    if (match?.instance) {
      kind = 'agent_instance';
      instanceId = subject;
    } else if (match?.installation) {
      kind = 'installation';
      installationId = subject;
    } else {
      throw new SubjectNotFoundError(
        `No agent journal record carries ${subject} as an installation or agent instance.`
      );
    }
  } else {
    throw new SubjectNotFoundError(
      'journal takes an email, an installation_id or an agent_instance_id (uuid).'
    );
  }

  const where = `(($3::uuid is not null and j.user_id = $3::uuid)
      or ($4::uuid is not null and j.installation_id = $4::uuid)
      or ($5::uuid is not null and j.agent_instance_id = $5::uuid))
    and ($1::timestamptz is null or j.recorded_at >= $1::timestamptz)
    and j.received_at <= $2::timestamptz`;
  const params = [period.start, period.end, userId, installationId, instanceId];
  const [count, rows] = await Promise.all([
    queryOne<{ total: number }>(
      // Counting the whole window read every record of it (84–142 GB over the 2026-12-21 incident);
      // past the cap the total is only «at least this many», and `truncated` says so.
      `select count(*)::int as total from (
         select 1 from public.agent_journal_records j where ${where} limit ${JOURNAL_COUNT_CAP}
       ) capped`,
      params
    ),
    query<JournalDbRow>(
      `select ${JOURNAL_COLUMNS}
       from public.agent_journal_records j
       where ${where}
       order by j.recorded_at desc, j.agent_instance_id desc, j.seq desc
       limit $6`,
      [...params, bounded]
    )
  ]);
  const records = rows.map(toJournalRow).sort(compareJournal);
  const total = Number(count?.total ?? 0);
  return {
    available: true,
    subject: {
      kind,
      user_id: userId,
      installation_id: installationId,
      agent_instance_id: instanceId
    },
    records,
    total,
    truncated: total > records.length,
    lag_ms: lagOf(records.map(r => r.lag_ms ?? Number.NaN))
  };
}

/* ---------------------------------------------------------------------------
 * investigate — subject
 * ------------------------------------------------------------------------- */

interface Scope {
  kind: InvestigateSubjectKind;
  id: string | null;
  userId: string | null;
  installationId: string | null;
  /** The operation the caller named, when it was a run, flow or attempt. */
  focus: string | null;
}

async function resolveSubject(
  input: string,
  period: ResolvedPeriod,
  schema: AnalyticsSchema
): Promise<Scope> {
  const value = input.trim();
  if (EMAIL.test(value)) {
    const userId = await userIdByEmail(value);
    if (!userId) throw new SubjectNotFoundError('No user found for that email.');
    return { kind: 'user', id: null, userId, installationId: null, focus: null };
  }
  if (!OPAQUE_ID.test(value)) {
    throw new SubjectNotFoundError(
      'investigate takes an email, an installation_id, a run_id, a flow_id or an attempt_id.'
    );
  }
  const asUuid = UUID.test(value) ? value : null;
  const owner = async (predicate: string) =>
    queryOne<{ user_id: string | null; installation_id: string | null }>(
      `select e.user_id::text as user_id, e.installation_id::text as installation_id
       from public.analytics_events e
       where $1::text is not null and ${predicate} and e.created_at <= $3::timestamptz
       order by (e.user_id is null), e.occurred_at asc, e.id asc
       limit 1`,
      [value, asUuid, period.end]
    );

  if (asUuid && schema.tables.analytics_catalog_global_journal) {
    // A shared image/catalog is not an actor identity. Resolve only an operation
    // whose retained receipts agree on one actor; ambiguous ownership stays unknown.
    const globalOwner = await queryOne<{ user_id: string | null; is_flow: boolean }>(
      `select min(actor_id::text) user_id,bool_or(flow_id=$1::uuid) is_flow
       from public.analytics_catalog_global_journal
       where $1::uuid in(flow_id,attempt_id) and received_at<=$2::timestamptz and actor_id is not null
       having count(distinct actor_id)=1`,
      [asUuid, period.end]
    );
    if (globalOwner?.user_id)
      return scopeOf(
        globalOwner.is_flow ? 'flow' : 'attempt',
        asUuid,
        { user_id: globalOwner.user_id, installation_id: null },
        asUuid
      );
  }

  if (asUuid) {
    const run = await owner(`(e.run_id = $2::uuid or e.properties ->> 'run_id' = $1::text)`);
    if (run) return scopeOf('run', value, run, value);
    const flow = await owner(`(e.flow_id = $2::uuid or e.properties ->> 'flow_id' = $1::text)`);
    if (flow) return scopeOf('flow', value, flow, value);
    const installation = await owner(`e.installation_id = $2::uuid`);
    if (installation) {
      return {
        kind: 'installation',
        id: value,
        userId: installation.user_id,
        installationId: value,
        focus: null
      };
    }
    const journal = schema.tables.agent_journal_records
      ? await queryOne<{ user_id: string | null }>(
          `select j.user_id::text as user_id from public.agent_journal_records j
           where j.installation_id = $1::uuid and j.received_at <= $2::timestamptz
           order by j.recorded_at asc limit 1`,
          [value, period.end]
        )
      : null;
    if (journal) {
      return {
        kind: 'installation',
        id: value,
        userId: journal.user_id,
        installationId: value,
        focus: null
      };
    }
    const user = await queryOne<{ id: string }>(
      `select u.id::text as id from public.analytics_users u where u.id = $1::uuid`,
      [value]
    );
    if (user)
      return { kind: 'user', id: value, userId: user.id, installationId: null, focus: null };
    // Current producers use UUID attempts as well as older opaque workflow IDs.
    const attempt = await owner(
      `$2::uuid is not null and (${eventColumnSql(schema).attemptId} = $1::text
        or e.properties ->> 'workflow_id' = $1::text)`
    );
    if (attempt) return scopeOf('attempt', value, attempt, value);
    const sharing = await getMaterialSharingEvidence(value, period.end);
    const receipt = sharing.items[0];
    if (receipt)
      return scopeOf(
        receipt.command_id === value.toLowerCase() ? 'flow' : 'attempt',
        value,
        { user_id: receipt.actor_id, installation_id: null },
        value
      );
  } else {
    // `$2::uuid is null` (always true here) also gives Postgres the type of the unused $2.
    const attempt = await owner(
      `$2::uuid is null and (${eventColumnSql(schema).attemptId} = $1::text
        or e.properties ->> 'workflow_id' = $1::text)`
    );
    if (attempt) return scopeOf('attempt', value, attempt, value);
  }
  throw new SubjectNotFoundError(
    `Nothing matches ${value} as a user, installation, run, flow or attempt id.`
  );
}

function scopeOf(
  kind: InvestigateSubjectKind,
  id: string,
  row: { user_id: string | null; installation_id: string | null },
  focus: string
): Scope {
  return {
    kind,
    id,
    userId: row.user_id,
    installationId: row.user_id ? null : row.installation_id,
    focus
  };
}

/* ---------------------------------------------------------------------------
 * investigate — reads
 * ------------------------------------------------------------------------- */

interface EventRow {
  row_id: number;
  event_id: string | null;
  occurred_at: string;
  created_at: string;
  session_id: string | null;
  session_sequence: number | null;
  installation_id: string | null;
  flow_id: string | null;
  run_id: string | null;
  attempt_id: string | null;
  workflow_id: string | null;
  event_name: string;
  tool: string | null;
  local_app_version: string | null;
  local_app_build: string | null;
  web_build_id: string | null;
  platform: string | null;
  architecture: string | null;
  agent_platform: string | null;
  agent_instance_id: string | null;
  error_code: string | null;
  error_stage: string | null;
  error_fingerprint: string | null;
  outcome: string | null;
  props: SanitizedProperties;
}

const SCOPE = `(($3::uuid is not null and e.user_id = $3::uuid)
  or ($3::uuid is null and e.installation_id = $4::uuid))`;
const RANGE = `($1::timestamptz is null or e.created_at >= $1::timestamptz) and e.created_at <= $2::timestamptz`;

async function readEvents(
  scope: Scope,
  period: ResolvedPeriod,
  schema: AnalyticsSchema
): Promise<EventRow[]> {
  const columns = eventColumnSql(schema);
  const rows = await query<Record<string, unknown>>(
    `select t.* from (
       select e.id as row_id, e.event_id::text as event_id, e.occurred_at as occurred_ts,
         e.occurred_at::text as occurred_at, e.created_at::text as created_at,
         e.session_id::text as session_id, e.session_sequence,
         e.installation_id::text as installation_id, e.flow_id::text as flow_id,
         coalesce(e.run_id::text, e.properties ->> 'run_id') as run_id,
         ${columns.attemptId} as attempt_id,
         e.properties ->> 'workflow_id' as workflow_id,
         e.event_name, coalesce(e.tool, e.properties ->> 'tool_identifier') as tool,
         coalesce(e.local_app_version, e.agent_version) as local_app_version, e.local_app_build,
         e.web_build_id, e.platform, e.architecture, ${columns.agentPlatform} as agent_platform,
         ${columns.agentInstanceId} as agent_instance_id,
         coalesce(e.error_code, e.properties ->> 'error_code') as error_code,
         coalesce(e.error_stage, e.properties ->> 'error_stage') as error_stage,
         coalesce(e.error_fingerprint, e.properties ->> 'error_fingerprint') as error_fingerprint,
         coalesce(e.outcome, e.properties ->> 'outcome') as outcome,
         e.properties
       from public.analytics_events e
       where ${SCOPE} and ${RANGE}
       order by e.occurred_at desc, e.session_sequence desc nulls last, e.id desc
       limit $5
     ) t
     order by t.occurred_ts asc, t.session_sequence asc nulls last, t.row_id asc`,
    [period.start, period.end, scope.userId, scope.installationId, EVENT_LIMIT]
  );
  return rows.map(row => ({
    row_id: Number(row.row_id),
    event_id: text(row.event_id),
    occurred_at: iso(row.occurred_at),
    created_at: iso(row.created_at),
    session_id: text(row.session_id),
    session_sequence: row.session_sequence === null ? null : Number(row.session_sequence),
    installation_id: text(row.installation_id),
    flow_id: text(row.flow_id),
    run_id: text(row.run_id),
    attempt_id: text(row.attempt_id),
    workflow_id: text(row.workflow_id),
    event_name: String(row.event_name),
    tool: text(row.tool),
    local_app_version: text(row.local_app_version),
    local_app_build: text(row.local_app_build),
    web_build_id: text(row.web_build_id),
    platform: text(row.platform),
    architecture: text(row.architecture),
    agent_platform: text(row.agent_platform),
    agent_instance_id: text(row.agent_instance_id),
    error_code: safeCode(text(row.error_code)),
    error_stage: safeWord(text(row.error_stage)),
    error_fingerprint: safeFingerprint(text(row.error_fingerprint)),
    outcome: safeWord(text(row.outcome)),
    props: sanitizeEventProperties(row.properties)
  }));
}

/** Codes, stages and fingerprints are closed vocabularies; anything else is not printed. */
function safeCode(value: string | null): string | null {
  return value && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(value) ? value : value ? 'unknown' : null;
}
function safeWord(value: string | null): string | null {
  return value && /^[a-z][a-z0-9_-]{0,63}$/.test(value) ? value : null;
}
function safeFingerprint(value: string | null): string | null {
  return value && /^[a-z][a-z0-9_-]*:[a-z][a-z0-9_-]*:[A-Za-z][A-Za-z0-9_]*$/.test(value)
    ? value
    : null;
}

async function readJournal(
  scope: Scope,
  installations: string[],
  instances: string[],
  period: ResolvedPeriod,
  schema: AnalyticsSchema
): Promise<JournalRecordRow[]> {
  if (!schema.tables.agent_journal_records) return [];
  if (!scope.userId && installations.length === 0 && instances.length === 0) return [];
  const rows = await query<JournalDbRow>(
    `select ${JOURNAL_COLUMNS}
     from public.agent_journal_records j
     where (j.user_id = $3::uuid
         or j.installation_id = any($4::uuid[])
         or j.agent_instance_id = any($5::uuid[]))
       and ($1::timestamptz is null or j.recorded_at >= $1::timestamptz - interval '2 minutes')
       and j.received_at <= $2::timestamptz
     order by j.recorded_at desc, j.agent_instance_id desc, j.seq desc
     limit $6`,
    [period.start, period.end, scope.userId, installations, instances, JOURNAL_LIMIT]
  );
  return rows.map(toJournalRow).sort(compareJournal);
}

/** The newest local app version anyone ran in the period: the stale-agent baseline. */
async function newestVersionSeen(period: ResolvedPeriod): Promise<string | null> {
  const rows = await query<{ version: unknown }>(
    `select distinct coalesce(e.local_app_version, e.agent_version) as version
     from public.analytics_events e
     where ${RANGE} and coalesce(e.local_app_version, e.agent_version) is not null`,
    [period.start, period.end]
  );
  const versions = rows.map(row => text(row.version)).filter((v): v is string => !!v);
  return versions.sort(compareVersions).at(-1) ?? null;
}

/** Of the web builds the subject used, those no user's link event came from in the period. */
async function buildsWithoutLinkEvents(
  builds: string[],
  period: ResolvedPeriod
): Promise<string[]> {
  if (builds.length === 0) return [];
  const rows = await query<{ web_build_id: unknown; covered: boolean }>(
    `select e.web_build_id, bool_or(e.event_name in (
         'link_check_started','link_check_completed','link_lost','link_recovered',
         'reconnect_clicked','blocked_by_browser_detected','link_inconsistency')) as covered
     from public.analytics_events e
     where ${RANGE} and e.web_build_id = any($3::text[])
     group by e.web_build_id`,
    [period.start, period.end, builds]
  );
  return sortedUnique(rows.filter(row => !row.covered).map(row => text(row.web_build_id)));
}

async function userActivity(
  userId: string | null,
  period: ResolvedPeriod
): Promise<{ email: string | null; activeInPeriod: boolean }> {
  if (!userId) return { email: null, activeInPeriod: false };
  const row = await queryOne<{ email: string | null; active: boolean }>(
    `select u.email_normalized as email,
       coalesce(greatest(u.last_seen_at, u.last_login_at) <= $3::timestamptz
         and ($2::timestamptz is null or greatest(u.last_seen_at, u.last_login_at) >= $2::timestamptz),
         false) as active
     from public.analytics_users u where u.id = $1::uuid`,
    [userId, period.start, period.end]
  );
  return { email: row?.email ?? null, activeInPeriod: Boolean(row?.active) };
}

async function syncSummary(
  email: string | null,
  period: ResolvedPeriod,
  schema: AnalyticsSchema
): Promise<InvestigateSyncSummary> {
  const note =
    'Spaces this user owns: current job state for jobs created by the end of the period; no cursor, name or error text.';
  if (!email) return { status: 'none', team_id: null, connections: [], note };
  if (!schema.tables.analytics_catalog_sync_jobs) {
    return { status: 'unavailable', team_id: null, connections: [], note };
  }
  let data;
  try {
    data = await getSyncJobs(email, 200, period.end);
  } catch {
    return { status: 'unavailable', team_id: null, connections: [], note };
  }
  if (!data) return { status: 'none', team_id: null, connections: [], note };
  const endMs = Date.parse(period.end);
  const connections = data.connections
    .map(connection => {
      const jobs = connection.jobs.filter(job => Date.parse(iso(job.created_at)) <= endMs);
      const states: Record<string, number> = {};
      for (const job of jobs) states[job.state] = (states[job.state] ?? 0) + 1;
      const sortedStates = Object.fromEntries(
        Object.entries(states).sort(([a], [b]) => a.localeCompare(b))
      );
      return {
        connection_id: connection.connection_id,
        connection_state: connection.connection_state,
        jobs: jobs.length,
        states: sortedStates,
        error_codes: sortedUnique(
          jobs.flatMap(job => [safeCode(job.last_error_code), safeCode(job.canonical_error_code)])
        ),
        last_updated_at:
          jobs
            .map(job => iso(job.updated_at))
            .sort()
            .at(-1) ?? null
      };
    })
    .filter(connection => connection.jobs > 0)
    .sort((a, b) => a.connection_id.localeCompare(b.connection_id));
  if (connections.length === 0) return { status: 'none', team_id: null, connections: [], note };
  return { status: 'ok', team_id: data.team_id, connections, note };
}

/* ---------------------------------------------------------------------------
 * investigate — assembly
 * ------------------------------------------------------------------------- */

function isFailureEvent(row: EventRow): boolean {
  return row.event_name === 'error_occurred' || row.event_name.endsWith('_failed');
}

function environmentOf(rows: EventRow[], newest: string | null): InvestigateEnvironment {
  return {
    requested_installer_targets: sortedUnique(
      rows.map(row =>
        ['macos-arm64', 'macos-x64', 'windows-x64'].includes(String(row.props.installer_target))
          ? text(row.props.installer_target)
          : null
      )
    ),
    web_builds: sortedUnique(rows.map(r => r.web_build_id)),
    local_app_versions: sortedUnique(rows.map(r => r.local_app_version)).sort(compareVersions),
    local_app_builds: sortedUnique(rows.map(r => r.local_app_build)),
    agent_platforms: sortedUnique(rows.map(r => r.agent_platform)),
    browser_platforms: sortedUnique(rows.map(r => r.platform)),
    architectures: sortedUnique(rows.map(r => r.architecture)),
    native_startup_ids: sortedUnique(
      rows.map(r =>
        typeof r.props.native_startup_id === 'string' &&
        /^[a-f0-9-]{36}$/iu.test(r.props.native_startup_id)
          ? r.props.native_startup_id
          : null
      )
    ),
    agent_architectures: sortedUnique(
      rows.map(r =>
        ['arm64', 'x64', 'unknown'].includes(String(r.props.agent_architecture))
          ? text(r.props.agent_architecture)
          : null
      )
    ),
    package_targets: sortedUnique(
      rows.map(r =>
        ['macos-arm64', 'macos-x64', 'windows-x64', 'unknown'].includes(
          String(r.props.package_target)
        )
          ? text(r.props.package_target)
          : null
      )
    ),
    browser_families: sortedUnique(rows.map(r => text(r.props.browser_family))),
    link_origins: sortedUnique(rows.map(r => text(r.props.link_origin))),
    first_seen_at: rows[0]?.occurred_at ?? null,
    last_seen_at: rows.at(-1)?.occurred_at ?? null,
    newest_local_app_version_seen: newest
  };
}

function sessionsOf(rows: EventRow[], limit: number): InvestigateData['sessions'] {
  const sessions = new Map<string, InvestigateSession>();
  for (const row of rows) {
    if (!row.session_id) continue;
    let session = sessions.get(row.session_id);
    if (!session) {
      session = {
        session_id: row.session_id,
        started_at: row.occurred_at,
        ended_at: row.occurred_at,
        events: 0,
        tools: [],
        failures: 0
      };
      sessions.set(row.session_id, session);
    }
    session.events += 1;
    session.ended_at = row.occurred_at;
    if (row.tool && !session.tools.includes(row.tool)) session.tools.push(row.tool);
    if (isFailureEvent(row)) session.failures += 1;
  }
  const all = [...sessions.values()].map(s => ({ ...s, tools: [...s.tools].sort() }));
  const recent = all
    .sort(
      (a, b) => b.ended_at.localeCompare(a.ended_at) || a.session_id.localeCompare(b.session_id)
    )
    .slice(0, Math.max(1, limit));
  return { count: all.length, recent };
}

interface OperationGroup {
  id: string;
  id_kind: InvestigateOperation['id_kind'];
  rows: EventRow[];
  nativeLastSeenAt?: string;
}

function operationGroups(rows: EventRow[]): OperationGroup[] {
  const groups = new Map<string, OperationGroup>();
  for (const row of rows) {
    const key: [string, InvestigateOperation['id_kind']] | null = row.run_id
      ? [row.run_id, 'run_id']
      : row.workflow_id
        ? [row.workflow_id, 'workflow_id']
        : row.attempt_id
          ? [row.attempt_id, 'attempt_id']
          : null;
    if (!key || !OPAQUE_ID.test(key[0])) continue;
    let group = groups.get(key[0]);
    if (!group) {
      group = { id: key[0], id_kind: key[1], rows: [] };
      groups.set(key[0], group);
    }
    group.rows.push(row);
  }
  return [...groups.values()];
}

/** A quick in-memory reading: did the group end in success? Only the rest go through inspect. */
function endedInSuccess(group: OperationGroup): boolean {
  // A Launch workflow ID also identifies saved drafts. Successful draft/copy
  // receipts do not start processing runs; require every independent action
  // flow to have its own matching success before excluding this entity group.
  // Native run/attempt IDs, generation acceptance and missing correlation
  // must still go through inspect rather than being inferred as complete.
  if (
    group.id_kind === 'workflow_id' &&
    group.rows.length > 0 &&
    group.rows.every(
      row =>
        !row.run_id &&
        !row.attempt_id &&
        OPAQUE_ID.test(row.flow_id ?? '') &&
        ['team_launch_intent', 'team_launch_action'].includes(row.event_name) &&
        ['copy_launch', 'save_draft'].includes(String(row.props.launch_action))
    )
  ) {
    const latestByFlow = new Map(group.rows.map(row => [row.flow_id, row]));
    return group.rows.every(row => {
      const latest = latestByFlow.get(row.flow_id);
      return (
        latest?.event_name === 'team_launch_action' &&
        latest.outcome === 'success' &&
        latest.props.launch_action === row.props.launch_action
      );
    });
  }
  const terminal = [...group.rows]
    .reverse()
    .find(
      row =>
        /_(completed|failed|cancelled)$/.test(row.event_name) ||
        row.event_name === 'team_landing_render'
    );
  if (!terminal) return false;
  const outcome =
    terminal.outcome ??
    (terminal.event_name.endsWith('_failed')
      ? 'failure'
      : terminal.event_name.endsWith('_cancelled')
        ? 'cancelled'
        : 'success');
  return (
    outcome === 'success' &&
    !group.rows.some(
      row => row.event_name === 'error_occurred' && row.occurred_at > terminal.occurred_at
    )
  );
}

function errorOf(rows: EventRow[], tool: string | null) {
  const latest = [...rows].reverse();
  const failing = latest.find(row => row.error_code || row.error_fingerprint);
  const code = failing?.error_code ?? null;
  // A terminal can repeat the code without the preceding error's diagnostic detail.
  // Only borrow detail for that same code within this already-correlated operation.
  const detail = latest.find(row => row.error_fingerprint && (!code || row.error_code === code));
  const stage = failing?.error_stage ?? detail?.error_stage ?? null;
  const fingerprint =
    failing?.error_fingerprint ??
    detail?.error_fingerprint ??
    (code && stage && tool ? `${tool}:${stage}:${code}` : tool ? `${tool}:*` : null);
  return { code, stage, fingerprint };
}

async function operationsOf(
  groups: OperationGroup[],
  period: ResolvedPeriod,
  focus: string | null
): Promise<InvestigateOperation[]> {
  const candidates = groups
    .filter(
      group => group.id === focus || group.nativeLastSeenAt !== undefined || !endedInSuccess(group)
    )
    .sort(
      (a, b) =>
        Number(b.id === focus) - Number(a.id === focus) ||
        (b.rows.at(-1)?.occurred_at ?? b.nativeLastSeenAt ?? '').localeCompare(
          a.rows.at(-1)?.occurred_at ?? a.nativeLastSeenAt ?? ''
        ) ||
        a.id.localeCompare(b.id)
    )
    .slice(0, OPERATION_LIMIT);

  const operations: InvestigateOperation[] = [];
  for (const group of candidates) {
    const inspected = await getInspect(group.id, period.end, 500);
    if (!inspected.found) continue;
    const found = inspected as InspectFound;
    const outcome = found.terminal?.outcome ?? null;
    const hasError = group.rows.some(isFailureEvent);
    let status: InvestigateOperation['status'];
    if (outcome === 'cancelled') status = 'cancelled';
    else if (outcome && outcome !== 'success') status = 'failed';
    else if (!found.terminal) status = hasError ? 'failed' : 'unfinished';
    else if (hasError) status = 'failed';
    else continue; // a focused run that succeeded
    // Team events carry no tool column; the capability the run matched still names one, so
    // a failed space operation is reported as `team:…` rather than as an unknown run.
    const tool =
      found.tool ??
      group.rows.find(row => row.tool)?.tool ??
      (found.capability ? (capabilityById(found.capability)?.tool ?? null) : null);
    const error = errorOf(group.rows, tool);
    const nativeCode = found.team_native?.records.at(-1)?.error_code;
    if (
      nativeCode &&
      !found.team_native?.blind_spots.some(note => note.startsWith('Conflicting'))
    ) {
      if (!error.code || error.code === 'unknown') {
        error.code = nativeCode;
        error.stage = 'process';
        error.fingerprint = `team:process:${nativeCode}`;
      }
    }
    const stageOf = (event: string) =>
      found.stages.expected.find(stage =>
        found.capability ? stageEventsOf(found, stage).includes(event) : false
      ) ?? null;
    operations.push({
      id: group.id,
      id_kind: group.id_kind,
      status,
      capability: found.capability,
      tool,
      stages: found.stages,
      last_proven_stage: found.last_proven_stage,
      chain: [
        ...found.events.map(event => ({
          event: event.event_name,
          at: iso(event.occurred_at),
          stage: stageOf(event.event_name)
        })),
        ...(found.team_native?.records ?? []).map(record => ({
          event: 'journal:team:process_terminal',
          at: record.at,
          stage: record.stage
        }))
      ],
      terminal: found.terminal,
      error_code: status === 'failed' ? (error.code ?? 'unknown') : error.code,
      error_stage: error.stage,
      fingerprint: status === 'failed' ? error.fingerprint : null,
      agent_instance_ids: sortedUnique([
        ...group.rows.map(row => row.agent_instance_id),
        ...found.agent.agent_instance_ids
      ]),
      started_at: found.first_seen_at,
      last_seen_at: found.last_seen_at
    });
  }
  return operations.sort(
    (a, b) =>
      Number(b.id === focus) - Number(a.id === focus) ||
      (b.last_seen_at ?? '').localeCompare(a.last_seen_at ?? '') ||
      a.id.localeCompare(b.id)
  );
}

/** The events that prove one stage of the capability `inspect` matched. */
function stageEventsOf(found: InspectFound, stage: string): string[] {
  const capability = found.capability ? capabilityById(found.capability) : undefined;
  return [...(capability?.stageEvents[stage] ?? [])];
}

function linkOf(rows: EventRow[]): InvestigateLink {
  const lost = rows.filter(row => row.event_name === 'link_lost');
  const recovered = rows.filter(row => row.event_name === 'link_recovered');
  const unrecovered = lost.filter(
    loss =>
      !recovered.some(
        rec =>
          rec.occurred_at >= loss.occurred_at &&
          // Reconnection starts a new attempt, so its flow differs from the lost
          // stream's flow. A later recovery in the same browser session and
          // installation proves recovery even across a native process restart.
          ((loss.flow_id !== null && rec.flow_id === loss.flow_id) ||
            (loss.session_id !== null &&
              rec.session_id === loss.session_id &&
              loss.installation_id !== null &&
              rec.installation_id === loss.installation_id))
      )
  );
  const reasons = new Map<string, number>();
  for (const row of rows) {
    if (row.event_name !== 'link_check_completed') continue;
    if (row.outcome !== 'failure' && row.outcome !== 'blocked') continue;
    const reason = text(row.props.link_reason) ?? 'unknown';
    reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
  }
  return {
    losses: lost.length,
    recoveries: recovered.map(row => ({
      flow_id: row.flow_id,
      at: row.occurred_at,
      duration_ms: typeof row.props.duration_ms === 'number' ? row.props.duration_ms : null,
      mode: text(row.props.recovery_mode) ?? 'unknown'
    })),
    unrecovered: unrecovered.map(row => ({
      flow_id: row.flow_id,
      at: row.occurred_at,
      reason: text(row.props.link_reason)
    })),
    failed_checks_by_reason: [...reasons.entries()]
      .map(([reason, events]) => ({ reason, events }))
      .sort((a, b) => b.events - a.events || a.reason.localeCompare(b.reason)),
    inconsistencies: rows.filter(row => row.event_name === 'link_inconsistency').length,
    pairing_rejected: pairingRejections(rows).length
  };
}

function pairingRejections(rows: EventRow[]): EventRow[] {
  return rows.filter(
    row =>
      ['link_check_completed', 'link_lost', 'pairing_failed'].includes(row.event_name) &&
      row.props.link_reason === 'pairing_rejected'
  );
}

function errorClusters(rows: EventRow[]): InvestigateErrorCluster[] {
  const clusters = new Map<string, InvestigateErrorCluster>();
  for (const row of rows) {
    if (!isFailureEvent(row)) continue;
    const tool = row.tool ?? row.error_fingerprint?.split(':')[0] ?? 'unknown';
    const stage = row.error_stage ?? row.error_fingerprint?.split(':')[1] ?? 'unknown';
    const code = row.error_code ?? 'unknown';
    const fingerprint = row.error_fingerprint ?? `${tool}:${stage}:${code}`;
    const cluster = clusters.get(fingerprint);
    if (cluster) {
      cluster.occurrences += 1;
      cluster.last_seen_at = row.occurred_at;
    } else {
      clusters.set(fingerprint, {
        fingerprint,
        tool,
        error_stage: stage,
        error_code: code,
        occurrences: 1,
        first_seen_at: row.occurred_at,
        last_seen_at: row.occurred_at
      });
    }
  }
  return [...clusters.values()].sort(
    (a, b) =>
      b.occurrences - a.occurrences ||
      b.last_seen_at.localeCompare(a.last_seen_at) ||
      a.fingerprint.localeCompare(b.fingerprint)
  );
}

interface Failure extends InvestigateFailureRef {
  instances: string[];
  installations: string[];
  evidence: string[];
}

function eventRef(row: EventRow): string {
  return row.event_id ? `event:${row.event_id}` : `event:row-${row.row_id}`;
}

function failuresOf(
  rows: EventRow[],
  operations: InvestigateOperation[],
  groups: OperationGroup[]
): Failure[] {
  const failures: Failure[] = [];
  const operationIds = new Set(operations.map(op => op.id));
  for (const op of operations) {
    if (op.status === 'cancelled') continue;
    const group = groups.find(g => g.id === op.id);
    const rowsOf = group?.rows ?? [];
    const last = [...rowsOf].reverse().find(isFailureEvent) ?? rowsOf.at(-1);
    failures.push({
      kind: 'operation',
      ref: `run:${op.id}`,
      at: last?.occurred_at ?? op.last_seen_at ?? '',
      fingerprint: op.fingerprint,
      instances: op.agent_instance_ids,
      installations: sortedUnique(rowsOf.map(r => r.installation_id)),
      evidence: [`run:${op.id}`, ...rowsOf.filter(isFailureEvent).map(eventRef)]
    });
  }
  const inOperation = new Set(
    groups.filter(g => operationIds.has(g.id)).flatMap(g => g.rows.map(r => r.row_id))
  );
  const inSuccessfulGroup = new Set(
    groups.filter(g => !operationIds.has(g.id)).flatMap(g => g.rows.map(r => r.row_id))
  );
  for (const row of rows) {
    const base = {
      at: row.occurred_at,
      instances: sortedUnique([row.agent_instance_id]),
      installations: sortedUnique([row.installation_id]),
      evidence: [eventRef(row)]
    };
    if (row.event_name === 'tool_ready' && row.outcome === 'failure') {
      failures.push({
        kind: 'readiness',
        ref: eventRef(row),
        fingerprint: `readiness:${row.error_stage ?? 'unknown'}:${row.error_code ?? 'unknown'}`,
        ...base
      });
    } else if (row.event_name === 'link_lost') {
      failures.push({
        kind: 'link_lost',
        ref: eventRef(row),
        fingerprint: `link:${text(row.props.link_reason) ?? 'unknown'}`,
        ...base
      });
    } else if (
      row.event_name === 'error_occurred' &&
      !inOperation.has(row.row_id) &&
      !inSuccessfulGroup.has(row.row_id)
    ) {
      failures.push({
        kind: 'error',
        ref: eventRef(row),
        fingerprint:
          row.error_fingerprint ??
          `${row.tool ?? 'unknown'}:${row.error_stage ?? 'unknown'}:${row.error_code ?? 'unknown'}`,
        ...base
      });
    }
  }
  return failures.sort((a, b) => a.at.localeCompare(b.at) || a.ref.localeCompare(b.ref));
}

function journalNear(failure: Failure, journal: JournalRecordRow[]): JournalRecordRow[] {
  const at = Date.parse(failure.at);
  if (!Number.isFinite(at)) return [];
  return journal.filter(record => {
    const delta = Math.abs(Date.parse(record.recorded_at) - at);
    if (!(delta <= JOURNAL_WINDOW_MS)) return false;
    if (failure.instances.length > 0) return failure.instances.includes(record.agent_instance_id);
    if (failure.installations.length > 0 && record.installation_id) {
      return failure.installations.includes(record.installation_id);
    }
    return true;
  });
}

/** Journal records that, near a failure, are a cause on their own (a proven tool failure). */
function isToolFailureRecord(record: JournalRecordRow): boolean {
  if (record.category === 'spawn' && record.code === 'exited') {
    return record.props.outcome === 'nonzero' || record.props.outcome === 'spawn_error';
  }
  if (record.category === 'picker' && record.code === 'exit') {
    return ['failed', 'unavailable', 'timeout'].includes(String(record.props.outcome));
  }
  return record.category === 'picker' && record.code === 'visibility_unknown';
}

/** Journal records worth citing as a possible cause of a failure without a code. */
function isNotableRecord(record: JournalRecordRow): boolean {
  if (isToolFailureRecord(record)) return true;
  const key = `${record.category}:${record.code}`;
  if (record.category === 'spawn' && record.code === 'exited')
    return record.props.outcome === 'signal';
  if (record.category === 'drop') return record.props.outcome !== 'found';
  if (record.category === 'entitlement') return record.props.decision === 'invalid';
  return [
    'boot:started',
    'shutdown:requested',
    'shutdown:failed',
    'shutdown:listen_failed',
    'stream:close_all',
    'stream:evict',
    'auth:token_mismatch',
    'auth:identity_publication_rejected',
    'auth:limiter_hit',
    'auth:route_budget_exceeded',
    'update:drain_requested'
  ].includes(key);
}

function journalRef(record: JournalRecordRow): string {
  return `journal:${record.agent_instance_id}:${record.seq}`;
}

function journalFingerprint(record: JournalRecordRow): string {
  return `journal:${record.category}:${record.code}`;
}

function journalLabel(record: JournalRecordRow): string {
  const outcome = typeof record.props.outcome === 'string' ? ` (${record.props.outcome})` : '';
  return `${record.category}:${record.code}${outcome}`;
}

/* ---------------------------------------------------------------------------
 * Findings
 * ------------------------------------------------------------------------- */

const SEVERITY_RANK: Record<FindingSeverity, number> = { high: 0, medium: 1, low: 2, info: 3 };
const KIND_RANK: Record<InvestigateFindingKind, number> = {
  fact: 0,
  hypothesis: 1,
  insufficient: 2
};

class Findings {
  private readonly list: Array<InvestigateFinding & { at: string }> = [];

  add(input: {
    rule: string;
    key: string;
    kind: InvestigateFindingKind;
    severity: FindingSeverity;
    title: string;
    evidence: string[];
    fingerprint?: string;
    locate?: string[];
    next_step: string;
    at: string;
  }): void {
    const id = hashId([input.rule, input.kind, input.key]);
    if (this.list.some(finding => finding.id === id)) return;
    const locate = sortedUnique([...(input.locate ?? []), input.fingerprint]);
    const code_locations = locate
      .map(fingerprint => lookupCodeLocations(fingerprint))
      .filter((hit): hit is NonNullable<typeof hit> => hit !== null);
    this.list.push({
      id,
      kind: input.kind,
      severity: input.severity,
      rule: input.rule,
      title: input.title,
      evidence: [...new Set(input.evidence)],
      ...(input.fingerprint ? { fingerprint: input.fingerprint } : {}),
      code_locations,
      next_step: input.next_step,
      at: input.at
    });
  }

  ranked(): InvestigateFinding[] {
    return [...this.list]
      .sort(
        (a, b) =>
          SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
          KIND_RANK[a.kind] - KIND_RANK[b.kind] ||
          b.at.localeCompare(a.at) ||
          a.id.localeCompare(b.id)
      )
      .map(({ at: _at, ...finding }) => finding);
  }
}

const FIX_STEP =
  'Open the code locations, reproduce the failure with a failing test in tests, fix it, keep the regression green, then confirm after release with investigate or audit --as-of.';

function buildFindings(input: {
  rows: EventRow[];
  operations: InvestigateOperation[];
  failures: Failure[];
  windows: Map<Failure, JournalRecordRow[]>;
  journal: JournalRecordRow[];
  link: InvestigateLink;
  environment: InvestigateEnvironment;
  blindSpots: InvestigateBlindSpot[];
  errors: InvestigateErrorCluster[];
}): InvestigateFinding[] {
  const findings = new Findings();
  const { rows, operations, failures, windows, journal, environment, blindSpots } = input;

  if (rows.length === 0) {
    findings.add({
      rule: 'no_events',
      key: 'no_events',
      kind: 'insufficient',
      severity: 'high',
      title:
        'No analytics events for this subject in the period: there is not enough data to diagnose anything.',
      evidence: blindSpots.map(spot => `blind_spot:${spot.kind}`),
      next_step: `Name the blind spot to the owner (${blindSpots.map(s => s.kind).join(', ')}); widen --period, or add the missing signal as a task before guessing.`,
      at: ''
    });
    if (journal.length === 0) return findings.ranked();
  }

  const originalAttempts = new Map<string, JournalRecordRow[]>();
  for (const record of journal) {
    if (record.category !== 'transcription' || record.props.api_version !== 6) continue;
    if (record.code === 'feature_retired') {
      findings.add({
        rule: 'feature_retired',
        key: journalRef(record),
        kind: 'fact',
        severity: 'info',
        title: 'An obsolete native command was refused before execution.',
        evidence: [journalRef(record)],
        fingerprint: 'journal:transcription:feature_retired',
        next_step: 'No execution attempt was created. Use a current client.',
        at: record.recorded_at
      });
      continue;
    }
    const attempt = record.props.attempt_id;
    if (typeof attempt !== 'string' || !UUID.test(attempt)) continue;
    const records = originalAttempts.get(attempt) ?? [];
    records.push(record);
    originalAttempts.set(attempt, records);
  }
  for (const [attempt, records] of originalAttempts) {
    records.sort(compareJournal);
    const terminal = [...records].reverse().find(record => record.code === 'terminal');
    const saved =
      records.some(record => record.code === 'stage' && record.props.stage === 'saved') ||
      terminal?.props.last_stage === 'saved';
    const outcome =
      terminal &&
      ['success', 'failure', 'cancelled', 'interrupted'].includes(String(terminal.props.outcome))
        ? String(terminal.props.outcome)
        : 'unknown';
    const proven = outcome !== 'unknown' && (outcome !== 'success' || saved);
    findings.add({
      rule: 'transcription_native_attempt',
      key: attempt,
      kind: proven ? 'fact' : 'insufficient',
      severity: outcome === 'failure' ? 'medium' : proven ? 'info' : 'low',
      title: proven
        ? 'Native original transcription outcome: ' + outcome + '.'
        : 'Original transcription attempt has no proven native terminal.',
      evidence: records.slice(-2).map(journalRef),
      fingerprint: 'journal:transcription:*',
      next_step:
        'Native execution and saved text do not prove browser visibility. Compare the same attempt with result_opened; missing or delayed delivery remains unknown.',
      at: records.at(-1)!.recorded_at
    });
  }

  // These are observations on one native instance, not a live status check. Sequence
  // orders a boot's records even when an older record reaches the server later.
  const retirement = new Map<string, JournalRecordRow>();
  for (const record of journal) {
    if (record.category !== 'team' || record.code !== 'recovery_retirement') continue;
    const rawId = record.props.delegation_id;
    const delegation = typeof rawId === 'string' && UUID.test(rawId) ? rawId : null;
    const key = `${record.agent_instance_id}:${delegation ?? record.seq}`;
    const previous = retirement.get(key);
    if (!previous || record.seq > previous.seq) retirement.set(key, record);
  }
  for (const [key, record] of retirement) {
    const rawId = record.props.delegation_id;
    const delegation = typeof rawId === 'string' && UUID.test(rawId) ? rawId : null;
    const stage = delegation ? record.props.stage : null;
    let detail = 'Unsupported diagnostic stage; outcome unknown.';
    let kind: InvestigateFindingKind = 'insufficient';
    let severity: FindingSeverity = 'medium';
    if (stage === 'pending_server') {
      detail = 'Local retirement persisted; server acknowledgement remains unknown.';
    } else if (stage === 'server_unknown') {
      detail = 'Protected refresh handle is unavailable; server acknowledgement remains unknown.';
    } else if (stage === 'server_confirmed') {
      detail =
        'Server retirement acknowledgement committed; local protected-key cleanup has no completion receipt in this phase.';
      kind = 'fact';
      severity = 'low';
    } else if (stage === 'pending_local_cleanup') {
      detail = 'Server retirement confirmed; protected-key cleanup remains pending.';
      kind = 'fact';
      severity = 'low';
    } else if (stage === 'local_complete') {
      detail =
        'Server retirement and local protected-key cleanup completed in the observed journal.';
      kind = 'fact';
      severity = 'info';
    }
    findings.add({
      rule: 'recovery_retirement',
      key,
      kind,
      severity,
      title: `Native retirement ${delegation ?? '(unbound diagnostic)'}: ${detail}`,
      evidence: [journalRef(record)],
      fingerprint: 'journal:team:recovery_retirement',
      next_step:
        'This is the last observation on one agent instance, not a live status check. Reconcile other boots and the scoped server acknowledgement; preserve the last protected refresh until acknowledgement and never replay processing to diagnose retirement. Missing or undelivered journal records remain unknown.',
      at: record.recorded_at
    });
  }

  // Failed operations.
  for (const op of operations) {
    if (op.status !== 'failed') continue;
    const failure = failures.find(f => f.ref === `run:${op.id}`);
    const near = failure ? (windows.get(failure) ?? []) : [];
    const notable = near.filter(isNotableRecord);
    const tool = op.tool ?? 'unknown';
    const known = op.error_code !== null && op.error_code !== 'unknown';
    if (known) {
      findings.add({
        rule: 'failed_operation_code',
        key: op.id,
        kind: 'fact',
        severity: 'high',
        title: `${tool} run failed at stage ${op.error_stage ?? 'unknown'} with ${op.error_code}; last proven stage ${op.last_proven_stage ?? 'none'}.`,
        evidence: [`run:${op.id}`, ...(failure?.evidence ?? []), ...notable.map(journalRef)],
        fingerprint: op.fingerprint ?? undefined,
        next_step: FIX_STEP,
        at: op.last_seen_at ?? ''
      });
    } else if (notable.length > 0) {
      const cited = sortedUnique(notable.map(journalFingerprint));
      findings.add({
        rule: 'failed_operation_unknown_with_journal',
        key: op.id,
        kind: 'hypothesis',
        severity: 'high',
        title: `${tool} run failed without a code; within 2 minutes the agent journal recorded ${sortedUnique(notable.map(journalLabel)).join(', ')}, a likely cause.`,
        evidence: [`run:${op.id}`, ...(failure?.evidence ?? []), ...notable.map(journalRef)],
        fingerprint: op.fingerprint ?? `${tool}:*`,
        locate: cited,
        next_step: `Confirm the cited journal records explain the failure, then give the agent a code for it in the closed list. ${FIX_STEP}`,
        at: op.last_seen_at ?? ''
      });
    } else {
      findings.add({
        rule: 'failed_operation_unknown',
        key: op.id,
        kind: 'insufficient',
        severity: 'medium',
        title: `${tool} run failed without a code and the agent journal has nothing around it.`,
        evidence: [`run:${op.id}`, ...(failure?.evidence ?? [])],
        fingerprint: op.fingerprint ?? `${tool}:*`,
        next_step:
          'Name the blind spot: the agent did not classify this failure. Add a code to the closed list for this branch as a task.',
        at: op.last_seen_at ?? ''
      });
    }
  }

  // Unfinished operations: a start without a terminal.
  for (const op of operations) {
    if (op.status !== 'unfinished') continue;
    const failure = failures.find(f => f.ref === `run:${op.id}`);
    const notable = failure ? (windows.get(failure) ?? []).filter(isNotableRecord) : [];
    findings.add({
      rule: 'unfinished_operation',
      key: op.id,
      kind: 'hypothesis',
      severity: notable.length > 0 ? 'medium' : 'low',
      title: `${op.tool ?? 'unknown'} run never reached a terminal; last proven stage ${op.last_proven_stage ?? 'none'}${notable.length > 0 ? `; the journal recorded ${sortedUnique(notable.map(journalLabel)).join(', ')}` : ''}.`,
      evidence: [`run:${op.id}`, ...notable.map(journalRef)],
      fingerprint: `${op.tool ?? 'unknown'}:*`,
      locate: sortedUnique(notable.map(journalFingerprint)),
      next_step:
        'Check whether the page closed, the link dropped or the local app restarted during the run (link and journal sections).',
      at: op.last_seen_at ?? ''
    });
  }

  // Journal tool failures next to any failure: spawn exits, picker failures.
  const toolFailures = new Map<string, { records: JournalRecordRow[]; failures: Failure[] }>();
  for (const failure of failures) {
    for (const record of (windows.get(failure) ?? []).filter(isToolFailureRecord)) {
      const label = journalLabel(record);
      const entry = toolFailures.get(label) ?? { records: [], failures: [] };
      if (!entry.records.includes(record)) entry.records.push(record);
      if (!entry.failures.includes(failure)) entry.failures.push(failure);
      toolFailures.set(label, entry);
    }
  }
  for (const [label, entry] of toolFailures) {
    const first = entry.records[0];
    findings.add({
      rule: 'journal_tool_failure',
      key: label,
      kind: 'fact',
      severity: 'high',
      title: `The agent journal recorded ${label} ${entry.records.length} time(s) within 2 minutes of ${entry.failures.length} failure(s).`,
      evidence: [...entry.records.map(journalRef), ...entry.failures.map(f => f.ref)],
      fingerprint: journalFingerprint(first),
      next_step: FIX_STEP,
      at: entry.records.at(-1)?.recorded_at ?? ''
    });
  }

  // Errors outside any operation (web-side checks, previews, team actions).
  for (const failure of failures.filter(f => f.kind === 'error')) {
    const fingerprint = failure.fingerprint ?? 'unknown';
    const sameFingerprint = failures.filter(
      f => f.kind === 'error' && f.fingerprint === fingerprint
    );
    const code = fingerprint.split(':')[2] ?? 'unknown';
    findings.add({
      rule: 'error_event',
      key: fingerprint,
      kind: code === 'unknown' ? 'insufficient' : 'fact',
      severity: 'medium',
      title: `error ${fingerprint} occurred ${sameFingerprint.length} time(s) outside a tracked run.`,
      evidence: sameFingerprint.flatMap(f => f.evidence),
      fingerprint,
      locate: sortedUnique(
        sameFingerprint
          .flatMap(f => (windows.get(f) ?? []).filter(isNotableRecord))
          .map(journalFingerprint)
      ),
      next_step:
        code === 'unknown'
          ? 'Name the blind spot: this error carries no code. Add one as a task.'
          : FIX_STEP,
      at: sameFingerprint.at(-1)?.at ?? ''
    });
  }

  // tool_ready failures.
  const readiness = failures.filter(f => f.kind === 'readiness');
  for (const fingerprint of sortedUnique(readiness.map(f => f.fingerprint))) {
    const same = readiness.filter(f => f.fingerprint === fingerprint);
    findings.add({
      rule: 'tool_ready_failure',
      key: fingerprint,
      kind: 'fact',
      severity: 'medium',
      title: `A tool page never became usable: tool_ready failed ${same.length} time(s) (${fingerprint}).`,
      evidence: same.flatMap(f => f.evidence),
      fingerprint,
      next_step: FIX_STEP,
      at: same.at(-1)?.at ?? ''
    });
  }

  // Link: lost without recovery, manual recovery, repeated pairing rejection.
  const lostRows = rows.filter(row => row.event_name === 'link_lost');
  for (const loss of input.link.unrecovered) {
    const row = lostRows.find(r => r.occurred_at === loss.at && r.flow_id === loss.flow_id);
    const fingerprint = `link:${loss.reason ?? 'unknown'}`;
    findings.add({
      rule: 'link_lost_unrecovered',
      key: `${loss.flow_id ?? 'none'}|${loss.at}`,
      kind: 'fact',
      severity: 'high',
      title: `The link to the local app was lost at ${loss.at} (reason ${loss.reason ?? 'unknown'}) and no correlated recovery was observed in the period.`,
      evidence: row ? [eventRef(row)] : [],
      fingerprint,
      next_step:
        'Read the journal around the loss (stream and shutdown records), then the link classifier for this reason.',
      at: loss.at
    });
  }
  const recoveredRows = rows.filter(row => row.event_name === 'link_recovered');
  const manual = recoveredRows.filter(row => row.props.recovery_mode === 'manual');
  if (manual.length > 0) {
    findings.add({
      rule: 'link_manual_recovery',
      key: 'manual',
      kind: 'fact',
      severity: 'low',
      title: `The link came back only after the user reconnected by hand ${manual.length} time(s).`,
      evidence: manual.map(eventRef),
      fingerprint: 'link:*',
      next_step: 'Check why automatic recovery did not succeed before the manual reconnect.',
      at: manual.at(-1)?.occurred_at ?? ''
    });
  }
  const rejections = pairingRejections(rows);
  if (rejections.length >= 2) {
    findings.add({
      rule: 'pairing_rejected_repeated',
      key: 'pairing_rejected',
      kind: 'fact',
      severity: 'medium',
      title: `The local app rejected the pairing ${rejections.length} times.`,
      evidence: rejections.map(eventRef),
      fingerprint: 'link:pairing_rejected',
      locate: ['journal:auth:handshake', 'journal:auth:limiter_hit'],
      next_step:
        'Read the auth records in the journal for the same time, then how the page renews its pairing.',
      at: rejections.at(-1)?.occurred_at ?? ''
    });
  }

  // Stale agent.
  const latestVersion = [...rows].reverse().find(row => row.local_app_version)?.local_app_version;
  const newest = environment.newest_local_app_version_seen;
  if (latestVersion && newest && compareVersions(latestVersion, newest) < 0) {
    const evidenceRow = [...rows].reverse().find(row => row.local_app_version === latestVersion);
    findings.add({
      rule: 'stale_agent',
      key: `${latestVersion}<${newest}`,
      kind: 'hypothesis',
      severity: 'medium',
      title: `The user's local app is ${latestVersion} while ${newest} is the newest seen in the period; the failure may already be fixed in a newer build.`,
      evidence: evidenceRow ? [eventRef(evidenceRow)] : [],
      fingerprint: 'agent:stale_version',
      next_step:
        'Check whether the failing code changed between the two versions before fixing; if it did, ask the user to update and confirm with investigate.',
      at: evidenceRow?.occurred_at ?? ''
    });
  }

  if (blindSpots.some(spot => spot.kind === 'native_launcher_unobserved')) {
    findings.add({
      rule: 'native_launcher_unobserved',
      key: 'windows',
      kind: 'insufficient',
      severity: 'medium',
      title:
        'Windows launcher readiness checks and failure-dialog shutdown decisions are not collected. A listening agent or browser recovery does not prove that the launcher accepted readiness.',
      evidence: ['blind_spot:native_launcher_unobserved'],
      fingerprint: 'launcher:windows:unobserved',
      next_step:
        'Inspect the native health client and failure-dialog lifecycle. Add bounded launcher evidence with durable delivery before claiming a startup cause or resolution; see platform analytics task T027.',
      at: ''
    });
  }

  // A failure with no journal at all around anything: name the blind spot.
  if (failures.length > 0 && journal.length === 0) {
    const tableMissing = blindSpots.some(spot => spot.kind === 'journal_table_missing');
    findings.add({
      rule: 'journal_missing',
      key: 'journal_missing',
      kind: 'insufficient',
      severity: 'low',
      title: tableMissing
        ? 'There are failures but this database has no agent journal table to read around them.'
        : 'There are failures but no agent journal record reached the database for this subject.',
      evidence: blindSpots
        .filter(
          spot =>
            spot.kind === 'agent_journal_missing' ||
            spot.kind === 'agent_version_without_journal' ||
            spot.kind === 'journal_table_missing'
        )
        .map(spot => `blind_spot:${spot.kind}`),
      fingerprint: 'journal:*',
      next_step: tableMissing
        ? 'The journal migration (20261124100000) is not applied here; say the journal could not be read instead of guessing the cause.'
        : 'The journal forwarder may be off (analytics disabled, old web build) or the agent is older than the journal; say so instead of guessing the cause.',
      at: ''
    });
  }

  return findings.ranked();
}

function blindSpotsOf(input: {
  rows: EventRow[];
  journal: JournalRecordRow[];
  buildsWithoutLink: string[];
  activeInPeriod: boolean;
  sync: InvestigateSyncSummary;
  schema: AnalyticsSchema;
}): InvestigateBlindSpot[] {
  const { rows, journal, schema } = input;
  const journalReadable = schema.tables.agent_journal_records;
  const spots: InvestigateBlindSpot[] = [];
  if (
    rows.some(
      row =>
        row.agent_instance_id &&
        row.props.agent_architecture !== 'arm64' &&
        row.props.agent_architecture !== 'x64'
    )
  ) {
    spots.push({
      kind: 'native_architecture_unobserved',
      detail:
        'Some connected-agent observations lack native runtime architecture. Browser architecture is separate; physical Intel host, preboot failure and installer delivery cannot be inferred.',
      values: []
    });
  }
  if (
    rows.some(row => row.agent_platform === 'windows' || row.platform === 'windows') ||
    journal.some(record => record.category === 'boot' && record.props.platform === 'win32')
  ) {
    spots.push({
      kind: 'native_launcher_unobserved',
      detail:
        'Windows launcher probe outcomes, timeout, dialog acknowledgement and child termination are not forwarded. Agent boot and browser connection records cannot establish launcher readiness or the cause of this startup dialog.',
      values: []
    });
  }

  if (!journalReadable) {
    spots.push({
      kind: 'journal_table_missing',
      detail:
        'This database has no agent_journal_records table visible to this role (migration 20261124100000 not applied): the agent journal could not be read at all.',
      values: []
    });
  }
  if (!hasEnvelopeV3(schema)) {
    spots.push({
      kind: 'envelope_v3_missing',
      detail:
        'analytics_events lacks envelope v3 columns (migration 20261117110000 not applied): attempt ids come from properties only, and Agent runs and platforms are unknown.',
      values: (['attempt_id', 'agent_instance_id', 'agent_platform'] as const).filter(
        column => !schema.events[column]
      )
    });
  }
  if (rows.length === 0) {
    spots.push({
      kind: 'no_events_in_period',
      detail: 'No analytics event from this subject arrived in the period.',
      values: []
    });
  }
  if (input.activeInPeriod && rows.length === 0) {
    spots.push({
      kind: 'analytics_disabled',
      detail:
        'The account was active in the period but sent no events: analytics disabled (beta or dev build), blocked, or an old web build.',
      values: []
    });
  }
  if (input.buildsWithoutLink.length > 0) {
    spots.push({
      kind: 'web_build_without_link_events',
      detail: 'Web builds this subject used that emitted no link event at all in the period.',
      values: input.buildsWithoutLink
    });
  }
  const journaled = new Set(journal.map(record => record.agent_instance_id));
  const versions = sortedUnique(rows.map(row => row.local_app_version)).sort(compareVersions);
  const silent = versions.filter(version => {
    const instances = sortedUnique(
      rows.filter(row => row.local_app_version === version).map(row => row.agent_instance_id)
    );
    return instances.length === 0 || !instances.some(instance => journaled.has(instance));
  });
  if (journalReadable && silent.length > 0) {
    spots.push({
      kind: 'agent_version_without_journal',
      detail: 'Local app versions with no agent journal record in the database for their runs.',
      values: silent
    });
  }
  if (journalReadable && rows.length > 0 && journal.length === 0) {
    spots.push({
      kind: 'agent_journal_missing',
      detail: 'No agent journal record for this subject in the period.',
      values: []
    });
  }
  let rejected = 0;
  let evicted = 0;
  let expired = 0;
  for (const row of rows) {
    if (row.event_name !== 'analytics_delivery_report') continue;
    rejected += typeof row.props.rejected_count === 'number' ? row.props.rejected_count : 0;
    evicted += typeof row.props.evicted_count === 'number' ? row.props.evicted_count : 0;
    expired += typeof row.props.expired_count === 'number' ? row.props.expired_count : 0;
  }
  if (rejected + evicted + expired > 0) {
    spots.push({
      kind: 'analytics_delivery_losses',
      detail: `The browser reported lost events: rejected ${rejected}, evicted ${evicted}, expired ${expired}.`,
      values: []
    });
  }
  if (input.sync.status === 'unavailable') {
    spots.push({
      kind: 'sync_unavailable',
      detail: 'The sync jobs view could not be read with this connection.',
      values: []
    });
  }
  return spots;
}

/**
 * `investigate <email | installation_id | run_id | flow_id | attempt_id>` — FR-005.
 * `sessionLimit` bounds `sessions.recent`.
 */
export async function getInvestigation(
  input: string,
  period: ResolvedPeriod,
  sessionLimit = 10
): Promise<InvestigateData> {
  const schema = await getSchema();
  const scope = await resolveSubject(input, period, schema);
  const [rows, newest, activity] = await Promise.all([
    readEvents(scope, period, schema),
    newestVersionSeen(period),
    userActivity(scope.userId, period)
  ]);
  const installations = sortedUnique([
    scope.installationId,
    ...rows.map(row => row.installation_id)
  ]);
  const instances = sortedUnique(rows.map(row => row.agent_instance_id));
  const journal = await readJournal(scope, installations, instances, period, schema);
  const journalInstances = sortedUnique([
    ...instances,
    ...journal.map(record => record.agent_instance_id)
  ]);

  const environment = environmentOf(rows, newest);
  const groups = operationGroups(rows);
  for (const record of journal) {
    const operationId = record.props.operationId;
    if (
      record.category !== 'team' ||
      record.code !== 'process_terminal' ||
      typeof operationId !== 'string' ||
      !UUID.test(operationId)
    )
      continue;
    const existing = groups.find(group => group.id === operationId);
    if (existing) existing.nativeLastSeenAt = record.recorded_at;
    else
      groups.push({
        id: operationId,
        id_kind: 'run_id',
        rows: [],
        nativeLastSeenAt: record.recorded_at
      });
  }
  const operations = await operationsOf(groups, period, scope.focus);
  const link = linkOf(rows);
  const errors = errorClusters(rows);
  const failures = failuresOf(rows, operations, groups);
  const windows = new Map<Failure, JournalRecordRow[]>();
  for (const failure of failures) windows.set(failure, journalNear(failure, journal));
  const journalAroundFailures: InvestigateJournalWindow[] = failures
    .filter(failure => (windows.get(failure) ?? []).length > 0)
    .map(failure => ({
      failure: {
        kind: failure.kind,
        ref: failure.ref,
        at: failure.at,
        fingerprint: failure.fingerprint
      },
      records: windows.get(failure) ?? []
    }));

  const [buildsWithoutLink, sync] = await Promise.all([
    buildsWithoutLinkEvents(environment.web_builds, period),
    syncSummary(activity.email, period, schema)
  ]);
  const blindSpots = blindSpotsOf({
    rows,
    journal,
    buildsWithoutLink,
    activeInPeriod: activity.activeInPeriod,
    sync,
    schema
  });
  const findings = buildFindings({
    rows,
    operations,
    failures,
    windows,
    journal,
    link,
    environment,
    blindSpots,
    errors
  });

  const retirementKind =
    scope.kind === 'user' ? 'actor' : scope.installationId ? 'installation' : 'attempt';
  const retirementSubject =
    (scope.kind === 'user' ? scope.userId : (scope.installationId ?? scope.focus)) ?? input;
  const recovery_retirement = await getRecoveryRetirementEvidence(
    retirementSubject,
    period.start,
    period.end,
    retirementKind
  );
  for (const detail of recovery_retirement.blind_spots)
    blindSpots.push({ kind: 'recovery_retirement_gap', detail, values: [] });
  for (const receipt of recovery_retirement.receipts) {
    const fingerprint = 'team:recovery_retirement:server_confirmed';
    const location = lookupCodeLocations(fingerprint);
    findings.push({
      id: hashId(['recovery_retirement', receipt.actor_id, receipt.attempt_id]),
      kind: 'fact',
      severity: 'low',
      rule: 'recovery_retirement_server_confirmed',
      title: `Server confirmed scoped recovery retirement (${receipt.retired_count} delegations); browser acknowledgement is ${receipt.browser_outcome}; native cleanup remains unknown.`,
      evidence: [`retirement:${receipt.attempt_id}`, ...(receipt.browser_evidence ?? [])],
      fingerprint,
      code_locations: location ? [location] : [],
      next_step:
        'Correlate the browser attempt and native journal separately; this committed receipt proves only actor-scoped server retirement.'
    });
  }
  const recovery = await getRecoveryEvidence(scope.userId ?? input, period.start, period.end);
  for (const fence of recovery.execution_fences ?? []) {
    const fingerprint = 'tariff:recovery:execution_reserved';
    const location = lookupCodeLocations(fingerprint);
    findings.push({
      id: hashId(['recovery_execution', fence.operation_id]),
      kind: 'fact',
      severity: 'low',
      rule: 'recovery_execution_reserved',
      title:
        'Execution was reserved once; native start, completion and delivery remain unknown from this receipt.',
      evidence: [`operation:${fence.operation_id}`],
      fingerprint,
      code_locations: location ? [location] : [],
      next_step:
        'Inspect the operation and native journal. Never replay the reserved operation after an uncertain response or local checkpoint rewind.'
    });
  }
  for (const detail of recovery.blind_spots)
    blindSpots.push({ kind: 'tariff_recovery_gap', detail, values: [] });
  for (const item of recovery.items.filter(
    item => item.reason !== null || item.delivery === 'unknown'
  )) {
    const fingerprint = `tariff:recovery:${item.reason ?? 'unknown'}`;
    const location = lookupCodeLocations(fingerprint);
    findings.push({
      id: hashId(['tariff_recovery', item.item_id, item.state, item.reason ?? 'unknown']),
      kind: item.reason && item.reason !== 'unknown' ? 'fact' : 'insufficient',
      severity: item.state === 'blocked' ? 'medium' : 'low',
      rule: 'tariff_recovery_state',
      title: `Recovery ${item.kind}: ${item.state}; last proven stage: ${item.stage}; reason: ${item.reason ?? 'delivery_unknown'}.`,
      evidence: [`recovery:${item.recovery_id}:${item.item_id}`],
      fingerprint,
      code_locations: location ? [location] : [],
      next_step:
        'Inspect the recovery and its original operation. Verify the result before retrying; a missing receipt remains unknown.'
    });
  }

  const translation_retirement = await getTranslationRetirementEvidence(
    scope.userId ?? scope.focus,
    period.start,
    period.end,
    scope.userId ? 'actor' : 'identity'
  );
  for (const detail of translation_retirement.blind_spots)
    blindSpots.push({ kind: 'workspace_evidence_gap', detail, values: [] });
  for (const row of translation_retirement.rows.filter(
    row => row.error_code === 'FEATURE_RETIRED'
  )) {
    const fingerprint = 'transcription:transcribe:FEATURE_RETIRED';
    const location = lookupCodeLocations(fingerprint);
    findings.push({
      id: hashId(['feature_retired', row.entity_kind, row.entity_id]),
      kind: 'fact',
      severity: 'info',
      rule: 'feature_retired',
      title: 'The server retired an obsolete processing request.',
      evidence: ['retirement:' + row.entity_kind + ':' + row.entity_id],
      fingerprint,
      code_locations: location ? [location] : [],
      next_step:
        'Use an API6 client for original transcription; this snapshot does not prove browser delivery or local file cleanup.'
    });
  }
  const global_images = await getOwnedGlobalImageEvidence(scope.userId, period);
  const catalog_images = await getCatalogImageDiagnosis(null, period, {
    userId: scope.userId,
    limit: 100
  });
  for (const detail of catalog_images.blind_spots)
    blindSpots.push({ kind: 'workspace_evidence_gap', detail, values: [] });
  for (const item of catalog_images.findings) {
    findings.push({
      id: hashId(['catalog_image', item.evidence, item.code]),
      kind: item.kind,
      severity: item.code === 'UNKNOWN' ? 'low' : 'medium',
      rule: 'catalog_image_publication',
      title: `Catalog image evidence: ${item.code}; last proven stage: ${catalog_images.last_proven_stage ?? 'unknown'}.`,
      evidence: [item.evidence],
      fingerprint: `catalog:image:${item.code}`,
      code_locations: item.code_locations ? [item.code_locations] : [],
      next_step:
        'Inspect the image attempt and confirm publication and dictionary receipts before retrying. Normal random-mode pictures require no matching fix.'
    });
  }
  const catalog_video_r2 = await getCatalogVideoR2Diagnosis(null, period, {
    userId: scope.userId,
    limit: 100
  });
  for (const detail of catalog_video_r2.blind_spots)
    blindSpots.push({ kind: 'workspace_evidence_gap', detail, values: [] });
  for (const item of catalog_video_r2.findings) {
    findings.push({
      id: hashId(['catalog_video_r2', item.evidence, item.code]),
      kind: item.kind,
      severity: item.code === 'UNKNOWN' ? 'low' : 'medium',
      rule: 'catalog_video_r2_copy',
      title: `Catalog video R2 evidence: ${item.code}; last proven stage: ${catalog_video_r2.last_proven_stage ?? 'unknown'}.`,
      evidence: [item.evidence],
      fingerprint: `catalog:video_r2:${item.code}`,
      code_locations: item.code_locations ? [item.code_locations] : [],
      next_step:
        'The catalog kept its working Drive link; the next update retries the copy. Check the reason code, then the copy state and tombstones before any manual cleanup.'
    });
  }
  const commercial_access = await getCommercialAccessEvidence(
    scope.userId,
    period.start,
    period.end
  );
  for (const detail of commercial_access.blind_spots)
    blindSpots.push({ kind: 'workspace_evidence_gap', detail, values: [] });
  for (const record of commercial_access.records.filter(
    record => record.needs_review || record.kind === 'migration_capacity_review'
  )) {
    const fingerprint = 'tariff:commercial:review_required';
    const location = lookupCodeLocations(fingerprint);
    findings.push({
      id: hashId(['commercial_access', record.id]),
      kind: 'fact',
      severity: 'medium',
      rule: 'commercial_access_review_observed',
      title: `Commercial access review was required at ${record.observed_at}: ${record.kind}. Later resolution must be checked separately.`,
      evidence: [`commercial:${record.id}`],
      fingerprint,
      code_locations: location ? [location] : [],
      next_step:
        'Review the latest approval evidence and protected tariff and member snapshot. Do not delete members or allocate another Google identity automatically.'
    });
  }
  const membership_access = await getMembershipAccessEvidence(
    scope.userId,
    period.start,
    period.end
  );
  for (const detail of membership_access.blind_spots)
    blindSpots.push({ kind: 'workspace_evidence_gap', detail, values: [] });
  const workspaceLocation = lookupCodeLocations('workspace:receipt');
  const workspace = await getWorkspaceEvidence(scope.userId, period.start, period.end);
  for (const detail of workspace.blind_spots)
    blindSpots.push({ kind: 'workspace_evidence_gap', detail, values: [] });
  for (const operation of workspace.operations.filter(
    op => !['confirmed', 'trashed', 'cancelled'].includes(op.state)
  )) {
    const location =
      operation.action === 'process_output_cleanup'
        ? lookupCodeLocations('process:output:PROCESS_RESULT_UNCERTAIN')
        : workspaceLocation;
    findings.push({
      id: hashId(['workspace_receipt', operation.id, operation.state]),
      kind: 'fact',
      severity: 'medium',
      rule: 'workspace_receipt',
      title: `Workspace ${operation.action}: ${operation.state}${operation.code ? ` (${operation.code})` : ''}`,
      evidence: [`workspace:${operation.id}`],
      code_locations: location ? [location] : [],
      next_step:
        operation.action === 'process_output_cleanup' &&
        operation.cleanup?.provider_material_registered
          ? 'The captured output is currently registered as material, so cleanup must retain it. Determine whether catalog ingestion or explicit adoption created the reference; do not delete a referenced result.'
          : operation.action === 'process_output_cleanup' &&
              operation.cleanup?.provider_result_recorded
            ? 'A provider result is already recorded for this operation. Preserve it and reconcile publication before retrying cleanup.'
            : 'Inspect the safe receipt; retain unverified files and reconcile unknown operations before retrying.'
    });
  }
  const groupLocation = lookupCodeLocations('material:group:execution');
  for (const group of workspace.material_groups?.records ?? []) {
    if (group.state === 'registered') continue;
    findings.push({
      id: hashId(['material_group_execution', group.id, group.state]),
      kind: group.state === 'legacy_unknown' ? 'insufficient' : 'fact',
      severity: group.state === 'dispatch_unconfirmed' ? 'high' : 'medium',
      rule: 'workspace_receipt',
      title:
        'File ' + group.action + ': ' + group.state + (group.code ? ' (' + group.code + ')' : ''),
      evidence: ['material_group:' + group.id],
      code_locations: groupLocation ? [groupLocation] : [],
      next_step:
        group.state === 'dispatch_unconfirmed'
          ? 'Retain the original key and held member. A reservation does not prove provider nonexecution; reconcile without issuing another PATCH.'
          : group.state === 'provider_confirmed'
            ? 'All member acknowledgements are recorded. Read the existing group completion and current material generation; do not repeat provider writes.'
            : group.state === 'retryable_no_pending'
              ? 'The original executor closed with no pending member. Revalidate current rights and source before resuming the same intent.'
              : 'Inspect the original execution marker. Missing legacy or browser evidence remains unknown; do not rotate its request key.'
    });
  }
  const selectionLocation = lookupCodeLocations('restitch:selection:accounting');
  for (const selection of workspace.restitch_selections?.records ?? []) {
    if (!['range_unconfirmed', 'candidate_rejected'].includes(selection.state)) continue;
    findings.push({
      id: hashId(['restitch_selection', selection.operation_id, selection.slot, selection.state]),
      kind: selection.state === 'range_unconfirmed' ? 'fact' : 'insufficient',
      severity: selection.state === 'range_unconfirmed' ? 'high' : 'medium',
      rule: 'workspace_receipt',
      title: 'Restitch ' + selection.slot + ': ' + selection.state,
      evidence: ['restitch_selection:' + selection.operation_id + ':' + selection.slot],
      code_locations: selectionLocation ? [selectionLocation] : [],
      next_step:
        selection.state === 'range_unconfirmed'
          ? 'Retain the original root and request. A reserved range does not prove whether upstream work began; confirm accounting without issuing another read.'
          : 'The candidate was rejected, but this storage foundation has no recorded cause. Inspect a correlated native failure; do not infer corruption, access denial or a whole-pool outage.'
    });
  }
  const launches = await getLaunchEvidence(scope.userId ?? input, period.end, period.start);
  const catalog_generations = await getCatalogGenerationEvidence(scope.userId ?? input, period);
  let catalog_publications: Awaited<ReturnType<typeof getCatalogPublicationEvidence>> | undefined;
  if (
    schema.tables.analytics_catalog_video_publications &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(
      scope.userId ?? input
    )
  ) {
    try {
      catalog_publications = await getCatalogPublicationEvidence({
        id: scope.userId ?? input,
        asOf: period.as_of,
        limit: 50
      });
    } catch {
      blindSpots.push({
        kind: 'workspace_evidence_gap',
        detail: 'Catalog publication authority could not be read; delivery remains unknown.',
        values: []
      });
    }
  }
  if (period.as_of && catalog_publications?.records.length)
    blindSpots.push({
      kind: 'workspace_evidence_gap',
      detail:
        'Historical publication blocking state is not reconstructed; only immutable verification times are compared with the cutoff.',
      values: []
    });
  for (const job of period.as_of ? [] : (catalog_publications?.records ?? [])) {
    if (job.job_state !== 'blocked' || !job.job_id) continue;
    const unsupported = job.blocked_reason === 'writer_unsupported';
    const fingerprint = unsupported
      ? 'team:library:CATALOG_WRITE_UNSUPPORTED'
      : 'team:library:CATALOG_PUBLICATION_PENDING';
    const location = lookupCodeLocations(fingerprint);
    findings.push({
      id: hashId(['catalog_publication_blocked', job.job_id]),
      kind: 'fact',
      severity: unsupported ? 'high' : 'medium',
      rule: 'catalog_publication_blocked',
      title: unsupported
        ? 'Video-link publication is blocked because a safe provider writer is unavailable.'
        : 'Video-link publication requires dependency or existing-link verification.',
      evidence: [`catalog_publication:${job.job_id}`],
      fingerprint,
      code_locations: location ? [location] : [],
      next_step: unsupported
        ? 'Preserve existing catalog cells and the pending target. A saved schedule or ready videos cannot bypass the missing conditional provider writer.'
        : 'Read the exact publication job and verify its selected dependency before rescheduling or requesting publication. Missing browser delivery remains unknown.'
    });
  }

  const material_sharing = await getOwnedMaterialSharingEvidence(scope.userId, period);
  for (const detail of material_sharing.blind_spots)
    blindSpots.push({ kind: 'workspace_evidence_gap', detail, values: [] });
  for (const receipt of material_sharing.items) {
    if (!['write_started', 'acknowledged', 'blocked'].includes(receipt.request_state)) continue;
    const fingerprint = 'team:library:CATALOG_LINK_SHARING_UNCERTAIN';
    const location = lookupCodeLocations(fingerprint);
    findings.push({
      id: hashId(['material_share_pending', receipt.intent_id]),
      kind: 'fact',
      severity: 'medium',
      rule: 'material_sharing_currently_pending',
      title: `Sharing request currently requires reconciliation: ${receipt.request_state}.`,
      evidence: [`material_share:${receipt.intent_id}`],
      fingerprint,
      code_locations: location ? [location] : [],
      next_step:
        'Read the existing file permissions using Check. A consumed permit does not prove a provider write; do not repeat permission creation. This is current receipt state, not reconstructed historical state.'
    });
  }
  const catalog_stops = await getCatalogStopEvidence(
    scope.userId ?? '',
    period.as_of,
    50,
    scope.userId ?? undefined
  );
  for (const detail of catalog_stops.blind_spots)
    blindSpots.push({ kind: 'workspace_evidence_gap', detail, values: [] });
  for (const stop of catalog_stops.flows) {
    const conflicting =
      ['invalid', 'conflicting'].includes(stop.correlation) ||
      stop.ui_terminal === 'conflicting' ||
      (stop.browser_reported_readback === 'inactive' && stop.target?.result === 'running');
    const resolved =
      stop.ui_terminal === 'operation_completed' &&
      stop.visible_result_observed &&
      stop.browser_reported_readback === 'inactive';
    if (resolved && !conflicting) continue;
    const failure = [...stop.stages].reverse().find(stage => stage.code);
    const fingerprint = `catalog:stop:${failure?.code ?? 'UNKNOWN'}`;
    const location = lookupCodeLocations(fingerprint);
    const evidence = stop.stages.flatMap(stage =>
      stage.event_id ? [`event:${stage.event_id}`] : []
    );
    findings.push({
      id: hashId(['catalog_stop_observation', stop.flow_id]),
      kind: conflicting || failure ? 'fact' : 'insufficient',
      severity: conflicting || failure ? 'medium' : 'low',
      rule: 'catalog_stop_unconfirmed',
      title: conflicting
        ? 'Stop browser evidence has conflicting target or terminal observations.'
        : `Stop browser result is not confirmed: reply ${stop.browser_reported_reply}, readback ${stop.browser_reported_readback}.`,
      evidence: evidence.length ? evidence : ['blind_spot:catalog_stop_event_identity_missing'],
      fingerprint,
      code_locations: location ? [location] : [],
      next_step: `Inspect Stop flow ${stop.flow_id} and its recorded target. Check reads state without another Stop RPC; preserve pending provider and execution fences. Browser acknowledgement and current target state do not prove causal Stop execution or native termination.`
    });
  }
  const catalog_claims = await getOwnedCatalogClaimEvidence(scope.userId, period.as_of);
  for (const detail of catalog_claims.blind_spots)
    blindSpots.push({ kind: 'workspace_evidence_gap', detail, values: [] });
  for (const record of catalog_claims.records) {
    if (!record.blockers.length) continue;
    const fingerprint = `catalog:claim:${record.blockers[0]}`;
    const location = lookupCodeLocations(fingerprint);
    findings.push({
      id: hashId(['catalog_claim', record.catalog_id, ...record.blockers]),
      kind: 'fact',
      severity: record.blockers.some(code =>
        [
          'previous_operation_open',
          'output_receipt_missing',
          'recovery_blocked',
          'source_link_unavailable'
        ].includes(code)
      )
        ? 'medium'
        : 'info',
      rule: 'catalog_claim_currently_blocked',
      title: `Queued catalog currently excluded from claim: ${record.blockers.join(', ')}.`,
      evidence: [`catalog:${record.catalog_id}:${record.observed_at}`],
      fingerprint,
      code_locations: location ? [location] : [],
      next_step:
        'Inspect current eligibility and native claimant blockers. This snapshot does not prove the cause of a historical empty claim; never replay uncertain execution.'
    });
  }
  const catalogVideo = catalog_generations.video_sets;
  if (catalogVideo && catalogVideo.status !== 'available')
    blindSpots.push({
      kind: 'workspace_evidence_gap',
      detail:
        'Catalog video generation authority is unavailable or historical state is unknown; missing evidence does not prove zero work.',
      values: []
    });
  for (const command of catalogVideo?.commands ?? []) {
    if (!command.failure_observed || command.canceled) continue;
    const code = command.safe_failure_code ?? 'UNKNOWN';
    const location = lookupCodeLocations(`catalog:variants:${code}`);
    findings.push({
      id: hashId([
        'catalog_variant_admission',
        command.request_id,
        command.last_proven_stage,
        code
      ]),
      kind: code === 'UNKNOWN' ? 'insufficient' : 'fact',
      severity: 'medium',
      rule: 'catalog_variant_admission',
      title: `Video variation request stopped after ${command.last_proven_stage}; recorded cause: ${code}.`,
      evidence: [`catalog_variant_request:${command.request_id}`],
      fingerprint: `catalog:variants:${code}`,
      code_locations: location ? [location] : [],
      next_step:
        'Read or resume the original accepted request after correcting its dependency. Preserve the original request and process identity; missing set admission is not proof that a new request is safe.'
    });
  }
  for (const set of (catalogVideo?.records ?? [])
    .filter(set => set.state === 'unknown' || set.state === 'cancel_requested')
    .slice(0, 10)) {
    const location = lookupCodeLocations('catalog:variants:PROCESS_RESULT_UNCERTAIN');
    findings.push({
      id: hashId(['catalog_variant_state', set.video_set_id, set.state]),
      kind: 'fact',
      severity: 'medium',
      rule: 'catalog_variant_state',
      title: `Video generation is ${set.state}; ${set.registered_count} of ${set.requested_count} outputs registered.`,
      evidence: [`catalog_video_set:${set.video_set_id}`],
      code_locations: location ? [location] : [],
      next_step:
        'Inspect each original child process and its native quiescence receipt. Registered outputs do not prove catalog publication or browser delivery; do not create replacement children for an unknown process.'
    });
  }
  for (const detail of catalog_generations.blind_spots)
    blindSpots.push({ kind: 'workspace_evidence_gap', detail, values: [] });
  for (const record of catalog_generations.records.filter(
    record =>
      record.origin === 'standalone' &&
      ['interrupted', 'cleanup_pending'].includes(record.state) &&
      !catalogVideo?.records.some(
        set =>
          set.catalog_intent_id === record.intent_id &&
          ['accepted', 'preparing'].includes(set.state) &&
          set.unknown_count === 0 &&
          record.safe_error_code === null
      )
  )) {
    const code = record.safe_error_code ?? 'UNKNOWN';
    const location = lookupCodeLocations(`catalog:generation:${code}`);
    findings.push({
      id: hashId(['catalog_generation', record.intent_id, String(record.attempt), code]),
      kind: code === 'UNKNOWN' ? 'insufficient' : 'fact',
      severity: code === 'UNKNOWN' ? 'low' : 'medium',
      rule: 'catalog_generation_interrupted',
      title: `Standalone catalog checkpoint: ${record.state}; recorded cause: ${code}.`,
      evidence: [`catalog:${record.intent_id}:${record.attempt}`],
      fingerprint: `catalog:generation:${code}`,
      code_locations: location ? [location] : [],
      next_step:
        'Reconcile the existing intent and selected dependency before retrying. An uncertain provider outcome never authorizes another catalog file.'
    });
  }
  if (!launches.supported)
    blindSpots.push({
      kind: 'launch_diagnostics_unavailable',
      detail:
        'The restricted Launch diagnostic view is unavailable; backend-only outcomes are unknown.',
      values: []
    });
  const unseenCommitted = launches.generations.filter(
    generation =>
      generation.state === 'succeeded' &&
      !rows.some(
        row =>
          row.event_name === 'team_launch_visible' &&
          row.run_id === generation.generation_id &&
          row.props.revision_id === generation.revision_id
      )
  );
  if (unseenCommitted.length)
    blindSpots.push({
      kind: 'launch_visibility_unknown',
      detail:
        'Database results prove a commit, not browser visibility; inspect the correlated visible signal.',
      values: unseenCommitted.map(g => g.generation_id)
    });
  const unsettledLaunches = launches.generations.filter(g =>
    ['cancel_requested', 'canceled_with_cleanup_pending'].includes(g.state)
  );
  if (unsettledLaunches.length)
    blindSpots.push({
      kind: 'launch_settlement_unknown',
      detail:
        'Cancellation has not settled; a child or provider side effect may still need fenced reconciliation.',
      values: unsettledLaunches.map(g => g.generation_id)
    });
  for (const g of launches.generations) {
    if (
      ![
        'failed',
        'interrupted',
        'partial',
        'cancel_requested',
        'canceled_with_cleanup_pending'
      ].includes(g.state)
    )
      continue;
    const code = g.safe_error_code;
    const fingerprint = code ? `launches:generation:${code}` : undefined;
    const location = fingerprint ? lookupCodeLocations(fingerprint) : null;
    findings.push({
      id: createHash('sha256')
        .update(`launch-generation:${g.generation_id}:${g.state}:${code ?? 'unknown'}`)
        .digest('hex'),
      kind:
        !['cancel_requested', 'canceled_with_cleanup_pending'].includes(g.state) &&
        code &&
        code !== 'UNKNOWN'
          ? 'fact'
          : 'insufficient',
      severity: 'medium',
      rule: 'launch_generation_state',
      title: `Launch generation attempt ${g.attempt_no} is ${g.state}; last proven stage: ${g.stage}${code ? `; code: ${code}` : ''}.`,
      evidence: [`launch-generation:${g.generation_id}`],
      ...(fingerprint ? { fingerprint } : {}),
      code_locations: fingerprint && location ? [{ ...location }] : [],
      next_step:
        'Inspect the generation and its child operations; reconcile durable receipts before retrying or cleaning resources.'
    });
  }
  for (const diagnostic of diagnoseAccountEvents(
    rows.map(row => ({
      event_id: row.event_id ?? `row-${row.row_id}`,
      event_name: row.event_name,
      flow_id: row.flow_id,
      properties: { ...row.props, ...(row.attempt_id ? { attempt_id: row.attempt_id } : {}) }
    }))
  )) {
    if (diagnostic.state === 'visible') continue;
    const fingerprint = `accounts:workspace:${diagnostic.code}`;
    const location = lookupCodeLocations(fingerprint);
    findings.push({
      id: createHash('sha256')
        .update(
          `accounts:${diagnostic.flow_id}:${diagnostic.action}:${diagnostic.operation ?? ''}:${diagnostic.attempt_id ?? ''}:${diagnostic.state}`
        )
        .digest('hex'),
      kind: diagnostic.kind,
      severity: ['failed', 'partial'].includes(diagnostic.state) ? 'medium' : 'low',
      rule: 'account_workspace_evidence',
      title: `Accounts ${diagnostic.action}: ${diagnostic.state}; code: ${diagnostic.code}.`,
      evidence: diagnostic.evidence,
      fingerprint,
      code_locations: location ? [location] : [],
      next_step:
        'Inspect the diagnostic flow. Reconcile the canonical response before retrying; missing visibility is unknown.'
    });
  }
  const native_app_updates = diagnoseNativeUpdates(
    journal
      .filter(record => record.category === 'update' && record.code === 'native_update_stage')
      .map(record => ({ props: record.props, recorded_at: record.recorded_at })),
    Boolean(schema.tables.agent_journal_records)
  );
  for (const attempt of native_app_updates.attempts) {
    if (attempt.ui_success) continue;
    const fingerprint = `update:native:${attempt.error_code ?? 'APP_UPDATE_UI_UNCONFIRMED'}`;
    const location = lookupCodeLocations(fingerprint);
    findings.push({
      id: createHash('sha256')
        .update(`native-update:${attempt.installation_id}:${attempt.attempt_id}`)
        .digest('hex'),
      kind: ['failed', 'unknown'].includes(attempt.outcome) ? 'fact' : 'insufficient',
      severity: 'medium',
      rule: 'native_app_update_receipt',
      title: `Soty update: ${attempt.outcome}; last proven stage: ${attempt.last_proven_stage ?? 'unknown'}.`,
      evidence: [`attempt:${attempt.attempt_id}`],
      fingerprint,
      code_locations: location ? [location] : [],
      next_step:
        'Read updates and inspect for this attempt. Reconcile native receipts before retrying; missing browser delivery is not installation failure.'
    });
  }
  const catalog_video_replacements = await getCatalogVideoReplacementEvidence(
    scope.userId ?? scope.id ?? '',
    period.as_of
  );
  const subject: InvestigateSubject = {
    kind: scope.kind,
    id: scope.id,
    user_id: scope.userId,
    installation_ids: installations,
    agent_instance_ids: journalInstances
  };
  return {
    subject,
    global_images,
    catalog_images,
    catalog_video_r2,
    recovery_retirement,
    translation_retirement,
    membership_access,
    commercial_access,
    recovery,
    workspace,
    launches,
    catalog_generations,
    ...(catalog_publications ? { catalog_publications } : {}),
    material_sharing,
    catalog_claims,
    catalog_stops,
    catalog_video_replacements,
    environment,
    sessions: sessionsOf(rows, sessionLimit),
    operations,
    link,
    errors,
    journal_around_failures: journalAroundFailures,
    sync,
    native_app_updates,
    hevc_compatibility: diagnoseHevcJournal(journal, Boolean(schema.tables.agent_journal_records)),
    coverage: { events: rows.length, journal_records: journal.length, blind_spots: blindSpots },
    findings,
    schema: schemaSummary(schema)
  };
}
