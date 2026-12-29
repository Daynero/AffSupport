import { useEffect, useState } from 'react';
import type {
  TeamAnalyticsStorage,
  TeamMaterialRow,
  TeamPermissions
} from '@video-compressor/shared';
import type { FolderPickerClient } from '../catalog/FolderPicker';
import type { MaterialActionsClient } from '../catalog/useMaterialActions';
import { useExplorer } from './ExplorerProvider';
import { EXPLORER_RENAME_EVENT } from './detailsPane';
import { useSelectionDownload } from './useSelectionDownload';
import { teamApi } from '../../api/team';
import { useOptionalAgent } from '../../AgentContext';
import { useToasts } from '../../components/toast';
import { useI18n } from '../../i18n';
import { IconButton } from '../../components/ui/index';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { teamErrorMessageFor } from '../errors';
import { useTeam } from '../TeamContext';
import { MaterialActionMenu } from '../materials/MaterialActionMenu';
import { refreshOpenLinks } from '../materials/openLinks';
import { useMaterialActionHost } from '../materials/MaterialActionHost';
import {
  useMaterialActionList,
  withActionAfter,
  withActionLabel
} from '../materials/useMaterialActionList';
import { useCatalogAddress } from '../product-catalog/useCatalogAddress';
import { useOptionalAddToTask } from '../tasks/AddToTask';
import { useGivenInserts } from '../inserts/givenStore';
import { spaceRouteFor } from '../SpaceSettingsLink';
import { navigateTo } from '../../lib/navigation';
import { spaceOf, type ActionContext } from '../materials/actions';
import { materialRefOf } from './rowMaterialRef';
import { startInlineRename } from './inlineRename';

/** A catalog file carries its video's name and this ending; an extension may follow. */
const CATALOG_NAME = /_catalog(\.[a-z0-9]+)?$/iu;

/**
 * The per-row actions of the explorer (011 FR-025, on the shared surface in 024).
 *
 * It used to be its own menu, with its own wording and its own order, and the
 * same file wore a different set of them in the search results and a third on a
 * task. Now the row renders the one registry, so a video offers the same things
 * in the same order wherever it is met — and the rename form and the folder
 * picker live in the host rather than inside a menu that unmounts under them.
 */
export interface RowActionsProps {
  teamId: string;
  /**
   * Copy, cut and paste as menu items (024, FR-055).
   *
   * The shell owns the clipboard — a paste lands in the folder it is looking
   * at, and it outlives every row that scrolls past — so the row is handed the
   * two verbs rather than the state.
   */
  clipboard?: {
    take: (mode: 'copy' | 'cut', row: TeamMaterialRow) => void;
    /** Absent when there is nothing to paste; the registry drops the action. */
    pasteInto?: (row: TeamMaterialRow) => void;
  };
  permissions: TeamPermissions;
  browseClient: FolderPickerClient;
  actionsClient?: MaterialActionsClient;
  storageKind: TeamAnalyticsStorage | null;
  onChanged: () => void;
  onProcess?: (row: TeamMaterialRow) => void;
  /** Queue this video's transcription — the same call as the card's «Транскрипція» block. */
  onTranscribe?: (row: TeamMaterialRow) => void;
  onProcessFolder?: (row: TeamMaterialRow) => void;
  /**
   * 015 — offered on videos only. The shell owns the running delivery, because a delivery
   * outlives the menu that started it and the row that scrolled past.
   */
  onDownloadRestitched?: (row: TeamMaterialRow) => void;
  /**
   * 015 — the videos this space has already looked at, read once for the whole page. A row
   * that is in here downloads re-stitched in seconds; one that is not still works, it just
   * pays for the looking first.
   */
  preparedIds?: ReadonlySet<string>;
  /** Open the row: a folder is entered, a file is previewed. */
  onOpen?: (row: TeamMaterialRow) => void;
  /** Start a task pointing at this file. */
  onCreateTask?: (row: TeamMaterialRow) => void;
}

