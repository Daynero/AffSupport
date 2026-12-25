import '../../styles/space-share.lazy.css';
import { useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { useSpaceStorage, useStorageWords } from '../storage/useSpaceStorage';
import { pluralForm } from '../tariffs/format';
import { PoolSettingsLink } from './PoolSettingsLink';
import { ownLeft, quotaRefusalOf, shortageGb } from './quotaRefusal';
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
  const inScale = summary
    ? summary.capacityBytes - summary.usedBytes - summary.reservedBytes
    : undefined;
  const tight = share && inScale !== undefined && adding > (inScale > 0n ? inScale : 0n);
  // The scale of who runs the pool is of the whole space: their own share only the pool knows.
  const runs = summary !== null && !share;
  const { view, act } = useTeamPool(teamId, {
    enabled: tight || refused !== null || (runs && adding > 0n)
  });
  const own =
    runs && view?.pool && view.scope === 'pool' ? (ownLeft(view) ?? undefined) : undefined;
  const ofShare = refused ? refused.share : true;
  const left = runs && ofShare ? own : inScale;
  const over = left !== undefined && adding > (left > 0n ? left : 0n);

  // What the number above was read from, to know a newer one from the one that was refused.
  const from = runs && ofShare ? view : summary;
  const [atRefusal, setAtRefusal] = useState<{ of: unknown; from: unknown } | null>(null);
  if (refused && atRefusal?.of !== refused) setAtRefusal({ of: refused, from });
  const readAnew = refused !== null && atRefusal?.of === refused && atRefusal.from !== from;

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
          wants={view.wantsGb}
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
