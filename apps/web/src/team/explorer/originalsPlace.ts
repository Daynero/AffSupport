import { spaceStorageApi } from '../../api/space-storage';
import { teamApi } from '../../api/team';
import { DELETION_EFFECT_WAIT_MS } from '../deletionEffect';

/*
 * Putting a run's result in the original's place. It asks about catalogs first, so it comes with
 * the delete window's chunk and not with the first screen: `settleOriginal` fetches it.
 */

/** Why the original stayed: a catalog uses it, or nobody could say whether one does. */
export type KeptOriginal = 'teamUnstitchKeptBesideCatalog' | 'teamUnstitchKeptUnchecked';

/** A queue does not stand behind this read for longer than a person would. */
async function keptByCatalogs(teamId: string, original: string): Promise<KeptOriginal | null> {
  let timer: number | undefined;
  try {
    const effect = await Promise.race([
      spaceStorageApi.deletionEffect(teamId, [original]),
      new Promise<never>((_, reject) => {
        timer = window.setTimeout(() => reject(new Error('TIMEOUT')), DELETION_EFFECT_WAIT_MS);
      })
    ]);
    return effect.leaving.length + effect.standing.length > 0
      ? 'teamUnstitchKeptBesideCatalog'
      : null;
  } catch {
    return 'teamUnstitchKeptUnchecked';
  } finally {
    window.clearTimeout(timer);
  }
}

/**
 * The original goes to the trash, where it can be restored, and the result takes its name. A video
 * a catalog uses stays as it is (as under the compressor, 2026-12-08): the trash would take the
 * catalog with it. One that could not be checked stays too. Null when the place was taken.
 */
export async function takeOriginalsPlace(
  teamId: string,
  original: string,
  materialId: string,
  name: string
): Promise<KeptOriginal | null> {
  const kept = await keptByCatalogs(teamId, original);
  if (kept) return kept;
  await teamApi.trashMaterial({
    teamId,
    materialId: original,
    idempotencyKey: crypto.randomUUID()
  });
  await teamApi
    .renameMaterial({
      teamId,
      materialId,
      newName: name,
      conflictMode: 'cancel',
      idempotencyKey: crypto.randomUUID()
    })
    .catch(() => undefined);
  return null;
}
