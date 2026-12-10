import { useCallback, useMemo } from 'react';
import { useOptionalAuth } from '../../auth/AuthContext';
import {
  catalogPreferenceKey,
  readRememberedProductCount,
  readRememberedPublication,
  saveRememberedProductCount,
  saveRememberedPublication,
  type RememberedCatalog,
  type RememberedPublication
} from './catalogPreferences';

/**
 * The product count and the «add video later» time this person used last in this space, for
 * every launch and catalog form. Until they choose, `read()` holds nulls and each form keeps
 * the space's or offer's own values.
 */
export function useRememberedCatalog(teamId: string) {
  const userId = useOptionalAuth()?.user?.id ?? null;
  const countKey = catalogPreferenceKey('count', userId, teamId);
  const publicationKey = catalogPreferenceKey('publication', userId, teamId);
  const read = useCallback(
    (): RememberedCatalog => ({
      count: readRememberedProductCount(countKey),
      publication: readRememberedPublication(publicationKey)
    }),
    [countKey, publicationKey]
  );
  const saveCount = useCallback(
    (count: number) => saveRememberedProductCount(countKey, count),
    [countKey]
  );
  const savePublication = useCallback(
    (value: RememberedPublication) => saveRememberedPublication(publicationKey, value),
    [publicationKey]
  );
  return useMemo(() => ({ read, saveCount, savePublication }), [read, saveCount, savePublication]);
}
