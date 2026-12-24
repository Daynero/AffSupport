import { useEffect, useState } from 'react';
import {
  SPACE_STORAGE_CATEGORIES,
  spaceStorageLevel,
  type SpaceStorageCategory,
  type SpaceStorageLevel,
  type OwnSpaceStorage,
  type SpaceStorageSummary,
  type SpaceStorageView
} from '@video-compressor/shared';
import { isR2Space, spaceStorageApi } from '../../api/space-storage';
import { formatStorage } from '../../format';
import { useI18n, type TranslationKey } from '../../i18n';
import { registerPrivateCache } from '../private-cache-scope';
import { useSpaceUsageRevision } from './spaceSignals';

/**
 * 057 T057: the storage of an R2 space as every screen reads it — one summary per space, read
 * once however many places show it, and read again on each `usage` signal (FR-045: the ledger
 * changes in the transaction of the commit or delete, and says so on the space's channel), so
 * every open window follows a change within a second or two (SC-013). A Drive space has none.
 */

export interface SpaceStorageClient {
  storageView(teamId: string): Promise<SpaceStorageView>;
}

interface Entry {
  revision: number;
  promise: Promise<SpaceStorageView>;
  value: SpaceStorageView | null;
}

const entries = new Map<string, Entry>();
registerPrivateCache(() => entries.clear());

/** The scale as of `revision`: one request per space and revision, shared by every reader. */
export function readSpaceStorage(
  client: SpaceStorageClient,
  teamId: string,
  revision: number
): Promise<SpaceStorageView> {
  const kept = entries.get(teamId);
  if (kept && kept.revision === revision) return kept.promise;
  const entry: Entry = {
    revision,
    value: kept?.value ?? null,
    promise: client.storageView(teamId)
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
export function lastSpaceStorage(teamId: string): SpaceStorageView | null {
  return entries.get(teamId)?.value ?? null;
}

export function clearSpaceStorageReads(): void {
  entries.clear();
}

export function useSpaceStorage(
  teamId: string,
  options: { enabled?: boolean; client?: SpaceStorageClient } = {}
): {
  view: SpaceStorageView | null;
  failed: boolean;
  /** Moves with every change of the space's usage: what a list beside the scale re-reads on. */
  revision: number;
  reload: () => void;
} {
  const client = options.client ?? spaceStorageApi;
  const enabled = (options.enabled ?? true) && isR2Space(teamId);
  const signals = useSpaceUsageRevision(teamId, enabled);
  const [manual, setManual] = useState(0);
  const revision = signals * 1_000 + manual;
  const [state, setState] = useState<{ view: SpaceStorageView | null; failed: boolean }>(() => ({
    view: enabled ? lastSpaceStorage(teamId) : null,
    failed: false
  }));

  useEffect(() => {
    if (!enabled) {
      setState({ view: null, failed: false });
      return;
    }
    let active = true;
    void readSpaceStorage(client, teamId, revision).then(
      view => {
        if (active) setState({ view, failed: false });
      },
      () => {
        // The last good scale stays on screen; the next signal tries again.
        if (active) setState(current => ({ view: current.view, failed: true }));
      }
    );
    return () => {
      active = false;
    };
  }, [client, enabled, revision, teamId]);

  return { ...state, revision, reload: () => setManual(value => value + 1) };
}

/** Whether so much more stays within the limit the owner set for this person. */
export const fitsOwnLimit = (own: OwnSpaceStorage, addBytes: number) =>
  own.limitRoomBytes === null || Number(own.limitRoomBytes) >= addBytes;

/**
 * How near a person is to being stopped, counting what an action about to run would add (US9.4). A
 * buyer among buyers is told of the whole team's room only once it is running out.
 */
export function storageLevelOf(view: SpaceStorageView | null, addBytes = 0): SpaceStorageLevel {
  if (!view) return 'ok';
  if (view.scope === 'own') {
    const { limit, teamRoom } = view.own;
    if (limit === 'reached' || teamRoom === 'full' || !fitsOwnLimit(view.own, addBytes))
      return 'full';
    if (teamRoom === 'low') return 'critical';
    return limit === 'near' ? 'warning' : 'ok';
  }
  const { summary } = view;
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

/** The words every storage surface shares: sizes, shares, the summary line. */
export function useStorageWords() {
  const { t, language } = useI18n();
  const bytes = (value: bigint | number) => formatStorage(Number(value), language);
  const share = (value: number) =>
    new Intl.NumberFormat(language, { style: 'percent', maximumFractionDigits: 1 }).format(value);
  const summaryLine = (summary: SpaceStorageSummary) =>
    t('spaceStorageUsedOf', {
      used: bytes(summary.usedBytes),
      capacity: bytes(summary.capacityBytes)
    });
  const ownLine = (own: OwnSpaceStorage) => t('ownStorageUsed', { size: bytes(own.usedBytes) });
  /** «На 20 % більше, ніж у середньому в команді»; null while there is nothing to say. */
  const overLine = ({ overPercent: over }: OwnSpaceStorage) =>
    over === null
      ? null
      : over < 100
        ? t('ownStorageOver', { percent: share(over / 100) })
        : t(
            over < 200 ? 'ownStorageTwice' : over < 300 ? 'ownStorageThrice' : 'ownStorageManyfold'
          );
  /** What is about to stop the person, the nearest first; null while nothing is. */
  const ownBlock = ({ limit, limitRoomBytes: room, teamRoom }: OwnSpaceStorage) =>
    limit === 'reached'
      ? t('ownStorageLimitReached')
      : teamRoom === 'full'
        ? t('ownStorageTeamFull')
        : limit === 'near'
          ? room === null
            ? t('ownStorageLimitNear')
            : t('ownStorageLimitLeft', { size: bytes(room) })
          : teamRoom === 'low'
            ? t('ownStorageTeamLow')
            : null;
  return {
    t,
    language,
    bytes,
    share,
    summaryLine,
    ownLine,
    overLine,
    ownBlock,
    statusLine: (view: SpaceStorageView) =>
      view.scope === 'own' ? ownLine(view.own) : summaryLine(view.summary),
    categories: SPACE_STORAGE_CATEGORIES
  };
}
