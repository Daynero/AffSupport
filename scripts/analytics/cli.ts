import { getGlobalImageStatus, getGlobalImageEvidence } from './global-images.js';
import { getNativeUpdateEvidence } from './native-app-updates.js';
import { lookupCodeLocations } from './code-map.js';
import { readStartupEvidence } from '../../apps/agent/src/server/startup-evidence.js';
import { getCatalogTextScheduleDiagnosis } from './catalog-texts.js';
import { getCatalogImageDiagnosis, getCatalogImageUserDiagnosis } from './catalog-images.js';
import { getCatalogVideoR2Diagnosis } from './catalog-video-r2.js';
import { getSpaceRemovals } from './space-removals.js';
import { getTaskCleanupSearch } from './task-cleanup.js';
import { getSupportBot } from './support-bot.js';
import { getSpaceStorageDiagnosis } from './space-storage.js';
import { getTailVideos, formatTailVideos } from './tail-videos.js';
import { getBilling, formatBilling } from './billing.js';
import { getAcquisition, formatAcquisition } from './acquisition.js';
import { getMaterialActions, formatMaterialActions } from './material-actions.js';
import { getCreativeRankDiagnosis } from './creative-ranks.js';
import { getAiUsage } from './ai-usage.js';
import { getAgentAccessSummary, getAgentAccessTrail } from './agent-access.js';
import { getAssistantCommand, getAssistantSummary } from './assistant.js';
import { formatVady, getVady } from './vady.js';
/**
 * Soty analytics CLI — argument parsing and command dispatch, kept apart from
 * the process entry (`index.ts`) so tests can run a command end to end against
 * an in-process Postgres and read the exact envelope the agent will see.
 *
 * Database access is read-only. Files are written only when explicitly requested:
 * the `audit --write` artifact under `specs/031-platform-autoanalytics/analysis/`
 * or a local `catalog-trends --html` report at the chosen output path.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
  getDatabaseHealth,
  getDatabasePerformance,
  getDatabaseRetention,
  getDatabaseTables
} from './database-health.js';
import { getCatalogUpdateDiagnosis, getTeamCatalogUpdateDiagnosis } from './catalog-updates.js';
import { getCatalogScheduleTrends } from './catalog-schedule-trends.js';
import { renderCatalogScheduleReport } from './catalog-schedule-report.js';
import {
  formatAudit,
  formatCompressor,
  formatConnection,
  formatNavigation,
  formatEvents,
  formatFunnel,
  formatCohorts,
  formatErrors,
  formatFeatures,
  formatFriction,
  formatInspect,
  formatInvestigate,
  formatJournal,
  formatJourney,
  formatRetention,
  formatStages,
  formatOverview,
  formatTools,
  formatTopUsers,
  formatSyncJobs,
  formatTeamWorkspace,
  formatUserDetail,
  formatUsers
} from './format.js';
import { SubjectNotFoundError, getInvestigation, getJournal } from './investigate.js';
import { asOfDate, resolvePeriod } from './periods.js';
import {
  getAudit,
  getCompressor,
  getConnection,
  getDeliveryLag,
  getEvents,
  getFunnel,
  getCohorts,
  getErrors,
  getFeatures,
  getThemeUsage,
  getNavigation,
  getFriction,
  getInspect,
  getJourney,
  getOnboarding,
  getRetention,
  getRun,
  getSyncJobs,
  getUpdates,
  diagnoseFingerprint,
  featureUnsupportedSignals,
  getOverview,
  getTools,
  getTopUsers,
  getTeamWorkspace,
  getUserDetail,
  getUsers
} from './queries.js';
import {
  NO_AGENT_CONTEXT_NOTE,
  investigatePrivacyFailure,
  syncOutputIsPrivate,
  teamWorkspaceOutputIsPrivate,
  type AuditArtifact,
  type CohortsData,
  type ResolvedPeriod
} from './types.js';

export interface ParsedArgs {
  image?: string;
  atLeast?: string;
  sort?: 'id' | 'uses';
  cleanup?: boolean;
  command: string;
  positional: string[];
  period?: string;
  days?: number;
  asOf?: string;
  by?: string;
  limit?: number;
  cursor?: string;
  cohortBy?: string;
  json: boolean;
  write: boolean;
  help: boolean;
  management?: boolean;
  html?: string;
  /** vady: only findings the owner told agents to fix. */
  approved?: boolean;
  /** vady: one status. */
  status?: string;
  /** vady: one finding. */
  id?: string;
}

