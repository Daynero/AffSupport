import { query } from './db.js';

/**
 * Vady («Вади», phase 1): what the detector in the database has found — read through the
 * SELECT-only projections `public.analytics_vady_*` (20261231920000). A finding is a class and a
 * cause, with the subjects (catalogs, rounds, spaces) it holds now; the detector's last pass is
 * reported next to them, because a list of findings from a detector that has stopped proves
 * nothing. Before the projections exist the answer is `unsupported`, never an empty list.
 *
 * Read-only: taking a finding or closing it goes through the edge function (`npm run vady`,
 * phase 3), not through this command.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
export const VADY_STATUSES = [
  'new',
  'approved',
  'later',
  'in_progress',
  'fixed',
  'ignored'
] as const;
export type VadyStatus = (typeof VADY_STATUSES)[number];

const LIMIT = 100;
const SUBJECTS_LISTED = 30;
const SUBJECTS_DETAILED = 500;
const EVENTS_DETAILED = 50;
/** The detector runs every ten minutes; the heartbeat calls it silent after thirty (three missed passes). */
const SILENT_AFTER_MS = 30 * 60_000;

export interface VadyOptions {
  /** Only what the owner told agents to fix. */
  approved?: boolean;
  status?: string;
  id?: string;
}

export interface VadySubject {
  subject_key: string;
  team_id: string | null;
  open: boolean;
  first_seen_at: string;
  last_seen_at: string;
  cleared_at: string | null;
  since: string | null;
  evidence: unknown;
  heal_attempts: number;
  last_heal_at: string | null;
}

export interface VadyEvent {
  at: string;
  kind: string;
  detail: unknown;
}

export interface VadyFinding {
  id: string;
  class: string;
  area: string;
  title: string;
  severity: number;
  cause_key: string;
  status: VadyStatus | 'unknown';
  /** False once the detector no longer sees it (`cleared_at`). */
  open: boolean;
  first_seen_at: string;
  last_seen_at: string;
  cleared_at: string | null;
  occurrences: number;
  open_subjects: number;
  teams: number;
  peak_subjects: number;
  reopened_count: number;
  reopened_at: string | null;
  /** Why the owner is still to be told: new | growth | regression | later_expired; null if not. */
  notify_reason: string | null;
  notified_at: string | null;
  later_until: string | null;
  status_by: string | null;
  status_at: string | null;
  fix_sha: string | null;
  fix_note: string | null;
  auto_heal: boolean;
  owner_line: string | null;
  /** The written report; `stale` when the evidence changed after it was written. Null before phase 2 writes one. */
  report: {
    model: string | null;
    at: string | null;
    stale: boolean;
    md: string | null;
    json: unknown;
  } | null;
  evidence: unknown;
  subjects: VadySubject[];
  subjects_truncated: boolean;
  /** Only with `--id`: the journal of this finding, newest first. */
  events?: VadyEvent[];
}

export interface VadyData {
  status: 'ok' | 'unsupported';
  filter: { status: string | null; id: string | null };
  detector: {
    last_run_at: string | null;
    minutes_since_last_run: number | null;
    silent: boolean;
    last_duration_ms: number | null;
    checks_ok: number | null;
    checks_failed: unknown[];
  } | null;
  findings: VadyFinding[];
  blind_spots: string[];
}

const BLIND_SPOTS = [
  'A finding exists only for a class that has a check: background work no class watches yet fails unseen (see public.analytics_vady_classes).',
  'The detector sees the database, not the screen: that a user saw the failure, or the fix, is not observable here.',
  'A check reports what is wrong now; a subject that was wrong and mended itself between two passes (ten minutes) leaves no trace.'
];

const time = (value: unknown): string | null => {
  if (value === null || value === undefined) return null;
  const parsed = Date.parse(value instanceof Date ? value.toISOString() : String(value));
  if (!Number.isFinite(parsed)) throw new Error('vady: malformed time in projection');
  return new Date(parsed).toISOString();
};
const count = (value: unknown): number => {
  const parsed = typeof value === 'string' ? Number(value) : value;
  if (typeof parsed !== 'number' || !Number.isSafeInteger(parsed) || parsed < 0)
    throw new Error('vady: malformed count in projection');
  return parsed;
};
const text = (value: unknown): string | null =>
  value === null || value === undefined ? null : String(value);
const json = (value: unknown): unknown =>
  typeof value === 'string' ? (JSON.parse(value) as unknown) : (value ?? null);

async function hasProjection(): Promise<boolean> {
  const rows = await query<{ present: boolean }>(
    `select exists (select 1 from information_schema.tables
      where table_schema = 'public' and table_name = 'analytics_vady_findings') as present`,
    []
  );
  return rows[0]?.present === true;
}

