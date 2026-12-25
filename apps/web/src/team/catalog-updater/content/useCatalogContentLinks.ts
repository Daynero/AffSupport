import { useEffect, useState } from 'react';
import { teamApi, type CatalogRegistryRow } from '../../../api/team';

export type CatalogContentLinkReader = (
  teamId: string,
  rows: readonly CatalogRegistryRow[],
  signal: AbortSignal
) => Promise<ReadonlyMap<string, string>>;

/** The links of the catalogs as their videos list them: one read a video, a few at a time. */
export const readCatalogLinks: CatalogContentLinkReader = async (teamId, rows, signal) => {
  const videos = [...new Set(rows.map(row => row.videoId))];
  const links = new Map<string, string>();
  const queue = [...videos];
  await Promise.all(
    Array.from({ length: Math.min(3, queue.length) }, async () => {
      for (let videoId = queue.shift(); videoId; videoId = queue.shift()) {
        if (signal.aborted) return;
        try {
          for (const catalog of await teamApi.listProductCatalogs(teamId, videoId))
            links.set(catalog.id, catalog.sourceLink);
        } catch {
          // A video whose list did not come leaves its catalogs without a link shown.
        }
      }
    })
  );
  return links;
};

/** What the chosen catalogs link to now; empty until the reads are in, and for good if they fail. */
export function useCatalogContentLinks(
  teamId: string,
  rows: readonly CatalogRegistryRow[],
  read: CatalogContentLinkReader = readCatalogLinks,
  /** Changes when something wrote to the catalogs (a queue ended): the links are read again. */
  refresh = ''
): ReadonlyMap<string, string> {
  const [links, setLinks] = useState<ReadonlyMap<string, string>>(() => new Map());
  const key = rows.map(row => row.catalogId).join(',');
  useEffect(() => {
    const controller = new AbortController();
    read(teamId, rows, controller.signal).then(
      value => {
        if (!controller.signal.aborted) setLinks(value);
      },
      () => undefined
    );
    return () => controller.abort();
    // The rows are named by their ids; a reload that only touches their state asks nothing again.
  }, [teamId, key, read, refresh]);
  return links;
}
