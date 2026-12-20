import { useEffect, useState } from 'react';
import { teamApi } from '../../api/team';
import {
  registryKey,
  registryOf,
  type CatalogUpdaterClient
} from '../catalog-updater/useCatalogUpdater';
import { useCatalogFeedSpace } from './CatalogFeedAddress';

/**
 * A catalog's address — what is pasted into Meta — for a material that may be a catalog (091).
 *
 * Read from the list the catalog manager keeps in this tab; when it has none, one quiet read of
 * the manager's snapshot, never a poll. `null` is a material that is not a catalog, or an address
 * not known yet. The Explorer hands the result to the action host as `catalogAddress`.
 */
export function useCatalogAddress(
  teamId: string,
  materialId: string,
  client: CatalogUpdaterClient = teamApi
): { url: string; feed: boolean } | null {
  const feed = useCatalogFeedSpace(teamId);
  const find = () =>
    registryOf(client)
      .get(registryKey(teamId))
      ?.rows.find(row => row.catalogId === materialId)?.sheetUrl ?? null;
  const [url, setUrl] = useState<string | null>(find);
  useEffect(() => {
    setUrl(find());
    const cache = registryOf(client);
    const key = registryKey(teamId);
    if (cache.has(key) || !client.listCatalogManagerSnapshot) return;
    const controller = new AbortController();
    void client
      .listCatalogManagerSnapshot(teamId, { signal: controller.signal })
      .then(snapshot => {
        if (controller.signal.aborted) return;
        if (!cache.has(key)) cache.set(key, snapshot);
        setUrl(snapshot.rows.find(row => row.catalogId === materialId)?.sheetUrl ?? null);
      })
      .catch(() => {
        /* Unknown stays unknown: the item keeps the file's own link. */
      });
    return () => controller.abort();
  }, [client, teamId, materialId]);
  return url ? { url, feed } : null;
}
