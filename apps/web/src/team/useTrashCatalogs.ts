import { useEffect, useState } from 'react';
import type { SpaceTrashCatalog } from '../api/space-storage';

const NOTHING: ReadonlyMap<string, SpaceTrashCatalog[]> = new Map();

/**
 * The catalogs each row of the trash holds without showing them, by row. Read again as the rows
 * change; what was read stays until then, and a failed read says nothing.
 */
export function useTrashCatalogs(
  teamId: string,
  ids: readonly string[],
  read: ((teamId: string, ids: readonly string[]) => Promise<SpaceTrashCatalog[]>) | undefined
): ReadonlyMap<string, SpaceTrashCatalog[]> {
  const key = ids.join('\n');
  const [held, setHeld] = useState(NOTHING);
  useEffect(() => {
    if (!read || !key) return;
    let live = true;
    void read(teamId, key.split('\n')).then(
      catalogs => {
        if (!live) return;
        const byRow = new Map<string, SpaceTrashCatalog[]>();
        for (const catalog of catalogs)
          byRow.set(catalog.root, [...(byRow.get(catalog.root) ?? []), catalog]);
        setHeld(byRow);
      },
      () => undefined
    );
    return () => {
      live = false;
    };
  }, [teamId, key, read]);
  return held;
}
