import {
  createElement,
  Fragment,
  lazy,
  Suspense,
  useRef,
  useState,
  type ReactNode,
  type RefObject
} from 'react';
import { createPortal } from 'react-dom';
import { layerHost } from '../../lib/layerHost';
import { ListChecks, ListPlus, type LucideIcon } from 'lucide-react';
import type { MaterialCategory, TeamPermissions } from '@video-compressor/shared';
import type { MenuEntry, MenuItem } from '../../components/ui/index';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { useToasts } from '../../components/toast';
import { creativeCountKey, fileCountKey, useI18n, videoCountKey } from '../../i18n';
import { useOptionalAgent } from '../../AgentContext';
import { useAgentLock } from '../../agent-lock/AgentLockProvider';
import { isR2Space } from '../../api/space-storage';
import { FolderPicker, type FolderPickerClient } from '../catalog/FolderPicker';
import { TagMenuPopover } from '../labels/MaterialTags';
import type { useOptionalAddToTask } from '../tasks/AddToTask';
import {
  MATERIAL_ACTION_BY_ID,
  isAgentLock,
  type ActionContext,
  type MaterialActionId,
  type MaterialRef
} from '../materials/actions';
import type { ProcessOrigin, ProcessableFolder, ScopeFile } from '../processing/processScope';
import { trackMaterialAction } from '../materials/materialActionAnalytics';
import { useOpenLinksOf } from '../materials/openLinks';
import { launchChoice, LAUNCH_MODE_ROW } from './SelectionLaunch';
import type { ExplorerClipboard } from './useExplorerClipboard';
import { useSelectionDownload } from './useSelectionDownload';

const CloseLinksDialog = lazy(() =>
  import('../materials/CloseLinksDialog').then(module => ({ default: module.CloseLinksDialog }))
);

/**
 * The little a selection needs to know about each thing in it — met in a folder (a row) or in
 * the search's results (a catalog item), which is why it is not either of those shapes.
 */
export interface SelectedMaterial {
  id: string;
  teamId: string;
  name: string;
  kind: string;
  category: MaterialCategory | null;
  parentFolderId?: string | null;
  /** Where the row has it: what decides whether the browser alone can download the file. */
  sizeBytes?: number | null;
  /** Its tag ids, where it came with them; read from the links where it did not. */
  labels?: readonly string[];
}

/** What a selection can be handed to — the same acts in the folder and in the results. */
export interface SelectionActs<T extends SelectedMaterial> {
  permissions: TeamPermissions | null;
  onCreateTask?: (assets: Array<{ id: string; name: string }>) => void;
  addToTask: ReturnType<typeof useOptionalAddToTask>;
  /** Opens the one processing dialog on the selection (070, T062). */
  onProcess?: (origin: ProcessOrigin) => void;
  onDownloadRestitched: (items: T[]) => void;
  onTrash: (items: T[]) => void;
  /** Moves things into a folder, with the toast and the way back; absent where nothing may move. */
  onMove?: (folderDriveId: string, ids: string[]) => void;
  /** What the folder picker walks; without it «Перемістити…» has nowhere to look. */
  browseClient?: FolderPickerClient;
  /** The explorer's clipboard: «Копіювати» and «Вирізати» are its ⌘C and ⌘X. */
  clipboard?: Pick<ExplorerClipboard, 'take'>;
  /** The folder open now, where a selected file's own folder is not known. */
  currentFolderId: string | null;
  /** The same folder by name, so the dialog can offer it beside the selection. */
  currentFolder?: ProcessableFolder | null;
}

/**
 * One act on a selection, as data (090, FR-010): the bar draws it as a button and the right-click
 * menu draws it as a row, from this one list — two lists of one surface drift apart.
 */
/** Where the acts are drawn, as the analytics event names it. */
type SelectionSurface = 'selection_bar' | 'selection_menu' | 'detail_pane';

export interface SelectionAction {
  id: 'launch' | 'process' | 'task' | 'tags' | 'move' | 'download' | 'trash';
  label: string;
  /** What the act takes when that is less than the whole selection: «2 відео». */
  taken?: string;
  icon: ReactNode;
  destructive?: boolean;
  /** Soty on a computer does it and is not here: the press explains instead (077). */
  locked?: boolean;
  /** What a press does; absent when the press only opens `submenu`. */
  run?: () => void;
  /** The variants of an act with more than one way to be done. */
  submenu?: MenuItem[];
  /** The press opens a window of its own, not a menu. */
  popup?: 'dialog';
}

