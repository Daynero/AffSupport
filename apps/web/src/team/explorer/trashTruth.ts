import { spaceStorageApi, isR2Space } from '../../api/space-storage';

/** What a failed delete may still have done: the server timed out or could not be reached. */
const UNCERTAIN_CODES = new Set([
  'STORAGE_UNAVAILABLE',
  'DRIVE_UNAVAILABLE',
  'TEAM_TRANSPORT_UNAVAILABLE'
]);

export function isUncertainTrashFailure(cause: unknown): boolean {
  if (!cause || typeof cause !== 'object') return false;
  const { code, retryable } = cause as { code?: unknown; retryable?: unknown };
  return retryable === true || (typeof code === 'string' && UNCERTAIN_CODES.has(code));
}

/**
 * Whether a delete went through although its answer was an error.
 *
 * Under load the storage function answers 503 after its timeout while the row in the database was
 * already changed (seen on the beta, 2026-12-20), so showing the error and then, seconds later, a
 * success told the person two opposite things. Before an uncertain failure becomes a message, the
 * state is read again. Only a clean read that shows every item trashed (or, for a delete for good,
 * gone) counts; any doubt keeps the failure. Drive spaces are not read: their behaviour stays.
 *
 * `'gone'` is the only answer that may be reported as deleted for good: an item still lying in
 * the trash is `'trashed'`, whatever was asked (20270221110000).
 */
export async function trashAppliedDespite(
  teamId: string,
  materialIds: readonly string[],
  cause: unknown,
  options: { permanent?: boolean } = {}
): Promise<false | 'trashed' | 'gone'> {
  if (!isUncertainTrashFailure(cause) || !isR2Space(teamId) || materialIds.length === 0)
    return false;
  try {
    const found = await spaceStorageApi.readMaterials(teamId, materialIds);
    const byId = new Map(found.map(item => [item.id, item]));
    const applied = materialIds.every(id => {
      const item = byId.get(id);
      return item ? item.lifecycle === 'trashed' : options.permanent === true;
    });
    if (!applied) return false;
    return materialIds.some(id => byId.has(id)) ? 'trashed' : 'gone';
  } catch {
    return false;
  }
}

/**
 * Whether a move went through although its answer was an error — the same doubt, the same
 * second read (seen on the beta, 2026-12-21: «Сховище не відповідає» over a file that had
 * moved). The item has to be alive, out of the folder it was taken from, and — when the
 * destination is a folder — in that folder. A move to the root is told by the first two alone:
 * the root has no id of its own on this side.
 */
export async function moveAppliedDespite(
  teamId: string,
  item: { id: string; sourceFolderId?: string | null },
  destinationFolderId: string | null,
  cause: unknown
): Promise<boolean> {
  if (!isUncertainTrashFailure(cause) || !isR2Space(teamId)) return false;
  const source = item.sourceFolderId ?? null;
  // Root to root is not a move, and a move to the root from nowhere known cannot be told.
  if (destinationFolderId === null && source === null) return false;
  try {
    const [found] = await spaceStorageApi.readMaterials(teamId, [item.id]);
    if (!found || found.id !== item.id || found.lifecycle !== 'active') return false;
    if (destinationFolderId !== null) return found.parentMaterialId === destinationFolderId;
    return found.parentMaterialId !== source;
  } catch {
    return false;
  }
}
