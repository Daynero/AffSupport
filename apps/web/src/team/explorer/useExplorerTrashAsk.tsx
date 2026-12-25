import { useCallback, useState, type ReactNode } from 'react';
import { isR2Space } from '../../api/space-storage';
import { LazyDeleteItemsDialog } from '../LazyDeleteItemsDialog';
import type { DeletionTold } from '../deletionAnswer';
import type { TeamPermissions } from '@video-compressor/shared';
import type { TrashableMaterial } from './useExplorerFileOps';

type TrashRows = (
  rows: TrashableMaterial[],
  options?: { permanent?: boolean } & Partial<DeletionTold>
) => Promise<unknown>;

/*
 * In an R2 space a deletion asks first, and the question carries «Видалити назавжди».
 * Elsewhere, and in the trash itself, the rows go straight to `trashRows`.
 */
export function useExplorerTrashAsk({
  teamId,
  permissions,
  inTrash,
  trashRows
}: {
  teamId: string;
  permissions: Pick<TeamPermissions, 'delete'> | null | undefined;
  inTrash: boolean | undefined;
  trashRows: TrashRows;
}): { askTrash: (rows: TrashableMaterial[]) => void; dialog: ReactNode } {
  const [pending, setPending] = useState<TrashableMaterial[] | null>(null);
  const mayDelete = permissions?.delete;
  const askTrash = useCallback(
    (rows: TrashableMaterial[]) => {
      if (isR2Space(teamId) && mayDelete && !inTrash) setPending(rows);
      else void trashRows(rows);
    },
    [teamId, mayDelete, inTrash, trashRows]
  );
  const dialog = pending ? (
    <LazyDeleteItemsDialog
      teamId={teamId}
      ids={pending.map(row => row.id)}
      folder={pending.some(row => row.kind === 'folder')}
      names={pending.map(row => row.name)}
      onCancel={() => setPending(null)}
      onConfirm={(permanent, told) => {
        const rows = pending;
        setPending(null);
        void trashRows(rows, { permanent, ...told });
      }}
    />
  ) : null;
  return { askTrash, dialog };
}
