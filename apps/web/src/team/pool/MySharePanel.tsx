import '../../styles/space-share.lazy.css';
import { useId, useState, type CSSProperties } from 'react';
import { CircleAlert, File, Film, HardDrive, Image } from 'lucide-react';
import { classifyMaterial, type TeamPoolShare } from '@video-compressor/shared';
import { spaceStorageApi } from '../../api/space-storage';
import { useOptionalAuth } from '../../auth/AuthContext';
import { Tween } from '../../billing/Tween';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { Button, Card } from '../../components/ui/index';
import { initials } from '../../components/UserAvatar';
import { navigateTo } from '../../lib/navigation';
import type { StorageItemTarget } from '../storage/StorageItemsList';
import { storageItemRoute } from '../storage/storageItemRoute';
import {
  STORAGE_CATEGORY_LABEL,
  useSpaceStorage,
  useStorageWords
} from '../storage/useSpaceStorage';
import { WholeSpaceLine } from '../storage/WholeSpaceLine';
import { ShareAsk, type TeamPoolAct } from './ShareAsk';

const GB = 1_000_000_000;
/** More free places than this are told by their number. */
const PLACES_SHOWN = 3;

type Largest = TeamPoolShare['largest'][number];

/** Red from nine tenths; full when less than a hundredth is left, which no file fits. */
export function shareState(view: Pick<TeamPoolShare, 'gb' | 'usedBytes' | 'reservedBytes'>) {
  const capacity = BigInt(view.gb) * BigInt(GB);
  const taken = view.usedBytes + view.reservedBytes;
  return {
    taken: Number(taken),
    capacity: Number(capacity),
    near: taken * 10n >= capacity * 9n,
    full: taken * 100n >= capacity * 99n
  };
}

function LargestIcon({ name }: { name: string }) {
  const { category } = classifyMaterial({
    kind: 'file',
    mimeType: null,
    fileExtension: name.includes('.') ? (name.split('.').pop() ?? null) : null
  });
  const Icon = category === 'video' ? Film : category === 'image' ? Image : File;
  return <Icon size={ICON_SIZE - 4} strokeWidth={ICON_STROKE} />;
}

/**
 * A buyer's share of the team's pool, as the buyer and their helpers see it: what it holds, what
 * of it is largest, who else works in it, and the way to ask for more. Of the pool only what the
 * whole space holds and has (owner, 2026-12-28): not a name, not another share.
 */