export const HELP = `Soty analytics CLI (read-only)

Usage: npm run analytics -- <command> [options]

Commands:
  startup <file>      Read bounded local native startup evidence (no database)
  overview            High-level product metrics
  compressor          Compressor funnel + size/ratio metrics
  users               User totals + recently active
  top-users           Ranking (--by activity|compressions)
  user <email>        Full detail for one user (all-time)
  tools               Per-tool usage
  events              Event-name breakdown
  funnel              Compressor conversion funnel
  onboarding          First-run and pairing funnel
  updates             Update discovery and completion funnel
  errors              Error clusters by stage/build/fingerprint
  friction            Sessions where users became stuck
  features            Feature discovery and use
  themes              Users by latest observed light/dark theme
  navigation          Route-change smoothness: motion, skeletons, layout shift, stalls (058)
  journey <email>     Ordered diagnostic timeline for one user (--period, default 30d)
  run <uuid>          Timeline for one operation
  inspect <id>        One attempt across every tool: stages, terminal, lag (flow/run/attempt id)
  diagnose <id>       Events matching an error fingerprint
  cohorts             Compare versions/platforms/builds
  retention           Return activity after registration
  team-workspace      SC-001/SC-005 cohorts + four independent SC-009 weeks
  sync <team-id|owner-email>  Catalog sync jobs of one space: state, waits, errors
  catalog-texts <team-id|run-id>     Weekly text replacement settings, runs and failures
  global-images [--image UUID] [--at-least N] [--sort id|uses] [--cleanup]  Global image status
  catalog-images <team-id|import-id>  Image publication stages, random/matched outcomes and blind spots
  catalog-video-r2 <team-id|catalog-id|copy-id>  Catalog video copies to R2: stages, proof limits, reasons, cleanup
  support-bot              Telegram support bot: on or off, money, days, who waits, what did not arrive
  space-removals [team-id] Deleted spaces: the seven days, the erasing of their rows, what refuses to go
  task-cleanup             Files that tasks let go of: who waits, the last pass of the search, what stops it
  space-storage [team-id]  R2 spaces (057): ledger, purge delay, reconciliation, orphans, derivative queue
  tail-videos         Re-stitch tail videos (086): the shared pool and what tails were made from
  billing [invoice-id]  Payments (099): invoices by state, what waits for a person, one invoice's journal
  acquisition         Where accounts came from (code, ref, src, direct) and how many hold a plan now (093)
  actions             Which actions over files and folders were chosen, from which surface (090)
  creative-rank <material-id|launch-id|catalog-id|team-id>  Why a creative has its launch count and league (059)
  ai-usage            What calling Claude costs, and how transcript translation goes (063)
  agent-access [email|access-id|call-id]  A person's own agent through an access key (soty-mcp): one trail, or keys, tools, refusals and clients for the period
  assistant [command-id]  Launch assistant (064): one command's trail, or commands, refusals and credits for the period
  vady [--approved] [--status s] [--id uuid]  Vady: what the failure detector found, its subjects and its last pass
  catalog <catalog-id|attempt-id>  Catalog update history and delivery proof
  catalog team <team-id>  Recent catalog attempts and video preparation in one space
  catalog-trends [user] Schedule popularity, transitions and user timelines (--html report.html)
  connection          Browser ↔ Agent link: losses, recovery time, reasons, coverage
  database-health     Database sizes, churn and grant expiry (read-only)
  database-performance Bounded SQL timings, waits and cron durations (read-only management API)
  database-tables     Exact counts and index inventory via read-only management API
  database-retention  Lightweight checks of cleanup jobs and retained tenant key
  audit               Coverage registry vs observed events: blind spots, orphans, losses
  investigate <email|installation_id|run_id|flow_id|attempt_id>
                      One user's problem in one call: environment, sessions, failed runs,
                      link, errors, agent journal around failures, sync, blind spots and
                      ranked findings with code locations (--period, default 30d)
  journal <email|installation_id|agent_instance_id>
                      The agent's journal records in the database, oldest first (default 30d)

Options:
  --period <t>   today | 7d | 30d | 90d | all  (default 7d)
  --days <n>     rolling N-day window (overrides --period)
  --as-of <iso>  fix the window's end to this instant (repeatable analysis)
  --by <field>   top-users: activity | compressions (default compressions)
  --limit <n>    row limit (default 10)
  --cohort-by <v> local-app-version | platform | web-build | agent-architecture
  --write        audit: save specs/031-platform-autoanalytics/analysis/<date>.json
  --management   database-health only: privileged aggregates via read-only Supabase API
  --html <path> catalog-trends: write an offline visual HTML report
  --approved     vady: only findings the owner told agents to fix
  --status <s>   vady: new | approved | later | in_progress | fixed | ignored
  --id <uuid>    vady: one finding with all its subjects and its journal
  --json         machine-readable JSON only
  -h, --help     this help

Examples:
  npm run analytics -- overview --period all
  npm run analytics -- compressor --days 7 --json
  npm run analytics -- top-users --by compressions --period 30d
  npm run analytics -- audit --period 30d --as-of 2026-10-10T00:00:00Z --json --write
  npm run analytics -- inspect 1b1e6d8c-0c2d-4f0e-8c6e-2a6a1a2b3c4d --json
  npm run analytics -- investigate user@example.com --json
  npm run analytics -- journal user@example.com --period 7d --json`;

