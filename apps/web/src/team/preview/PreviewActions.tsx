import type { TeamMaterialRow } from '@video-compressor/shared';
import { useOptionalAgent } from '../../AgentContext';
import type { FolderPickerClient } from '../catalog/FolderPicker';
import { MaterialInlineActions } from '../materials/MaterialInlineActions';
import { useMaterialActionHost } from '../materials/MaterialActionHost';
import { useMaterialActionList } from '../materials/useMaterialActionList';
import { withoutInlineLink } from '../explorer/PaneActions';
import { spaceOf, type ActionContext, type MaterialRef } from '../materials/actions';
import { useOptionalAddToTask } from '../tasks/AddToTask';
import { useCreateTaskFromMaterial } from '../tasks/useCreateTaskFromMaterial';
import { useTeam } from '../TeamContext';

/**
 * The file's own actions in the viewer's header (090, FR-035): the two the registry puts in front
 * of a creative — «Швидкий запуск» and «Скачати» — and «…» with the rest. It is the explorer's one
 * list, asked as the `preview` host, so the viewer cannot offer a file anything the row would not,
 * and the choices are counted as the `preview` surface.
 *
 * «Відкрити» is not in it, the file is open. «Авто-вставки» stays in «…» only.
 */
export function PreviewActions({
  teamId,
  row,
  browseClient,
  onChanged,
  onGone
}: {
  teamId: string;
  row: TeamMaterialRow;
  /** Reads the folder tree for the move picker the host owns. */
  browseClient: FolderPickerClient;
  onChanged: () => void;
  /** The file was put in the bin; the viewer moves on. */
  onGone: () => void;
}) {
  const { teams, activeTeam } = useTeam();
  const space = spaceOf(teams, activeTeam, teamId);
  const agent = useOptionalAgent();

  const material: MaterialRef = {
    id: row.id,
    teamId: row.teamId,
    name: row.name,
    kind: 'file',
    category: row.category,
    sizeBytes: row.sizeBytes,
    fileExtension: row.fileExtension,
    parentFolderId: row.parentFolderId,
    availability: 'ready'
  };

  const context: ActionContext = {
    host: 'preview',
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
    destinationFolderId: row.parentFolderId,
    replaceMaterialId: row.id,
    onChanged,
    onTrashed: onGone,
    // «Теги» and «Примітка» open under the viewer's buttons (090, FR-033); renaming stays a dialog.
    popoverAnchor: () => document.querySelector<HTMLElement>('.team-preview-actions-bar')
  });

  const addToTask = useOptionalAddToTask();
  const createTask = useCreateTaskFromMaterial(teamId);
  const list = useMaterialActionList(material, context, {
    ...host.handlers,
    // The two ways to a task, as in every other menu: «До завдання ▸» holds both (090, FR-003).
    createTask: () => void createTask({ id: row.id, name: row.name }),
    addToTask: addToTask ? () => addToTask([{ id: row.id, name: row.name }]) : undefined
  });

  return (
    <>
      <MaterialInlineActions
        list={withoutInlineLink(list)}
        name={row.name}
        size="md"
        className="team-preview-actions-bar"
      />
      {host.dialogs}
    </>
  );
}