export function MySharePanel({
  teamId,
  view,
  act,
  onOpenItem
}: {
  teamId: string;
  view: TeamPoolShare;
  act: TeamPoolAct;
  onOpenItem?: (item: StorageItemTarget) => void;
}) {
  const words = useStorageWords();
  const { t } = words;
  const me = useOptionalAuth()?.user?.id;
  const id = useId();
  const [opening, setOpening] = useState<string | null>(null);
  const { summary } = useSpaceStorage(teamId);
  const { taken, capacity, near, full } = shareState(view);
  const inTrash = Number(summary?.trashBytes ?? 0n);

  const size = words.bytes;
  // Whole gigabytes on the way between two numbers.
  const passing = (target: number) => (bytes: number) =>
    size(bytes === target || bytes < GB ? bytes : Math.round(bytes / GB) * GB);

  const kinds = [
    ...view.segments.map(segment => ({
      key: segment.category as string,
      label: t(STORAGE_CATEGORY_LABEL[segment.category]),
      bytes: Number(segment.bytes)
    })),
    { key: 'reserved', label: t('spaceStorageReserved'), bytes: Number(view.reservedBytes) }
  ];
  const length = Math.max(capacity, taken, 1);
  const layers = kinds.map((kind, index) => ({
    ...kind,
    end: kinds.slice(0, index + 1).reduce((sum, item) => sum + item.bytes, 0) / length
  }));
  const held = kinds.filter(kind => kind.bytes > 0);
  const last = held[held.length - 1]?.key;

  // The view does not say which folder a file lies in; its category's own list does.
  const open = async (file: Largest) => {
    const trashed = file.category === 'trash';
    setOpening(file.id);
    let parentFolderId: string | null = null;
    if (!trashed) {
      try {
        const page = await spaceStorageApi.storageItems({
          teamId,
          category: file.category,
          sort: 'size',
          limit: 10
        });
        parentFolderId = page.items.find(item => item.id === file.id)?.parentFolderId ?? null;
      } catch {
        // Opened from the space's root then, as a file with no folder is.
      }
    }
    setOpening(null);
    const target: StorageItemTarget = { kind: 'file', id: file.id, parentFolderId, trashed };
    if (onOpenItem) onOpenItem(target);
    else navigateTo(storageItemRoute(teamId, target));
  };

  const free = Math.max(0, view.seats - view.seatsTaken);
  const places = free > PLACES_SHOWN ? [free] : Array.from({ length: free }, () => 1);
  // A place is the buyer's to ask for, and only when none stands empty.
  const asksPlace = free === 0 && !view.helpers.some(helper => helper.id === me);
  const people = view.helpers.length > 0 || free > 0 || asksPlace;

  return (
    <Card
      as="section"
      role="section"
      className="settings-section share-card"
      aria-labelledby={`${id}-title`}
    >
      {/* The settings page spaces what lies in its cards by itself: the layout is one level in. */}
      <div className="share-card-body">
        <div className="share-card-head">
          <h2 className="share-card-title" id={`${id}-title`}>
            <HardDrive size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            {t('shareTitle')}
          </h2>
          <div className="share-card-number" data-near={near || undefined}>
            {near && (
              <CircleAlert size={ICON_SIZE - 4} strokeWidth={ICON_STROKE} aria-hidden="true" />
            )}
            <Tween value={taken} format={passing(taken)} />
            <Tween
              className="share-card-of"
              value={capacity}
              format={bytes => t('shareOf', { size: passing(capacity)(bytes) })}
            />
          </div>
        </div>
        <ShareAsk
          className="share-card-ask"
          teamId={teamId}
          wants={view.wantsGb}
          act={act}
          primary={full}
        />
        <div
          className="share-bar share-card-bar"
          role="meter"
          aria-label={t('shareTitle')}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round((taken / length) * 100)}
          aria-valuetext={t('spaceStorageUsedOf', { used: size(taken), capacity: size(capacity) })}
        >
          {layers.map((layer, index) => (
            <span
              key={layer.key}
              className="share-bar-layer"
              data-category={layer.key}
              data-last={layer.key === last || undefined}
              style={{ '--share-end': layer.end, zIndex: layers.length - index } as CSSProperties}
            />
          ))}
        </div>
        <ul className="share-card-legend">
          {held.map(kind => (
            <li key={kind.key}>
              <span
                className={`ui-storage-meter-swatch${kind.key === 'reserved' ? ' is-reserved' : ''}`}
                data-category={kind.key}
                aria-hidden="true"
              />
              {kind.label}
              <span className="share-card-size">{size(kind.bytes)}</span>
            </li>
          ))}
          {/* Kept, but not counted: no part of the bar. */}
          {inTrash > 0 && (
            <li key="outside">
              <span className="ui-storage-meter-swatch" data-category="trash" aria-hidden="true" />
              {t(STORAGE_CATEGORY_LABEL.trash)}
              <span className="share-card-size">{size(inTrash)}</span>
              <span className="ui-storage-meter-note">{t('spaceStorageTrashFree')}</span>
            </li>
          )}
        </ul>
        <WholeSpaceLine summary={summary} />
        {(view.largest.length > 0 || people) && (
          <div className="share-card-lists">
            {view.largest.length > 0 && (
              <section aria-labelledby={`${id}-largest`}>
                <h3 id={`${id}-largest`}>{t('shareLargest')}</h3>
                <ul>
                  {view.largest.map(file => (
                    <li key={file.id}>
                      <Button
                        block
                        variant="ghost"
                        color="neutral"
                        className="share-card-file"
                        title={file.name}
                        data-opening={opening === file.id || undefined}
                        disabled={opening !== null}
                        leading={
                          <span className="share-card-mark">
                            <LargestIcon name={file.name} />
                          </span>
                        }
                        onClick={() => void open(file)}
                      >
                        <span className="share-card-name">{file.name}</span>
                        <span className="share-card-size">{size(Number(file.bytes))}</span>
                      </Button>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {people && (
              <section aria-labelledby={`${id}-helpers`}>
                <h3 id={`${id}-helpers`}>{t('shareHelpers')}</h3>
                <ul>
                  {view.helpers.map(({ id: key, name }) => {
                    const called = name ?? t('teamMemberUnnamed');
                    return (
                      <li key={key} className="share-card-row">
                        <span className="share-card-seat" aria-hidden="true">
                          {initials(called, null).slice(0, 1)}
                        </span>
                        <span className="share-card-name">{called}</span>
                      </li>
                    );
                  })}
                  {places.map((count, index) => (
                    <li key={`place-${index}`} className="share-card-row is-vacant">
                      <span className="share-card-seat" aria-hidden="true" />
                      <span className="share-card-name">
                        {t('shareHelperPlace')}
                        {count > 1 && ` × ${count}`}
                      </span>
                    </li>
                  ))}
                  {asksPlace && (
                    <li className="share-card-row">
                      <ShareAsk
                        className="is-start"
                        teamId={teamId}
                        wants={view.wantsSeats}
                        act={act}
                        seat
                      />
                    </li>
                  )}
                </ul>
              </section>
            )}
          </div>
        )}
      </div>
    </Card>
  );
}
