import { CircleAlert, TriangleAlert } from 'lucide-react';
import type { SpaceStorageSummary } from '@video-compressor/shared';
import { isR2Space, spaceStorageApi } from '../../api/space-storage';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { Alert, Button } from '../../components/ui/index';
import type { TranslationKey } from '../../i18n';
import { currentRoute, navigateTo } from '../../lib/navigation';
import { MoreShare } from '../pool/MoreShare';
import { shortageGb } from '../pool/quotaRefusal';
import { buildTeamRoute, parseTeamRoute } from '../routes';
import {
  lastSpaceStorage,
  readSpaceStorage,
  rereadSpaceStorage,
  storageLevelOf,
  storageScopeLabels,
  useSpaceStorage,
  useStorageWords,
  type SpaceStorageClient
} from './useSpaceStorage';

/**
 * 057 T057 (US9.4): a warning where bytes are about to be added — an upload, a catalog, its
 * variations, a re-stitch — from 80 % of the space, with what the action will take («займе
 * ≈ 1,2 ГБ») and the way to make room («Звільнити місце», the memory panel). Nothing at all in
 * a Drive space or while the space has room.
 */

/** Opens the space's memory panel where the person is (the address `storage=1`). */
export function openSpaceStorage(teamId: string): void {
  const route = parseTeamRoute(currentRoute());
  const here = route?.kind === 'space' && route.spaceId === teamId ? route : null;
  navigateTo(
    buildTeamRoute({
      spaceId: teamId,
      ...(here ? { section: here.section } : {}),
      query: { ...(here ? here.query : {}), storage: true }
    })
  );
}

/** The warning's words for an action that adds `addBytes`, or null when there is room. */
export function storageWarningCopy(
  summary: SpaceStorageSummary | null,
  addBytes: number,
  words: Pick<ReturnType<typeof useStorageWords>, 't' | 'bytes'>
): {
  level: 'warning' | 'critical' | 'full';
  title: string;
  text: string;
  /** Only where the room is a share of the pool and this does not fit: what to ask for, GB. */
  askGb?: number;
} | null {
  const level = storageLevelOf(summary, addBytes);
  if (!summary || level === 'ok') return null;
  const free = summary.capacityBytes - summary.usedBytes - summary.reservedBytes;
  const values = {
    size: words.bytes(Math.max(0, Math.round(addBytes))),
    free: words.bytes(free > 0n ? free : 0n)
  };
  if (summary.scope === 'share' && level === 'full') {
    const need = BigInt(Math.max(0, Math.round(addBytes)));
    const askGb = shortageGb(need, free > 0n ? free : 0n);
    return need > 0n
      ? {
          level,
          title: words.t('shareWontFit'),
          text: words.t('shareNeeds', { need: `≈ ${values.size}`, left: values.free }),
          askGb: askGb ?? 10
        }
      : { level, title: words.t('shareLevelFull'), text: words.t('shareWarnFull') };
  }
  const key: TranslationKey =
    level === 'full'
      ? addBytes > 0
        ? 'spaceStorageWarnWontFit'
        : 'spaceStorageWarnFull'
      : addBytes > 0
        ? 'spaceStorageWarnTakes'
        : 'spaceStorageWarnFree';
  return {
    level,
    title: words.t(storageScopeLabels(summary).level[level]),
    text: words.t(key, values)
  };
}

export function SpaceStorageWarning({
  teamId,
  addBytes = 0,
  client,
  onFreeUp,
  className
}: {
  teamId: string;
  /** What the action about to run would add; zero says only how full the space is. */
  addBytes?: number;
  client?: SpaceStorageClient;
  onFreeUp?: () => void;
  className?: string;
}) {
  const words = useStorageWords();
  const { summary } = useSpaceStorage(teamId, client ? { client } : {});
  const copy = storageWarningCopy(summary, addBytes, words);
  if (!copy) return null;
  const Icon = copy.level === 'warning' ? TriangleAlert : CircleAlert;
  const freeUp = (
    <Button
      size="sm"
      variant="outline"
      color="neutral"
      onClick={() => (onFreeUp ? onFreeUp() : openSpaceStorage(teamId))}
    >
      {words.t('spaceStorageFreeUp')}
    </Button>
  );
  return (
    <Alert
      className={`space-storage-warning${className ? ` ${className}` : ''}`}
      color={copy.level === 'warning' ? 'warning' : 'error'}
      variant="soft"
      icon={<Icon size={ICON_SIZE} strokeWidth={ICON_STROKE} />}
      title={copy.title}
      data-storage-level={copy.level}
      action={
        summary?.scope === 'share' && copy.level === 'full' ? (
          <div className="share-actions">
            <MoreShare teamId={teamId} {...(copy.askGb ? { gb: copy.askGb } : {})} />
            {freeUp}
          </div>
        ) : (
          freeUp
        )
      }
    >
      {copy.text}
    </Alert>
  );
}

/**
 * The same warning for an action that has no dialog to stand in — a drop on the explorer: what
 * the space holds now (read once if nothing is on screen yet), or null when there is room. Never
 * throws: a scale that cannot be read never holds an upload back; the server still refuses one
 * that does not fit (STORAGE_QUOTA_EXCEEDED).
 */
export async function spaceStorageNotice(
  teamId: string,
  addBytes: number,
  words: Pick<ReturnType<typeof useStorageWords>, 't' | 'bytes'>,
  client: SpaceStorageClient = spaceStorageApi
): Promise<ReturnType<typeof storageWarningCopy>> {
  if (!isR2Space(teamId)) return null;
  try {
    const known = lastSpaceStorage(teamId);
    const summary = known ?? (await readSpaceStorage(client, teamId, -1));
    const copy = storageWarningCopy(summary, addBytes, words);
    // More may have been given, or something deleted, since the number was last read.
    if (!known || copy?.level !== 'full') return copy;
    return storageWarningCopy(await rereadSpaceStorage(client, teamId), addBytes, words);
  } catch {
    return null;
  }
}
