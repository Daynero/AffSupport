import { useCallback, useMemo } from 'react';
import type { LaunchDraft } from '@video-compressor/shared';
import { useOptionalAuth } from '../../auth/AuthContext';
import type { RestitchDurationValue } from '../../components/ui/RestitchDurationControl';
import {
  catalogDurationPreferenceKey,
  readCatalogDurationPreference,
  saveCatalogDurationPreference
} from './duration-preference';

/**
 * The stitch duration the user chose last, for every launch and catalog dialog of this
 * space. Until they choose, `read()` is null and each surface keeps its own automatic value.
 */
export function useDurationPreference(teamId: string) {
  const userId = useOptionalAuth()?.user?.id ?? null;
  const key = catalogDurationPreferenceKey(userId, teamId);
  const read = useCallback(() => readCatalogDurationPreference(key), [key]);
  const save = useCallback(
    (value: RestitchDurationValue) => {
      saveCatalogDurationPreference(key, value);
    },
    [key]
  );
  return useMemo(() => ({ read, save }), [read, save]);
}

/** A launch draft's catalog with the remembered duration laid over it; a draft without one is unchanged. */
export function withRememberedDuration<T extends LaunchDraft>(
  draft: T,
  remembered: RestitchDurationValue | null
): T {
  if (!remembered || !draft.catalog) return draft;
  const catalog = {
    ...draft.catalog,
    finalDurationMode: remembered.finalDurationMode,
    customFinalDurationSeconds: remembered.customFinalDurationSeconds ?? null
  };
  // An exact time carries no range; a stale one from the draft must not outlive it.
  if (remembered.finalDurationRangeSeconds)
    catalog.finalDurationRangeSeconds = remembered.finalDurationRangeSeconds;
  else delete catalog.finalDurationRangeSeconds;
  return { ...draft, catalog };
}
