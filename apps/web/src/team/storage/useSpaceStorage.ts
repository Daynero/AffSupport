import { useEffect, useRef, useState } from 'react';
import {
  SPACE_STORAGE_CATEGORIES,
  spaceStorageLevel,
  type SpaceStorageCategory,
  type SpaceStorageLevel,
  type SpaceStorageSummary,
  type SpaceStorageTotal
} from '@video-compressor/shared';
import { isR2Space, spaceStorageApi } from '../../api/space-storage';
import { formatStorage, sizeUnits } from '../../format';
import { useI18n, type TranslationKey } from '../../i18n';
import { setAmbientShare } from '../errors';
import { registerPrivateCache } from '../private-cache-scope';
import { useSpaceUsageRevision } from './spaceSignals';

/**
 * 057 T057: the storage of an R2 space as every screen reads it — one summary per space, read
 * once however many places show it, and read again on each `usage` signal (FR-045: the ledger
 * changes in the transaction of the commit or delete, and says so on the space's channel), so
 * every open window follows a change within a second or two (SC-013). A Drive space has none.
 */

export interface SpaceStorageClient {
  storageSummary(teamId: string): Promise<SpaceStorageSummary>;
}

interface Entry {
  revision: number;
  promise: Promise<SpaceStorageSummary>;
  value: SpaceStorageSummary | null;
}

const entries = new Map<string, Entry>();
registerPrivateCache(() => entries.clear());

/** The summary as of `revision`: one request per space and revision, shared by every reader. */
export function readSpaceStorage(
  client: SpaceStorageClient,
  teamId: string,
  revision: number
): Promise<SpaceStorageSummary> {
  const kept = entries.get(teamId);
  return kept && kept.revision === revision ? kept.promise : start(client, teamId, revision);
}

/** The summary as of now, whatever was read before: an action is refused on no older number. */
export function rereadSpaceStorage(
  client: SpaceStorageClient,
  teamId: string
): Promise<SpaceStorageSummary> {
  return start(client, teamId, entries.get(teamId)?.revision ?? -1);
}

function start(
  client: SpaceStorageClient,
  teamId: string,
  revision: number
): Promise<SpaceStorageSummary> {
  const entry: Entry = {
    revision,
    value: entries.get(teamId)?.value ?? null,
    promise: client.storageSummary(teamId)
  };
  entries.set(teamId, entry);
  entry.promise.then(
    value => {
      if (entries.get(teamId) === entry) entry.value = value;
    },
    () => {
      if (entries.get(teamId) === entry) entries.delete(teamId);
    }
  );
  return entry.promise;
}

/** What was last read for the space, to draw at once while the next read is under way. */
export function lastSpaceStorage(teamId: string): SpaceStorageSummary | null {
  return entries.get(teamId)?.value ?? null;
}

export function clearSpaceStorageReads(): void {
  entries.clear();
}

/**
 * The latest `value`, but no sooner than `paceMs` after the one before, and not while the page is
 * hidden. The first change is told at once. Without a pace every change is.
 */
function usePaced(value: number, paceMs: number | undefined): number {
  const [paced, setPaced] = useState(value);
  const told = useRef(Number.NEGATIVE_INFINITY);
  useEffect(() => {
    if (paceMs === undefined || paced === value) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tell = () => {
      if (document.visibilityState === 'hidden') return;
      told.current = Date.now();
      setPaced(value);
    };
    const wait = told.current + paceMs - Date.now();
    if (wait > 0) timer = setTimeout(tell, wait);
    else tell();
    document.addEventListener('visibilitychange', tell);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', tell);
    };
  }, [paced, paceMs, value]);
  return paceMs === undefined ? value : paced;
}

export function useSpaceStorage(
  teamId: string,
  options: {
    enabled?: boolean;
    client?: SpaceStorageClient;
    /** For numbers that are always on screen: read again at most this often, and only when seen. */
    paceMs?: number;
  } = {}
): { summary: SpaceStorageSummary | null; failed: boolean; reload: () => void } {
  const client = options.client ?? spaceStorageApi;
  const enabled = (options.enabled ?? true) && isR2Space(teamId);
  const signals = usePaced(useSpaceUsageRevision(teamId, enabled), options.paceMs);
  const [manual, setManual] = useState(0);
  const [state, setState] = useState<{ summary: SpaceStorageSummary | null; failed: boolean }>(
    () => ({ summary: enabled ? lastSpaceStorage(teamId) : null, failed: false })
  );

  useEffect(() => {
    if (!enabled) {
      setState({ summary: null, failed: false });
      return;
    }
    let active = true;
    void readSpaceStorage(client, teamId, signals * 1_000 + manual).then(
      summary => {
        if (!active) return;
        setAmbientShare(summary.scope === 'share');
        setState({ summary, failed: false });
      },
      () => {
        // The last good scale stays on screen; the next signal tries again.
        if (active) setState(current => ({ summary: current.summary, failed: true }));
      }
    );
    return () => {
      active = false;
    };
  }, [client, enabled, manual, signals, teamId]);

  return { ...state, reload: () => setManual(value => value + 1) };
}

