import { useCallback, useMemo } from 'react';
import { useOptionalAuth } from '../../auth/AuthContext';
import {
  catalogPreferenceKey,
  readRememberedProductCount,
  readRememberedPublication,
  saveRememberedProductCount,
  saveRememberedPublication,
  publicationToRemember,
  type RememberedCatalog
} from './catalogPreferences';
import { launchBrowserTimezone } from '../launches/launchTimezone';
import { readPublicationTime } from './publicationTimeStore';
import type { LaunchDraft } from '@video-compressor/shared';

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
      publication: readRememberedPublication(publicationKey),
      time: readPublicationTime(userId)
    }),
    [countKey, publicationKey, userId]
  );
  const saveCount = useCallback(
    (count: number) => saveRememberedProductCount(countKey, count),
    [countKey]
  );
  /** Remembers what a launch's publication field now says (the time of day, not the day). */
  const rememberPublication = useCallback(
    (publication: NonNullable<LaunchDraft['catalog']>['videoPublication']) => {
      const remembered = publicationToRemember(
        publication,
        readRememberedPublication(publicationKey),
        launchBrowserTimezone()
      );
      if (remembered) saveRememberedPublication(publicationKey, remembered);
    },
    [publicationKey]
  );
  return useMemo(
    () => ({ read, saveCount, rememberPublication }),
    [read, saveCount, rememberPublication]
  );
}
