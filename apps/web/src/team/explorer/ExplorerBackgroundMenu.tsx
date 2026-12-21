import {
  ClipboardPaste,
  FolderPlus,
  FolderUp,
  ListChecks,
  Upload,
  type LucideIcon
} from 'lucide-react';
import { ContextMenu, type MenuEntry } from '../../components/ui/index';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { useI18n, type Translate } from '../../i18n';
import { formatShortcut } from '../palette/shortcuts';
import { useOptionalTeam } from '../TeamContext';
import { trackMaterialAction } from '../materials/materialActionAnalytics';

/** What the empty place of a folder can offer; each is absent when it cannot be done. */
export interface BackgroundMenuActs {
  /** The reader may put things here: «Нова папка», «Завантажити файли…», «Завантажити папку…». */
  canUpload: boolean;
  /** Something lies on the clipboard and the reader may put it down. */
  canPaste: boolean;
  /** Some of the folder's rows are not checked yet. */
  canSelectAll: boolean;
  onCreateFolder: () => void;
  /** The toolbar's own picker: one way to upload, not a copy of it. */
  onUploadFiles: () => void;
  onUploadFolder: () => void;
  onPaste: () => void;
  onSelectAll: () => void;
}

const glyph = (Icon: LucideIcon) => (
  <Icon size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
);

/**
 * The menu of the folder that is open (090, FR-007): «Нова папка · Завантажити файли… ·
 * Завантажити папку… | Вставити | Вибрати все». The blocks are told apart by a line and nothing
 * else; an act that cannot be done here is not in it.
 */
export function backgroundMenuEntries(
  acts: BackgroundMenuActs,
  t: Translate,
  /** The open space, so a choice can say R2 or Drive (090, FR-017); the count check needs none. */
  teamId?: string | null
): MenuEntry[] {
  const chosen = (action: string, run: () => void) => () => {
    trackMaterialAction({ action, surface: 'background_menu', teamId });
    run();
  };
  const blocks: MenuEntry[][] = [];
  if (acts.canUpload) {
    blocks.push([
      {
        id: 'create-folder',
        label: t('teamExplorerCreateFolder'),
        icon: glyph(FolderPlus),
        onSelect: chosen('new_folder', acts.onCreateFolder)
      },
      {
        id: 'upload-files',
        label: t('teamExplorerBackgroundUploadFiles'),
        icon: glyph(Upload),
        onSelect: chosen('upload_files', acts.onUploadFiles)
      },
      {
        id: 'upload-folder',
        label: t('teamExplorerBackgroundUploadFolder'),
        icon: glyph(FolderUp),
        onSelect: chosen('upload_folder', acts.onUploadFolder)
      }
    ]);
  }
  if (acts.canPaste) {
    blocks.push([
      {
        id: 'paste',
        label: t('materialActionPasteInto'),
        icon: glyph(ClipboardPaste),
        shortcut: formatShortcut('mod+v'),
        onSelect: chosen('paste', acts.onPaste)
      }
    ]);
  }
  if (acts.canSelectAll) {
    blocks.push([
      {
        id: 'select-all',
        label: t('selectAll'),
        icon: glyph(ListChecks),
        shortcut: formatShortcut('mod+a'),
        onSelect: chosen('select_all', acts.onSelectAll)
      }
    ]);
  }
  return blocks.flatMap((block, index) => (index === 0 ? block : ['separator' as const, ...block]));
}

export function ExplorerBackgroundMenu({
  at,
  onClose,
  acts
}: {
  at: { x: number; y: number } | null;
  onClose: () => void;
  acts: BackgroundMenuActs;
}) {
  const { t } = useI18n();
  const teamId = useOptionalTeam()?.activeTeamId;
  return (
    <ContextMenu
      at={at}
      onClose={onClose}
      label={t('teamExplorerBackgroundMenu')}
      minWidth={224}
      items={at ? backgroundMenuEntries(acts, t, teamId) : []}
    />
  );
}
