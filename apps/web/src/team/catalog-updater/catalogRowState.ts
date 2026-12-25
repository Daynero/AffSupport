import { useMemo } from 'react';
import type { CatalogRegistryRow } from '../../api/team';
import { matchesCatalogCreatedAt } from './catalogCreatedDate';
import { filterCatalogRows } from './useCatalogUpdater';
import {
  catalogRowActivity,
  lastSuccess,
  needsVideo,
  videoKept,
  videoWaitsForComputer
} from './catalogRowActivity';
import { catalogRowWord } from './catalogRowWord';

/**
 * What a row of the catalog manager says about itself, out of the dialog (070, T056) so the
 * list, its filters and its rows read the same answers.
 */

export { needsVideo, lastSuccess, videoKept, videoWaitsForComputer };

/**
 * Whether the catalog needs a person: exactly the rows whose word says attention or an error
 * (091), so the «Needs attention» filter and the row can never disagree.
 */
export function needsAttention(row: CatalogRegistryRow, now = Date.now()) {
  const tone = catalogRowWord(row, now, { queued: false }).tone;
  return tone === 'attention' || tone === 'danger';
}

/** The chips of the manager's head (091): one is on, «all» is the rest. */
export type CatalogStatusFilter = 'all' | 'failed' | 'scheduled' | 'updating';
export type CatalogSort = 'created' | 'createdAsc' | 'last' | 'next';

export const CATALOG_STATUS_FILTERS: readonly CatalogStatusFilter[] = [
  'all',
  'failed',
  'scheduled',
  'updating'
];
export const CATALOG_SORTS: readonly CatalogSort[] = ['created', 'createdAsc', 'last', 'next'];

/** A value kept from an older version (a removed filter, a typo) quietly becomes «all». */
export function asCatalogStatusFilter(value: unknown): CatalogStatusFilter {
  return CATALOG_STATUS_FILTERS.includes(value as CatalogStatusFilter)
    ? (value as CatalogStatusFilter)
    : 'all';
}
export function asCatalogSort(value: unknown): CatalogSort {
  return CATALOG_SORTS.includes(value as CatalogSort) ? (value as CatalogSort) : 'created';
}

export interface CatalogListView {
  query: string;
  status: string;
  sortBy: string;
  createdRange: { from: string; to: string };
}

/** Work under way: a round, the check after it, or videos made outside a round. */
export function isWorking(row: CatalogRegistryRow, now = Date.now()) {
  return row.updatePending || catalogRowActivity(row, now).active;
}

/** How many rows each chip of the head stands for, over every catalog of the space. */
export function catalogChipCounts(rows: readonly CatalogRegistryRow[], now = Date.now()) {
  const counts: Record<CatalogStatusFilter, number> = {
    all: rows.length,
    failed: 0,
    scheduled: 0,
    updating: 0
  };
  for (const row of rows) {
    if (needsAttention(row, now)) counts.failed += 1;
    if (row.updateInterval !== null) counts.scheduled += 1;
    if (isWorking(row, now)) counts.updating += 1;
  }
  return counts;
}

/** The list as it is shown: the search, the chip, then the order. */
export function shownCatalogRows(
  rows: readonly CatalogRegistryRow[],
  view: CatalogListView,
  now = Date.now()
): CatalogRegistryRow[] {
  const status = asCatalogStatusFilter(view.status);
  const sortBy = asCatalogSort(view.sortBy);
  return filterCatalogRows(rows, view.query)
    .filter(row => {
      if (!matchesCatalogCreatedAt(row.createdAt, view.createdRange)) return false;
      if (status === 'scheduled' && row.updateInterval === null) return false;
      if (status === 'updating' && !isWorking(row, now)) return false;
      if (status === 'failed' && !needsAttention(row, now)) return false;
      return true;
    })
    .sort((a, b) => {
      // «Давно не оновлювались»: the oldest success first, and a catalog never updated before
      // them all; the others read from the newest.
      const field = sortBy === 'next' ? 'nextRunAt' : 'createdAt';
      const left = (sortBy === 'last' ? lastSuccess(a) : a[field]) ?? '';
      const right = (sortBy === 'last' ? lastSuccess(b) : b[field]) ?? '';
      return sortBy === 'next' || sortBy === 'createdAsc' || sortBy === 'last'
        ? left.localeCompare(right) || a.catalogId.localeCompare(b.catalogId)
        : right.localeCompare(left) || a.catalogId.localeCompare(b.catalogId);
    });
}

/** A long catalog name, split where the eye needs it: the video's stem and its `_vN` tail. */
export function catalogNameParts(name: string): [string, string] {
  const match = /^(.*?)(_v\d+.*)$/iu.exec(name);
  return match
    ? [match[1]!, match[2]!]
    : name.length > 42
      ? [name.slice(0, -16), name.slice(-16)]
      : [name, ''];
}

/** The manager's three ways of writing a date: full with the zone, a short stamp, a day. */
export function useCatalogDates(language: string) {
  const locale = language === 'uk' ? 'uk-UA' : 'en-US';
  const shortLocale = language === 'uk' ? 'uk-UA' : 'en-GB';
  const full = useMemo(
    () => new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }),
    [locale]
  );
  const createdDateFormat = useMemo(
    () =>
      new Intl.DateTimeFormat(shortLocale, { day: '2-digit', month: '2-digit', year: 'numeric' }),
    [shortLocale]
  );
  const stamp = useMemo(
    () =>
      new Intl.DateTimeFormat(shortLocale, {
        day: '2-digit',
        month: '2-digit',
        hour: '2-digit',
        minute: '2-digit'
      }),
    [shortLocale]
  );
  return {
    when: (iso: string) =>
      `${full.format(new Date(iso))} · ${Intl.DateTimeFormat().resolvedOptions().timeZone}`,
    shortWhen: (iso: string) => stamp.format(new Date(iso)),
    createdDateFormat
  };
}
