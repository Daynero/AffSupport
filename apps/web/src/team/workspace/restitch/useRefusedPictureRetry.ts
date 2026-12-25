import { useCallback, useEffect, useRef, useState } from 'react';
import { isR2Space } from '../../../api/space-storage';
import { forgetSpaceMediaAddress } from '../../storage/spaceMediaUrls';

/**
 * One more try for an R2 picture the settings drew and the storage refused (401).
 *
 * An R2 picture's kept address carries the read grant it was first built with. When the browser
 * has no bytes for it and that grant has been replaced, the address is refused, and the folder
 * cover and the tiles of the restitch settings stayed empty for the rest of the visit: the
 * explorer and the pickers retry once (tileRetry.ts), this section did not. The end of the strip
 * is a CSS background, so an `onError` on an `<img>` would not see every picture; each address
 * the section hands out is asked for once through an `Image`, which the browser answers from its
 * cache when it has the bytes.
 *
 * `track` is called with every address built for a material; `revision` rises when one was
 * refused and forgotten, so the caller builds that address again from the current grant.
 * One retry per material and visit, never a loop; an address that was not kept (Drive) is left.
 */
export function useRefusedPictureRetry(teamId: string): {
  revision: number;
  track: (materialId: string, url: string | null | undefined) => void;
} {
  const [revision, setRevision] = useState(0);
  const pending = useRef(new Map<string, string>());
  const checked = useRef(new Set<string>());
  const retried = useRef(new Set<string>());

  const track = useCallback(
    (materialId: string, url: string | null | undefined) => {
      if (!url || !isR2Space(teamId) || checked.current.has(url)) return;
      pending.current.set(materialId, url);
    },
    [teamId]
  );

  // After every render: asking is a side effect, and it is cheap once an address has been asked.
  useEffect(() => {
    for (const [materialId, url] of pending.current) {
      pending.current.delete(materialId);
      if (checked.current.has(url)) continue;
      checked.current.add(url);
      const probe = new Image();
      probe.onerror = () => {
        if (retried.current.has(materialId)) return;
        if (!forgetSpaceMediaAddress(url)) return;
        retried.current.add(materialId);
        setRevision(value => value + 1);
      };
      probe.src = url;
    }
  });

  return { revision, track };
}
