import type { RefObject } from 'react';
import type { TeamMaterialRow, TeamPermissions } from '@video-compressor/shared';
import { ExplorerToolbar } from './ExplorerToolbar';
import { folderOrigin } from '../processing/processScope';
import { RESULT_LIST_ATTRIBUTE } from './ResultList';
import { SyncStatusPanel } from './SyncStatusPanel';
import type { ExplorerView } from '../routes';
import type { ExplorerShellClient, ExplorerShellProps } from './ExplorerShell';
import type { ExplorerSearch } from './useExplorerSearch';
import type { useExplorer } from './ExplorerProvider';
import type { useExplorerResync } from './useExplorerResync';
import type { useExplorerTreePane } from './ExplorerTreePane';

type Resync = ReturnType<typeof useExplorerResync>;

/* The toolbar and the sync panel under it, with what each is told (out of ExplorerShell). */
export function ExplorerHeader({
  headerRef,
  surfaceRef,
  openSearchBox,
  teamId,
  client,
  treePane,
  explorer,
  currentFolderId,
  permissions,
  trash,
  trashReturnLabel,
  query,
  onQueryChange,
  onProcess,
  onProcessLibrary,
  searching,
  search,
  selectedRows,
  uploadDrop,
  pickFolder,
  addMenu,
  setCreatingFolder,
  canResync,
  folderResync,
  uploadingThisFolder,
  syncScopeName,
  view,
  setView
}: {
  headerRef: RefObject<HTMLDivElement | null>;
  surfaceRef: RefObject<HTMLDivElement | null>;
  openSearchBox: RefObject<(() => void) | null>;
  teamId: string;
  client: ExplorerShellClient;
  treePane: ReturnType<typeof useExplorerTreePane>;
  explorer: ReturnType<typeof useExplorer>;
  currentFolderId: string | null;
  permissions: TeamPermissions | null;
  trash: boolean;
  trashReturnLabel: ExplorerShellProps['trashReturnLabel'];
  query: ExplorerShellProps['query'];
  onQueryChange: ExplorerShellProps['onQueryChange'];
  onProcess: ExplorerShellProps['onProcess'];
  onProcessLibrary: ExplorerShellProps['onProcessLibrary'];
  searching: boolean;
  search: ExplorerSearch;
  selectedRows: TeamMaterialRow[];
  uploadDrop: (sources: { kind: 'file'; file: File }[]) => Promise<unknown>;
  pickFolder: () => Promise<unknown>;
  addMenu: {
    open: boolean;
    anchor: RefObject<HTMLButtonElement | null>;
    setOpen: (open: boolean) => void;
  };
  setCreatingFolder: (creating: boolean) => void;
  canResync: Resync['canResync'];
  folderResync: Resync['folderResync'];
  uploadingThisFolder: boolean;
  syncScopeName: Resync['syncScopeName'];
  view: ExplorerView;
  setView: (view: ExplorerView) => void;
}) {
  const { open: addMenuOpen, anchor: addMenuAnchor, setOpen: setAddMenuOpen } = addMenu;
  const explorerSurfaceRef = surfaceRef;
  return (
    <div ref={headerRef} className="team-explorer-header">
      <ExplorerToolbar
        teamId={teamId}
        treeAsDrawer={treePane.asDrawer}
        treeOpen={treePane.open}
        onToggleTree={treePane.toggle}
        trash={trash}
        trashReturnLabel={trashReturnLabel}
        onLeaveTrash={() => onQueryChange({ trash: false })}
        backToTask={query.back}
        searching={searching}
        onOpenSearch={text => onQueryChange({ q: text, scope: 'space' })}
        onCloseSearch={() => onQueryChange({ q: '', scope: 'folder', filters: undefined })}
        canUpload={Boolean(permissions?.upload)}
        onPickFiles={files => void uploadDrop(files.map(file => ({ kind: 'file', file })))}
        onPickFolder={() => void pickFolder()}
        onCreateFolder={() => setCreatingFolder(true)}
        addMenuOpen={addMenuOpen}
        addMenuAnchor={addMenuAnchor}
        onOpenAddMenu={anchor => {
          addMenuAnchor.current = anchor;
          setAddMenuOpen(true);
        }}
        onCloseAddMenu={() => setAddMenuOpen(false)}
        resync={
          canResync &&
          client.getFolderSyncStatus &&
          (currentFolderId ? client.resyncFolder : client.resyncDrive)
            ? {
                busy: folderResync.running || uploadingThisFolder,
                inFolder: Boolean(currentFolderId),
                onStart: () => void folderResync.start()
              }
            : null
        }
        process={
          permissions?.process
            ? {
                folder: currentFolderId ? explorer.nodeOf(currentFolderId) : null,
                onFolder: folder =>
                  onProcess?.(folderOrigin('process', folder, selectedRows, currentFolderId)),
                onSpace: onProcessLibrary
              }
            : null
        }
        onOpenTrash={() => onQueryChange({ trash: true })}
        view={view}
        onViewChange={setView}
        inlineSearch={
          search.inline
            ? {
                value: search.draft,
                onChange: search.setDraft,
                openRef: openSearchBox,
                onToResults: () =>
                  explorerSurfaceRef.current
                    ?.querySelector<HTMLElement>(`[${RESULT_LIST_ATTRIBUTE}]`)
                    ?.focus()
              }
            : null
        }
        backToResults={
          search.returnTo && !searching
            ? { query: search.returnTo.q, onBack: search.backToResults }
            : null
        }
      />
      {folderResync.status && (
        <SyncStatusPanel
          status={folderResync.status}
          scopeName={syncScopeName}
          onCancel={canResync ? () => void folderResync.cancel() : undefined}
          onRetry={canResync ? () => void folderResync.start() : undefined}
          onDismiss={folderResync.dismiss}
        />
      )}
    </div>
  );
}
