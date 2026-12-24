import type { ReactNode } from 'react';
import type { SpaceStorageCategory, SpaceStorageView } from '@video-compressor/shared';
import { StorageMeter } from '../../components/ui/index';
import {
  STORAGE_CATEGORY_LABEL,
  STORAGE_LEVEL_LABEL,
  storageLevelOf,
  useStorageWords
} from './useSpaceStorage';

/** From here the warmth starts, and here it is whole: a little above the average stays calm. */
const HEAT_FROM = 10;
const HEAT_FULL = 100;

/**
 * The scale of a space's storage in the words of whoever looks: the owner sees all of it against
 * what is paid for, a buyer among buyers their own files against the team's average.
 */
export function StorageScale({
  view,
  heading,
  ...rest
}: {
  view: SpaceStorageView;
  heading?: ReactNode;
  compact?: boolean;
  summaryHidden?: boolean;
  selected?: SpaceStorageCategory | null;
  onSelect?: (category: SpaceStorageCategory) => void;
  className?: string;
}) {
  const words = useStorageWords();
  const { t } = words;
  const level = storageLevelOf(view);
  const { segments } = view.scope === 'own' ? view.own : view.summary;
  const shared = {
    ...rest,
    heading,
    level,
    segments: segments.map(segment => ({
      category: segment.category,
      label: t(STORAGE_CATEGORY_LABEL[segment.category]),
      bytes: Number(segment.bytes)
    })),
    formatBytes: words.bytes,
    formatShare: words.share
  };
  const labels = {
    name: t('spaceStorageTitle'),
    summary: words.statusLine(view),
    reserved: t('spaceStorageReserved')
  };
  if (view.scope === 'space')
    return (
      <StorageMeter
        {...shared}
        reservedBytes={Number(view.summary.reservedBytes)}
        capacityBytes={Number(view.summary.capacityBytes)}
        labels={{
          ...labels,
          free: t('spaceStorageFree'),
          ...(level === 'ok' ? {} : { level: t(STORAGE_LEVEL_LABEL[level]) })
        }}
      />
    );
  const { own } = view;
  const over = own.overPercent;
  const block = words.ownBlock(own);
  const mark = words.overLine(own);
  return (
    <StorageMeter
      {...shared}
      reservedBytes={0}
      capacityBytes={Number(own.usedBytes)}
      mark={
        over === null
          ? null
          : { at: 100 / (100 + over), heat: (over - HEAT_FROM) / (HEAT_FULL - HEAT_FROM) }
      }
      labels={{ ...labels, ...(block ? { level: block } : {}), ...(mark ? { mark } : {}) }}
    />
  );
}
