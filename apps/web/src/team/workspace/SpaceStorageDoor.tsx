import { HardDrive } from 'lucide-react';
import { spaceStorageTotal } from '@video-compressor/shared';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { Button, StorageLine } from '../../components/ui/index';
import { storageLevelOf, useSpaceStorage, useStorageWords } from '../storage/useSpaceStorage';

/** Every open window of the space shows it, so an upload of many files is not a read for each. */
const PACE_MS = 15_000;

/**
 * How much of the space's storage is used, in its header (owner, 2026-12-28): whoever is in the
 * space sees it, a viewer too, and a press opens the memory window. It always speaks of the whole
 * space, also to somebody whose own window is a share of the team's pool.
 */
export function SpaceStorageDoor({
  teamId,
  open,
  onOpen
}: {
  teamId: string;
  open: boolean;
  onOpen: () => void;
}) {
  const words = useStorageWords();
  const { t } = words;
  const { summary } = useSpaceStorage(teamId, { paceMs: PACE_MS });
  const space = spaceStorageTotal(summary);
  // A server that tells only the share: its number under this name would be another number.
  if (summary && !space) return null;
  const name = t('spaceStorageTitle');
  return (
    <Button
      size="sm"
      variant="outline"
      color="neutral"
      className="team-space-shell-pill team-space-storage"
      title={space ? `${name}. ${words.summaryLine(space)}` : name}
      aria-label={space ? `${name}. ${words.summaryLine(space)}` : name}
      aria-haspopup="dialog"
      aria-expanded={open}
      leading={<HardDrive size={ICON_SIZE} strokeWidth={ICON_STROKE} />}
      onClick={onOpen}
    >
      <StorageLine
        usedBytes={Number(space?.usedBytes ?? 0)}
        capacityBytes={Number(space?.capacityBytes ?? 0)}
        level={storageLevelOf(space)}
        text={space ? words.shortLine(space) : name}
      />
    </Button>
  );
}