function subject(raw: Record<string, unknown>): VadySubject {
  return {
    subject_key: String(raw.subject_key),
    team_id: text(raw.team_id),
    open: raw.cleared_at === null || raw.cleared_at === undefined,
    first_seen_at: time(raw.first_seen_at) ?? '',
    last_seen_at: time(raw.last_seen_at) ?? '',
    cleared_at: time(raw.cleared_at),
    since: time(raw.since),
    evidence: json(raw.evidence),
    heal_attempts: count(raw.heal_attempts ?? 0),
    last_heal_at: time(raw.last_heal_at)
  };
}

function finding(
  raw: Record<string, unknown>
): Omit<VadyFinding, 'subjects' | 'subjects_truncated'> {
  const id = String(raw.id ?? '');
  if (!UUID.test(id)) throw new Error('vady: malformed finding id in projection');
  const status = String(raw.status);
  const written = raw.report_at !== null && raw.report_at !== undefined;
  return {
    id,
    class: String(raw.class),
    area: String(raw.area),
    title: String(raw.title_uk),
    severity: count(raw.severity),
    cause_key: String(raw.cause_key),
    status: (VADY_STATUSES as readonly string[]).includes(status)
      ? (status as VadyStatus)
      : 'unknown',
    open: raw.cleared_at === null || raw.cleared_at === undefined,
    first_seen_at: time(raw.first_seen_at) ?? '',
    last_seen_at: time(raw.last_seen_at) ?? '',
    cleared_at: time(raw.cleared_at),
    occurrences: count(raw.occurrences),
    open_subjects: count(raw.open_subjects),
    teams: count(raw.teams),
    peak_subjects: count(raw.peak_subjects),
    reopened_count: count(raw.reopened_count),
    reopened_at: time(raw.reopened_at),
    notify_reason: text(raw.notify_reason),
    notified_at: time(raw.notified_at),
    later_until: time(raw.later_until),
    status_by: text(raw.status_by),
    status_at: time(raw.status_at),
    fix_sha: text(raw.fix_sha),
    fix_note: text(raw.fix_note),
    auto_heal: raw.auto_heal === true,
    owner_line: text(raw.owner_line),
    report: written
      ? {
          model: text(raw.report_model),
          at: time(raw.report_at),
          stale: text(raw.report_hash) !== text(raw.evidence_hash),
          md: text(raw.report_md),
          json: json(raw.report_json)
        }
      : null,
    evidence: json(raw.evidence)
  };
}

export async function getVady(
  options: VadyOptions = {},
  asOf: string = new Date().toISOString()
): Promise<VadyData> {
  if (options.id !== undefined && !UUID.test(options.id))
    throw new Error('vady: --id needs a finding id (uuid)');
  const status = options.approved ? 'approved' : (options.status ?? null);
  if (status !== null && !(VADY_STATUSES as readonly string[]).includes(status))
    throw new Error(`vady: --status must be one of ${VADY_STATUSES.join(', ')}`);
  if (options.approved && options.status !== undefined && options.status !== 'approved')
    throw new Error('vady: --approved and --status name different statuses');
  const id = options.id?.toLowerCase() ?? null;
  const filter = { status, id };

  if (!(await hasProjection()))
    return {
      status: 'unsupported',
      filter,
      detector: null,
      findings: [],
      blind_spots: [
        'The Vady projections (analytics_vady_findings, 20261231920000) are not in this database: whether anything is wrong cannot be said, not even «nothing found».',
        ...BLIND_SPOTS
      ]
    };

  // With no filter: what is wrong now, and what agents were told to fix even if it has since
  // cleared — a cleared finding in `approved` or `in_progress` still waits for its `fixed`.
  const rows = await query<Record<string, unknown>>(
    `select f.* from public.analytics_vady_findings f
      where ($1::uuid is null or f.id = $1::uuid)
        and ($2::text is null or f.status = $2::text)
        and ($1::uuid is not null or $2::text is not null
          or (f.status <> 'ignored' and (f.cleared_at is null or f.status in ('approved', 'in_progress'))))
      order by (f.cleared_at is null) desc, f.severity desc, f.last_seen_at desc, f.id
      limit ${LIMIT + 1}`,
    [id, status]
  );
  const listed = rows.slice(0, LIMIT).map(finding);
  const perFinding = id ? SUBJECTS_DETAILED : SUBJECTS_LISTED;
  const subjectRows = listed.length
    ? await query<Record<string, unknown>>(
        `select q.* from (
           select s.*, row_number() over (
             partition by s.finding_id order by (s.cleared_at is null) desc, s.subject_key) as place
           from public.analytics_vady_finding_subjects s
           where s.finding_id = any($1::uuid[]) and ($2::boolean or s.cleared_at is null)) q
         where q.place <= $3
         order by q.finding_id, q.place`,
        [listed.map(row => row.id), id !== null, perFinding + 1]
      )
    : [];
  const eventRows = id
    ? await query<Record<string, unknown>>(
        `select e.at, e.kind, e.detail from public.analytics_vady_events e
          where e.finding_id = $1::uuid order by e.id desc limit ${EVENTS_DETAILED}`,
        [id]
      )
    : [];
  const lastRun = await query<Record<string, unknown>>(
    `select r.at, r.duration_ms, r.checks_ok, r.checks_failed
       from public.analytics_vady_runs r order by r.at desc limit 1`,
    []
  );

  const findings: VadyFinding[] = listed.map(row => {
    const own = subjectRows.filter(raw => String(raw.finding_id) === row.id);
    return {
      ...row,
      subjects: own.slice(0, perFinding).map(subject),
      subjects_truncated: own.length > perFinding,
      ...(id
        ? {
            events: eventRows.map(raw => ({
              at: time(raw.at) ?? '',
              kind: String(raw.kind),
              detail: json(raw.detail)
            }))
          }
        : {})
    };
  });

  const run = lastRun[0];
  const lastRunAt = run ? time(run.at) : null;
  const sinceLastRun = lastRunAt === null ? null : Date.parse(asOf) - Date.parse(lastRunAt);
  const failed = run ? json(run.checks_failed) : [];
  const silent = sinceLastRun === null || sinceLastRun > SILENT_AFTER_MS;
  return {
    status: 'ok',
    filter,
    detector: {
      last_run_at: lastRunAt,
      minutes_since_last_run:
        sinceLastRun === null ? null : Math.max(0, Math.floor(sinceLastRun / 60_000)),
      silent,
      last_duration_ms: run ? count(run.duration_ms) : null,
      checks_ok: run ? count(run.checks_ok) : null,
      checks_failed: Array.isArray(failed) ? failed : []
    },
    findings,
    blind_spots: [
      ...(silent
        ? [
            lastRunAt === null
              ? 'The detector has not recorded a pass yet: an empty list is not «nothing wrong».'
              : 'The detector has been silent for more than 30 minutes: the list is as of its last pass, not now.'
          ]
        : []),
      ...(rows.length > LIMIT
        ? [`Truncated at ${LIMIT} findings; narrow with --status or --id.`]
        : []),
      ...BLIND_SPOTS
    ]
  };
}

