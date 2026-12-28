import type { SpaceStorageSummary } from '@video-compressor/shared';
import { StorageLine } from '../../components/ui/index';
import { storageLevelOf, useStorageWords } from './useSpaceStorage';

/** Beside one's own share: what the whole space holds and has, in one line. */
export function WholeSpaceLine({ summary }: { summary: SpaceStorageSummary | null }) {
  const words = useStorageWords();
  const space = summary?.space;
  if (!space) return null;
  return (
    <div className="space-storage-whole" data-testid="space-storage-whole">
      <span className="space-storage-whole-name">{words.t('spaceStorageTitle')}</span>
      <StorageLine
        usedBytes={Number(space.usedBytes)}
        capacityBytes={Number(space.capacityBytes)}
        level={storageLevelOf(space)}
        text={words.summaryLine(space)}
      />
    </div>
  );
}
