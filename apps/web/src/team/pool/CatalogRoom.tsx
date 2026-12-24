import '../../styles/space-share.lazy.css';
import { useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { useSpaceStorage, useStorageWords } from '../storage/useSpaceStorage';
import { pluralForm } from '../tariffs/format';
import { PoolSettingsLink } from './PoolSettingsLink';
import { quotaRefusalOf, shortageGb } from './quotaRefusal';
import { ShareAsk } from './ShareAsk';
import { useTeamPool } from './useTeamPool';

/** A catalog that does not fit: the numbers, and what can be done about it. */
export interface CatalogRoom {
  needBytes: bigint;
  freeBytes: bigint;
  action: ReactNode;
}

/**
 * Whether a catalog about to be created fits the person's share of the pool. Known before the
 * start for what its variations will surely take (`addBytes`, counted as the server counts it),
 * and after a refusal (`cause`) by the server's own numbers, until the storage is read anew: more
 * given or something deleted opens the window by itself. Null where it fits and without a pool.
 */
export function useCatalogRoom(
  teamId: string,
  { addBytes, cause }: { addBytes: number; cause: unknown }
): CatalogRoom | null {
  const { summary } = useSpaceStorage(teamId);
  const refused = useMemo(() => {
    const refusal = quotaRefusalOf(cause);
    return refusal && refusal.needBytes !== null && refusal.freeBytes !== null
      ? { needBytes: refusal.needBytes, freeBytes: refusal.freeBytes, share: refusal.share }
      : null;
  }, [cause]);
  const adding = BigInt(Math.max(0, Math.round(addBytes)));
  const share = summary?.scope === 'share';
  const left = summary
    ? summary.capacityBytes - summary.usedBytes - summary.reservedBytes
    : undefined;
  const over = share && left !== undefined && adding > (left > 0n ? left : 0n);
  const { view, act } = useTeamPool(teamId, { enabled: over || refused !== null });

  const [atRefusal, setAtRefusal] = useState<{ of: unknown; summary: unknown } | null>(null);
  if (refused && atRefusal?.of !== refused) setAtRefusal({ of: refused, summary });
  // Who runs the pool reads the whole space: it says nothing of a share of their own.
  const readAnew =
    refused !== null &&
    atRefusal?.of === refused &&
    atRefusal.summary !== summary &&
    (share || !refused.share);

  if (!view?.pool) return null;
  const room = refused
    ? {
        needBytes: refused.needBytes,
        freeBytes: readAnew && left !== undefined ? left : refused.freeBytes
      }
    : over
      ? { needBytes: adding, freeBytes: left }
      : null;
  if (!room || room.needBytes <= room.freeBytes) return null;
  if (room.freeBytes < 0n) room.freeBytes = 0n;
  const gb = shortageGb(room.needBytes, room.freeBytes);
  return {
    ...room,
    action:
      view.scope === 'pool' ? (
        <PoolSettingsLink teamId={teamId} size="md" />
      ) : (
        <ShareAsk
          className="is-wide"
          teamId={teamId}
          wantsGb={view.wantsGb}
          act={act}
          primary
          size="md"
          {...(gb ? { gb } : {})}
        />
      )
  };
}

/** «120 відео · 84 ГБ», the scale of what there is and what is missing. */
export function CatalogRoomScale({ room, videos }: { room: CatalogRoom; videos: number }) {
  const { t, language, bytes } = useStorageWords();
  const fits = Number(room.freeBytes) / Number(room.needBytes);
  return (
    <div className="share-room" role="status">
      <p className="share-room-need">
        {t(
          pluralForm(language, videos, {
            one: 'shareVideosOne',
            few: 'shareVideosMany',
            many: 'shareVideosMany'
          }),
          { count: videos }
        )}
        <span> · </span>
        {bytes(room.needBytes)}
      </p>
      <div className="share-bar" aria-hidden="true">
        <span
          className="share-bar-layer"
          data-category="missing"
          data-last
          style={{ '--share-end': 1 } as CSSProperties}
        />
        <span
          className="share-bar-layer"
          data-category="room"
          style={{ '--share-end': fits } as CSSProperties}
        />
      </div>
      <p className="share-room-ends">
        <span>{t('shareRoomFree', { size: bytes(room.freeBytes) })}</span>
        <span className="share-room-missing">
          {t('shareRoomMissing', { size: bytes(room.needBytes - room.freeBytes) })}
        </span>
      </p>
    </div>
  );
}