export function RowActions({
  teamId,
  clipboard,
  permissions,
  browseClient,
  actionsClient,
  storageKind,
  onChanged,
  onProcess,
  onTranscribe,
  onProcessFolder,
  onDownloadRestitched,
  onOpen,
  onCreateTask,
  row
}: RowActionsProps & { row: TeamMaterialRow }) {
  const { currentFolderId } = useExplorer();
  const { push } = useToasts();
  const { t } = useI18n();
  const { teams, activeTeam } = useTeam();
  const space = spaceOf(teams, activeTeam, teamId);
  const agent = useOptionalAgent();

  const material = materialRefOf(row, currentFolderId);

  // A catalog's «link» is its address — what is pasted into Meta (091). Only the catalog
  // manager's list knows which file is a catalog and where it is served, so the row asks it, and
  // only once its menu is open; the name is just the reason to ask.
  const [menuOpen, setMenuOpen] = useState(false);
  const catalogAddress = useCatalogAddress(
    teamId,
    row.id,
    undefined,
    menuOpen && row.kind !== 'folder' && CATALOG_NAME.test(row.name.trim())
  );

  // A folder the space gives as inserts has a door to their settings, for who keeps them (100).
  const given = useGivenInserts(row.kind === 'folder' ? teamId : null);
  const insertsFolder = Boolean(given?.team && given.manage && given.folders.includes(row.id));

  const context: ActionContext = {
    host: 'explorer-row',
    permissions: permissions ?? space?.permissions ?? null,
    isOwner: space?.role === 'owner',
    currentFolderId,
    agentAvailability: agent?.teamWorkspaceAvailability ?? 'disconnected',
    // 057: an R2 space has no Drive connection; Soty storage is always there.
    storageConnected: space?.connectionState === 'connected' || space?.storageBackend === 'r2',
    restitchConfigured: true,
    catalogSettingsReady: true,
    copiesCatalogAddress: Boolean(catalogAddress),
    insertsFolder
  };

  const host = useMaterialActionHost({
    teamId,
    material,
    permissions,
    browseClient,
    actionsClient,
    storageKind,
    ...(catalogAddress ? { catalogAddress } : {}),
    destinationFolderId: row.kind === 'folder' ? row.id : currentFolderId,
    // A folder is never replaced by a file: «Завантажити сюди» on it only adds (090, FR-012).
    replaceMaterialId: row.kind === 'folder' ? null : row.id,
    onChanged,
    // The name is a field on its own row or tile; «Теги» and «Примітка» open beside it.
    inlineRename: () => {
      startInlineRename(row.id);
      return true;
    },
    popoverAnchor: () =>
      document.querySelector<HTMLElement>(
        `.team-explorer-row[data-material-id="${CSS.escape(row.id)}"], .team-explorer-tile[data-material-id="${CSS.escape(row.id)}"]`
      )
  });

  const addToTask = useOptionalAddToTask();
  const selectionDownload = useSelectionDownload({});
  const registryList = useMaterialActionList(material, context, {
    ...host.handlers,
    download:
      row.kind === 'folder'
        ? () => void selectionDownload.download([row], 'clean')
        : host.handlers.download,
    copyToClipboard: clipboard ? () => clipboard.take('copy', row) : undefined,
    cutToClipboard: clipboard ? () => clipboard.take('cut', row) : undefined,
    pasteInto: clipboard?.pasteInto ? () => clipboard.pasteInto?.(row) : undefined,
    open: onOpen ? () => onOpen(row) : undefined,
    teamInserts: () => navigateTo(spaceRouteFor(teamId, { kind: 'settings', tab: 'inserts' })),
    createTask: onCreateTask ? () => onCreateTask(row) : undefined,
    addToTask: addToTask ? () => addToTask([{ id: row.id, name: row.name }]) : undefined,
    process: onProcess ? () => onProcess(row) : undefined,
    transcribe: row.kind === 'video' && onTranscribe ? () => onTranscribe(row) : undefined,
    processInside:
      row.kind === 'folder' && onProcessFolder ? () => onProcessFolder(row) : undefined,
    downloadRestitched:
      row.kind === 'video' && onDownloadRestitched ? () => onDownloadRestitched(row) : undefined,
    regeneratePreview:
      row.kind === 'landing'
        ? () => {
            void teamApi
              .regenerateLandingPreview(teamId, row.id)
              .then(() => {
                push({ tone: 'success', text: t('teamLandingRegenerateStarted') });
                onChanged();
              })
              .catch((cause: unknown) => {
                push({ tone: 'error', text: teamErrorMessageFor(cause, t) });
              });
          }
        : undefined
  });

  // The address is the catalog's most used action: second, right under «Відкрити» (091).
  const list = catalogAddress
    ? withActionAfter(
        withActionLabel(registryList, 'copyLink', 'productCatalogCopyLink'),
        'copyLink',
        'open'
      )
    : registryList;

  // F2 on the highlighted file starts this row's own rename, in place (090, FR-022, FR-033).
  // Whether the member may rename, and whether a folder can be, is the registry's: the entry is run only
  // when it is available.
  useEffect(() => {
    const onRename = (event: Event) => {
      if ((event as CustomEvent<{ materialId?: string }>).detail?.materialId !== row.id) return;
      const entry = list.groups
        .flatMap(group => group.actions)
        .find(candidate => candidate.action.id === 'rename');
      if (entry?.availability.ok) entry.run();
    };
    document.addEventListener(EXPLORER_RENAME_EVENT, onRename);
    return () => document.removeEventListener(EXPLORER_RENAME_EVENT, onRename);
  }, [list, row.id]);

  // The one shortcut a file carries in the explorer (owner, 2026-12-05: «зроби швидкий запуск чи
  // детальний»): «Швидкий запуск» beside the «…», where «Каталог товарів» once stood; the
  // detailed launch, and everything else, stays in the menu.
  const quickLaunch = list.inline.find(entry => entry.action.id === 'launchQuick');

  return (
    <>
      {quickLaunch && (
        <IconButton
          label={t(quickLaunch.action.labelKey)}
          size="md"
          variant="ghost"
          className="team-explorer-quick-launch"
          onClick={quickLaunch.run}
        >
          <quickLaunch.action.icon size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
        </IconButton>
      )}
      {/* The same list on the "…" and on a right-click anywhere in the row or
          the tile — where a file manager has taught everyone to look for it
          (024, FR-021). */}
      <MaterialActionMenu
        list={list}
        label={t('materialActionsFor', { name: row.name })}
        contextTarget=".team-explorer-row, .team-explorer-tile"
        onOpenChange={open => {
          setMenuOpen(open);
          // Another member may have opened or closed a link since the row was drawn.
          if (open) refreshOpenLinks(teamId, { olderThanMs: 10_000 });
        }}
      />
      {host.dialogs}
    </>
  );
}
