import type { MouseEvent } from 'react';
import { CalendarClock, RefreshCw, TriangleAlert } from 'lucide-react';
import { catalogCountKey, useI18n } from '../../i18n';
import type { CatalogUpdaterState } from '../../api/team';
import { noteManagerHeaderPress } from './managerEntry';
import { useRemaining } from './useRemaining';
import { WorkspaceChip } from '../workspace/WorkspaceChip';
import { teamErrorMessageFor } from '../errors';
import { preloadCatalogUpdater } from './LazyCatalogUpdaterDialog';
import { Tooltip } from '../../components/ui/index';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';

export interface UpdaterSummary {
  attention: boolean;
  oneOff: boolean;
  active: boolean;
  /** "2 on a schedule", or null for a one-off run. */
  scheduled: string | null;
  titleCount: number | null | undefined;
  /** The one line that says where the updater is: next run, running now, needs a look. */
  status: string;
  details: string;
}

/**
 * What the updater is doing, in words (070, US5): the chip says it while there is something to
 * say, and the space's health panel says it on its row when there is not.
 */
export function useUpdaterSummary(
  state: CatalogUpdaterState | null,
  offsetMs: number
): UpdaterSummary | null {
  const { t, language } = useI18n();
  // The chip prints minutes: it follows the clock by the minute, not by the quarter second.
  const remaining = useRemaining(state?.nextRunAt ?? null, offsetMs, 60_000);
  if (!state || (state.state !== 'running' && !state.activeCount && !state.restitchBlockedCode))
    return null;
  const attention = state.failingCount > 0 || Boolean(state.restitchBlockedCode);
  const oneOff = state.state === 'stopped' || state.nextRunAt === null;
  const active = (state.activeCount ?? 0) > 0;
  const scheduled = !oneOff ? t('catalogChipScheduledCount', { count: state.catalogCount }) : null;
  const titleCount = oneOff ? state.activeCount : state.catalogCount;
  const minutes =
    remaining !== null && Number.isFinite(remaining)
      ? Math.max(1, Math.ceil(remaining / 60000))
      : null;
  const duration =
    minutes === null
      ? null
      : minutes >= 60
        ? t('catalogChipHours', { hours: Math.floor(minutes / 60), minutes: minutes % 60 })
        : t('catalogChipMinutes', { minutes });
  const activeCatalogs = t(catalogCountKey(language, state.activeCount ?? 0), {
    count: state.activeCount ?? 0
  });
  const status = active
    ? t('catalogChipActive', { catalogs: activeCatalogs })
    : attention
      ? t('catalogUpdaterChipAttention')
      : oneOff
        ? t('catalogUpdaterUpdatingNow')
        : remaining === null || !Number.isFinite(remaining)
          ? t('catalogIconsNextUnknown')
          : remaining <= 0
            ? t('catalogChipWaiting')
            : t('catalogChipNext', { time: duration ?? '' });
  const details = [
    scheduled,
    !oneOff && state.restitch && state.spareReadyCount !== null
      ? t('catalogChipReadyVideos', { count: state.spareReadyCount })
      : null,
    state.restitchBlockedCode ? teamErrorMessageFor(new Error(state.restitchBlockedCode), t) : null,
    t('catalogUpdaterChipOpen')
  ]
    .filter(Boolean)
    .join(' · ');
  return { attention, oneOff, active, scheduled, titleCount, status, details };
}

/** Scheduled work is waiting, not continuously running. Spare copies are preparation, not progress. */
export function CatalogUpdaterChip({
  state,
  offsetMs,
  href,
  onNavigate
}: {
  state: CatalogUpdaterState | null;
  offsetMs: number;
  href: string;
  onNavigate: (event: MouseEvent<HTMLAnchorElement>) => void;
}) {
  const { t } = useI18n();
  const summary = useUpdaterSummary(state, offsetMs);
  if (!summary) {
    return (
      <a
        className="team-space-shell-utility-link team-updater-entry inline-flex items-center gap-1"
        href={href}
        aria-label={t('catalogUpdaterEntry')}
        onClick={event => {
          noteManagerHeaderPress(event);
          onNavigate(event);
        }}
        onPointerEnter={preloadCatalogUpdater}
        onFocus={preloadCatalogUpdater}
      >
        <RefreshCw size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
        {/* On a phone the header keeps one row: the word goes, the name stays. */}
        <span className="team-updater-entry-label">{t('catalogUpdaterEntry')}</span>
      </a>
    );
  }
  const { attention, oneOff, active, scheduled, titleCount, status, details } = summary;
  const Icon = attention ? TriangleAlert : CalendarClock;

  return (
    <Tooltip label={details}>
      <WorkspaceChip
        tone={attention ? 'warn' : 'quiet'}
        busy={active || (oneOff && !attention)}
        className="team-updater-chip"
        href={href}
        onPress={event => {
          noteManagerHeaderPress(event);
          onNavigate(event as MouseEvent<HTMLAnchorElement>);
        }}
        onPrefetch={preloadCatalogUpdater}
        label={`${t('catalogUpdaterChipOpen')}: ${scheduled ? `${scheduled}. ` : ''}${status}`}
      >
        {!(active || (oneOff && !attention)) && (
          <Icon size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
        )}
        <span className="catalog-chip-copy">
          <span className="catalog-chip-title">
            <span className="catalog-chip-name">
              {t(oneOff ? 'catalogChipOneOffTitle' : 'catalogChipTitle')}
            </span>
            {typeof titleCount === 'number' && (
              <span className="catalog-chip-count">{titleCount}</span>
            )}
          </span>
          <span className="catalog-chip-status">{status}</span>
        </span>
      </WorkspaceChip>
    </Tooltip>
  );
}