/** How full the space is, counting what an action about to run would add (US9.4). */
export function storageLevelOf(summary: SpaceStorageTotal | null, addBytes = 0): SpaceStorageLevel {
  if (!summary) return 'ok';
  return spaceStorageLevel({
    usedBytes: summary.usedBytes,
    reservedBytes: summary.reservedBytes,
    capacityBytes: summary.capacityBytes,
    addBytes: BigInt(Math.max(0, Math.round(addBytes)))
  });
}

export const STORAGE_CATEGORY_LABEL: Readonly<Record<SpaceStorageCategory, TranslationKey>> = {
  materials: 'spaceStorageCategoryMaterials',
  catalogs: 'spaceStorageCategoryCatalogs',
  process: 'spaceStorageCategoryProcess',
  attachments: 'spaceStorageCategoryAttachments',
  versions: 'spaceStorageCategoryVersions',
  trash: 'spaceStorageCategoryTrash'
};

export const STORAGE_LEVEL_LABEL: Readonly<
  Record<Exclude<SpaceStorageLevel, 'ok'>, TranslationKey>
> = {
  warning: 'spaceStorageLevelWarning',
  critical: 'spaceStorageLevelCritical',
  full: 'spaceStorageLevelFull'
};

const SHARE_LEVEL_LABEL: typeof STORAGE_LEVEL_LABEL = {
  warning: 'shareLevelWarning',
  critical: 'shareLevelCritical',
  full: 'shareLevelFull'
};

/** What the scale is of: the space, or the person's share of the team's pool. */
export function storageScopeLabels(summary: SpaceStorageSummary | null): {
  title: TranslationKey;
  level: typeof STORAGE_LEVEL_LABEL;
} {
  return summary?.scope === 'share'
    ? { title: 'shareTitle', level: SHARE_LEVEL_LABEL }
    : { title: 'spaceStorageTitle', level: STORAGE_LEVEL_LABEL };
}

/** The words every storage surface shares: sizes, shares, the summary line. */
export function useStorageWords() {
  const { t, language } = useI18n();
  // Room is sold in gigabytes: none of it is «0 ГБ», not «0 Б».
  const bytes = (value: bigint | number) =>
    Number(value) === 0 ? `0 ${sizeUnits(language)[3]}` : formatStorage(Number(value), language);
  const share = (value: number) =>
    new Intl.NumberFormat(language, { style: 'percent', maximumFractionDigits: 1 }).format(value);
  const sizes = (total: SpaceStorageTotal) => ({
    used: bytes(total.usedBytes),
    capacity: bytes(total.capacityBytes)
  });
  const summaryLine = (total: SpaceStorageTotal) => t('spaceStorageUsedOf', sizes(total));
  /** The same without the verb, for a place whose bar says it. */
  const shortLine = (total: SpaceStorageTotal) => t('spaceStorageShort', sizes(total));
  /** What the scale draws of a summary, wherever it stands. The trash is beside the bar. */
  const scale = (summary: SpaceStorageSummary) => {
    const level = storageLevelOf(summary);
    const labels = storageScopeLabels(summary);
    const segment = (category: SpaceStorageCategory, size: bigint) => ({
      category,
      label: t(STORAGE_CATEGORY_LABEL[category]),
      bytes: Number(size)
    });
    return {
      level,
      segments: summary.segments.map(part => segment(part.category, part.bytes)),
      outside: { ...segment('trash', summary.trashBytes), note: t('spaceStorageTrashFree') },
      reservedBytes: Number(summary.reservedBytes),
      capacityBytes: Number(summary.capacityBytes),
      formatBytes: bytes,
      formatShare: share,
      labels: {
        name: t(labels.title),
        summary: summaryLine(summary),
        reserved: t('spaceStorageReserved'),
        free: t('spaceStorageFree'),
        ...(level === 'ok' ? {} : { level: t(labels.level[level]) })
      }
    };
  };
  return {
    t,
    language,
    bytes,
    share,
    summaryLine,
    shortLine,
    scale,
    categories: SPACE_STORAGE_CATEGORIES
  };
}
