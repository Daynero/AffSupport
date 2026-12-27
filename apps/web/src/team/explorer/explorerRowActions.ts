import type {
  TeamAnalyticsStorage,
  TeamMaterialRow,
  TeamPermissions
} from '@video-compressor/shared';
import type { TeamMaterialSummary } from '../../api/team';
import type { MaterialActionsClient } from '../catalog/material-actions-client';
import type { ProcessOrigin } from '../processing/processScope';
import type { useExplorer } from './ExplorerProvider';
import type { ExplorerShellClient } from './ExplorerShell';
import type { RowActionsProps } from './RowActions';
import type { useExplorerClipboard } from './useExplorerClipboard';
import { summaryOf } from './summary';

/**
 * What a row's menu can do, for the reader the explorer has (070, FR-001, out of
 * `ExplorerShell`). Nothing for a reader with no permissions at all; otherwise the registry's
 * actions, each present only when the reader may take it.
 */
export function explorerRowActions({
  teamId,
  permissions,
  clipboard,
  currentFolderId,
  openFolder,
  client,
  actionsClient,
  storageKind,
  changed,
  preparedIds,
  explorer,
  onPreview,
  onCreateTaskFromSelection,
  deliverRestitched,
  setProcessing,
  onProcessScope,
  onTranscribe
}: {
  teamId: string;
  permissions: TeamPermissions | null;
  clipboard: ReturnType<typeof useExplorerClipboard>;
  currentFolderId: string | null;
  openFolder: ReturnType<typeof useExplorer>['openFolder'];
  client: ExplorerShellClient;
  actionsClient: MaterialActionsClient;
  storageKind: TeamAnalyticsStorage | null;
  changed: () => void;
  preparedIds: ReadonlySet<string>;
  explorer: ReturnType<typeof useExplorer>;
  onPreview?: (material: TeamMaterialSummary) => void;
  onCreateTaskFromSelection?: (assets: Array<{ id: string; name: string }>) => void;
  deliverRestitched: (rows: TeamMaterialRow[]) => Promise<void>;
  setProcessing: (processing: { row: TeamMaterialRow } | null) => void;
  /** The one processing dialog, opened on a folder (070, T062). */
  onProcessScope?: (origin: ProcessOrigin) => void;
  /**
   * «Зробити текст» on a video: the shell's one queue takes it, the way the card's «Транскрипція»
   * block does (090, FR-009).
   */
  onTranscribe?: (row: TeamMaterialRow) => void;
}): RowActionsProps | undefined {
  return permissions
    ? {
        teamId,
        clipboard: {
          take: (mode, row) =>
            clipboard.take(mode, [
              {
                id: row.id,
                name: row.name,
                kind: row.kind,
                category: row.category,
                sourceFolderId: row.parentFolderId ?? currentFolderId ?? null
              }
            ]),
          // Offered only when there is something to paste: an action the
          // registry cannot perform is an action the registry drops.
          pasteInto: clipboard.has()
            ? row => {
                openFolder(row.driveFileId);
                void clipboard.paste(row.driveFileId);
              }
            : undefined
        },
        permissions,
        browseClient: client,
        actionsClient,
        storageKind,
        onChanged: changed,
        preparedIds,
        onOpen: (row: TeamMaterialRow) => {
          if (row.kind === 'folder') explorer.openFolder(row.driveFileId);
          else onPreview?.(summaryOf(row));
        },
        ...(onCreateTaskFromSelection
          ? {
              onCreateTask: (row: TeamMaterialRow) =>
                onCreateTaskFromSelection([{ id: row.id, name: row.name }])
            }
          : {}),
        ...(permissions.download
          ? {
              onDownloadRestitched: (row: TeamMaterialRow) => void deliverRestitched([row])
            }
          : {}),
        ...(permissions.process
          ? {
              ...(onTranscribe ? { onTranscribe } : {}),
              // One door to processing (owner, 2026-12-05): a single file opened a window of its
              // own with neither «Видалити зашивку» nor the batch's choices. It opens the same
              // window as a selection now, on this file; that one compresses and embeds too.
              onProcess: (row: TeamMaterialRow) =>
                onProcessScope
                  ? onProcessScope({
                      intent: 'process',
                      initial: 'selection',
                      selection: [
                        {
                          id: row.id,
                          name: row.name,
                          category: row.category,
                          parentFolderId: row.parentFolderId ?? currentFolderId
                        }
                      ],
                      space: true
                    })
                  : setProcessing({ row }),
              onProcessFolder: (row: TeamMaterialRow) =>
                onProcessScope?.({ intent: 'process', initial: 'folder', folder: row, space: true })
            }
          : {})
      }
    : undefined;
}
