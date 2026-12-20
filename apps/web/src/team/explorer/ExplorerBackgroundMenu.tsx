import { useEffect, useRef, useState, type RefObject } from 'react';
import {
  ClipboardPaste,
  FolderPlus,
  FolderUp,
  ListChecks,
  Upload,
  type LucideIcon
} from 'lucide-react';
import type { TeamMaterialRow } from '@video-compressor/shared';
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

/** Text the reader has selected, a link, a field: the browser's own menu belongs there. */
const NATIVE_TARGETS = 'input, textarea, select, [contenteditable="true"], a[href]';
/** What is already a control, so the press on it is that control's. */
const CONTROLS =
  'button, [role="button"], [role="menu"], [role="dialog"], thead, [role="columnheader"]';

/**
 * Where a right-click in the folder's list or grid goes (090, FR-007, FR-008):
 *
 * - on one of several checked things — the selection's menu, headed by the count;
 * - on a thing that is not checked, while something is — the selection narrows to that one, and
 *   the thing's own menu opens, as it always did;
 * - on the empty place, beside the tiles or below the last row — the open folder's menu, when
 *   it has anything to offer and this is not the trash or a search.
 *
 * It listens on the zone in the capture phase, ahead of the row's own menu, and takes the click
 * only in the first and the last case. The browser's own menu stays on fields, links and
 * selected text.
 */
export function useExplorerContextRouting({
  zoneRef,
  contentRef,
  enabled,
  rows,
  checked,
  replaceSelection,
  background
}: {
  zoneRef: RefObject<HTMLElement | null>;
  contentRef: RefObject<HTMLElement | null>;
  /** The folder screen: not the trash, not a search. */
  enabled: boolean;
  rows: readonly TeamMaterialRow[];
  checked: ReadonlyMap<string, TeamMaterialRow>;
  replaceSelection: (rows: readonly TeamMaterialRow[]) => void;
  /** Whether the empty place has any act to offer right now. */
  background: () => boolean;
}) {
  const [selectionAt, setSelectionAt] = useState<{ x: number; y: number } | null>(null);
  const [backgroundAt, setBackgroundAt] = useState<{ x: number; y: number } | null>(null);
  const latest = useRef({ enabled, rows, checked, replaceSelection, background });
  latest.current = { enabled, rows, checked, replaceSelection, background };

  useEffect(() => {
    const zone = zoneRef.current;
    if (!zone) return;
    const onContextMenu = (event: MouseEvent) => {
      const now = latest.current;
      if (!now.enabled) return;
      const target = event.target instanceof Element ? event.target : null;
      if (!target || target.closest(NATIVE_TARGETS)) return;
      if ((window.getSelection?.()?.toString() ?? '').trim() !== '') return;
      const content = contentRef.current;
      const at = { x: event.clientX, y: event.clientY };
      const rowEl = target.closest<HTMLElement>('[data-material-id]');
      if (rowEl) {
        const id = rowEl.dataset.materialId;
        const row = now.rows.find(candidate => candidate.id === id);
        if (!row || (content && !content.contains(rowEl))) return;
        if (now.checked.has(row.id)) {
          if (now.checked.size < 2) return;
          event.preventDefault();
          event.stopPropagation();
          setBackgroundAt(null);
          setSelectionAt(at);
          return;
        }
        // The thing's own menu follows; the selection is only this thing from now on. The pane is
        // not opened by a right-click: it would move the list under the menu.
        if (now.checked.size > 0) now.replaceSelection([row]);
        return;
      }
      if (target.closest(CONTROLS)) return;
      if (!(target === zone || content?.contains(target))) return;
      if (!now.background()) return;
      event.preventDefault();
      event.stopPropagation();
      setSelectionAt(null);
      setBackgroundAt(at);
    };
    zone.addEventListener('contextmenu', onContextMenu, true);
    return () => zone.removeEventListener('contextmenu', onContextMenu, true);
  }, [zoneRef, contentRef]);

  return {
    selectionAt,
    backgroundAt,
    closeSelection: () => setSelectionAt(null),
    closeBackground: () => setBackgroundAt(null)
  };
}