export interface SelectionActionList {
  /** «Обрано: N». */
  heading: string;
  actions: SelectionAction[];
  /** The acts a selection needs less often: «Більше». */
  more: MenuItem[];
  /** What the acts open — the folder picker, the tag menu. Rendered by whoever shows the list. */
  dialogs: ReactNode;
  /** Where the tag menu opens from when the press came from the bar. */
  tagsAnchor: RefObject<HTMLSpanElement | null>;
  /** The same acts as rows of a menu opened at a point, headed by the count. */
  menuEntries: (at: { x: number; y: number }) => MenuEntry[];
}

/**
 * What each row of the selection's acts is called in the analytics event (090, FR-017): the
 * registry's word where the act is one of the registry's, the folder's own word for «Вибрати все».
 * A row not named here sends nothing.
 */
const EVENT_ACTION_OF_ROW: Record<string, string> = {
  'launch:quick': 'launchQuick',
  'launch:full': 'launchFull',
  process: 'process',
  'task:create': 'createTask',
  'task:add': 'addToTask',
  tags: 'tags',
  move: 'move',
  download: 'download',
  'download:clean': 'download',
  'download:original': 'downloadWithMetadata',
  'download:restitched': 'downloadRestitched',
  trash: 'trash',
  'select-all': 'select_all',
  copy: 'copyToClipboard',
  cut: 'cutToClipboard',
  'close-links': 'closeLink'
};

const iconOf = (id: MaterialActionId): ReactNode => {
  const Icon = MATERIAL_ACTION_BY_ID.get(id)!.icon;
  return createElement(Icon, { size: ICON_SIZE, strokeWidth: ICON_STROKE, 'aria-hidden': true });
};

const glyph = (Icon: LucideIcon): ReactNode =>
  createElement(Icon, { size: ICON_SIZE, strokeWidth: ICON_STROKE, 'aria-hidden': true });

function refOf(item: SelectedMaterial): MaterialRef {
  return {
    id: item.id,
    teamId: item.teamId,
    name: item.name,
    kind: item.kind === 'folder' ? 'folder' : 'file',
    category: item.category,
    parentFolderId: item.parentFolderId ?? null,
    sizeBytes: item.sizeBytes ?? null,
    availability: 'ready'
  };
}

export function scopeFileOf(item: SelectedMaterial, currentFolderId: string | null): ScopeFile {
  return {
    id: item.id,
    name: item.name,
    category: item.category,
    parentFolderId: item.parentFolderId ?? currentFolderId ?? null
  };
}

/**
 * What to do with a selection, as one list (090, FR-010): «Запуск ▾ · Обробити · До завдання ▾ ·
 * Теги · Перемістити… · Скачати ▾ · Видалити», and under «Більше» what is needed less often. The
 * bar and the right-click menu draw it; an act that takes only part of the selection says how
 * many, and one that takes all of it says nothing.
 */
