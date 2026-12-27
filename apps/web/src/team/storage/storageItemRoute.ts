import { buildTeamRoute } from '../routes';
import type { StorageItemTarget } from './StorageItemsList';

/** Where a thing of the list opens: its folder in the explorer, on it (or the trash). */
export function storageItemRoute(teamId: string, item: StorageItemTarget): string {
  return buildTeamRoute({
    spaceId: teamId,
    section: 'explorer',
    query: item.trashed
      ? { trash: true }
      : {
          ...(item.parentFolderId ? { folderId: item.parentFolderId } : {}),
          itemId: item.id
        }
  });
}
