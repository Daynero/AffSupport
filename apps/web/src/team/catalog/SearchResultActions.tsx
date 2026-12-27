import type { ReactNode } from 'react';
import type {
  CatalogMaterialItem,
  TeamAnalyticsStorage,
  TeamPermissions
} from '@video-compressor/shared';
import { useOptionalAddToTask } from '../tasks/AddToTask';
import { useOptionalAgent } from '../../AgentContext';
import { useTeam } from '../TeamContext';
import { spaceOf, type ActionContext, type MaterialRef } from '../materials/actions';
import { MaterialInlineActions } from '../materials/MaterialInlineActions';
import { useMaterialActionHost } from '../materials/MaterialActionHost';
import { usePaneMenu } from '../explorer/detailsPane';
import { useMaterialActionList, type MaterialActionList } from '../materials/useMaterialActionList';
import type { FolderPickerClient } from './FolderPicker';

/**
 * A search result's actions — the same ones the file has anywhere else (024).
 *
 * A result used to carry five text buttons in a row (preview, edit metadata,
 * file history, show in folder, create task) and then a "…" for everything
 * else, while the same file in a folder offered a different eleven and on a
 * task a different six. The list is the registry's now, so the answer to "what
 * can I do with this?" stopped depending on how the file was found.
 */
export function SearchResultActions({
  material,
  permissions,
  storageKind,
  browseClient,
  destinationFolderId,
  canManageMetadata,
  onChanged,
  onPreview,
  onEditText,
  onProcess,
  onEditMetadata,
  onShowProvenance,
  onCreateTask,
  onReveal,
  maxInline,
  contextTarget,
  inPane = false,
  className = 'team-catalog-material-actions'
}: {
  material: CatalogMaterialItem;
  permissions: TeamPermissions;
  storageKind: TeamAnalyticsStorage | null;
  browseClient: FolderPickerClient;
  destinationFolderId: string | null;
  canManageMetadata: boolean;
  onChanged: () => void;
  onPreview: (material: CatalogMaterialItem) => void;
  onEditText: (material: CatalogMaterialItem) => void;
  onProcess: (material: CatalogMaterialItem) => void;
  onEditMetadata: (material: CatalogMaterialItem) => void;
  onShowProvenance: (material: CatalogMaterialItem) => void;
  onCreateTask?: (material: CatalogMaterialItem) => void;
  onReveal?: (material: CatalogMaterialItem) => void;
  /** Fewer on screen (070): a results row carries its "…", the details pane the rest. */
  maxInline?: number;
  /** An ancestor whose right-click opens this same menu (the explorer's result rows). */
  contextTarget?: string;
  /** In the explorer's pane, whose own buttons stand for these: only what they open is drawn. */
  inPane?: boolean;
  className?: string;
}) {
  const { teams, activeTeam } = useTeam();
  const space = spaceOf(teams, activeTeam, material.teamId);
  const agent = useOptionalAgent();

  const lineage = material.lineage;
  const ref: MaterialRef = {
    id: material.id,
    teamId: material.teamId,
    name: material.name,
    kind: material.kind === 'folder' ? 'folder' : 'file',
    category: material.category,
    sizeBytes: material.sizeBytes,
    fileExtension: material.fileExtension,
    parentFolderId: material.parentFolderId ?? null,
    availability: 'ready',
    transcriptReady: material.transcriptIngestState === 'full',
    hasLineage: lineage.hasSource || lineage.hasDerivatives || lineage.isVersion,
    // 012 (T003): the search row says whether the video's text is there, so "Copy text" is
    // offered here without a request per result. An older server sends nothing, and the
    // action simply stays away as it did before.
    ...(material.category === 'video' && material.hasTranscriptCompanion !== undefined
      ? { companions: { transcript: material.hasTranscriptCompanion ? { ready: true } : null } }
      : {})
  };

  const context: ActionContext = {
    host: 'search-result',
    permissions,
    isOwner: space?.role === 'owner',
    currentFolderId: destinationFolderId,
    agentAvailability: agent?.teamWorkspaceAvailability ?? 'disconnected',
    // 057: an R2 space has no Drive connection; Soty storage is always there.
    storageConnected: space?.connectionState === 'connected' || space?.storageBackend === 'r2',
    restitchConfigured: true,
    catalogSettingsReady: true
  };

  const host = useMaterialActionHost({
    teamId: material.teamId,
    material: ref,
    permissions,
    browseClient,
    storageKind,
    destinationFolderId,
    replaceMaterialId: material.id,
    onChanged
  });

  const addToTask = useOptionalAddToTask();
  const list = useMaterialActionList(
    ref,
    context,
    {
      ...host.handlers,
      open: () => onPreview(material),
      showInFolder: onReveal ? () => onReveal(material) : undefined,
      provenance: () => onShowProvenance(material),
      editText: material.kind === 'file' ? () => onEditText(material) : undefined,
      process: () => onProcess(material),
      editMetadata: canManageMetadata ? () => onEditMetadata(material) : undefined,
      createTask: onCreateTask ? () => onCreateTask(material) : undefined,
      addToTask: addToTask ? () => addToTask([{ id: material.id, name: material.name }]) : undefined
    },
    maxInline === undefined ? {} : { maxInline }
  );

  if (inPane) return <PaneMenu list={list}>{host.dialogs}</PaneMenu>;
  return (
    <div className={className}>
      <MaterialInlineActions list={list} name={material.name} contextTarget={contextTarget} />
      {host.dialogs}
    </div>
  );
}

function PaneMenu({ list, children }: { list: MaterialActionList; children: ReactNode }) {
  usePaneMenu(list);
  return children;
}