export function parseArgs(argv: string[]): ParsedArgs {
  const parsed: ParsedArgs = {
    command: '',
    positional: [],
    json: false,
    write: false,
    help: false
  };
  const rest = [...argv];
  while (rest.length) {
    const token = rest.shift() as string;
    switch (token) {
      case '--image':
        parsed.image = rest.shift();
        break;
      case '--at-least':
        parsed.atLeast = rest.shift();
        break;
      case '--sort':
        parsed.sort = rest.shift() as 'id' | 'uses';
        break;
      case '--cleanup':
        parsed.cleanup = true;
        break;
      case '--html':
        parsed.html = rest.shift();
        if (!parsed.html || parsed.html.startsWith('--'))
          throw new Error('--html needs an output file path');
        break;
      case '--approved':
        parsed.approved = true;
        break;
      case '--status':
        parsed.status = rest.shift();
        if (!parsed.status || parsed.status.startsWith('--'))
          throw new Error('--status needs a status');
        break;
      case '--id':
        parsed.id = rest.shift();
        if (!parsed.id || parsed.id.startsWith('--')) throw new Error('--id needs a finding id');
        break;
      case '--json':
        parsed.json = true;
        break;
      case '--management':
        parsed.management = true;
        break;
      case '--write':
        parsed.write = true;
        break;
      case '-h':
      case '--help':
        parsed.help = true;
        break;
      case '--period':
        parsed.period = rest.shift();
        break;
      case '--days':
        parsed.days = Number(rest.shift());
        break;
      case '--as-of':
        parsed.asOf = rest.shift();
        if (parsed.asOf === undefined) throw new Error('--as-of needs an ISO-8601 instant');
        break;
      case '--by':
        parsed.by = rest.shift();
        break;
      case '--cursor':
        parsed.cursor = rest.shift();
        if (!parsed.cursor) throw new Error('--cursor needs an evidence cursor');
        break;
      case '--limit':
        parsed.limit = Number(rest.shift());
        break;
      case '--cohort-by':
        parsed.cohortBy = rest.shift();
        break;
      default:
        if (token.startsWith('--')) throw new Error(`Unknown option: ${token}`);
        if (!parsed.command) parsed.command = token;
        else parsed.positional.push(token);
    }
  }
  return parsed;
}

/** A command that could not run; `hint` is extra human text (the help, for instance). */
export class CommandError extends Error {
  constructor(
    message: string,
    readonly hint?: string
  ) {
    super(message);
  }
}

export interface CommandResult<T = unknown> {
  period: ResolvedPeriod;
  data: T;
  human: string;
  /** Files the command wrote (only `audit --write`). */
  written: string[];
}

export interface ExecuteOptions {
  /** Where `audit --write` saves its artifact. Defaults to the spec's analysis folder. */
  analysisDir?: string;
}

export const DEFAULT_ANALYSIS_DIR = 'specs/031-platform-autoanalytics/analysis';

function requireArg(args: ParsedArgs, index: number, usage: string): string {
  const value = args.positional[index];
  if (!value) throw new CommandError(`Missing argument. Usage: ${usage}`);
  return value;
}

/** A subject that resolves to nothing is a command error, not a crash. */
async function subjectCommand<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof SubjectNotFoundError) throw new CommandError(error.message);
    throw error;
  }
}

