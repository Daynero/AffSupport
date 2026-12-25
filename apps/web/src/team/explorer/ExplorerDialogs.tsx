import type { TeamMaterialRow } from '@video-compressor/shared';
import { navigateTo } from '../../lib/navigation';
import { buildTeamRoute, type TeamRouteQuery } from '../routes';
import { MaterialProcessFlow } from '../processing/MaterialProcessFlow';
import { RestitchDeliveryNotices } from '../restitch/RestitchDeliveryNotices';
import type { RestitchDeliveryState } from '../restitch/useRestitchDelivery';
import { CreateFolderDialog } from './CreateFolderDialog';
import { isR2Space } from '../../api/space-storage';
import type { UploadConflictChoice, UploadConflictRequest } from './UploadConflictDialog';
import { LazyUploadConflictDialog } from './lazyUploadDialogs';
import type { ExplorerShellClient } from './ExplorerShell';

/**
 * Every window the explorer opens, out of `ExplorerShell` (070, FR-001). Each one is a modal
 * in its own portal, so rendering them together — after the corner panels rather than either
 * side of them — moves nothing on the page. The re-stitch notices draw nothing inline; they
 * speak through toasts.
 */
export function ExplorerDialogs({
  teamId,
  client,
  query,
  currentFolderId,
  conflict,
  creatingFolder,
  onCreateFolder,
  onCloseCreateFolder,
  restitchStates,
  processing,
  onCloseProcessing
}: {
  teamId: string;
  client: ExplorerShellClient;
  query: TeamRouteQuery;
  currentFolderId: string | null;
  conflict: {
    request: UploadConflictRequest;
    settle: (choice: UploadConflictChoice, forRest: boolean) => void;
  } | null;
  creatingFolder: boolean;
  onCreateFolder: (name: string) => Promise<void>;
  onCloseCreateFolder: () => void;
  restitchStates: Record<string, RestitchDeliveryState>;
  processing: { row: TeamMaterialRow } | null;
  onCloseProcessing: () => void;
}) {
  return (
    <>
      {/* 015 — the running deliveries speak for themselves; nothing is rendered inline. */}
      {conflict && (
        <LazyUploadConflictDialog
          request={conflict.request}
          onChoose={conflict.settle}
          canReplace={!isR2Space(teamId)}
        />
      )}
      {creatingFolder && (
        <CreateFolderDialog onCreate={onCreateFolder} onClose={onCloseCreateFolder} />
      )}
      <RestitchDeliveryNotices
        states={restitchStates}
        onConfigure={() =>
          navigateTo(
            buildTeamRoute({
              spaceId: teamId,
              section: 'explorer',
              query: { ...query, settings: true }
            })
          )
        }
      />
      {processing && (
        <MaterialProcessFlow
          teamId={teamId}
          material={{
            id: processing.row.id,
            name: processing.row.name,
            category: processing.row.category
          }}
          destinationFolderId={processing.row.parentFolderId ?? currentFolderId ?? null}
          browseClient={client}
          onClose={onCloseProcessing}
        />
      )}
    </>
  );
}
