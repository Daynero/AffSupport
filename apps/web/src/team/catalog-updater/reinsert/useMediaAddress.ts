/**
 * The address of one file of the space for a player of the «Replace inserts» window (088), in
 * both of its modes: a new version of a video, and another video for a catalog.
 */

import { useEffect, useState } from 'react';
import { teamApi } from '../../../api/team';
import { spaceStorageApi } from '../../../api/space-storage';
import { teamErrorCodeOf } from '../../errors';
import { useFreshAddress } from '../../preview/useFreshAddress';

/**
 * A file's address for a player, renewed when it runs out. `missing`: the space has no such file
 * to play (the old version's file was emptied from the trash).
 *
 * The file is read from the space before its address is built: «Replace» swaps the contents of
 * the video and of the candidate's file under the same ids, and an address built from what this
 * page remembered of them would play the other version.
 */
export function useMediaAddress(teamId: string, materialId: string | null) {
  const [media, setMedia] = useState<{
    id: string;
    src: string | null;
    expiresAt: string;
    missing: boolean;
  } | null>(null);
  useEffect(() => {
    if (!materialId) return;
    let live = true;
    void spaceStorageApi
      .readMaterials(teamId, [materialId])
      .then(() => teamApi.previewMaterial(teamId, materialId, 'media'))
      .then(
        result => {
          if (live && result.kind === 'media')
            setMedia({
              id: materialId,
              src: result.rangeUrl,
              expiresAt: result.expiresAt,
              missing: false
            });
        },
        error => {
          if (live && teamErrorCodeOf(error) === 'NOT_FOUND')
            setMedia({ id: materialId, src: null, expiresAt: '', missing: true });
        }
      );
    return () => {
      live = false;
    };
  }, [teamId, materialId]);
  const shown = media && media.id === materialId ? media : null;
  const renew = useFreshAddress(
    shown?.src ? shown : null,
    () => teamApi.previewMaterial(teamId, materialId ?? '', 'media', { fresh: true }),
    next =>
      materialId &&
      setMedia({ id: materialId, src: next.rangeUrl, expiresAt: next.expiresAt, missing: false })
  );
  return {
    src: shown?.src ?? null,
    missing: shown?.missing ?? false,
    onFailed: () => void renew()
  };
}
