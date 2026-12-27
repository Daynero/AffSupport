import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { MoreHorizontal, Settings, X } from 'lucide-react';
import {
  Button,
  Checkbox,
  Chip,
  DropdownMenu,
  IconButton,
  SearchField,
  Select
} from '../../components/ui/index';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { catalogSelectedCountKey, useI18n, type TranslationKey } from '../../i18n';
import { BeforeChange } from '../../lib/before-change';
import { moveFromPlaces, rememberPlaces } from '../../lib/layout-move';
import { CatalogCreatedFilter } from './CatalogCreatedFilter';
import { CATALOG_STATUS_FILTERS, asCatalogSort, type CatalogStatusFilter } from './catalogRowState';
import { leavingStrip } from './leavingStrip';
import './catalog-strips.css';

/**
 * The catalog manager's head and its bottom strip (070, T056; 091): one row — the window's name,
 * the chips with their counts, the search, the order, the date range, the settings and ×.
 */

const CHIP_WORD: Record<CatalogStatusFilter, TranslationKey> = {
  all: 'catalogChipAll',
  failed: 'catalogChipAttention',
  scheduled: 'catalogChipScheduled',
  updating: 'catalogChipRunning'
};

export function CatalogUpdaterHeader({
  titleId,
  searchId,
  loading,
  query,
  onQuery,
  status,
  onStatus,
  counts,
  sortBy,
  onSortBy,
  createdRange,
  onCreatedRange,
  onSettings,
  onClose
}: {
  titleId: string;
  searchId: string;
  loading: boolean;
  query: string;
  onQuery: (query: string) => void;
  status: CatalogStatusFilter;
  onStatus: (status: CatalogStatusFilter) => void;
  counts: Record<CatalogStatusFilter, number>;
  sortBy: string;
  onSortBy: (sortBy: string) => void;
  createdRange: { from: string; to: string };
  onCreatedRange: (range: { from: string; to: string }) => void;
  onSettings: () => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  // A chip with nothing behind it is not shown, except «all» and the one that is on.
  const shownChips = CATALOG_STATUS_FILTERS.filter(
    value => value === 'all' || value === status || counts[value] > 0
  );
  return (
    <header className="team-updater-header">
      <h2 id={titleId}>{t('catalogUpdaterTitle')}</h2>
      {!loading &&
        (shownChips.length > 1 ? (
          <div className="team-updater-chips" role="group" aria-label={t('catalogUpdaterFilters')}>
            {shownChips.map(value => (
              <Chip
                key={value}
                size="sm"
                variant="outline"
                color={value === 'failed' && counts.failed > 0 ? 'warning' : 'neutral'}
                selected={status === value}
                onSelect={() => onStatus(value)}
              >
                {t(CHIP_WORD[value])}{' '}
                <span className="team-updater-chip-count">{counts[value]}</span>
              </Chip>
            ))}
          </div>
        ) : (
          // Nothing to tell apart: the number alone, quietly, not a pill that filters nothing.
          <span className="team-updater-total" aria-label={`${t('catalogChipAll')}: ${counts.all}`}>
            {counts.all}
          </span>
        ))}
      {/* Escape empties a field with words in it and lets an empty one close the manager. */}
      <SearchField
        id={searchId}
        className="team-updater-search"
        value={query}
        placeholder={t('catalogUpdaterSearch')}
        aria-label={t('catalogUpdaterSearch')}
        clearLabel={t('catalogUpdaterClearSearch')}
        onChange={onQuery}
      />
      <Select
        size="md"
        className="team-updater-sort"
        aria-label={t('catalogUpdaterSort')}
        value={asCatalogSort(sortBy)}
        options={[
          { value: 'created', label: t('catalogUpdaterSortCreated') },
          { value: 'createdAsc', label: t('catalogCreatedOldest') },
          { value: 'last', label: t('catalogUpdaterSortLast') },
          { value: 'next', label: t('catalogUpdaterSortNext') }
        ]}
        onChange={onSortBy}
      />
      <CatalogCreatedFilter value={createdRange} onChange={onCreatedRange} />
      {/* The space's catalog settings open over the manager, so closing them comes back here. */}
      <IconButton variant="ghost" label={t('catalogUpdaterSpaceSettings')} onClick={onSettings}>
        <Settings size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
      </IconButton>
      <IconButton variant="ghost" title="" label={t('catalogUpdaterClose')} onClick={onClose}>
        <X size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
      </IconButton>
    </header>
  );
}

/** The header cell of the selection column: «all shown», and «some» when a part is ticked. */
export function CatalogSelectAll({
  checked,
  indeterminate,
  disabled,
  onToggle
}: {
  checked: boolean;
  indeterminate: boolean;
  disabled: boolean;
  onToggle: () => void;
}) {
  const { t } = useI18n();
  return (
    <Checkbox
      className="catalog-selection-check"
      checked={checked}
      indeterminate={indeterminate}
      disabled={disabled}
      aria-label={t('catalogUpdaterSelectAll')}
      onChange={onToggle}
    />
  );
}

/**
 * The one strip at the foot of the list, always the same height: what was just changed, with the
 * way back — or, once rows are ticked, what can be done to them. The list above never moves.
 */
export function CatalogUpdaterFooter({
  selected,
  hidden,
  mayRun,
  canConfigure,
  pending,
  onConfigure,
  onRunNow,
  onContent,
  onReinsert,
  onDelete,
  onClear,
  content,
  bulkUndo,
  undo
}: {
  selected: number;
  /** Ticked, and hidden by the filters now: they stay ticked, and no action here takes them. */
  hidden: number;
  mayRun: boolean;
  canConfigure: boolean;
  pending: boolean;
  onConfigure: (mode: 'all' | 'schedule') => void;
  onRunNow: () => void;
  /** 091, wave 5: change what the ticked catalogs hold, when this person may. */
  onContent?: () => void;
  /** 088: new versions of the ticked catalogs' videos, when any of them offers it. */
  onReinsert?: () => void;
  onDelete?: () => void;
  onClear: () => void;
  /** What the last change of content did, until it is put away: it speaks before the selection does. */
  content?: {
    line: string;
    working: boolean;
    /** The batch stopped with its page: go on with what is left. */
    onResume?: () => void;
    onRevert?: () => void;
    onRetry?: () => void;
    onDismiss: () => void;
  } | null;
  /** The way back of the last settings saved for many, a row of its own like the content's. */
  bulkUndo?: ReactNode;
  undo?: {
    name: string;
    /** What was switched, when the server switched more than was asked. */
    detail?: string;
    disabled: boolean;
    saving: boolean;
    more: number;
    onUndo: () => void;
    onMore: () => void;
    /** The pointer or the focus is on the strip: its ten seconds wait. */
    onHold?: (held: boolean) => void;
  } | null;
}) {
  const { t, language } = useI18n();
  const [menuOpen, setMenuOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const waitingId = useId();
  // The strips stand one on another: when one comes or goes, those above it glide to their place.
  const live = useRef<HTMLSpanElement>(null);
  const standing = [content, bulkUndo, selected > 0, undo].map(Boolean).join();
  useLayoutEffect(() => {
    moveFromPlaces(live.current?.parentElement);
  }, [standing]);
  // The result of a content change is a row of its own: the selection's actions stay beside it.
  const contentStrip = content ? (
    <footer
      ref={leavingStrip}
      className="team-updater-footer catalog-undo-notice catalog-content-strip"
      role="group"
    >
      <span>{content.line}</span>
      {content.onResume && (
        <Button size="sm" variant="ghost" onClick={content.onResume}>
          {t('catalogContentResume')}
        </Button>
      )}
      {content.onRevert && (
        <Button size="sm" variant="ghost" disabled={content.working} onClick={content.onRevert}>
          {t('catalogContentRevert')}
        </Button>
      )}
      {content.onRetry && (
        <Button
          size="sm"
          variant="ghost"
          color="neutral"
          disabled={content.working}
          onClick={content.onRetry}
        >
          {t('catalogContentRetrySkipped')}
        </Button>
      )}
      <IconButton
        size="sm"
        variant="ghost"
        label={t('catalogContentDismiss')}
        disabled={content.working}
        onClick={content.onDismiss}
      >
        <X size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
      </IconButton>
    </footer>
  ) : null;
  const strip = (
    <>
      <BeforeChange
        of={standing}
        run={() =>
          rememberPlaces(live.current?.parentElement, '.catalog-undo-notice:not(.is-leaving)')
        }
      />
      {contentStrip}
      {bulkUndo}
    </>
  );
  const undoLine = undo
    ? [undo.name, t('catalogIconsSaved'), undo.detail].filter(Boolean).join(' · ')
    : '';
  // The live region is always in the tree, empty until there is something to say: a region that
  // appears together with its text is often not read at all.
  const liveLine = (
    <span ref={live} className="sr-only" role="status">
      {content ? content.line : undoLine}
    </span>
  );
  if (selected === 0) {
    if (!undo)
      return (
        <>
          {strip}
          {liveLine}
        </>
      );
    return (
      <>
        {strip}
        {liveLine}
        <footer
          key="undo"
          ref={leavingStrip}
          className="team-updater-footer catalog-undo-notice"
          onMouseEnter={() => undo.onHold?.(true)}
          onMouseLeave={() => undo.onHold?.(false)}
          onFocus={() => undo.onHold?.(true)}
          onBlur={() => undo.onHold?.(false)}
        >
          <span>{undoLine}</span>
          <Button
            size="sm"
            variant="ghost"
            disabled={undo.disabled}
            data-setting-save={undo.saving ? 'true' : undefined}
            onClick={undo.onUndo}
          >
            {t('catalogIconsUndo')}
          </Button>
          {undo.more > 0 && (
            <Button size="sm" variant="ghost" color="neutral" onClick={undo.onMore}>
              {t('catalogIconsMore', { count: undo.more })}
            </Button>
          )}
        </footer>
      </>
    );
  }
  const waiting = pending ? t('catalogIconsPendingRun') : undefined;
  // The reason is a tooltip for a mouse and a description for everyone else.
  const reason = waiting ? { title: waiting, 'aria-describedby': waitingId } : {};
  return (
    <>
      {strip}
      {liveLine}
      <footer
        key="selection"
        className="team-updater-footer"
        role="group"
        aria-label={t('catalogUpdaterBulkLabel')}
      >
        <span aria-live="polite">
          {t(catalogSelectedCountKey(language, selected), { count: selected })}
          {hidden > 0 && ` · ${t('catalogUpdaterHiddenSelected', { count: hidden })}`}
        </span>
        {waiting && (
          <span id={waitingId} className="sr-only">
            {waiting}
          </span>
        )}
        <div className="team-updater-bulk">
          {mayRun && (
            <Button size="sm" variant="secondary" onClick={onRunNow}>
              {t('catalogUpdaterNow')}
            </Button>
          )}
          {mayRun && canConfigure && (
            <>
              <Button
                size="sm"
                variant="secondary"
                disabled={pending}
                {...reason}
                onClick={() => onConfigure('schedule')}
              >
                {t('catalogIconsSchedule')}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={pending}
                {...reason}
                onClick={() => onConfigure('all')}
              >
                {t('catalogUpdaterConfigure')}
              </Button>
            </>
          )}
          {onContent && (
            <Button size="sm" variant="secondary" onClick={onContent}>
              {t('catalogContentAction')}
            </Button>
          )}
          {onReinsert && (
            <Button size="sm" variant="secondary" onClick={onReinsert}>
              {t('catalogReinsertAction')}
            </Button>
          )}
          {onDelete && (
            <>
              <IconButton
                ref={anchor}
                size="sm"
                variant="ghost"
                label={t('catalogUpdaterBulkMore')}
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                onClick={() => setMenuOpen(true)}
              >
                <MoreHorizontal size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
              </IconButton>
              <DropdownMenu
                open={menuOpen}
                anchor={anchor}
                onClose={() => setMenuOpen(false)}
                label={t('catalogUpdaterBulkMore')}
                placement="top-end"
                items={[
                  {
                    id: 'delete',
                    label: t('catalogMenuDelete'),
                    destructive: true,
                    onSelect: onDelete
                  }
                ]}
              />
            </>
          )}
          <IconButton
            size="sm"
            variant="ghost"
            label={t('catalogUpdaterClearSelection')}
            onClick={onClear}
          >
            <X size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
          </IconButton>
        </div>
      </footer>
    </>
  );
}
