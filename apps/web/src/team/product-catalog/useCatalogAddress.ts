import { useEffect, useState } from 'react';
import { teamApi } from '../../api/team';
import {
  catalogSnapshotOnce,
  registryKey,
  registryOf,
  type CatalogUpdaterClient
} from '../catalog-updater/useCatalogUpdater';
import { useCatalogFeedSpace } from './CatalogFeedAddress';

/**
 * A catalog's address — what is pasted into Meta — for a material that may be a catalog (091).
 *
 * Read from the list the catalog manager keeps in this tab; when it has none, the one shared read
 * of the manager's snapshot (never one per caller, never a poll). `enabled: false` reads nothing:
 * a row asks only when its menu opens. `null` is a material that is not a catalog, or an address
 * not known yet. The Explorer hands the result to the action host as `catalogAddress`.
 */
export function useCatalogAddress(
  teamId: string,
  materialId: string,
  client: CatalogUpdaterClient = teamApi,
  enabled = true
): { url: string; feed: boolean } | null {
  const feed = useCatalogFeedSpace(teamId);
  const find = () =>
    registryOf(client)
      .get(registryKey(teamId))
      ?.rows.find(row => row.catalogId === materialId)?.sheetUrl ?? null;
  const [url, setUrl] = useState<string | null>(find);
  useEffect(() => {
    setUrl(find());
    if (!enabled || registryOf(client).has(registryKey(teamId))) return;
    let cancelled = false;
    void catalogSnapshotOnce(teamId, client).then(snapshot => {
      if (cancelled || !snapshot) return;
      setUrl(snapshot.rows.find(row => row.catalogId === materialId)?.sheetUrl ?? null);
    });
    return () => {
      cancelled = true;
    };
  }, [client, teamId, materialId, enabled]);
  return url ? { url, feed } : null;
}
