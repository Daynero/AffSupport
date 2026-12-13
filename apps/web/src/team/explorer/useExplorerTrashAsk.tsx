import { useState, type ReactNode } from 'react';
import { isR2Space } from '../../api/space-storage';
import { DeleteItemsDialog } from '../DeleteItemsDialog';
import type { TeamPermissions } from '@video-compressor/shared';
import type { TrashableMaterial } from './useExplorerFileOps';

type TrashRows = (rows: TrashableMaterial[], options?: { permanent?: boolean }) => Promise<unknown>;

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
  const askTrash = (rows: TrashableMaterial[]) => {
    if (isR2Space(teamId) && permissions?.delete && !inTrash) setPending(rows);
    else void trashRows(rows);
  };
  const dialog = pending ? (
    <DeleteItemsDialog
      teamId={teamId}
      names={pending.map(row => row.name)}
      onCancel={() => setPending(null)}
      onConfirm={permanent => {
        const rows = pending;
        setPending(null);
        void trashRows(rows, { permanent });
      }}
    />
  ) : null;
  return { askTrash, dialog };
}
