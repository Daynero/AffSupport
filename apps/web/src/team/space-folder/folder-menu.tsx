import { FolderOpen, HardDrive, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import type { MenuEntry } from '../../components/ui/index';
import { fileCountKey, type Language, type TranslationKey } from '../../i18n';
import { SpaceFolderCount } from './SpaceFolderCount';
import type { SpaceFolderOffer } from './useSpaceFolderEntry';

/** What the header of a space shows of its folder. */
export interface SpaceFolderMenu {
  /** None where the page may not speak of the folder. */
  rows: readonly MenuEntry[];
  /** The number of stuck files, for the corner of «Простір»: it comes and goes by itself. */
  count: ReactNode;
  /** A name with that number said aloud; `null` while nothing is stuck. */
  counted: ((name: string) => string) | null;
}

const icon = (Icon: LucideIcon) => (
  <Icon size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
);

export function folderMenu(
  offer: SpaceFolderOffer | undefined,
  t: (key: TranslationKey, values?: Record<string, string | number>) => string,
  language: Language
): SpaceFolderMenu {
  const stuck = offer?.stuck ?? 0;
  const counted = stuck
    ? (name: string) =>
        t('teamSpaceFolderStuck', {
          name,
          files: t(fileCountKey(language, stuck), { count: stuck })
        })
    : null;
  const title = t('teamSpaceFolderTitle');
  const rows: MenuEntry[] = [];
  if (offer)
    rows.push({
      id: 'folder',
      label: t('teamSpaceFolderOpen'),
      icon: icon(FolderOpen),
      onSelect: offer.onOpen
    });
  if (offer?.onStatus)
    rows.push({
      id: 'folder-status',
      label: title,
      ariaLabel: counted?.(title),
      icon: icon(HardDrive),
      trailing: stuck ? <SpaceFolderCount value={stuck} /> : undefined,
      onSelect: offer.onStatus
    });
  return { rows, count: <SpaceFolderCount value={stuck} />, counted };
}