export async function executeCommand(
  args: ParsedArgs,
  options: ExecuteOptions = {}
): Promise<CommandResult> {
  const command = args.command;
  if (
    args.asOf !== undefined &&
    ['database-performance', 'database-health', 'database-tables', 'database-retention'].includes(
      command
    )
  )
    throw new CommandError(
      '--as-of is unavailable for current database snapshots; historical database state is not recorded by these commands.'
    );
  if (args.asOf !== undefined && command === 'vady')
    throw new CommandError(
      "--as-of is unavailable for vady: findings are the detector's current state, and their history is the journal under --id."
    );
  if (
    args.cursor &&
    command !== 'catalog-images' &&
    command !== 'catalog-video-r2' &&
    command !== 'global-images'
  )
    throw new CommandError('--cursor is supported only by catalog-images and catalog-video-r2.');
  if (args.html && command !== 'catalog-trends')
    throw new CommandError('--html is supported only by catalog-trends.');
  if ((args.approved || args.status !== undefined || args.id !== undefined) && command !== 'vady')
    throw new CommandError('--approved, --status and --id are supported only by vady.');
  const period = resolvePeriod(args.period, args.days, args.asOf);
  const lag = () => getDeliveryLag(period);
  const done = <T>(data: T, human: string, written: string[] = []): CommandResult<T> => ({
    period,
    data,
    human,
    written
  });

  switch (command) {
    case 'startup': {
      const file = requireArg(args, 0, 'startup <local-native-startup.json>');
      const observed = await readStartupEvidence(resolve(file), {
        start: period.start,
        end: period.end
      });
      const last = observed.records.at(-1);
      const data = {
        ...observed,
        findings: [
          {
            kind: last && last.code !== 'STARTUP_BEGIN' ? 'fact' : 'insufficient',
            title: last
              ? `Launcher recorded ${last.code}`
              : 'No local startup evidence in this window',
            code_locations: last ? [lookupCodeLocations(`native:macos:${last.code}`)] : []
          }
        ]
      };
      return done(data, JSON.stringify(data, null, 2));
    }
    case 'database-performance': {
      const data = await getDatabasePerformance();
      return done(data, JSON.stringify(data, null, 2));
    }
    case 'database-retention': {
      const data = await getDatabaseRetention();
      return done(data, JSON.stringify(data, null, 2));
    }
    case 'database-tables': {
      const data = await getDatabaseTables();
      return done(data, JSON.stringify(data, null, 2));
    }
    case 'database-health': {
      const data = await getDatabaseHealth(args.management);
      return done(data, JSON.stringify(data, null, 2));
    }
    case 'overview': {
      const [data, delivery_lag_ms] = await Promise.all([getOverview(period), lag()]);
      const full = { ...data, delivery_lag_ms };
      return done(full, formatOverview(full, period));
    }
    case 'compressor': {
      const [data, delivery_lag_ms] = await Promise.all([getCompressor(period), lag()]);
      const full = { ...data, delivery_lag_ms };
      return done(full, formatCompressor(full, period));
    }
    case 'users': {
      const data = await getUsers(period, args.limit ?? 10);
      return done(data, formatUsers(data, period));
    }
    case 'top-users': {
      const by = args.by === 'activity' ? 'activity' : 'compressions';
      const data = await getTopUsers(period, by, args.limit ?? 10);
      return done(data, formatTopUsers(data, period));
    }
    case 'user': {
      const email = requireArg(args, 0, 'user <email>');
      const data = await getUserDetail(email, args.limit ?? 20);
      if (!data) throw new CommandError(`No user found for "${email}".`);
      return done(data, formatUserDetail(data));
    }
    case 'tools': {
      const [tools, delivery_lag_ms] = await Promise.all([getTools(period), lag()]);
      const full = { tools, delivery_lag_ms };
      return done(full, formatTools(full, period));
    }
    case 'events': {
      const [events, delivery_lag_ms] = await Promise.all([getEvents(period), lag()]);
      const full = { events, delivery_lag_ms };
      return done(full, formatEvents(full, period));
    }
    case 'funnel': {
      const [stages, delivery_lag_ms] = await Promise.all([getFunnel(period), lag()]);
      const full = { stages, delivery_lag_ms };
      return done(full, formatFunnel(full, period));
    }
    case 'onboarding': {
      const [stages, delivery_lag_ms] = await Promise.all([getOnboarding(period), lag()]);
      const full = { stages, delivery_lag_ms };
      return done(full, formatStages('Onboarding', full, period));
    }
    case 'updates': {
      const [stages, native_app_updates, delivery_lag_ms] = await Promise.all([
        getUpdates(period),
        getNativeUpdateEvidence(period),
        lag()
      ]);
      const full = { stages, native_app_updates, delivery_lag_ms };
      return done(full, formatStages('Updates', full, period));
    }
    case 'errors': {
      const [clusters, delivery_lag_ms] = await Promise.all([
        getErrors(period, args.limit ?? 50),
        lag()
      ]);
      const full = { clusters, delivery_lag_ms };
      return done(full, formatErrors(full, period));
    }
    case 'friction': {
      const [signals, delivery_lag_ms] = await Promise.all([getFriction(period), lag()]);
      const full = { signals, delivery_lag_ms };
      return done(full, formatFriction(full, period));
    }
    case 'features': {
      const [features, delivery_lag_ms] = await Promise.all([getFeatures(period), lag()]);
      const full = { features, unsupported: featureUnsupportedSignals(), delivery_lag_ms };
      return done(full, formatFeatures(full, period));
    }
    case 'navigation': {
      const [data, delivery_lag_ms] = await Promise.all([
        getNavigation(period, args.limit ?? 10),
        lag()
      ]);
      const full = { ...data, delivery_lag_ms };
      return done(full, formatNavigation(full, period));
    }
    case 'themes': {
      const [usage, delivery_lag_ms] = await Promise.all([getThemeUsage(period), lag()]);
      const data = { ...usage, delivery_lag_ms };
      return done(
        data,
        `Theme usage · ${period.label}\nDark: ${data.dark}\nLight: ${data.light}\nUsers with a theme signal: ${data.users_with_theme_signal}`
      );
    }
    case 'journey': {
      const email = requireArg(args, 0, 'journey <email>');
      // FR-055: a bounded read by default; `--period all` restores the old behaviour.
      const journeyPeriod = resolvePeriod(args.period ?? '30d', args.days, args.asOf);
      const [events, delivery_lag_ms, catalog_images] = await Promise.all([
        getJourney(email, args.limit ?? 200, journeyPeriod),
        getDeliveryLag(journeyPeriod),
        getCatalogImageUserDiagnosis(email, journeyPeriod, args.limit ?? 100)
      ]);
      const full = { window_basis: 'created_at' as const, events, delivery_lag_ms, catalog_images };
      return {
        period: journeyPeriod,
        data: full,
        human: `${formatJourney(`Journey · ${email}`, events, journeyPeriod, delivery_lag_ms)}\nWindow basis: server receipt time (created_at); events ordered by occurred_at.`,
        written: []
      };
    }
    case 'run': {
      const runId = requireArg(args, 0, 'run <uuid>');
      const data = await getRun(runId, args.limit ?? 500, period.as_of);
      return done(data, formatJourney(`Run · ${runId}`, data));
    }
    case 'inspect': {
      const id = requireArg(args, 0, 'inspect <flow_id | run_id | attempt_id>');
      const data = await getInspect(id, period.as_of, args.limit ?? 500);
      return done(data, formatInspect(data));
    }
    case 'diagnose': {
      const fingerprint = requireArg(args, 0, 'diagnose <fingerprint>');
      const data = await diagnoseFingerprint(fingerprint, args.limit ?? 200, period.as_of);
      return done(data, formatJourney(`Error · ${fingerprint}`, data));
    }
    case 'cohorts': {
      const cohortBy: CohortsData['cohort_by'] =
        args.cohortBy === 'platform' ||
        args.cohortBy === 'web-build' ||
        args.cohortBy === 'agent-architecture'
          ? args.cohortBy
          : 'local-app-version';
      const [cohorts, delivery_lag_ms] = await Promise.all([getCohorts(period, cohortBy), lag()]);
      const full = {
        cohort_by: cohortBy,
        cohorts,
        note:
          cohortBy === 'agent-architecture'
            ? 'Observed native platform:runtime CPU:build; physical host and translation remain unknown. Browser architecture is separate.'
            : NO_AGENT_CONTEXT_NOTE,
        delivery_lag_ms
      };
      return done(full, formatCohorts(full, period));
    }
    case 'retention': {
      const [data, delivery_lag_ms] = await Promise.all([getRetention(period), lag()]);
      const full = { ...data, delivery_lag_ms };
      return done(full, formatRetention(full, period));
    }
    case 'sync': {
      const target = requireArg(args, 0, 'sync <team-id | owner-email>');
      const data = await getSyncJobs(target, args.limit ?? 50, period.end);
      if (!data) throw new CommandError(`No sync jobs found for "${target}".`);
      if (!syncOutputIsPrivate(data)) {
        throw new CommandError('Sync diagnostics failed their privacy guard.');
      }
      return done(data, formatSyncJobs(data, period));
    }
    case 'catalog-trends': {
      if (args.positional.length > 1)
        throw new CommandError('Usage: catalog-trends [user-email|user-id]');
      const data = await subjectCommand(() =>
        getCatalogScheduleTrends(period, { user: args.positional[0], limit: args.limit })
      );
      const written: string[] = [];
      if (args.html) {
        const path = resolve(args.html);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, renderCatalogScheduleReport(data), 'utf8');
        written.push(path);
      }
      return done(
        { ...data, report_path: written[0] ?? null },
        JSON.stringify({ ...data, report_path: written[0] ?? null }, null, 2),
        written
      );
    }
    case 'catalog-texts': {
      const id = requireArg(args, 0, 'catalog-texts <team-id|run-id>');
      const data = await getCatalogTextScheduleDiagnosis(id, period, args.limit);
      return done(data, JSON.stringify(data, null, 2));
    }
    case 'catalog-video-r2': {
      const id = requireArg(args, 0, 'catalog-video-r2 <team-id|catalog-id|copy-id>');
      const data = await getCatalogVideoR2Diagnosis(id, period, {
        limit: args.limit,
        cursor: args.cursor
      });
      return done(data, JSON.stringify(data, null, 2));
    }
    case 'support-bot': {
      const data = await getSupportBot();
      return done(data, JSON.stringify(data, null, 2));
    }
    case 'space-removals': {
      const data = await getSpaceRemovals(args.positional[0] ?? null);
      return done(data, JSON.stringify(data, null, 2));
    }
    case 'task-cleanup': {
      const data = await getTaskCleanupSearch();
      return done(data, JSON.stringify(data, null, 2));
    }
    case 'space-storage': {
      const data = await getSpaceStorageDiagnosis(args.positional[0] ?? null);
      return done(data, JSON.stringify(data, null, 2));
    }
    case 'actions': {
      const data = await getMaterialActions(period);
      return done(data, formatMaterialActions(data));
    }
    case 'acquisition': {
      const data = await getAcquisition(period);
      return done(data, formatAcquisition(data));
    }
    case 'billing': {
      const data = await getBilling(period, args.positional[0] ?? null);
      return done(data, formatBilling(data));
    }
    case 'tail-videos': {
      const data = await getTailVideos(period);
      return done(data, formatTailVideos(data));
    }
    case 'ai-usage': {
      const data = await getAiUsage(period);
      return done(data, JSON.stringify(data, null, 2));
    }
    case 'agent-access': {
      const subject = args.positional?.[0];
      const data = subject
        ? await getAgentAccessTrail(subject, args.limit)
        : await getAgentAccessSummary(period);
      return done(data, JSON.stringify(data, null, 2));
    }
    case 'assistant': {
      const id = args.positional?.[0];
      const data = id ? await getAssistantCommand(id) : await getAssistantSummary(period);
      return done(data, JSON.stringify(data, null, 2));
    }
    case 'vady': {
      if (args.positional.length)
        throw new CommandError('Usage: vady [--approved] [--status <status>] [--id <uuid>]');
      const data = await getVady(
        { approved: args.approved, status: args.status, id: args.id },
        period.end
      ).catch((error: unknown) => {
        // A flag the command cannot read is the caller's mistake, said as one line.
        if (error instanceof Error && error.message.startsWith('vady: --'))
          throw new CommandError(error.message.slice('vady: '.length));
        throw error;
      });
      return done(data, formatVady(data));
    }
    case 'creative-rank': {
      const id = requireArg(args, 0, 'creative-rank <material-id|launch-id|catalog-id|team-id>');
      const data = await getCreativeRankDiagnosis(id);
      return done(data, JSON.stringify(data, null, 2));
    }
    case 'global-images': {
      const data = await getGlobalImageStatus(period, {
        image: args.image,
        atLeast: args.atLeast,
        sort: args.sort,
        limit: args.limit,
        cursor: args.cursor,
        cleanup: args.cleanup
      });
      return done(data, JSON.stringify(data, null, 2));
    }
    case 'catalog-images': {
      const id = requireArg(args, 0, 'catalog-images <team-id|import-id|entry-id>');
      const data = await getCatalogImageDiagnosis(id, period, {
        limit: args.limit,
        cursor: args.cursor
      });
      const result = { ...data, global_pool: await getGlobalImageEvidence(id, period) };
      return done(result, JSON.stringify(result, null, 2));
    }
    case 'catalog': {
      const id = requireArg(args, 0, 'catalog <catalog-id | attempt-id>');
      if (id === 'team') {
        const teamId = requireArg(args, 1, 'catalog team <team-id>');
        const data = await getTeamCatalogUpdateDiagnosis(teamId, args.limit ?? 10, period);
        const catalog_images = await getCatalogImageDiagnosis(teamId, period, {
          limit: args.limit
        });
        const full = { ...data, catalog_images };
        return done(full, JSON.stringify(full, null, 2));
      }
      const data = await getCatalogUpdateDiagnosis(id, args.limit ?? 10, period);
      if (!data.subject) throw new CommandError(`No catalog update attempts found for "${id}".`);
      const catalog_images = await getCatalogImageDiagnosis(
        data.attempts[0]?.attempt_id ?? id,
        period,
        { limit: args.limit }
      );
      const full = { ...data, catalog_images };
      return done(full, JSON.stringify(full, null, 2));
    }
    case 'connection': {
      const [data, delivery_lag_ms] = await Promise.all([getConnection(period), lag()]);
      const full = { ...data, delivery_lag_ms };
      return done(full, formatConnection(full, period));
    }
    case 'team-workspace': {
      const [data, delivery_lag_ms] = await Promise.all([getTeamWorkspace(period), lag()]);
      if (!teamWorkspaceOutputIsPrivate(data)) {
        throw new CommandError('Team workspace aggregate failed its privacy guard.');
      }
      const full = { ...data, delivery_lag_ms };
      return done(full, formatTeamWorkspace(full, period));
    }
    case 'journal': {
      const subject = requireArg(args, 0, 'journal <email | installation_id | agent_instance_id>');
      const journalPeriod = resolvePeriod(args.period ?? '30d', args.days, args.asOf);
      const data = await subjectCommand(() =>
        getJournal(subject, journalPeriod, args.limit ?? 200)
      );
      const privacyFailure = investigatePrivacyFailure(data);
      if (privacyFailure) {
        throw new CommandError(
          'Journal output failed its privacy guard.',
          `Privacy category: ${privacyFailure}.`
        );
      }
      return {
        period: journalPeriod,
        data,
        human: formatJournal(data, journalPeriod),
        written: []
      };
    }
    case 'investigate': {
      const subject = requireArg(
        args,
        0,
        'investigate <email | installation_id | run_id | flow_id | attempt_id>'
      );
      const investigatePeriod = resolvePeriod(args.period ?? '30d', args.days, args.asOf);
      const data = await subjectCommand(() =>
        getInvestigation(subject, investigatePeriod, args.limit ?? 10)
      );
      const privacyFailure = investigatePrivacyFailure(data);
      if (privacyFailure) {
        throw new CommandError(
          'Investigation output failed its privacy guard.',
          `Privacy category: ${privacyFailure}.`
        );
      }
      return {
        period: investigatePeriod,
        data,
        human: formatInvestigate(data, investigatePeriod),
        written: []
      };
    }
    case 'audit': {
      const data = await getAudit(period);
      const written: string[] = [];
      if (args.write) {
        const artifact: AuditArtifact = {
          ok: true,
          command: 'audit',
          as_of: period.as_of ?? period.end,
          period,
          data
        };
        const dir = resolve(process.cwd(), options.analysisDir ?? DEFAULT_ANALYSIS_DIR);
        mkdirSync(dir, { recursive: true });
        const file = resolve(dir, `${asOfDate(period)}.json`);
        writeFileSync(file, JSON.stringify(artifact, null, 2) + '\n');
        written.push(file);
      }
      return done(data, formatAudit(data, period, written), written);
    }
    default:
      throw new CommandError(`Unknown command "${command || '(none)'}"`, HELP);
  }
}
