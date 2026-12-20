// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import type { CatalogRegistryRow } from '../apps/web/src/api/team';
import {
  asCatalogSort,
  asCatalogStatusFilter,
  catalogChipCounts,
  shownCatalogRows
} from '../apps/web/src/team/catalog-updater/catalogRowState';
import { consumeCatalogAddress } from '../apps/web/src/team/catalog-updater/catalogAddress';
import { catalogManagerRoute } from '../apps/web/src/team/routes';

/** 091: the chips and their counts, the order, the old values, the address of one catalog. */

const NOW = Date.parse('2026-12-20T12:00:00Z');
const at = (days: number) => new Date(NOW - days * 86_400_000).toISOString();

function row(id: string, patch: Partial<CatalogRegistryRow> = {}): CatalogRegistryRow {
  return {
    catalogId: id,
    name: `name-${id}`,
    sheetUrl: 'https://docs.google.com/spreadsheets/d/x/edit',
    videoId: 'v',
    videoName: 'video.mp4',
    folderName: null,
    productCount: 1,
    createdAt: at(10),
    lastUpdatedAt: null,
    updateCount: 0,
    inUpdater: false,
    lastUpdateError: null,
    updateInterval: null,
    nextRunAt: null,
    updatePending: false,
    updateStage: null,
    activeRoundAt: null,
    activeAttemptId: null,
    progressAttemptId: null,
    restitchOperationId: null,
    restitchProgress: null,
    restitchStage: null,
    folderDriveId: null,
    ...patch
  };
}

const VIEW = { query: '', status: 'all', sortBy: 'created', createdRange: { from: '', to: '' } };

describe('the manager head (091)', () => {
  it('counts every chip over all catalogs', () => {
    const rows = [
      row('a'),
      row('b', { updateInterval: 'daily' as never }),
      row('c', { lastUpdateError: 'SOME_ERROR' }),
      row('d', { updatePending: true, updateStage: 'preparing' })
    ];
    expect(catalogChipCounts(rows, NOW)).toEqual({ all: 4, failed: 1, scheduled: 1, updating: 1 });
  });

  it('the chip filters show exactly the counted rows', () => {
    const rows = [
      row('a'),
      row('b', { updateInterval: 'daily' as never }),
      row('c', { lastUpdateError: 'X' })
    ];
    const ids = (status: string) =>
      shownCatalogRows(rows, { ...VIEW, status }, NOW).map(item => item.catalogId);
    expect(ids('all')).toHaveLength(3);
    expect(ids('failed')).toEqual(['c']);
    expect(ids('scheduled')).toEqual(['b']);
  });

  it('turns a removed or unknown value into «all» and the default order', () => {
    for (const old of ['off', 'never', 'garbage', '', undefined]) {
      expect(asCatalogStatusFilter(old)).toBe('all');
    }
    expect(asCatalogSort('recency')).toBe('created');
    const rows = [row('a'), row('b')];
    expect(shownCatalogRows(rows, { ...VIEW, status: 'never' }, NOW)).toHaveLength(2);
  });

  it('«not updated for long» puts never-updated first, then the oldest success', () => {
    const rows = [
      row('fresh', {
        profile: { lastSuccessfulAt: at(1), lastResult: 'success' } as never,
        lastUpdatedAt: at(1)
      }),
      row('never'),
      row('old', {
        profile: { lastSuccessfulAt: at(30), lastResult: 'success' } as never,
        lastUpdatedAt: at(30)
      })
    ];
    expect(
      shownCatalogRows(rows, { ...VIEW, sortBy: 'last' }, NOW).map(item => item.catalogId)
    ).toEqual(['never', 'old', 'fresh']);
  });
});

describe('the address of one catalog (091)', () => {
  afterEach(() => window.history.replaceState(null, '', '/'));

  it('builds the manager address with the catalog', () => {
    expect(catalogManagerRoute('space-1', 'cat 1')).toBe('/team/space-1?updater=1&catalog=cat%201');
  });

  it('is read once and taken out of the address', () => {
    window.history.replaceState(null, '', '/team/space-1?updater=1&catalog=abc');
    expect(consumeCatalogAddress()).toBe('abc');
    expect(window.location.search).toBe('?updater=1');
    expect(consumeCatalogAddress()).toBeNull();
  });
});
