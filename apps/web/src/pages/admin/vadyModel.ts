/** Words for «Вади»: statuses, counts, dates and the journal. */
import type { VadyEvent, VadyFinding, VadyStatus } from '../../api/vady';
import type { UiColor } from '../../components/ui/index';
import { catalogCountKey, type Language, type Translate, type TranslationKey } from '../../i18n';
import { pluralRules } from '../../lib/plural-rules';

export type VadyFilter = 'open' | 'all' | VadyStatus;

/** As private.vady_close_quiet: nobody touched it and it has been gone for a day. */
const QUIET_AFTER_MS = 24 * 60 * 60 * 1000;
const closedQuietly = (finding: VadyFinding): boolean =>
  finding.status === 'new' &&
  finding.clearedAt !== null &&
  Date.now() - Date.parse(finding.clearedAt) >= QUIET_AFTER_MS;

/**
 * «Відкриті» is what still asks for something: everything but the fixed, the ignored and what
 * went away by itself.
 */
export function matchesFilter(finding: VadyFinding, filter: VadyFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'open')
    return finding.status !== 'fixed' && finding.status !== 'ignored' && !closedQuietly(finding);
  return finding.status === filter;
}

export const STATUS_KEY: Record<VadyStatus, TranslationKey> = {
  new: 'vadyStatusNew',
  approved: 'vadyStatusApproved',
  later: 'vadyStatusLater',
  in_progress: 'vadyStatusInProgress',
  fixed: 'vadyStatusFixed',
  ignored: 'vadyStatusIgnored'
};

export const STATUS_COLOR: Record<VadyStatus, UiColor> = {
  new: 'warning',
  approved: 'secondary',
  later: 'neutral',
  in_progress: 'info',
  fixed: 'success',
  ignored: 'neutral'
};

export const SEVERITY_KEY: Record<VadyFinding['severity'], TranslationKey> = {
  1: 'vadySeverityInfo',
  2: 'vadySeverityHarm',
  3: 'vadySeverityUrgent'
};

export const localeOf = (language: Language) => (language === 'uk' ? 'uk-UA' : 'en-US');

export function shortDate(iso: string, language: Language): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime())
    ? ''
    : at.toLocaleString(localeOf(language), {
        day: '2-digit',
        month: '2-digit',
        hour: '2-digit',
        minute: '2-digit'
      });
}

export function shortTime(iso: string, language: Language): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime())
    ? ''
    : at.toLocaleTimeString(localeOf(language), { hour: '2-digit', minute: '2-digit' });
}

function plural(
  language: Language,
  count: number,
  keys: readonly [TranslationKey, TranslationKey, TranslationKey]
): TranslationKey {
  const category = pluralRules(language).select(count);
  return keys[category === 'one' ? 0 : category === 'few' ? 1 : 2];
}

/** The checks whose every subject is a catalog; elsewhere a subject is only «a case». */
const CATALOG_CLASSES: ReadonlySet<string> = new Set([
  'catalog.agent_work_waiting',
  'catalog.consecutive_failures',
  'catalog.no_recent_success',
  'catalog.publication_overdue',
  'catalog.r2_reconciliation_stuck',
  'catalog.schedule_not_opened',
  'catalog.schedule_slots_missed',
  'catalog.trashed_but_scheduled',
  'catalog.video_not_refreshed'
]);

/** «9 каталогів · 4 простори». A part that counts nothing is not said. */
export function scaleText(finding: VadyFinding, language: Language, t: Translate): string {
  const parts: string[] = [];
  const subjects = finding.openSubjects;
  if (subjects > 0)
    parts.push(
      t(
        CATALOG_CLASSES.has(finding.findingClass)
          ? catalogCountKey(language, subjects)
          : plural(language, subjects, ['vadyCasesOne', 'vadyCasesFew', 'vadyCasesMany']),
        { count: subjects }
      )
    );
  if (finding.teams > 0)
    parts.push(
      t(plural(language, finding.teams, ['vadySpacesOne', 'vadySpacesFew', 'vadySpacesMany']), {
        count: finding.teams
      })
    );
  return parts.join(' · ');
}

function actorText(actor: unknown, t: Translate): string {
  if (actor === 'owner:tg') return 'Telegram';
  if (actor === 'owner:admin') return t('vadyActorAdmin');
  if (actor === 'detector') return t('vadyActorDetector');
  if (typeof actor === 'string' && actor.startsWith('agent:'))
    return t('vadyActorAgent', { name: actor.slice(6) });
  return '';
}

/** A journal line in words; null for what is only bookkeeping. */
export function eventText(event: VadyEvent, t: Translate): string | null {
  const { detail } = event;
  const sha = (value: unknown) => (typeof value === 'string' ? value.slice(0, 7) : '');
  switch (event.kind) {
    case 'opened':
      return t('vadyEventOpened');
    case 'cleared':
      return t('vadyEventCleared');
    case 'regression':
      return [t('vadyEventRegression'), sha(detail.fix_sha)].filter(Boolean).join(' · ');
    case 'status': {
      const key = STATUS_KEY[detail.to as VadyStatus];
      if (!key) return null;
      return [
        t(key),
        actorText(detail.actor, t),
        sha(detail.sha),
        typeof detail.note === 'string' ? detail.note : ''
      ]
        .filter(Boolean)
        .join(' · ');
    }
    case 'heal':
      return t(detail.acted === false ? 'vadyEventHealFailed' : 'vadyEventHeal');
    case 'notified':
      return t('vadyEventNotified');
    case 'report':
      return t('vadyEventReport');
    case 'report_attempt':
      return detail.outcome === 'completed' ? null : t('vadyEventReportFailed');
    default:
      return null;
  }
}