export function useSelectionActions<T extends SelectedMaterial>({
  items,
  selectable,
  onSelectAll,
  acts,
  surface = 'selection_bar'
}: {
  items: readonly T[];
  /** What select-all would take; offered while some of it is not checked yet. */
  selectable: readonly { id: string }[];
  onSelectAll: () => void;
  acts: SelectionActs<T>;
  surface?: 'selection_bar' | 'detail_pane';
}): SelectionActionList {
  const { t, language } = useI18n();
  const { push } = useToasts();
  const agent = useOptionalAgent();
  const agentLock = useAgentLock();
  const selectionDownload = useSelectionDownload({
    onNeedsApp: ability => agentLock.explain({ subject: t('materialActionDownload'), ability })
  });
  const [moving, setMoving] = useState(false);
  const [closingLinks, setClosingLinks] = useState(false);
  useOpenLinksOf(
    items[0]?.teamId,
    items.map(item => item.id)
  );
  const [tagsOpen, setTagsOpen] = useState(false);
  const [tagsAt, setTagsAt] = useState<{ x: number; y: number } | null>(null);
  const tagsAnchor = useRef<HTMLSpanElement>(null);
  const tagsPoint = useRef<HTMLSpanElement>(null);
  const { permissions } = acts;

  const checked = new Set(items.map(item => item.id));
  const videos = items.filter(item => item.category === 'video');
  /*
   * What the batch can actually take. A folder, a transcript or an image can be checked like
   * anything else, and passing those on gave a window titled "Обробка: обрано 1" that scanned
   * nothing and then said "everything is already current".
   */
  const processable = items.filter(
    item => item.category === 'video' || item.category === 'landing'
  );

  const context: ActionContext = {
    host: 'selection',
    permissions,
    isOwner: false,
    currentFolderId: acts.currentFolderId,
    // The real answer (077). It was a constant `ready`: every act Soty does stood enabled on
    // the bar and failed after the press.
    agentAvailability: agent?.teamWorkspaceAvailability ?? 'ready',
    storageConnected: true,
    restitchConfigured: true,
    catalogSettingsReady: true,
    selectionSize: items.length
  };
  /** Whether the registry offers this act on any of the selection, and lets this member run it. */
  const offers = (id: MaterialActionId, among: readonly T[] = items) => {
    const action = MATERIAL_ACTION_BY_ID.get(id);
    if (!action || among.length === 0) return false;
    return among.some(item => {
      const ref = refOf(item);
      if (!action.applies(ref, context)) return false;
      const availability = action.available(ref, context);
      // The agent and the storage are asked when the act starts; only a permission is final.
      return availability.ok || availability.reason !== 'NO_PERMISSION';
    });
  };
  /**
   * Soty on a computer does this act, and is not here (077): every item it would take is
   * locked for that one reason. Drawn as a lock; the press opens the explanation.
   */
  const lockedFor = (id: MaterialActionId, among: readonly T[] = items) => {
    const action = MATERIAL_ACTION_BY_ID.get(id);
    if (!action) return false;
    const taken = among.map(refOf).filter(ref => action.applies(ref, context));
    return taken.length > 0 && taken.every(ref => isAgentLock(action.available(ref, context)));
  };
  /** What the browser can download on its own — counted before the press, not after. */
  const downloadableHere = (id: 'download' | 'downloadWithMetadata') => {
    const action = MATERIAL_ACTION_BY_ID.get(id)!;
    // A file the clean download does not concern (a document) is the plain download's.
    const plain = MATERIAL_ACTION_BY_ID.get('download')!;
    return items.filter(item => {
      const ref = refOf(item);
      if (ref.kind === 'folder') return context.agentAvailability === 'ready';
      const asked = action.applies(ref, context) ? action : plain;
      return !isAgentLock(asked.available(ref, context));
    });
  };
  const assets = () => items.map(item => ({ id: item.id, name: item.name }));
  const partOf = (here: number) =>
    here > 0 && here < items.length
      ? t('teamSelectionTakenOf', { here, total: items.length })
      : undefined;

  const list: SelectionAction[] = [];

  /**
   * One choice made on the selection, told once (090, FR-017). The bar and the right-click menu
   * draw the same acts; what tells them apart is the surface they are drawn on, so the wrapping
   * happens where each is handed out and the acts above stay as they were.
   */
  const say = (row: string, surface: SelectionSurface, blocked: boolean) => {
    const action = EVENT_ACTION_OF_ROW[row];
    if (action)
      trackMaterialAction({
        action,
        surface,
        count: items.length,
        teamId: items[0]?.teamId,
        blocked
      });
  };
  const trackedRow = (item: MenuItem, surface: SelectionSurface): MenuItem => {
    if (item.submenu)
      return {
        ...item,
        submenu: item.submenu.map(sub =>
          typeof sub === 'object' && 'id' in sub ? trackedRow(sub, surface) : sub
        )
      };
    const { onSelect } = item;
    if (!onSelect) return item;
    return {
      ...item,
      onSelect: () => {
        say(item.id, surface, Boolean(item.locked));
        onSelect();
      }
    };
  };
  const trackedAct = (
    action: SelectionAction,
    surface: SelectionSurface,
    row: string = action.id
  ): SelectionAction => {
    const { run } = action;
    return {
      ...action,
      ...(action.submenu ? { submenu: action.submenu.map(item => trackedRow(item, surface)) } : {}),
      ...(run
        ? {
            run: () => {
              say(row, surface, Boolean(action.locked));
              run();
            }
          }
        : {})
    };
  };

  // Запуск ▾ — the checked videos (or pictures) as the creatives of a new launch.
  const launch = launchChoice(items, permissions);
  if (launch) {
    list.push({
      id: 'launch',
      label: t('materialActionLaunch'),
      taken:
        launch.taken.length < items.length
          ? t(creativeCountKey(language, launch.taken.length), { count: launch.taken.length })
          : undefined,
      icon: iconOf('launchQuick'),
      submenu: launch.modes.map(mode => {
        const { labelKey, icon } = LAUNCH_MODE_ROW[mode];
        return {
          id: `launch:${mode}`,
          label: t(labelKey),
          icon: glyph(icon),
          onSelect: () => launch.start(mode)
        };
      })
    });
  }

  // Обробити
  if (acts.onProcess && permissions?.process && processable.length > 0) {
    const run = acts.onProcess;
    const locked = lockedFor('process', processable);
    list.push({
      id: 'process',
      label: t('materialActionProcess'),
      taken:
        processable.length < items.length
          ? t(
              processable.every(item => item.category === 'video')
                ? videoCountKey(language, processable.length)
                : fileCountKey(language, processable.length),
              { count: processable.length }
            )
          : undefined,
      icon: iconOf('process'),
      locked,
      run: () =>
        locked
          ? agentLock.explain({ subject: t('materialActionProcess') })
          : /* The bound (500 files) is the dialog's to say now, before Start (070, T061). */
            run({
              intent: 'process',
              initial: 'selection',
              selection: processable.map(item => scopeFileOf(item, acts.currentFolderId)),
              picked: items.length,
              folder: acts.currentFolder ?? null,
              space: true
            })
    });
  }

  // До завдання ▾ — «Нове завдання», «Наявне завдання…»; one of them alone keeps its full name.
  const createTask = acts.onCreateTask && offers('createTask') ? acts.onCreateTask : null;
  const addToTask = acts.addToTask && offers('addToTask') ? acts.addToTask : null;
  if (createTask && addToTask) {
    list.push({
      id: 'task',
      label: t('materialActionToTask'),
      icon: glyph(ListPlus),
      submenu: [
        {
          id: 'task:create',
          label: t('materialActionCreateTaskShort'),
          icon: iconOf('createTask'),
          onSelect: () => createTask(assets())
        },
        {
          id: 'task:add',
          label: t('materialActionAddToTaskShort'),
          icon: iconOf('addToTask'),
          onSelect: () => addToTask(assets())
        }
      ]
    });
  } else if (createTask || addToTask) {
    list.push({
      id: 'task',
      label: t(createTask ? 'materialActionCreateTask' : 'materialActionAddToTask'),
      icon: iconOf(createTask ? 'createTask' : 'addToTask'),
      run: () => (createTask ?? addToTask)?.(assets())
    });
  }

  // Теги
  if (permissions?.edit) {
    list.push({
      id: 'tags',
      label: t('materialActionTags'),
      icon: iconOf('tags'),
      popup: 'dialog',
      run: () => {
        setTagsAt(null);
        setTagsOpen(value => !value);
      }
    });
  }

  // Перемістити…
  if (permissions?.edit && acts.onMove && acts.browseClient && offers('move')) {
    list.push({
      id: 'move',
      label: t('materialActionMove'),
      icon: iconOf('move'),
      popup: 'dialog',
      run: () => setMoving(true)
    });
  }

  // Скачати ▾ — «Скачати», «З метаданими», «Перезашите»; one alone keeps its full name.
  if (permissions?.download && items.length > 0) {
    const clean = downloadableHere('download');
    const original = downloadableHere('downloadWithMetadata');
    const restitchLocked = lockedFor('downloadRestitched', videos);
    const variants: MenuItem[] = [
      {
        id: 'download:clean',
        label: t('materialActionDownload'),
        icon: iconOf('download'),
        locked: clean.length === 0,
        note: clean.length === 0 ? t('agentLockNote') : undefined,
        onSelect: () =>
          clean.length === 0
            ? agentLock.explain({ subject: t('materialActionDownload') })
            : void selectionDownload.download(clean, 'clean', {
                heldBack: items.length - clean.length
              })
      },
      ...(offers('downloadWithMetadata')
        ? [
            {
              id: 'download:original',
              label: t('materialActionDownloadWithMetadataShort'),
              icon: iconOf('downloadWithMetadata'),
              locked: original.length === 0,
              note:
                original.length === 0
                  ? t('agentLockNote')
                  : partOf(original.length)
                    ? t('teamSelectionDownloadHereLabel', {
                        here: original.length,
                        total: items.length
                      })
                    : undefined,
              onSelect: () =>
                original.length === 0
                  ? agentLock.explain({ subject: t('materialActionDownloadWithMetadata') })
                  : void selectionDownload.download(original, 'original', {
                      heldBack: items.length - original.length
                    })
            }
          ]
        : [])
    ];
    if (offers('downloadRestitched', videos)) {
      variants.push({
        id: 'download:restitched',
        label: t('materialActionDownloadRestitchedShort'),
        icon: iconOf('downloadRestitched'),
        locked: restitchLocked,
        note: restitchLocked ? t('agentLockNote') : undefined,
        onSelect: () =>
          restitchLocked
            ? agentLock.explain({ subject: t('materialActionDownloadRestitched') })
            : acts.onDownloadRestitched(videos)
      });
    }
    list.push({
      id: 'download',
      label: t('materialActionDownload'),
      taken: partOf(clean.length),
      icon: iconOf('download'),
      locked: variants.length === 1 && clean.length === 0,
      ...(variants.length > 1
        ? { submenu: variants }
        : {
            run: () =>
              clean.length === 0
                ? agentLock.explain({ subject: t('materialActionDownload') })
                : void selectionDownload.download(clean, 'clean', {
                    heldBack: items.length - clean.length
                  })
          })
    });
  }

  // Видалити
  if (offers('trash')) {
    list.push({
      id: 'trash',
      label: t('materialActionTrash'),
      icon: iconOf('trash'),
      destructive: true,
      run: () => acts.onTrash([...items])
    });
  }

  // Більше
  const more: MenuItem[] = [];
  if (selectable.some(item => !checked.has(item.id))) {
    more.push({
      id: 'select-all',
      label: t('selectAll'),
      icon: glyph(ListChecks),
      onSelect: onSelectAll
    });
  }
  const take = (mode: 'copy' | 'cut') => {
    acts.clipboard?.take(
      mode,
      items.map(item => ({
        id: item.id,
        name: item.name,
        kind: item.kind,
        category: item.category,
        sourceFolderId: item.parentFolderId ?? acts.currentFolderId ?? null
      }))
    );
    // The same word as ⌘C and ⌘X say.
    push({
      tone: 'success',
      text: t(mode === 'copy' ? 'teamExplorerCopiedCount' : 'teamExplorerCutCount', {
        count: items.length
      })
    });
  };
  if (acts.clipboard && permissions?.upload) {
    more.push({
      id: 'copy',
      label: t('materialActionCopy'),
      icon: iconOf('copyToClipboard'),
      onSelect: () => take('copy')
    });
  }
  if (acts.clipboard && permissions?.edit) {
    more.push({
      id: 'cut',
      label: t('materialActionCut'),
      icon: iconOf('cutToClipboard'),
      onSelect: () => take('cut')
    });
  }

  // Only while something chosen has a link this member may close.
  if (offers('closeLink')) {
    more.push({
      id: 'close-links',
      label: t('materialActionCloseLinks'),
      icon: iconOf('closeLink'),
      onSelect: () => setClosingLinks(true)
    });
  }

  /** Whether a folder picked as the destination is one of the selected folders, or inside one. */
  const landsInsideSelection = async (destinationId: string): Promise<boolean> => {
    const folders = items.filter(item => item.kind === 'folder');
    if (folders.length === 0 || destinationId === 'root') return false;
    const nodes =
      (await acts.browseClient?.listFolderTree?.(items[0]!.teamId).catch(() => null)) ?? [];
    const byKey = new Map<string, (typeof nodes)[number]>();
    for (const node of nodes) {
      byKey.set(node.driveFileId, node);
      byKey.set(node.id, node);
    }
    const ownKeys = new Set<string>();
    for (const folder of folders) {
      const own = byKey.get(folder.id);
      for (const key of [folder.id, own?.id, own?.driveFileId]) if (key) ownKeys.add(key);
    }
    let cursor = byKey.get(destinationId);
    if (!cursor) return ownKeys.has(destinationId);
    for (let steps = 0; cursor && steps < 1000; steps += 1) {
      if (ownKeys.has(cursor.id) || ownKeys.has(cursor.driveFileId)) return true;
      cursor = cursor.parentFolderId ? byKey.get(cursor.parentFolderId) : undefined;
    }
    return false;
  };

  const first = items[0];
  const commonFolder =
    first !== undefined &&
    first.parentFolderId !== undefined &&
    items.every(item => item.parentFolderId === first.parentFolderId)
      ? first.parentFolderId
      : undefined;
  const dialogs: ReactNode =
    first === undefined
      ? null
      : createElement(
          Fragment,
          null,
          moving && acts.browseClient && acts.onMove
            ? createElement(FolderPicker, {
                teamId: first.teamId,
                client: acts.browseClient,
                title:
                  items.length === 1
                    ? t('teamFileMoveTitle', { name: first.name })
                    : t('teamFileMoveManyTitle', { count: items.length }),
                // Opens where the selection lies (090, FR-034); selections from several folders
                // (search results) have no common one and start at the root.
                ...(commonFolder === undefined
                  ? {}
                  : { startFolderId: commonFolder, currentFolderId: commonFolder }),
                allowCreate: isR2Space(first.teamId),
                onClose: () => setMoving(false),
                onSelect: (folder: { id: string; name: string }) => {
                  setMoving(false);
                  void landsInsideSelection(folder.id).then(inside => {
                    if (inside) push({ tone: 'error', text: t('teamFolderMoveIntoItself') });
                    else
                      acts.onMove?.(
                        folder.id,
                        items.map(item => item.id)
                      );
                  });
                }
              })
            : null,
          closingLinks
            ? createElement(
                Suspense,
                { fallback: null },
                createElement(CloseLinksDialog, {
                  teamId: first.teamId,
                  materials: items,
                  onClose: () => setClosingLinks(false)
                })
              )
            : null,
          tagsAt
            ? createPortal(
                createElement('span', {
                  ref: tagsPoint,
                  'aria-hidden': true,
                  style: {
                    position: 'absolute',
                    left: tagsAt.x + window.scrollX,
                    top: tagsAt.y + window.scrollY,
                    width: 0,
                    height: 0
                  }
                }),
                layerHost()
              )
            : null,
          createElement(TagMenuPopover, {
            open: tagsOpen,
            onClose: () => setTagsOpen(false),
            anchor: tagsAt ? tagsPoint : tagsAnchor,
            label: t('materialActionTags'),
            teamId: first.teamId,
            targets: items
          })
        );

  /** The one «До завдання» without a submenu is whichever of the two it stands for. */
  const rowOf = (action: SelectionAction) =>
    action.id === 'task' && !action.submenu ? (createTask ? 'task:create' : 'task:add') : action.id;
  const barActions = list.map(action => trackedAct(action, surface, rowOf(action)));
  const barMore = more.map(item => trackedRow(item, surface));

  const menuEntries = (at: { x: number; y: number }): MenuEntry[] => {
    const row = (raw: SelectionAction): MenuItem => {
      const action = trackedAct(raw, 'selection_menu', rowOf(raw));
      return {
        id: action.id,
        label: action.taken ? `${action.label} · ${action.taken}` : action.label,
        icon: action.icon,
        destructive: action.destructive,
        locked: action.locked,
        note: action.locked ? t('agentLockNote') : undefined,
        ...(action.submenu
          ? { submenu: action.submenu }
          : {
              onSelect:
                action.id === 'tags'
                  ? () => {
                      say('tags', 'selection_menu', false);
                      setTagsAt(at);
                      setTagsOpen(true);
                    }
                  : action.run
            })
      };
    };
    return [
      { heading: t('teamExplorerSelectedCount', { count: items.length }) },
      ...list.map(row),
      ...(more.length > 0 ? (['separator'] as const) : []),
      ...more.map(item => trackedRow(item, 'selection_menu'))
    ];
  };

  return {
    heading: t('teamExplorerSelectedCount', { count: items.length }),
    actions: barActions,
    more: barMore,
    dialogs,
    tagsAnchor,
    menuEntries
  };
}
