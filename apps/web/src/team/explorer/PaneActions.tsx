import type { TeamMaterialRow } from '@video-compressor/shared';
import { useOptionalAddToTask } from '../tasks/AddToTask';
import { useOptionalAgent } from '../../AgentContext';
import { useTeam } from '../TeamContext';
import {
  spaceOf,
  type ActionContext,
  type MaterialCompanions,
  type MaterialRef
} from '../materials/actions';
import { MaterialInlineActions } from '../materials/MaterialInlineActions';
import { useMaterialActionHost } from '../materials/MaterialActionHost';
import { useMaterialActionList, type MaterialActionList } from '../materials/useMaterialActionList';
import type { FolderPickerClient } from '../catalog/FolderPicker';

/**
 * The icons beside «…» are «Відкрити», «Швидкий запуск», «Скачати» (090, FR-036): the link stays
 * in the menu, where the same list still offers it.
 */
export function withoutInlineLink(list: MaterialActionList): MaterialActionList {
  return { ...list, inline: list.inline.filter(entry => entry.action.id !== 'copyLink') };
}

/**
 * The detail pane's actions, from the one registry (024).
 *
 * The pane carried three hand-drawn icon buttons and two worded ones beneath
 * them, all of which the row above it also offered under different names: the
 * download was "the original" here and "Download" there, the bin was an icon in
 * one place and "Move to trash" in the other.
 *
 * The pane is inside the explorer, so it does not offer "show in folder" — it
 * is the folder — and the shell keeps the operations that outlive a row, which
 * is why they arrive as callbacks rather than from the host.
 */
export function PaneActions({
  row,
  teamId,
  onOpen,
  onCreateTask,
  onDownload,
  onDownloadRestitched,
  onDelete,
  onTranscribe,
  browseClient,
  onChanged,
  companions
}: {
  row: TeamMaterialRow;
  teamId: string;
  /** Reads the folder tree for the move picker the host owns. */
  browseClient: FolderPickerClient;
  onChanged: () => void;
  /* Bound by the caller: the pane already knows how to turn its row into the
     shape the viewer wants, and that conversion belongs where it is written. */
  onOpen?: () => void;
  onCreateTask?: () => void;
  onDownload?: () => void;
  onDownloadRestitched?: () => void;
  onDelete?: () => void;
  onTranscribe?: () => void;
  /** Read once by the pane and handed down, so it is not read twice. */
  companions?: MaterialCompanions;
  /** Something was made beside this file — a catalog — so the pane reads its companions again. */
  onCompanionsChanged?: () => void;
}) {
  const { teams, activeTeam } = useTeam();
  const space = spaceOf(teams, activeTeam, teamId);
  const agent = useOptionalAgent();

  const material: MaterialRef = {
    id: row.id,
    teamId: row.teamId,
    name: row.name,
    kind: row.kind === 'folder' ? 'folder' : 'file',
    category: row.category,
    sizeBytes: row.sizeBytes,
    fileExtension: row.fileExtension,
    availability: 'ready',
    companions
  };

  const context: ActionContext = {
    host: 'explorer-detail',
    permissions: space?.permissions ?? null,
    isOwner: space?.role === 'owner',
    agentAvailability: agent?.teamWorkspaceAvailability ?? 'disconnected',
    // 057: an R2 space has no Drive connection; Soty storage is always there.
    storageConnected: space?.connectionState === 'connected' || space?.storageBackend === 'r2',
    restitchConfigured: true,
    catalogSettingsReady: true
  };

  const host = useMaterialActionHost({
    teamId,
    material,
    permissions: context.permissions ?? ({} as never),
    browseClient,
    onChanged,
    // «Теги» and «Примітка» open under the buttons they were chosen from (090, FR-033).
    popoverAnchor: () => document.querySelector<HTMLElement>('.team-explorer-pane-icons')
  });

  const addToTask = useOptionalAddToTask();
  const list = useMaterialActionList(material, context, {
    ...host.handlers,
    open: onOpen,
    download: onDownload,
    downloadRestitched: onDownloadRestitched,
    createTask: onCreateTask,
    addToTask: addToTask ? () => addToTask([{ id: row.id, name: row.name }]) : undefined,
    trash: onDelete,
    transcribe: onTranscribe
    // Deliberately not `copyText`: the pane carries the text surface itself,
    // which displays and copies the original transcript.
  });

  return (
    <>
      <MaterialInlineActions
        list={withoutInlineLink(list)}
        name={row.name}
        className="team-explorer-pane-icons"
      />
      {host.dialogs}
    </>
  );
}
