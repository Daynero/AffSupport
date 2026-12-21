import type { TeamMaterialRow } from '@video-compressor/shared';
import type { MaterialRef } from '../materials/actions';

/** What the action registry and the file operations need to know of one explorer row. */
export function materialRefOf(row: TeamMaterialRow, currentFolderId: string | null): MaterialRef {
  return {
    id: row.id,
    teamId: row.teamId,
    name: row.name,
    kind: row.kind === 'folder' ? 'folder' : row.kind === 'shortcut' ? 'shortcut' : 'file',
    category: row.category,
    sizeBytes: row.sizeBytes,
    fileExtension: row.fileExtension,
    parentFolderId: currentFolderId,
    trashed: false,
    availability: 'ready'
  };
}