const short = (iso: string | null): string =>
  iso ? iso.slice(0, 16).replace('T', ' ') + ' UTC' : '—';

/** The agent-facing text: the written report when there is one, the raw facts until then. */
export function formatVady(data: VadyData): string {
  if (data.status === 'unsupported') return `Вади: недоступно.\n${data.blind_spots[0]}`;
  const lines: string[] = [];
  const detector = data.detector;
  lines.push(
    detector?.last_run_at
      ? `Детектор: останній прогін ${short(detector.last_run_at)} (${detector.minutes_since_last_run} хв тому), перевірок ок ${detector.checks_ok}, впало ${detector.checks_failed.length}${detector.silent ? ' — МОВЧИТЬ' : ''}`
      : 'Детектор: жодного прогону ще не записано'
  );
  if (!data.findings.length) lines.push('Знахідок за цим фільтром немає.');
  for (const row of data.findings) {
    lines.push('');
    lines.push(
      `# ${row.class} · ${row.id} · ${row.status}${row.open ? '' : ' · зникла'} · severity ${row.severity}`
    );
    lines.push(`Що: ${row.title} (причина ${row.cause_key})`);
    lines.push(
      `Скільки: ${row.open_subjects} зараз, просторів ${row.teams}. Пік ${row.peak_subjects}. Перший раз ${short(row.first_seen_at)}, востаннє ${short(row.last_seen_at)}.`
    );
    const marks = [
      row.status_by ? `${row.status_by}, ${short(row.status_at)}` : null,
      row.reopened_count ? `поверталась ×${row.reopened_count}` : null,
      row.fix_sha ? `фікс ${row.fix_sha}` : null,
      row.later_until ? `пізніше до ${short(row.later_until)}` : null,
      row.notify_reason ? `власнику ще не сказано: ${row.notify_reason}` : null
    ].filter(Boolean);
    if (marks.length) lines.push(`Статус: ${marks.join(' · ')}`);
    if (row.subjects.length)
      lines.push(
        `Id для перевірки: ${row.subjects
          .slice(0, 10)
          .map(item => item.subject_key)
          .join(', ')}${row.subjects.length > 10 || row.subjects_truncated ? ', …' : ''}`
      );
    if (row.report?.md) {
      if (row.report.stale) lines.push('(звіт написано до останніх змін)');
      lines.push(row.report.md);
    } else lines.push('Звіт ще не написано: дивіться evidence у --json.');
  }
  return lines.join('\n');
}
